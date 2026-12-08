import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as edSign,
  verify as edVerify,
} from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { WingmanError } from '@wingman/shared';
import { parse, stringify } from 'yaml';

export type LicenceTier = 'community' | 'team' | 'enterprise';
export type DeployTarget = 'local' | 'docker' | 'hybrid';
export type ModelProviderKind = 'ollama' | 'vllm' | 'openai-compatible';
export type AgentTarget = 'claude' | 'codex' | 'cursor' | 'antigravity';

export interface SetupConfig {
  version: 1;
  licence: {
    tier: LicenceTier;
    file?: string;
  };
  where: {
    mode: DeployTarget;
    deployDir: string;
  };
  model: {
    provider: ModelProviderKind;
    name: string;
    baseUrl: string;
  };
  data: {
    urlEnv: string;
    tenancy: 'single' | 'shared_rls';
  };
  packs: Array<{
    id: string;
    config?: Record<string, unknown>;
  }>;
}

export interface SetupPromptAdapter {
  ask(question: string, defaultValue?: string): Promise<string>;
  confirm(question: string, defaultValue?: boolean): Promise<boolean>;
}

export interface RunSetupOptions {
  deployDir: string;
  configFile?: string;
  yes?: boolean;
  prompt?: SetupPromptAdapter;
  secrets?: Record<string, string>;
  rawArgv?: string[];
}

export interface RunSetupResult {
  configPath: string;
  secretsPath: string | null;
  changed: boolean;
  config: SetupConfig;
}

const FORBIDDEN_SECRET_FLAGS = [
  '--secret',
  '--api-key',
  '--apikey',
  '--password',
  '--passwd',
  '--token',
  '--licence-key',
  '--license-key',
  '--private-key',
  '--client-secret',
  '--secret-value',
];

/**
 * Refuse secrets passed directly on the command line (FR-INST-02).
 * Accepts env-var references like `--url-env WINGMAN_DB_URL` or `--config file.yaml`.
 */
export function assertNoCliSecrets(argv: string[]): void {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const lower = arg.toLowerCase();
    const eqIdx = lower.indexOf('=');
    const flag = eqIdx >= 0 ? lower.slice(0, eqIdx) : lower;
    if (
      FORBIDDEN_SECRET_FLAGS.includes(flag) ||
      (/^--[a-z0-9-]+-secret$/.test(flag) && flag !== '--secrets-file')
    ) {
      throw new WingmanError(
        'INPUT_INVALID',
        `Secrets must not be passed on the command line (${flag}). Pass an env var name or write to an owner-only file.`,
      );
    }
    const value = eqIdx >= 0 ? arg.slice(eqIdx + 1) : (argv[i + 1] ?? '');
    if (
      flag === '--db-url' ||
      flag === '--database-url' ||
      /^postgres(ql)?:\/\/[^/\s:@]+:[^/\s@]+@/i.test(value) ||
      /^sk-[a-zA-Z0-9]{16,}$/.test(value)
    ) {
      throw new WingmanError(
        'INPUT_INVALID',
        'Inline credentials or secret tokens are forbidden on the command line.',
      );
    }
  }
}

/** Write a file with owner-only permissions (0600) and private parent dir (0700). */
export function writeOwnerOnlyFile(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows ACLs already scope user profile files; ignore POSIX bit errors.
  }
}

export const BUILTIN_PACK_CATALOG: Array<{
  id: string;
  description: string;
  defaultConfig: Record<string, unknown>;
}> = [
  { id: 'in.pdrl.calc', description: 'Sandboxed DuckDB calculation pack', defaultConfig: { enabled: true } },
  { id: 'in.pdrl.charts', description: 'Interactive chart block recommendations', defaultConfig: { enabled: true } },
  { id: 'in.pdrl.sql', description: 'Semantic-layer read-only SQL analytics', defaultConfig: { maxRows: 500 } },
  { id: 'pdrl.google', description: 'Google Workspace connector (Gmail, Calendar, Meet)', defaultConfig: { connector: 'google' } },
  { id: 'in.pdrl.geo', description: 'Geospatial geometry and map coverage pack', defaultConfig: { unit: 'sq_meters' } },
];

function defaultSetupConfig(deployDir: string): SetupConfig {
  return {
    version: 1,
    licence: { tier: 'community' },
    where: { mode: 'local', deployDir: resolve(deployDir) },
    model: { provider: 'ollama', name: 'qwen2.5-coder:7b', baseUrl: 'http://127.0.0.1:11434' },
    data: { urlEnv: 'WINGMAN_SOURCE_URL', tenancy: 'single' },
    packs: [
      { id: 'in.pdrl.calc', config: { enabled: true } },
      { id: 'in.pdrl.charts', config: { enabled: true } },
      { id: 'in.pdrl.sql', config: { maxRows: 500 } },
    ],
  };
}

