import { readFileSync } from 'node:fs';
import { Broker } from '@wingman/broker';
import { executorQuery } from '@wingman/executor';
import { assertionVerifier } from '@wingman/identity';
import { type LicenceState, licenceState, unlicensedPacks } from '@wingman/license';
import { type ChatModel, createChatModel } from '@wingman/llm';
import { policyProblems } from '@wingman/policy';
import { loadKeyring } from '@wingman/secrets';
import { compileVerifyUnique, type LoadedLayer, layerSchemas, layerTables, loadSemanticLayer } from '@wingman/semantic';
import type { DestinationStream } from '@wingman/shared';
import {
  assertModelAllowed,
  createLogger,
  type Dataset,
  isLocalModelHost,
  type Logger,
  toProblem,
  WingmanError,
} from '@wingman/shared';
import type { CoreConfig } from './config.js';
import type { ConnectorConfig } from './connections/oauth.js';
import { DatasetCache } from './context/index.js';
import { createCoreDb, migrateCore, upsertTenants } from './db/index.js';
import { DevIdentityResolver, SessionIdentityResolver } from './identity/index.js';
import { loadRegistry, validatePackConfig } from './registry/index.js';
import { type AppDeps, buildApp, llmProbe } from './server.js';
import { loadDeployment, type SourceConfig } from './sources.js';

export interface Core {
  app: ReturnType<typeof buildApp>;
  deps: AppDeps;
  close(): Promise<void>;
}

/** A data source at runtime: its broker, its approved layer and its pack config (11 §4.2). */
export interface DataSource {
  config: SourceConfig;
  broker: Broker;
  loaded: LoadedLayer | null;
  packConfig: unknown;
  disabledJoins: Map<string, Set<string>>;
  status: 'ok' | 'degraded' | 'down';
}

/**
 * Boot the core: migrate, load the deployment (sources + tenant bindings), and for every source
 * load its layer against the live catalog and check its reader role. A role or layer failure
 * refuses to start; an unreachable source is marked down. `model` and `logDestination` are injectable.
 */
