import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { type VerifierConfig, verifierConfig } from '@wingman/identity';
import {
  ajvMessages,
  type Clock,
  createAjv,
  fixedClock,
  parseLocalModelHosts,
  systemClock,
  WingmanError,
} from '@wingman/shared';
import Type, { type Static } from 'typebox';

const Bool = Type.Union([Type.Literal('true'), Type.Literal('false')]);
const Int = Type.String({ pattern: '^[0-9]+$' });

const EnvSchema = Type.Object({
  NODE_ENV: Type.Optional(Type.String()),
  WINGMAN_DEV_MODE: Type.Optional(Bool),
  WINGMAN_HTTP_HOST: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_HTTP_PORT: Type.Optional(Int),
  WINGMAN_CORE_DB_URL: Type.String({ pattern: '^postgres(ql)?://' }),
  WINGMAN_PACKS: Type.Optional(Type.String()),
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
  WINGMAN_LOCAL_MODEL_HOSTS: Type.Optional(Type.String()),
  WINGMAN_ROW_CAP: Type.Optional(Int),
  WINGMAN_SOURCE_POOL_MAX: Type.Optional(Int),
  WINGMAN_DEPLOY_DIR: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_FIXED_NOW: Type.Optional(Type.String()),
  WINGMAN_STORE_QUESTION_TEXT: Type.Optional(Bool),
  WINGMAN_LOG_LEVEL: Type.Optional(
    Type.Union(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'].map((l) => Type.Literal(l))),
  ),
  WINGMAN_HOME: Type.Optional(Type.String()),
  WINGMAN_EXECUTOR_SOCKET: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_TURN_TOKEN_BUDGET: Type.Optional(Int),
  WINGMAN_LICENCE_FILE: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_LICENCE_PUBLIC_KEY_FILE: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_INSTALL_ID: Type.Optional(Type.String({ pattern: '^[A-Za-z0-9-]{8,64}$' })),
  WINGMAN_VISION_MODEL: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_LLM_MODELS: Type.Optional(Type.String()),
  WINGMAN_KEYRING_FILE: Type.Optional(Type.String({ minLength: 1 })),
  WINGMAN_PUBLIC_URL: Type.Optional(Type.String({ pattern: '^https?://' })),
  WINGMAN_EMBED_ORIGINS: Type.Optional(Type.String()),
  WINGMAN_MAP_ORIGIN: Type.Optional(Type.String()),
  WINGMAN_SOVEREIGN: Type.Optional(Bool),
  WINGMAN_ID_ISSUER: Type.Optional(Type.String()),
  WINGMAN_ID_AUDIENCE: Type.Optional(Type.String()),
  WINGMAN_ID_KEYS: Type.Optional(Type.String()),
});
type Env = Static<typeof EnvSchema>;
const checkEnv = createAjv().compile(EnvSchema);

export interface CoreConfig {
  devMode: boolean;
  host: string;
  port: number;
  coreDbUrl: string;
  packs: string[];
  /** deploy/<env>: sources/, tenants.yaml, local/ (11 §4.2–4.3). */
  deployDir: string;
  llm: {
    provider: 'ollama' | 'openai_compat' | 'anthropic' | 'scripted';
    baseUrl: string;
    model: string;
    apiKey: string;
    structured: 'json_schema' | 'json_object';
    localHosts: string[];
  };
  /** Hard ceiling over every source's row cap. */
  rowCap: number;
  sourcePoolMax: number;
  /** The environment, for each source's connection.urlEnv. */
  env: Record<string, string | undefined>;
  clock: Clock;
  storeQuestionText: boolean;
  logLevel: string;
  home: string;
  /** Host assertions and runtime sessions (T3.04); null means the dev identity resolver. */
  identity: VerifierConfig | null;
  /** T6.05: licence file, PDRL's public key and this install's id; required outside dev mode. */
  licence: { file: string; publicKeyFile: string; installId: string } | null;
  /** T3.01: the executor's socket; null = no executor (calculation packs refuse to load). */
  executorSocket: string | null;
  /** T4.01: tokens per turn before tool steps stop. */
  turnTokenBudget: number;
  /** T5.04: the local vision model name (same provider and base URL as the LLM); null = no computer use. */
  visionModel: string | null;
  /** Models users may pick besides the default; empty = every chat model the local Ollama has. */
  selectableModels: string[];
  /** T4.03: keyring file for the token vault (outside the database). */
  keyringFile: string | null;
  /** T4.04: the core's public base URL, for OAuth redirect URIs. */
  publicUrl: string | null;
  /** Sovereign build: no connectors, no outbound calls. */
  sovereign: boolean;
  /** Origins allowed to embed the chat app (`<wingman-widget>`), and the map tile server origin. */
  ui: { embedOrigins: string[]; mapOrigin: string | null };
}

/** The repo root (holds pnpm-workspace.yaml), or WINGMAN_HOME. Relative config paths resolve against it. */
export function findHome(start = import.meta.dirname): string {
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, 'pnpm-workspace.yaml'))) return d;
    if (dirname(d) === d) return process.cwd();
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1']);
const fail = (detail: string): never => {
  throw new WingmanError('CONFIG_INVALID', detail);
};

