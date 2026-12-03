import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { verifyAudit } from '@wingman/audit';
import { Broker, createDataPool } from '@wingman/broker';
import { createCoreDb, findHome, loadDeployment, migrateCore, upsertTenants } from '@wingman/core';
import { seedDemoDatabase } from '@wingman/demo';
import { createChatModel } from '@wingman/llm';
import {
  addSourceConfig,
  applyRlsScript,
  buildEvalTemplateCsv,
  checkConnection,
  checkSource,
  type DatabaseProfile,
  diffLayers,
  draftLayer,
  generateRlsScript,
  type IntrospectedCatalog,
  importEvalCsv,
  introspectDatabase,
  labelDraftWithModel,
  layerOutputPath,
  lintLayer,
  profileDatabase,
  resolveArtifactPath,
} from '@wingman/onboarding';
import { validateManifest, validatePackSet } from '@wingman/pack-kit';
import {
  approveLayer,
  compileAllowedValues,
  layerSchemas,
  layerTables,
  loadSemanticLayer,
  migrateV1,
  parseLayerShape,
  synthesizeFewShots,
} from '@wingman/semantic';
import { assertModelAllowed, type Catalog, parseLocalModelHosts, systemClock, WingmanError } from '@wingman/shared';
import pg from 'pg';
import { parse, stringify } from 'yaml';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return v;
};
const home = () => process.env.WINGMAN_HOME ?? findHome();
const deployDir = () => resolve(home(), process.env.WINGMAN_DEPLOY_DIR ?? 'deploy/dev');
const resolveFromHome = (p: string) => (isAbsolute(p) ? p : resolve(home(), p));

interface RawSourceConfig {
  id: string;
  name: string;
  dialect: 'postgresql';
  connection: { urlEnv: string };
  semanticLayer: string;
  fewshot: string | null;
  confidential: boolean;
  trial: boolean;
  allowRemoteModels: boolean;
  limits: { statementTimeoutMs: number; rowCap: number; maxCost: number | null };
}

interface RawTenant {
  slug: string;
  id: string;
  name: string;
  source: string;
  dataTenantKey: string | null;
  locale: string;
}

function loadRawSourceConfig(sourceId: string): RawSourceConfig {
  const d = deployDir();
  for (const cand of [join(d, 'sources', `${sourceId}.yaml`), join(d, 'local', 'sources', `${sourceId}.yaml`)]) {
    if (existsSync(cand)) return parse(readFileSync(cand, 'utf8')) as RawSourceConfig;
  }
  throw new WingmanError('CONFIG_INVALID', `source "${sourceId}" not found in ${d}/sources or ${d}/local/sources`);
}

function loadRawTenants(sourceId?: string): RawTenant[] {
  const d = deployDir();
  const out: RawTenant[] = [];
  for (const f of [join(d, 'tenants.yaml'), join(d, 'local', 'tenants.yaml')]) {
    if (!existsSync(f)) continue;
    const raw = parse(readFileSync(f, 'utf8')) as { tenants?: RawTenant[] } | null;
    for (const t of raw?.tenants ?? []) {
      if (!sourceId || t.source === sourceId) out.push(t);
    }
  }
  return out;
}

function loadCatalogArtifact(h: string, sourceId: string): IntrospectedCatalog {
  const p = resolveArtifactPath(h, sourceId, 'catalog.json');
  if (!existsSync(p)) throw new Error(`${p} not found; run \`wingman source introspect ${sourceId}\` first`);
  return JSON.parse(readFileSync(p, 'utf8')) as IntrospectedCatalog;
}

function loadProfileArtifact(h: string, sourceId: string): DatabaseProfile {
  const p = resolveArtifactPath(h, sourceId, 'profile.json');
  if (!existsSync(p)) throw new Error(`${p} not found; run \`wingman source profile ${sourceId}\` first`);
  return JSON.parse(readFileSync(p, 'utf8')) as DatabaseProfile;
}