function readExistingSetup(configPath: string): Partial<SetupConfig> | null {
  if (!existsSync(configPath)) return null;
  const raw = readFileSync(configPath, 'utf8');
  const parsed = parse(raw);
  return parsed && typeof parsed === 'object' ? (parsed as Partial<SetupConfig>) : null;
}

function mergeSetupConfig(base: SetupConfig, override: Partial<SetupConfig>): SetupConfig {
  return {
    version: 1,
    licence: { ...base.licence, ...(override.licence ?? {}) },
    where: { ...base.where, ...(override.where ?? {}) },
    model: { ...base.model, ...(override.model ?? {}) },
    data: { ...base.data, ...(override.data ?? {}) },
    packs: Array.isArray(override.packs) ? override.packs : base.packs,
  };
}

function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1);
  }
  return out;
}

function formatEnvFile(vars: Record<string, string>): string {
  const keys = Object.keys(vars).sort();
  return `${keys.map((k) => `${k}=${vars[k]}`).join('\n')}\n`;
}

/**
 * Idempotent setup wizard & scripted setup runner (`wingman setup`).
 * Covers licence, deployment location, model, data connection env, and packs.
 */
export async function runSetup(opts: RunSetupOptions): Promise<RunSetupResult> {
  if (opts.rawArgv) assertNoCliSecrets(opts.rawArgv);

  const deployDir = resolve(opts.deployDir);
  const configPath = join(deployDir, 'setup.yaml');
  const secretsPath = join(deployDir, 'local', 'secrets.env');

  let base = defaultSetupConfig(deployDir);
  const existing = readExistingSetup(configPath);
  if (existing) base = mergeSetupConfig(base, existing);

  let next = base;
  const fileSecrets: Record<string, string> = {};

  if (opts.configFile) {
    const raw = readFileSync(resolve(opts.configFile), 'utf8');
    const parsed = (opts.configFile.endsWith('.json') ? JSON.parse(raw) : parse(raw)) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      const cfgOverride = parsed as Partial<SetupConfig> & { secrets?: Record<string, string> };
      if (cfgOverride.secrets && typeof cfgOverride.secrets === 'object') {
        for (const [k, v] of Object.entries(cfgOverride.secrets)) {
          if (typeof v === 'string' && v.length > 0) fileSecrets[k] = v;
        }
      }
      next = mergeSetupConfig(next, cfgOverride);
    }
  } else if (opts.prompt && !opts.yes) {
    const tierRaw = await opts.prompt.ask(
      'Licence tier (community|team|enterprise)',
      next.licence.tier,
    );
    const tier: LicenceTier =
      tierRaw === 'team' || tierRaw === 'enterprise' ? tierRaw : 'community';
    const licenceFile =
      tier === 'community'
        ? next.licence.file
        : await opts.prompt.ask('Licence file path', next.licence.file ?? '');

    const whereRaw = await opts.prompt.ask(
      'Deploy target (local|docker|hybrid)',
      next.where.mode,
    );
    const whereMode: DeployTarget =
      whereRaw === 'docker' || whereRaw === 'hybrid' ? whereRaw : 'local';

    const providerRaw = await opts.prompt.ask(
      'Model provider (ollama|vllm|openai-compatible)',
      next.model.provider,
    );
    const provider: ModelProviderKind =
      providerRaw === 'vllm' || providerRaw === 'openai-compatible' ? providerRaw : 'ollama';
    const modelName = await opts.prompt.ask('Default model name', next.model.name);
    const baseUrl = await opts.prompt.ask('Model base URL', next.model.baseUrl);

    const urlEnv = await opts.prompt.ask('Data source URL env var', next.data.urlEnv);
    const tenancyRaw = await opts.prompt.ask('Tenancy mode (single|shared_rls)', next.data.tenancy);
    const tenancy: 'single' | 'shared_rls' = tenancyRaw === 'shared_rls' ? 'shared_rls' : 'single';

    const packsRaw = await opts.prompt.ask(
      'Enabled packs (comma-separated)',
      next.packs.map((p) => p.id).join(','),
    );
    const packIds = packsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    next = {
      version: 1,
      licence: licenceFile ? { tier, file: licenceFile } : { tier },
      where: { mode: whereMode, deployDir },
      model: { provider, name: modelName, baseUrl },
      data: { urlEnv, tenancy },
      packs: packIds.map((id) => {
        const prev = next.packs.find((p) => p.id === id);
        return prev ?? { id, config: {} };
      }),
    };
  }

  if (opts.secrets) {
    for (const [k, v] of Object.entries(opts.secrets)) {
      if (v.length > 0) fileSecrets[k] = v;
    }
  }

  mkdirSync(deployDir, { recursive: true });
  const serialized = stringify(next);
  const prevRaw = existsSync(configPath) ? readFileSync(configPath, 'utf8') : null;
  const changed = prevRaw !== serialized;
  if (changed) writeFileSync(configPath, serialized, 'utf8');

  let writtenSecretsPath: string | null = null;
  if (Object.keys(fileSecrets).length > 0 || existsSync(secretsPath)) {
    const existingSecrets = existsSync(secretsPath) ? parseEnvFile(readFileSync(secretsPath, 'utf8')) : {};
    const mergedSecrets = { ...existingSecrets, ...fileSecrets };
    if (Object.keys(mergedSecrets).length > 0) {
      writeOwnerOnlyFile(secretsPath, formatEnvFile(mergedSecrets));
      writtenSecretsPath = secretsPath;
    }
  }

  return {
    configPath,
    secretsPath: writtenSecretsPath,
    changed,
    config: next,
  };
}

