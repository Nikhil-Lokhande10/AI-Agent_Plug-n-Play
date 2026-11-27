import { Broker } from '@wingman/broker';
import { type ChatModel, createChatModel } from '@wingman/llm';
import { layerSchemas, loadSemanticLayer } from '@wingman/semantic';
import type { DestinationStream } from '@wingman/shared';
import { createLogger, type Dataset, type Logger, WingmanError } from '@wingman/shared';
import type { CoreConfig } from './config.js';
import { DatasetCache } from './context/index.js';
import { createCoreDb, migrateCore, seedDemoTenants } from './db/index.js';
import { DevIdentityResolver } from './identity/index.js';
import { loadRegistry } from './registry/index.js';
import { type AppDeps, buildApp, llmProbe } from './server.js';

export interface Core {
  app: ReturnType<typeof buildApp>;
  deps: AppDeps;
  close(): Promise<void>;
}

/**
 * Boot the core: migrate, check the reader role (refuse to start on any failure), load packs,
 * build the app. `model` and `logDestination` are injectable for tests and evals.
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
  const broker = new Broker({
    url: config.dataDbUrl,
    sourceName: new URL(config.dataDbUrl).pathname.slice(1) || 'data',
    timeoutMs: config.statementTimeoutMs,
    maxCost: config.maxExplainCost,
    rowCap: config.rowCap,
    clock: config.clock,
    logger,
  });
  const close = async () => {
    await broker.close();
    await corePool.end();
  };
  try {
    await migrateCore(db);
    if (config.devMode) await seedDemoTenants(db);

    const layer = loadSemanticLayer(
      config.semanticLayerPath,
      await broker.catalog(layerSchemas(config.semanticLayerPath)),
    );
    const tables = Object.values(layer.layer.entities).map((e) => ({
      schema: e.schema,
      table: e.table,
      tenantScoped: e.tenantColumn !== null,
    }));
    const role = await broker.checkRole(tables);
    for (const w of role.warnings) logger.warn({ warning: w }, 'reader.role');
    if (!role.ok)
      throw new WingmanError('ROLE_UNSAFE', `reader role check failed: ${role.failures.map((f) => f.code).join(', ')}`);

    const registry = await loadRegistry(config.packs, config.home, {
      sql: { semanticLayerPath: config.semanticLayerPath, mode: 'strict', fewShotPath: config.fewShotPath },
      charts: {},
    });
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
      broker,
      registry,
      modelFor: () => model, // Milestone 1: every modelHint maps to the env defaults (01 §11.3)
      clock: config.clock,
      logger,
      datasets: new DatasetCache<Dataset>(),
      storeQuestionText: config.storeQuestionText,
      identity: new DevIdentityResolver(db),
      devMode: config.devMode,
      readerRoleOk: role.ok,
      llmProbe: llmProbe(model, config.llm.baseUrl),
    };
    return { app: buildApp(deps), deps, close };
  } catch (e) {
    await close();
    throw e;
  }
}