function catalogToSemanticCatalog(ic: IntrospectedCatalog): Catalog {
  return {
    tables: ic.tables.map((t) => ({
      schema: t.schema,
      table: t.name,
      kind: t.kind,
      rlsEnabled: t.rlsEnabled,
      rlsForced: t.rlsForced,
      uniqueKeys: t.uniqueKeys,
    })),
    columns: ic.tables.flatMap((t) =>
      t.columns.map((c) => ({
        schema: t.schema,
        table: t.name,
        column: c.name,
        dataType: c.dataType,
      })),
    ),
  };
}

/** wingman demo seed: dev only. Recreates demo_ops, prints counts and the fingerprint (01 §22). */
export async function demoSeed(opts: { seed: string; scale: string }): Promise<number> {
  if (process.env.WINGMAN_DEV_MODE !== 'true') throw new Error('demo seed refuses to run unless WINGMAN_DEV_MODE=true');
  const r = await seedDemoDatabase(need('WINGMAN_DEMO_ADMIN_URL'), {
    seed: Number(opts.seed),
    scale: Number(opts.scale),
  });
  const { pool, db } = createCoreDb(need('WINGMAN_CORE_DB_URL'));
  try {
    await migrateCore(db);
    await upsertTenants(db, loadDeployment(deployDir(), home()).tenants);
  } finally {
    await pool.end();
  }
  console.log(JSON.stringify({ counts: r.counts, fingerprint: r.fingerprint }, null, 2));
  return 0;
}

/** wingman db check-role [--source id]: 01 §10.3 / 11 §4.4 for every configured source (or one), using its own tenancy. */
export async function checkRole(opts: { json?: boolean; source?: string }): Promise<number> {
  const { sources } = loadDeployment(deployDir(), home());
  let failed = false;
  for (const sc of sources.values()) {
    if (opts.source && sc.id !== opts.source) continue;
    const broker = new Broker({
      url: need(sc.connection.urlEnv),
      sourceName: sc.id,
      tenancy: sc.layer.tenancy,
      timeoutMs: sc.limits.statementTimeoutMs,
      clock: systemClock,
    });
    try {
      const layer = loadSemanticLayer(sc.layerPath, await broker.catalog(layerSchemas(sc.layerPath)));
      const r = await broker.checkRole(layerTables(layer.layer));
      failed ||= !r.ok;
      if (opts.json) console.log(JSON.stringify({ source: sc.id, ...r }, null, 2));
      else {
        console.log(`${sc.id}: ${r.ok ? 'reader role is safe.' : 'reader role is UNSAFE:'}`);
        for (const f of r.failures) console.log(`  ✗ [${f.code}] ${f.detail}`);
        for (const w of r.warnings) console.log(`  ! ${w}`);
      }
    } finally {
      await broker.close();
    }
  }
  return failed ? 1 : 0;
}

/** wingman source add <id> */
export async function sourceAddCommand(
  id: string,
  opts: {
    dialect: 'postgresql';
    urlEnv: string;
    confidential?: boolean;
    trial?: boolean;
    tenancy?: 'single' | 'shared_rls';
    name?: string;
  },
): Promise<number> {
  const h = home();
  const res = addSourceConfig({
    id,
    dialect: opts.dialect,
    urlEnv: opts.urlEnv,
    ...(opts.confidential !== undefined ? { confidential: opts.confidential } : {}),
    ...(opts.trial !== undefined ? { trial: opts.trial } : {}),
    ...(opts.tenancy !== undefined ? { tenancy: opts.tenancy } : {}),
    ...(opts.name !== undefined ? { name: opts.name } : {}),
    home: h,
    deployDir: deployDir(),
    env: process.env,
  });
  console.log(`wrote ${res.path}`);
  const url = process.env[opts.urlEnv];
  if (!url) {
    console.log(`! ${opts.urlEnv} is not set in environment; skipping connection check.`);
    return 0;
  }
  const conn = await checkConnection(url);
  if (!conn.ok) {
    console.log(`✗ connection check failed: ${conn.error}`);
    return 1;
  }
  console.log(`✓ connection OK (${opts.urlEnv})`);
  return 0;
}

