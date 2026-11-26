import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { ajvMessages, type Clock, createAjv, fixedClock, systemClock, WingmanError } from '@wingman/shared';
import Type, { type Static } from 'typebox';

const Bool = Type.Union([Type.Literal('true'), Type.Literal('false')]);
const Int = Type.String({ pattern: '^[0-9]+$' });

const EnvSchema = Type.Object({
  NODE_ENV: Type.Optional(Type.String()),
  WINGMAN_DEV_MODE: Type.Optional(Bool),
  WINGMAN_HTTP_HOST: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_HTTP_PORT: Type.Optional(Int),
  WINGMAN_CORE_DB_URL: Type.String({ pattern: '^postgres(ql)?://' }),
  WINGMAN_DATA_DB_URL: Type.String({ pattern: '^postgres(ql)?://' }),
  WINGMAN_PACKS: Type.Optional(Type.String()),
  WINGMAN_SQL_SEMANTIC_LAYER: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_SQL_FEWSHOT: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_LLM_PROVIDER: Type.Optional(
    Type.Union([
      Type.Literal('ollama'),
      Type.Literal('openai_compat'),
      Type.Literal('anthropic'),
      Type.Literal('scripted'),
    ]),
  ),
  WINGMAN_LLM_BASE_URL: Type.Optional(Type.String()),
  WINGMAN_LLM_MODEL: Type.Optional(Type.String()),
  WINGMAN_LLM_API_KEY: Type.Optional(Type.String()),
  WINGMAN_LLM_STRUCTURED: Type.Optional(Type.Union([Type.Literal('json_schema'), Type.Literal('json_object')])),
  WINGMAN_STATEMENT_TIMEOUT_MS: Type.Optional(Int),
  WINGMAN_ROW_CAP: Type.Optional(Int),
  WINGMAN_MAX_EXPLAIN_COST: Type.Optional(Type.String({ pattern: '^([0-9]+(\\.[0-9]+)?)?$' })),
  WINGMAN_FIXED_NOW: Type.Optional(Type.String()),
  WINGMAN_STORE_QUESTION_TEXT: Type.Optional(Bool),
  WINGMAN_LOG_LEVEL: Type.Optional(
    Type.Union(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'].map((l) => Type.Literal(l))),
  ),
  WINGMAN_HOME: Type.Optional(Type.String()),
});
type Env = Static<typeof EnvSchema>;
const checkEnv = createAjv().compile(EnvSchema);

export interface CoreConfig {
  devMode: boolean;
  host: string;
  port: number;
  coreDbUrl: string;
  dataDbUrl: string;
  packs: string[];
  semanticLayerPath: string;
  fewShotPath: string;
  llm: {
    provider: 'ollama' | 'openai_compat' | 'anthropic' | 'scripted';
    baseUrl: string;
    model: string;
    apiKey: string;
    structured: 'json_schema' | 'json_object';
  };
  statementTimeoutMs: number;
  rowCap: number;
  maxExplainCost: number | null;
  clock: Clock;
  storeQuestionText: boolean;
  logLevel: string;
  home: string;
}

/** The repo root (holds pnpm-workspace.yaml), or WINGMAN_HOME. Relative config paths resolve against it. */
export function findHome(start = import.meta.dirname): string {
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, 'pnpm-workspace.yaml'))) return d;
    if (dirname(d) === d) return process.cwd();
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const fail = (detail: string): never => {
  throw new WingmanError('CONFIG_INVALID', detail);
};

/** Validate the environment at boot (01 §21). Any problem is CONFIG_INVALID; the core refuses to start. */
export function loadConfig(env: Record<string, string | undefined>): CoreConfig {
  const clean = Object.fromEntries(
    Object.entries(env).filter(([k, v]) => k in EnvSchema.properties && v !== undefined && v !== ''),
  );
  if (!checkEnv(clean)) fail(`environment is invalid: ${ajvMessages(checkEnv.errors).join('; ')}`);
  const e = clean as Env;
  const devMode = e.WINGMAN_DEV_MODE === 'true';
  const host = e.WINGMAN_HTTP_HOST ?? '127.0.0.1';
  const provider = e.WINGMAN_LLM_PROVIDER ?? 'ollama';
  const home = e.WINGMAN_HOME ?? findHome();
  const path = (p: string) => (isAbsolute(p) ? p : join(home, p));

  // Milestone 1 has only the dev identity resolver, so it must be safe to run.
  if (!devMode || e.NODE_ENV === 'production' || !LOOPBACK.has(host))
    fail('Dev identity requires dev mode on a loopback address');
  if (provider !== 'scripted' && !e.WINGMAN_LLM_MODEL)
    fail('WINGMAN_LLM_MODEL is required unless the provider is scripted');
  if (e.WINGMAN_FIXED_NOW && !devMode) fail('WINGMAN_FIXED_NOW is only allowed in dev mode');
  let clock = systemClock;
  if (e.WINGMAN_FIXED_NOW) {
    try {
      clock = fixedClock(e.WINGMAN_FIXED_NOW);
    } catch {
      fail('WINGMAN_FIXED_NOW must be an ISO instant with an offset');
    }
  }
  const timeout = Number(e.WINGMAN_STATEMENT_TIMEOUT_MS ?? 5000);
  if (timeout < 100 || timeout > 60_000) fail('WINGMAN_STATEMENT_TIMEOUT_MS must be 100..60000');
  const rowCap = Number(e.WINGMAN_ROW_CAP ?? 10_000);
  if (rowCap < 1 || rowCap > 100_000) fail('WINGMAN_ROW_CAP must be 1..100000');

  return {
    devMode,
    host,
    port: Number(e.WINGMAN_HTTP_PORT ?? 8443),
    coreDbUrl: e.WINGMAN_CORE_DB_URL,
    dataDbUrl: e.WINGMAN_DATA_DB_URL,
    packs: (e.WINGMAN_PACKS ?? 'sql,charts')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    semanticLayerPath: path(e.WINGMAN_SQL_SEMANTIC_LAYER ?? 'deploy/dev/semantic/demo-ops.yaml'),
    fewShotPath: path(e.WINGMAN_SQL_FEWSHOT ?? 'evals/fewshot.yaml'),
    llm: {
      provider,
      baseUrl: e.WINGMAN_LLM_BASE_URL ?? 'http://localhost:11434',
      model: e.WINGMAN_LLM_MODEL ?? 'scripted',
      apiKey: e.WINGMAN_LLM_API_KEY ?? '',
      structured: e.WINGMAN_LLM_STRUCTURED ?? 'json_schema',
    },
    statementTimeoutMs: timeout,
    rowCap,
    maxExplainCost: e.WINGMAN_MAX_EXPLAIN_COST ? Number(e.WINGMAN_MAX_EXPLAIN_COST) : null,
    clock,
    storeQuestionText: (e.WINGMAN_STORE_QUESTION_TEXT ?? (devMode ? 'true' : 'false')) === 'true',
    logLevel: e.WINGMAN_LOG_LEVEL ?? 'info',
    home,
  };
}