export interface ManagePacksOptions {
  deployDir: string;
  action: 'list' | 'add' | 'remove';
  packId?: string;
  config?: Record<string, unknown>;
}

export interface ManagePacksResult {
  action: 'list' | 'add' | 'remove';
  enabled: SetupConfig['packs'];
  available: typeof BUILTIN_PACK_CATALOG;
  changed: boolean;
}

/** Add, remove, or list configured packs in `setup.yaml` (asking only config questions). */
export function managePacks(opts: ManagePacksOptions): ManagePacksResult {
  const deployDir = resolve(opts.deployDir);
  const configPath = join(deployDir, 'setup.yaml');
  let cfg = defaultSetupConfig(deployDir);
  const existing = readExistingSetup(configPath);
  if (existing) cfg = mergeSetupConfig(cfg, existing);

  if (opts.action === 'list') {
    return {
      action: 'list',
      enabled: cfg.packs,
      available: BUILTIN_PACK_CATALOG,
      changed: false,
    };
  }

  if (!opts.packId) {
    throw new WingmanError('INPUT_INVALID', `pack id is required for packs ${opts.action}`);
  }

  const before = stringify(cfg);
  if (opts.action === 'add') {
    const catalog = BUILTIN_PACK_CATALOG.find((p) => p.id === opts.packId);
    const mergedCfg = { ...(catalog?.defaultConfig ?? {}), ...(opts.config ?? {}) };
    const idx = cfg.packs.findIndex((p) => p.id === opts.packId);
    const entry = { id: opts.packId, config: mergedCfg };
    if (idx >= 0) cfg.packs[idx] = entry;
    else cfg.packs.push(entry);
  } else {
    cfg.packs = cfg.packs.filter((p) => p.id !== opts.packId);
  }

  const after = stringify(cfg);
  const changed = before !== after || !existsSync(configPath);
  if (changed) {
    mkdirSync(deployDir, { recursive: true });
    writeFileSync(configPath, after, 'utf8');
  }

  return {
    action: opts.action,
    enabled: cfg.packs,
    available: BUILTIN_PACK_CATALOG,
    changed,
  };
}

export type AgentDriftStatus = 'up-to-date' | 'missing' | 'drifted' | 'signature-invalid';

export interface AgentSkillReport {
  agent: AgentTarget;
  filePath: string;
  signaturePath: string;
  status: AgentDriftStatus;
  diff: string;
  applied: boolean;
}

export interface AgentInstallOptions {
  targetDir: string;
  agents?: AgentTarget[];
  checkOnly?: boolean;
  yes?: boolean;
  privateKeyPem?: string;
}

export interface AgentInstallResult {
  publicKeyPath: string;
  reports: AgentSkillReport[];
  hasDrift: boolean;
}

const AGENT_SKILL_PATHS: Record<AgentTarget, string> = {
  claude: '.claude/skills/wingman/SKILL.md',
  codex: '.codex/skills/wingman/SKILL.md',
  cursor: '.cursor/rules/wingman.mdc',
  antigravity: '.gemini/skills/wingman/SKILL.md',
};