/** wingman source introspect <id> */
export async function sourceIntrospectCommand(
  id: string,
  opts: { include: string[]; exclude: string[] },
): Promise<number> {
  const h = home();
  const sc = loadRawSourceConfig(id);
  const url = need(sc.connection.urlEnv);
  const pool = createDataPool(url, 2);
  try {
    const catalog = await introspectDatabase(pool, { include: opts.include, exclude: opts.exclude });
    const outPath = resolveArtifactPath(h, id, 'catalog.json');
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
    console.log(
      `introspected ${id}: ${catalog.tables.length} relation(s) included, ${catalog.excluded.length} excluded -> ${outPath}`,
    );
    for (const ex of catalog.excluded) {
      console.log(`  excluded ${ex.schema}.${ex.name} (${ex.kind}): ${ex.reason}`);
    }
    return 0;
  } finally {
    await pool.end();
  }
}

/** wingman source profile <id> */
export async function sourceProfileCommand(id: string, opts: { tenant?: string; sample: string }): Promise<number> {
  const h = home();
  const sc = loadRawSourceConfig(id);
  const url = need(sc.connection.urlEnv);
  const catalog = loadCatalogArtifact(h, id);
  const layerFile = resolveFromHome(sc.semanticLayer);
  let tenancy: { mode: 'single' } | { mode: 'shared_rls'; setting: string; keyType: 'uuid' | 'text' | 'bigint' } = {
    mode: 'single',
  };
  if (existsSync(layerFile)) {
    tenancy = parseLayerShape(readFileSync(layerFile, 'utf8')).tenancy;
  } else if (opts.tenant) {
    tenancy = { mode: 'shared_rls', setting: 'app.tenant', keyType: 'text' };
  }
  const tenants = loadRawTenants(id);
  const boundTenant = opts.tenant ? tenants.find((t) => t.slug === opts.tenant) : tenants[0];
  const tenantKey = tenancy.mode === 'shared_rls' ? (boundTenant?.dataTenantKey ?? opts.tenant ?? null) : null;

  const pool = createDataPool(url, 2);
  try {
    const profile = await profileDatabase(pool, catalog, {
      tenancy,
      tenantKey,
      sampleLimit: Number(opts.sample),
    });
    const outPath = resolveArtifactPath(h, id, 'profile.json');
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
    console.log(
      `profiled ${id}: ${Object.keys(profile.tables).length} table(s), method=${profile.sampleMethod}, limit=${profile.sampleLimit} -> ${outPath}`,
    );
    return 0;
  } finally {
    await pool.end();
  }
}

/** wingman source check <id> [--json] */
export async function sourceCheckCommand(id: string, opts: { json?: boolean }): Promise<number> {
  const sc = loadRawSourceConfig(id);
  const url = need(sc.connection.urlEnv);
  const tenants = loadRawTenants(id).map((t) => ({ slug: t.slug, dataTenantKey: t.dataTenantKey }));
  const res = await checkSource({
    sourceId: id,
    url,
    layerPath: resolveFromHome(sc.semanticLayer),
    tenants,
    statementTimeoutMs: sc.limits.statementTimeoutMs,
  });
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`${id}: ${res.ok ? 'OK' : 'FAILED'}`);
    for (const e of res.errors) console.log(`  ✗ ${e}`);
    for (const w of res.warnings) console.log(`  ! ${w}`);
    for (const v of res.verifyUnique) {
      console.log(`  ${v.ok ? '✓' : '✗'} verifyUnique ${v.join} (${v.tenant}): ${v.duplicates} duplicates`);
    }
  }
  return res.ok ? 0 : 1;
}

/** wingman source rls-script <id> --reader-role <name> [--apply] */
export async function sourceRlsScriptCommand(
  id: string,
  opts: { readerRole: string; apply?: boolean; readerPasswordEnv?: string; adminUrlEnv?: string },
): Promise<number> {
  const h = home();
  const sc = loadRawSourceConfig(id);
  const catalog = loadCatalogArtifact(h, id);
  const draftPath = layerOutputPath(deployDir(), id, sc.confidential, true);
  const layerPath = existsSync(resolveFromHome(sc.semanticLayer)) ? resolveFromHome(sc.semanticLayer) : draftPath;
  if (!existsSync(layerPath))
    throw new Error(`layer not found at ${layerPath}; run \`wingman layer draft ${id}\` first`);
  const layer = parseLayerShape(readFileSync(layerPath, 'utf8'));
  const sql = generateRlsScript(layer, catalog, { readerRole: opts.readerRole });
  const outPath = resolveArtifactPath(h, id, 'rls-script.sql');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, sql, 'utf8');
  console.log(`wrote ${outPath}`);
  if (opts.apply) {
    const adminEnv = opts.adminUrlEnv ?? 'WINGMAN_DEMO_ADMIN_URL';
    const pwEnv = opts.readerPasswordEnv ?? 'WINGMAN_READER_PASSWORD';
    await applyRlsScript(need(adminEnv), sql, {
      trial: sc.trial,
      readerRole: opts.readerRole,
      readerPassword: need(pwEnv),
      env: process.env,
    });
    console.log(`✓ applied trial RLS script to ${id} as ${opts.readerRole}`);
  }
  return 0;
}