export async function createCore(
  config: CoreConfig,
  opts: { model?: ChatModel; logDestination?: DestinationStream } = {},
): Promise<Core> {
  const logger: Logger = createLogger({
    level: config.logLevel,
    ...(opts.logDestination ? { destination: opts.logDestination } : {}),
  });
  const { pool: corePool, db } = createCoreDb(config.coreDbUrl);
  const sources = new Map<string, DataSource>();
  const close = async () => {
    for (const s of sources.values()) await s.broker.close();
    await corePool.end();
  };
  try {
    const deployment = loadDeployment(config.deployDir, config.home);
    const activeProvider = opts.model?.provider ?? config.llm.provider;
    for (const sc of deployment.sources.values()) {
      if (sc.trial && !config.env[sc.connection.urlEnv]) continue;
      assertModelAllowed({
        provider: activeProvider,
        baseUrl: config.llm.baseUrl,
        allowRemoteModels: sc.allowRemoteModels,
        confidential: sc.confidential,
        extraAllowedHosts: config.llm.localHosts,
        context: `source "${sc.id}" at startup`,
      });
    }
    // T6.04 sovereign build: the model must be local whatever a source allows; connectors are refused below.
    if (
      config.sovereign &&
      activeProvider !== 'scripted' &&
      !isLocalModelHost(config.llm.baseUrl, config.llm.localHosts)
    )
      throw new WingmanError('REMOTE_MODEL_FORBIDDEN', 'a sovereign build only uses a model on this network');
    await migrateCore(db);
    if (config.devMode) await upsertTenants(db, deployment.tenants);
    // T6.05: verified offline; unlicensed packs refuse to start; an expired licence restricts runs (loop).
    let licence: LicenceState | null = null;
    if (config.licence) {
      const read = (f: string) => readFileSync(f, 'utf8');
      let raw: unknown = null;
      try {
        raw = JSON.parse(read(config.licence.file));
      } catch {
        raw = null;
      }
      licence = licenceState(raw, read(config.licence.publicKeyFile), config.clock, config.licence.installId);
      const missing = unlicensedPacks(licence, config.packs);
      if (licence.licence && missing.length > 0)
        throw new WingmanError('CONFIG_INVALID', `packs not in the licence: ${missing.join(', ')}`);
      logger.info(
        { licence: licence.status, ...('daysLeft' in licence ? { daysLeft: licence.daysLeft } : {}) },
        'licence',
      );
    }
    // T4.04: connectors need the vault keyring and a public URL; a sovereign build has none.
    let oauth: AppDeps['oauth'];
    if (deployment.connectors.length > 0) {
      if (config.sovereign) throw new WingmanError('CONFIG_INVALID', 'a sovereign build cannot have connectors');
      if (!config.keyringFile || !config.publicUrl)
        throw new WingmanError('CONFIG_INVALID', 'connectors need WINGMAN_KEYRING_FILE and WINGMAN_PUBLIC_URL');
      const connectors = new Map<string, ConnectorConfig>();
      for (const c of deployment.connectors) {
        const clientId = config.env[c.clientIdEnv];
        const clientSecret = c.clientSecretEnv ? config.env[c.clientSecretEnv] : null;
        if (!clientId || (c.clientSecretEnv && !clientSecret))
          throw new WingmanError(
            'CONFIG_INVALID',
            `connector "${c.id}" needs ${c.clientIdEnv}${c.clientSecretEnv ? ` and ${c.clientSecretEnv}` : ''}`,
          );
        connectors.set(c.id, { ...c, clientId, clientSecret: clientSecret ?? null });
      }
      oauth = {
        db,
        corePool,
        clock: config.clock,
        ring: loadKeyring(config.keyringFile),
        publicUrl: config.publicUrl,
        devMode: config.devMode,
        connectors,
      };
    }
    const registry = await loadRegistry(config.packs, config.home, { charts: {} });
    const problems = policyProblems(deployment.policy, {
      tools: new Set(registry.packs.flatMap((p) => p.manifest.tools.map((t) => `${p.manifest.id}/${t.name}`))),
      packs: new Set(registry.packs.map((p) => p.manifest.id)),
      sources: new Set(deployment.sources.keys()),
      metrics: new Map([...deployment.sources].map(([id, s]) => [id, new Set(Object.keys(s.layer.metrics))])),
    });
    if (problems.length > 0) throw new WingmanError('CONFIG_INVALID', `policy: ${problems.join('; ')}`);
    const retrievalOverride =
      config.devMode && config.env.WINGMAN_RETRIEVAL_OVERRIDE
        ? (JSON.parse(config.env.WINGMAN_RETRIEVAL_OVERRIDE) as {
            maxMetrics?: number;
            maxDimensions?: number;
            fullCatalogBelow?: number;
          })
        : null;

    for (const sc of deployment.sources.values()) {
      const url = config.env[sc.connection.urlEnv];
      if (!url) {
        if (sc.trial) {
          logger.info({ source: sc.id, env: sc.connection.urlEnv }, 'source.trial_skipped');
          continue;
        }
        throw new WingmanError('CONFIG_INVALID', `source "${sc.id}" needs ${sc.connection.urlEnv}`);
      }
      const broker = new Broker({
        url,
        sourceName: sc.id,
        tenancy: sc.layer.tenancy,
        timeoutMs: sc.limits.statementTimeoutMs,
        maxCost: sc.limits.maxCost,
        poolMax: config.sourcePoolMax,
        rowCap: config.rowCap, // global hard ceiling; the per-answer cap is the source's limits.rowCap
        clock: config.clock,
        logger,
      });
      const source: DataSource = {
        config: sc,
        broker,
        loaded: null,
        packConfig: null,
        disabledJoins: new Map(),
        status: 'down',
      };
      sources.set(sc.id, source);
      let catalog: Awaited<ReturnType<Broker['catalog']>>;
      try {
        catalog = await broker.catalog(layerSchemas(sc.layerPath));
      } catch (e) {
        logger.error({ source: sc.id, code: toProblem(e).code }, 'source.unavailable');
        continue;
      }
      source.loaded = loadSemanticLayer(sc.layerPath, catalog, { devMode: config.devMode });
      if (source.loaded.skipped.length > 0)
        logger.warn({ source: sc.id, skipped: source.loaded.skipped }, 'layer.draft_items_skipped');
      const role = await broker.checkRole(layerTables(source.loaded.layer));
      for (const w of role.warnings) logger.warn({ source: sc.id, warning: w }, 'reader.role');
      if (!role.ok)
        throw new WingmanError(
          'ROLE_UNSAFE',
          `source "${sc.id}": reader role check failed: ${role.failures.map((f) => f.code).join(', ')}`,
        );
      const verifyJoins = source.loaded.layer.joins.filter((j) => j.verifyUnique);
      if (verifyJoins.length > 0) {
        const boundTenants = deployment.tenants.filter((t) => t.source === sc.id);
        for (const t of boundTenants) {
          for (const j of verifyJoins) {
            const check = compileVerifyUnique(source.loaded, j.name);
            let violated = false;
            try {
              const res = await broker.run(t.dataTenantKey, { sql: check.sql, params: check.params, rowCap: 1 });
              violated = res.rows.length > 0;
            } catch {
              violated = true;
            }
            if (violated) {
              let set = source.disabledJoins.get(t.id);
              if (!set) {
                set = new Set();
                source.disabledJoins.set(t.id, set);
              }
              set.add(j.name);
              logger.warn({ source: sc.id, join: j.name }, 'JOIN_UNIQUENESS_VIOLATED');
            }
          }
        }
      }
      source.packConfig = validatePackConfig(registry.dataSource, {
        semanticLayerPath: sc.layerPath,
        mode: 'strict',
        maxRows: Math.min(sc.limits.rowCap, config.rowCap),
        retrieval: retrievalOverride ? { ...sc.retrieval, ...retrievalOverride } : sc.retrieval,
        ...(sc.fewshotPath ? { fewShotPath: sc.fewshotPath } : {}),
      });
      source.status = source.disabledJoins.size > 0 ? 'degraded' : 'ok';
    }

    const model =
      opts.model ??
      createChatModel({
        provider: config.llm.provider,
        model: config.llm.model,
        baseUrl: config.llm.baseUrl,
        apiKey: config.llm.apiKey,
        structured: config.llm.structured,
      });
    const deps: AppDeps = {
      db,
      corePool,
      sources,
      registry,
      modelFor: () => model, // every modelHint maps to the env defaults (01 §11.3)
      clock: config.clock,
      logger,
      policy: deployment.policy,
      licence,
      ...(oauth ? { oauth } : {}),
      turnTokenBudget: config.turnTokenBudget,
      ...(config.executorSocket
        ? { executor: { query: (q) => executorQuery(config.executorSocket as string, { op: 'query', ...q }) } }
        : {}),
      datasets: new DatasetCache<Dataset>(),
      storeQuestionText: config.storeQuestionText,
      llmConfig: {
        baseUrl: config.llm.baseUrl,
        localHosts: config.llm.localHosts,
      },
      identity: config.identity ? new SessionIdentityResolver(db, config.clock) : new DevIdentityResolver(db),
      ...(config.identity ? { verifyAssertion: assertionVerifier(config.identity, config.clock) } : {}),
      devMode: config.devMode,
      ui: config.ui,
      tenants: deployment.tenants,
      ...(config.visionModel || config.llm.provider === 'scripted'
        ? {
            vision: {
              model:
                config.visionModel && config.llm.provider !== 'scripted'
                  ? createChatModel({
                      provider: config.llm.provider,
                      model: config.visionModel,
                      baseUrl: config.llm.baseUrl,
                      apiKey: config.llm.apiKey,
                      structured: config.llm.structured,
                    })
                  : model,
              baseUrl: config.llm.baseUrl,
              localHosts: config.llm.localHosts,
            },
          }
        : {}),
      llmProbe: llmProbe(model, config.llm.baseUrl),
    };
    return { app: buildApp(deps), deps, close };
  } catch (e) {
    await close();
    throw e;
  }
}