function renderAgentSkillFile(agent: AgentTarget): string {
  return `---
name: wingman
agent: ${agent}
version: 1
---

# Wingman CLI & Runtime Skill

Use the local Wingman CLI to inspect sources, validate semantic layers, and run evaluations:

- \`wingman doctor --json\` — verify environment, DB, model host, and pack health.
- \`wingman source check <id>\` — validate connection env and reader-role safety.
- \`wingman layer lint <source>\` — validate semantic layer rules before approval.
- \`wingman eval run <source>\` — verify golden answers before merging changes.
- Never pass raw secrets, passwords, or tokens on CLI flags; reference env vars or owner-only secret files.
`;
}

/** Simple line-based unified-style diff showing added/removed lines before overwriting. */
export function computeLineDiff(before: string | null, after: string): string {
  if (before === null) {
    return after
      .split('\n')
      .map((l) => `+ ${l}`)
      .join('\n');
  }
  if (before === after) return '';
  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  const max = Math.max(oldLines.length, newLines.length);
  const out: string[] = [];
  for (let i = 0; i < max; i++) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b) continue;
    if (a !== undefined) out.push(`- ${a}`);
    if (b !== undefined) out.push(`+ ${b}`);
  }
  return out.join('\n');
}

function ensureSigningKeys(targetDir: string, overridePrivatePem?: string): {
  privateKeyPem: string;
  publicKeyPem: string;
  publicKeyPath: string;
} {
  const keyDir = join(targetDir, '.wingman');
  const privPath = join(keyDir, 'skill-signing.key');
  const pubPath = join(keyDir, 'skill-signing.pub');

  if (overridePrivatePem) {
    const privObj = createPrivateKey(overridePrivatePem);
    const pubPem = createPublicKey(privObj).export({ type: 'spki', format: 'pem' }).toString();
    mkdirSync(keyDir, { recursive: true, mode: 0o700 });
    writeFileSync(pubPath, pubPem, 'utf8');
    return { privateKeyPem: overridePrivatePem, publicKeyPem: pubPem, publicKeyPath: pubPath };
  }

  if (existsSync(privPath) && existsSync(pubPath)) {
    return {
      privateKeyPem: readFileSync(privPath, 'utf8'),
      publicKeyPem: readFileSync(pubPath, 'utf8'),
      publicKeyPath: pubPath,
    };
  }

  const pair = generateKeyPairSync('ed25519');
  const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  writeOwnerOnlyFile(privPath, privateKeyPem);
  writeFileSync(pubPath, publicKeyPem, 'utf8');
  return { privateKeyPem, publicKeyPem, publicKeyPath: pubPath };
}

/**
 * Install or check Ed25519-signed Wingman skill files for coding agents (`wingman agent install`).
 * Computes diff first and reports drift status (`up-to-date | missing | drifted | signature-invalid`).
 */
export function installAgentSkills(opts: AgentInstallOptions): AgentInstallResult {
  const targetDir = resolve(opts.targetDir);
  const agents = opts.agents?.length
    ? opts.agents
    : (['claude', 'codex', 'cursor', 'antigravity'] as AgentTarget[]);
  const { privateKeyPem, publicKeyPem, publicKeyPath } = ensureSigningKeys(targetDir, opts.privateKeyPem);
  const privKey = createPrivateKey(privateKeyPem);
  const pubKey = createPublicKey(publicKeyPem);

  const reports: AgentSkillReport[] = [];
  for (const agent of agents) {
    const relPath = AGENT_SKILL_PATHS[agent];
    const filePath = join(targetDir, relPath);
    const signaturePath = `${filePath}.sig`;
    const desired = renderAgentSkillFile(agent);

    const existing = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
    const existingSig = existsSync(signaturePath) ? readFileSync(signaturePath, 'utf8').trim() : null;
    const diff = computeLineDiff(existing, desired);

    let status: AgentDriftStatus;
    if (existing === null) {
      status = 'missing';
    } else if (existing !== desired) {
      status = 'drifted';
    } else if (!existingSig) {
      status = 'signature-invalid';
    } else {
      const ok = edVerify(null, Buffer.from(existing, 'utf8'), pubKey, Buffer.from(existingSig, 'base64'));
      status = ok ? 'up-to-date' : 'signature-invalid';
    }

    let applied = false;
    const shouldWrite = !opts.checkOnly && status !== 'up-to-date' && (existing === null || Boolean(opts.yes));
    if (shouldWrite) {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, desired, 'utf8');
      const sigB64 = edSign(null, Buffer.from(desired, 'utf8'), privKey).toString('base64');
      writeFileSync(signaturePath, `${sigB64}\n`, 'utf8');
      applied = true;
    }

    reports.push({ agent, filePath, signaturePath, status, diff, applied });
  }

  return {
    publicKeyPath,
    reports,
    hasDrift: reports.some((r) => r.status !== 'up-to-date'),
  };
}