/** wingman layer draft <id> [--label-with <provider>] [--tenant-column <name>] [--out <file>] */
export async function layerDraftCommand(
  id: string,
  opts: {
    labelWith?: 'ollama' | 'openai_compat' | 'anthropic' | 'scripted';
    model?: string;
    baseUrl?: string;
    tenantColumn?: string;
    out?: string;
  },
): Promise<number> {
  const h = home();
  const sc = loadRawSourceConfig(id);
  const catalog = loadCatalogArtifact(h, id);
  const profile = loadProfileArtifact(h, id);
  let draft = draftLayer(catalog, profile, {
    sourceId: id,
    ...(opts.tenantColumn ? { tenantColumn: opts.tenantColumn } : {}),
  });

  if (opts.labelWith) {
    const baseUrl = opts.baseUrl ?? process.env.WINGMAN_LLM_BASE_URL ?? 'http://127.0.0.1:11434';
    assertModelAllowed({
      provider: opts.labelWith,
      baseUrl,
      allowRemoteModels: sc.confidential ? false : sc.allowRemoteModels,
      confidential: sc.confidential,
      extraAllowedHosts: parseLocalModelHosts(process.env.WINGMAN_LOCAL_MODEL_HOSTS),
      context: `layer draft --label-with for source "${id}"`,
    });
    const model = createChatModel({
      provider: opts.labelWith,
      model: opts.model ?? process.env.WINGMAN_LLM_MODEL ?? 'qwen2.5:14b',
      baseUrl,
      apiKey: process.env.WINGMAN_LLM_API_KEY,
    });
    const labelled = await labelDraftWithModel(draft, catalog, model);
    draft = labelled.draft;
    console.log(
      `labelling: ${labelled.stats.succeeded}/${labelled.stats.attempted} entities labelled (${labelled.stats.failed} fallback)`,
    );
  }

  const outPath = opts.out ? resolveFromHome(opts.out) : layerOutputPath(deployDir(), id, sc.confidential, true);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, draft.yamlText, 'utf8');
  const lint = lintLayer(draft.yamlText, { catalog: catalogToSemanticCatalog(catalog), profile });
  console.log(`wrote ${outPath}`);
  console.log(
    `summary: ${draft.summary.entities} entities · ${draft.summary.joins} joins · ${draft.summary.metrics} metrics · ${draft.summary.dimensions} dimensions · ${draft.summary.excludedColumns} excluded · ${draft.summary.sensitiveColumns} sensitive · ${draft.summary.needsDecision} NEEDS DECISION · lint errors: ${lint.errors.length}`,
  );
  return 0;
}

/** wingman layer lint <file> [--source <id>] [--json] */
export async function layerLintCommand(file: string, opts: { source?: string; json?: boolean }): Promise<number> {
  const p = resolveFromHome(file);
  const yamlText = readFileSync(p, 'utf8');
  let catalog: Catalog | undefined;
  let profile: DatabaseProfile | undefined;

  if (opts.source) {
    const sc = loadRawSourceConfig(opts.source);
    const url = need(sc.connection.urlEnv);
    const broker = new Broker({
      url,
      sourceName: sc.id,
      tenancy: parseLayerShape(yamlText).tenancy,
      timeoutMs: sc.limits.statementTimeoutMs,
      clock: systemClock,
    });
    try {
      catalog = await broker.catalog(layerSchemas(p));
    } finally {
      await broker.close();
    }
    const profPath = resolveArtifactPath(home(), opts.source, 'profile.json');
    if (existsSync(profPath)) profile = JSON.parse(readFileSync(profPath, 'utf8')) as DatabaseProfile;
  }

  const res = lintLayer(yamlText, {
    ...(catalog ? { catalog } : {}),
    ...(profile ? { profile } : {}),
  });
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `${file}: ${res.ok ? 'OK' : 'ERRORS'} (${res.errors.length} errors, ${res.warnings.length} warnings, ${res.notes.length} notes)`,
    );
    for (const f of [...res.errors, ...res.warnings, ...res.notes]) {
      const mark = f.severity === 'error' ? '✗' : f.severity === 'warning' ? '!' : '·';
      console.log(`  ${mark} [${f.code}] ${f.path}: ${f.message}`);
    }
  }
  return res.ok ? 0 : 1;
}