/** An exact http(s) origin, so it can go into a CSP header as is. */
const origin = (name: string, v: string): string => {
  let u: URL | null = null;
  try {
    u = new URL(v);
  } catch {}
  return u && (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === v
    ? v
    : fail(`${name}: "${v}" must be an origin like https://host[:port], without a path`);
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

  // Production identity (T3.04) needs all three settings; without them only the dev resolver is left,
  // which must be safe to run.
  const idVars = [e.WINGMAN_ID_ISSUER, e.WINGMAN_ID_AUDIENCE, e.WINGMAN_ID_KEYS];
  if (idVars.some(Boolean) && !idVars.every(Boolean))
    fail('WINGMAN_ID_ISSUER, WINGMAN_ID_AUDIENCE and WINGMAN_ID_KEYS must be set together');
  let identity: VerifierConfig | null = null;
  if (e.WINGMAN_ID_ISSUER && e.WINGMAN_ID_AUDIENCE && e.WINGMAN_ID_KEYS) {
    let keys: unknown;
    try {
      keys = JSON.parse(readFileSync(path(e.WINGMAN_ID_KEYS), 'utf8'));
    } catch {
      fail('WINGMAN_ID_KEYS must name a readable JSON Web Key Set file');
    }
    try {
      identity = verifierConfig(e.WINGMAN_ID_ISSUER, e.WINGMAN_ID_AUDIENCE, keys);
    } catch (err) {
      fail((err as Error).message);
    }
  } else if (!devMode || e.NODE_ENV === 'production' || !LOOPBACK.has(host))
    fail('Dev identity requires dev mode on a loopback address');
  if (provider !== 'scripted' && !e.WINGMAN_LLM_MODEL)
    fail('WINGMAN_LLM_MODEL is required unless the provider is scripted');
  if (e.WINGMAN_FIXED_NOW && !devMode) fail('WINGMAN_FIXED_NOW is only allowed in dev mode');
  const licVars = [e.WINGMAN_LICENCE_FILE, e.WINGMAN_LICENCE_PUBLIC_KEY_FILE, e.WINGMAN_INSTALL_ID];
  if (licVars.some(Boolean) && !licVars.every(Boolean))
    fail('WINGMAN_LICENCE_FILE, WINGMAN_LICENCE_PUBLIC_KEY_FILE and WINGMAN_INSTALL_ID must be set together');
  if (!devMode && !licVars.every(Boolean)) fail('a licence is required outside dev mode (WINGMAN_LICENCE_FILE …)');
  let clock = systemClock;
  if (e.WINGMAN_FIXED_NOW) {
    try {
      clock = fixedClock(e.WINGMAN_FIXED_NOW);
    } catch {
      fail('WINGMAN_FIXED_NOW must be an ISO instant with an offset');
    }
  }
  const rowCap = Number(e.WINGMAN_ROW_CAP ?? 10_000);
  if (rowCap < 1 || rowCap > 100_000) fail('WINGMAN_ROW_CAP must be 1..100000');
  const sourcePoolMax = Number(e.WINGMAN_SOURCE_POOL_MAX ?? 5);
  if (sourcePoolMax < 1 || sourcePoolMax > 100) fail('WINGMAN_SOURCE_POOL_MAX must be 1..100');

  return {
    devMode,
    host,
    port: Number(e.WINGMAN_HTTP_PORT ?? 8443),
    coreDbUrl: e.WINGMAN_CORE_DB_URL,
    packs: (e.WINGMAN_PACKS ?? 'sql,charts')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    deployDir: path(e.WINGMAN_DEPLOY_DIR ?? 'deploy/dev'),
    llm: {
      provider,
      baseUrl: e.WINGMAN_LLM_BASE_URL ?? 'http://localhost:11434',
      model: e.WINGMAN_LLM_MODEL ?? 'scripted',
      apiKey: e.WINGMAN_LLM_API_KEY ?? '',
      structured: e.WINGMAN_LLM_STRUCTURED ?? 'json_schema',
      localHosts: parseLocalModelHosts(e.WINGMAN_LOCAL_MODEL_HOSTS),
    },
    rowCap,
    sourcePoolMax,
    env: { ...env },
    clock,
    storeQuestionText: (e.WINGMAN_STORE_QUESTION_TEXT ?? (devMode ? 'true' : 'false')) === 'true',
    logLevel: e.WINGMAN_LOG_LEVEL ?? 'info',
    home,
    identity,
    licence:
      e.WINGMAN_LICENCE_FILE && e.WINGMAN_LICENCE_PUBLIC_KEY_FILE && e.WINGMAN_INSTALL_ID
        ? {
            file: path(e.WINGMAN_LICENCE_FILE),
            publicKeyFile: path(e.WINGMAN_LICENCE_PUBLIC_KEY_FILE),
            installId: e.WINGMAN_INSTALL_ID,
          }
        : null,
    executorSocket: e.WINGMAN_EXECUTOR_SOCKET ?? null,
    turnTokenBudget: Number(e.WINGMAN_TURN_TOKEN_BUDGET ?? 24_000),
    visionModel: e.WINGMAN_VISION_MODEL ?? null,
    selectableModels: (e.WINGMAN_LLM_MODELS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    keyringFile: e.WINGMAN_KEYRING_FILE ? path(e.WINGMAN_KEYRING_FILE) : null,
    publicUrl: e.WINGMAN_PUBLIC_URL ?? null,
    sovereign: e.WINGMAN_SOVEREIGN === 'true',
    ui: {
      embedOrigins: (e.WINGMAN_EMBED_ORIGINS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => origin('WINGMAN_EMBED_ORIGINS', s)),
      mapOrigin: e.WINGMAN_MAP_ORIGIN ? origin('WINGMAN_MAP_ORIGIN', e.WINGMAN_MAP_ORIGIN) : null,
    },
  };
}