/** wingman layer diff <a> <b> [--evals <dir>] */
export function layerDiffCommand(fileA: string, fileB: string, opts: { evals?: string }): number {
  const res = diffLayers(
    readFileSync(resolveFromHome(fileA), 'utf8'),
    readFileSync(resolveFromHome(fileB), 'utf8'),
    opts.evals ? resolveFromHome(opts.evals) : undefined,
  );
  if (res.changes.length === 0) {
    console.log('No semantic differences.');
    return 0;
  }
  for (const c of res.changes) {
    console.log(`${c.change.toUpperCase()} ${c.kind} ${c.name}${c.details.length ? ` [${c.details.join(', ')}]` : ''}`);
  }
  if (res.impactedEvals.length > 0) {
    console.log(`Impacted eval items (${res.impactedEvals.length}):`);
    for (const it of res.impactedEvals) {
      console.log(`  - ${it.file}:${it.id} (${it.references.join(', ')})`);
    }
  }
  return 0;
}

/** wingman layer approve <file> --by "<name>" [--all] */
export function layerApproveCommand(file: string, opts: { by: string; all?: boolean }): number {
  const p = resolveFromHome(file);
  const yamlText = readFileSync(p, 'utf8');
  const lint = lintLayer(yamlText);
  if (!lint.ok) {
    for (const e of lint.errors) console.error(`✗ [${e.code}] ${e.path}: ${e.message}`);
    return 1;
  }
  if (lint.needsDecisionCount > 0) {
    console.error(`✗ refusing to approve: ${lint.needsDecisionCount} NEEDS DECISION comment(s) remain`);
    return 1;
  }
  const layer = parseLayerShape(yamlText);
  if (!opts.all) {
    const drafts: string[] = [];
    for (const [k, e] of Object.entries(layer.entities)) if (e.status === 'draft') drafts.push(`entities/${k}`);
    for (const j of layer.joins) if (j.status === 'draft') drafts.push(`joins/${j.name}`);
    for (const [k, m] of Object.entries(layer.metrics)) if (m.status === 'draft') drafts.push(`metrics/${k}`);
    for (const [k, d] of Object.entries(layer.dimensions)) if (d.status === 'draft') drafts.push(`dimensions/${k}`);
    if (drafts.length > 0) {
      console.error(`✗ refusing to approve: draft items remain (${drafts.join(', ')}); pass --all to approve all`);
      return 1;
    }
  }
  const now = systemClock.now();
  const approved = approveLayer(layer, {
    by: opts.by,
    at: now.toString({ smallestUnit: 'second' }),
    ...(opts.all !== undefined ? { all: opts.all } : {}),
    today: now.toZonedDateTimeISO('UTC').toPlainDate().toString(),
  });
  const outYaml = stringify(approved, { lineWidth: 0 });
  writeFileSync(p, outYaml, 'utf8');
  console.log(`✓ approved ${file} (version ${approved.version}, hash ${approved.contentHash?.slice(0, 12)})`);
  return 0;
}

/** wingman layer migrate <in.yaml> <out.yaml> [--fiscal-start <n>] [--id <id>] */
export function layerMigrateCommand(
  inFile: string,
  outFile: string,
  opts: { fiscalStart?: string; id?: string },
): number {
  const out = migrateV1(readFileSync(resolveFromHome(inFile), 'utf8'), {
    ...(opts.fiscalStart ? { fiscalStart: Number(opts.fiscalStart) } : {}),
    ...(opts.id ? { id: opts.id } : {}),
  });
  const dest = resolveFromHome(outFile);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, out, 'utf8');
  console.log(`migrated ${inFile} -> ${outFile}`);
  return 0;
}

/** wingman fewshot synth <source> --tenant <slug> */
export async function fewshotSynthCommand(sourceId: string, opts: { tenant: string }): Promise<number> {
  const sc = loadRawSourceConfig(sourceId);
  const url = need(sc.connection.urlEnv);
  const layerPath = resolveFromHome(sc.semanticLayer);
  const layerShape = parseLayerShape(readFileSync(layerPath, 'utf8'));
  const tenants = loadRawTenants(sourceId);
  const tenant = tenants.find((t) => t.slug === opts.tenant);
  const tenantKey = layerShape.tenancy.mode === 'shared_rls' ? (tenant?.dataTenantKey ?? opts.tenant) : null;

  const broker = new Broker({
    url,
    sourceName: sc.id,
    tenancy: layerShape.tenancy,
    timeoutMs: sc.limits.statementTimeoutMs,
    clock: systemClock,
  });
  try {
    const loaded = loadSemanticLayer(layerPath, await broker.catalog(layerSchemas(layerPath)));
    const allowedValues: Record<string, string[]> = {};
    for (const [dName, d] of Object.entries(loaded.layer.dimensions)) {
      if (d.sensitive || d.maxValuesInPrompt <= 0) continue;
      if (d.valueLabels) {
        allowedValues[dName] = Object.keys(d.valueLabels);
        continue;
      }
      const res = await broker.allowedValues(tenantKey, `synth:${dName}`, compileAllowedValues(loaded, dName));
      if (!res.open) allowedValues[dName] = res.values;
    }
    const items = synthesizeFewShots({ loaded, allowedValues });
    console.log(stringify({ version: 1, items }, { lineWidth: 0 }));
    return 0;
  } finally {
    await broker.close();
  }
}

/** wingman eval template <source> */
export function evalTemplateCommand(sourceId: string, opts: { tenant?: string; out?: string }): number {
  const h = home();
  const sc = loadRawSourceConfig(sourceId);
  const layer = parseLayerShape(readFileSync(resolveFromHome(sc.semanticLayer), 'utf8'));
  const tenants = loadRawTenants(sourceId);
  const tenantSlug = opts.tenant ?? tenants[0]?.slug ?? 'default';
  const defaultOut = sc.confidential
    ? join(h, 'docs', 'trials', sourceId, 'local', 'questions.csv')
    : join(h, 'evals', sourceId, 'questions.csv');
  const outPath = opts.out ? resolveFromHome(opts.out) : defaultOut;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, buildEvalTemplateCsv(layer, tenantSlug), 'utf8');
  console.log(`wrote ${outPath}`);
  return 0;
}

/** wingman eval import <source> <csv> */
export function evalImportCommand(sourceId: string, csvFile: string, opts: { out?: string }): number {
  const h = home();
  const sc = loadRawSourceConfig(sourceId);
  const layer = parseLayerShape(readFileSync(resolveFromHome(sc.semanticLayer), 'utf8'));
  const tenants = loadRawTenants(sourceId);
  const csvText = readFileSync(resolveFromHome(csvFile), 'utf8');
  const res = importEvalCsv(csvText, {
    semanticLayer: sc.semanticLayer,
    semanticLayerVersion: layer.version,
    clock: systemClock.now().toString({ smallestUnit: 'second' }),
    defaultTenant: tenants[0]?.slug ?? 'default',
  });
  const defaultOut = sc.confidential
    ? join(h, 'evals', 'local', `${sourceId}.yaml`)
    : join(h, 'evals', `${sourceId}.yaml`);
  const outPath = opts.out ? resolveFromHome(opts.out) : defaultOut;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, res.yamlText, 'utf8');
  console.log(`imported ${res.count} items -> ${outPath}`);
  return 0;
}

/** wingman pack validate <dir…>: 01 §4.5 per pack, plus the set checks. */
export function packValidate(dirs: string[]): number {
  let failed = false;
  const manifests = [];
  for (const dir of dirs) {
    const r = validateManifest(resolve(dir));
    if (r.ok) {
      manifests.push(r.manifest);
      console.log(`✓ ${dir} (${r.manifest.id} ${r.manifest.version})`);
    } else {
      failed = true;
      console.log(`✗ ${dir}`);
      for (const e of r.errors) console.log(`  [${e.code}] ${e.path}: ${e.message}`);
    }
  }
  for (const e of validatePackSet(manifests)) {
    failed = true;
    console.log(`✗ pack set [${e.code}] ${e.path}: ${e.message}`);
  }
  return failed ? 1 : 0;
}

/** wingman audit verify: recompute the hash chain (01 §19). Exit 1 on the first broken entry. */
export async function auditVerify(): Promise<number> {
  const pool = new pg.Pool({ connectionString: need('WINGMAN_CORE_DB_URL') });
  try {
    const r = await verifyAudit(pool);
    if (r.ok) console.log(`Audit chain OK (${r.count} entries).`);
    else console.log(`Audit chain BROKEN at seq ${r.brokenSeq}: ${r.reason} (${r.count} entries verified before it).`);
    return r.ok ? 0 : 1;
  } finally {
    await pool.end();
  }
}

/** wingman eval: 02 §5–6. Scripted runs must be perfect; real-model runs are calibration only (exit 0). */
export async function evalCommand(opts: {
  set: string[];
  refuse: string;
  followups: string;
  fewshot?: string;
  provider: 'scripted' | 'ollama' | 'openai_compat' | 'anthropic';
  model?: string;
  baseUrl?: string;
  only?: string;
  split?: 'dev' | 'holdout';
  repeat: string;
  out: string;
  concurrency: string;
}): Promise<number> {
  const h = home();
  const { runEval, PreflightError } = await import('./eval/runner.js');
  const { writeReports } = await import('./eval/report.js');
  const defaultFewshot = opts.set.some((s) => s.includes('demo-ops')) ? 'evals/fewshot.yaml' : null;
  const fewshotArg = opts.fewshot?.trim();
  const fewshotPath =
    fewshotArg !== undefined
      ? fewshotArg === '' || fewshotArg.toLowerCase() === 'none'
        ? null
        : resolve(h, fewshotArg)
      : defaultFewshot
        ? resolve(h, defaultFewshot)
        : null;
  let run: Awaited<ReturnType<typeof runEval>>;
  try {
    run = await runEval({
      sets: opts.set.map((s) => resolve(h, s)),
      refuse: opts.refuse ? resolve(h, opts.refuse) : null,
      followups: opts.followups ? resolve(h, opts.followups) : null,
      fewshot: fewshotPath,
      provider: opts.provider,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
      only: opts.only ? opts.only.split(',').map((s) => s.trim()) : null,
      split: opts.split ?? null,
      repeat: Number(opts.repeat),
      concurrency: Number(opts.concurrency),
      env: process.env,
    });
  } catch (e) {
    if (e instanceof PreflightError) {
      console.error(`wingman eval preflight failed: ${e.message}`);
      return 2;
    }
    throw e;
  }
  const { json, md, m } = writeReports(run, resolve(h, opts.out));
  const p = (x: number | null) => (x === null ? '—' : `${(x * 100).toFixed(1)}%`);
  const todoNote = run.meta.notYetSpecified > 0 ? ` · not yet specified (TODO): ${run.meta.notYetSpecified}` : '';
  console.log(
    `accuracy ${p(m.accuracy)} (${m.correct}/${m.correct + m.wrong}) · coverage ${p(m.coverage)} · refusal precision ${p(m.refusalPrecision)} · follow-ups ${p(m.followupAccuracy)} · p50/p95 ${m.p50TotalMs}/${m.p95TotalMs} ms · cross-tenant options ${m.crossTenantOptions.length}${todoNote}`,
  );
  console.log(`reports: ${md}\n         ${json}`);
  if (opts.provider !== 'scripted') return 0;
  const perfect =
    m.accuracy === 1 && m.coverage === 1 && (m.refusalPrecision ?? 1) === 1 && (m.followupAccuracy ?? 1) === 1;
  return perfect && m.crossTenantOptions.length === 0 ? 0 : 1;
}
