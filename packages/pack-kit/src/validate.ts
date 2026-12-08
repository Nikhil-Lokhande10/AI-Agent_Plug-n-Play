import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { ajvMessages, CORE_VERSION, createAjv } from '@wingman/shared';
import { ManifestSchema, type PackManifest } from './manifest.js';
import { isValidRange, isValidVersion, satisfies } from './semver.js';

export const MANIFEST_ERROR_CODES = [
  'MANIFEST_SCHEMA',
  'MANIFEST_ID_INVALID',
  'MANIFEST_VERSION_INVALID',
  'ENGINE_RANGE_INVALID',
  'ENGINE_INCOMPATIBLE',
  'TOOL_NAME_DUPLICATE',
  'TOOL_SCHEMA_INVALID',
  'CACHE_SIDE_EFFECTS_CONFLICT',
  'CACHE_TTL_MISSING',
  'EGRESS_NOT_SUPPORTED',
  'PATH_ESCAPE',
  'SKILL_FILE_MISSING',
  'TOOL_OVERLAP',
] as const;
export type ManifestErrorCode = (typeof MANIFEST_ERROR_CODES)[number];
export interface ManifestError {
  code: ManifestErrorCode;
  path: string;
  message: string;
}
export type ToolSchemas = Record<string, { input: object; output: object }>;
export type ManifestResult =
  | { ok: true; manifest: PackManifest; schemas: ToolSchemas }
  | { ok: false; errors: ManifestError[] };

export const MANIFEST_FILE = join('in.pdrl.agent', 'manifest.json');
const ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

/** Resolve a pack-relative path, or null when it is absolute, uses `..` or leaves the pack. */
function insidePack(dir: string, p: string): string | null {
  if (isAbsolute(p) || /^[/]/.test(p) || /^[A-Za-z]:/.test(p) || p.split(/[/]/).includes('..')) return null;
  const root = resolve(dir);
  const full = resolve(root, p);
  return full.startsWith(root + sep) ? full : null;
}

export function validateManifest(dir: string, opts: { coreVersion?: string } = {}): ManifestResult {
  const file = join(dir, MANIFEST_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return {
      ok: false,
      errors: [
        { code: 'MANIFEST_SCHEMA', path: '/', message: `cannot read ${MANIFEST_FILE}: ${(e as Error).message}` },
      ],
    };
  }
  const ajv = createAjv();
  const check = ajv.compile(ManifestSchema);
  if (!check(raw)) {
    return {
      ok: false,
      errors: ajvMessages(check.errors).map((m) => ({
        code: 'MANIFEST_SCHEMA',
        path: m.split(' ')[0] ?? '/',
        message: m,
      })),
    };
  }
  const m = raw as PackManifest;
  const errors: ManifestError[] = [];
  const err = (code: ManifestErrorCode, path: string, message: string) => errors.push({ code, path, message });

  if (!ID.test(m.id)) err('MANIFEST_ID_INVALID', '/id', `"${m.id}" must look like "publisher.name"`);
  if (!isValidVersion(m.version)) err('MANIFEST_VERSION_INVALID', '/version', `"${m.version}" is not semver`);
  if (!isValidRange(m.engines.core))
    err('ENGINE_RANGE_INVALID', '/engines/core', `"${m.engines.core}" is not a valid range`);
  else if (!satisfies(opts.coreVersion ?? CORE_VERSION, m.engines.core))
    err(
      'ENGINE_INCOMPATIBLE',
      '/engines/core',
      `core ${opts.coreVersion ?? CORE_VERSION} is not in "${m.engines.core}"`,
    );

  if (!ajv.validateSchema(m.configSchema))
    err('MANIFEST_SCHEMA', '/configSchema', 'configSchema is not valid JSON Schema 2020-12');
  if ((m.permissions.oauth?.length ?? 0) > 0 !== m.permissions.egress.length > 0)
    err(
      'EGRESS_NOT_SUPPORTED',
      '/permissions/egress',
      'egress hosts are allowed only with an oauth connector, and an oauth connector needs them',
    );

  const schemas: ToolSchemas = {};
  const seen = new Set<string>();
  m.tools.forEach((t, i) => {
    const at = `/tools/${i}`;
    if (seen.has(t.name)) err('TOOL_NAME_DUPLICATE', `${at}/name`, `tool "${t.name}" is declared twice`);
    seen.add(t.name);
    if ((t.risk !== 'read' || t.cache.sideEffects) && t.cache.mode !== 'none')
      err('CACHE_SIDE_EFFECTS_CONFLICT', `${at}/cache`, 'tools with side effects must use cache mode "none"');
    if (t.cache.mode === 'ttl' && t.cache.ttlSeconds === undefined)
      err('CACHE_TTL_MISSING', `${at}/cache`, 'mode "ttl" needs ttlSeconds');
    const input = resolveSchema(dir, t.inputSchema, `${at}/inputSchema`, err);
    const output = resolveSchema(dir, t.outputSchema, `${at}/outputSchema`, err);
    if (input && input.type !== 'object')
      err('TOOL_SCHEMA_INVALID', `${at}/inputSchema`, 'input schema must be type "object"');
    if (input && output) schemas[t.name] = { input, output };
  });

  m.skills.forEach((s, i) => {
    const full = insidePack(dir, s);
    if (!full) err('PATH_ESCAPE', `/skills/${i}`, `"${s}" leaves the pack`);
    else if (!existsSync(full)) err('SKILL_FILE_MISSING', `/skills/${i}`, `"${s}" does not exist`);
  });

  return errors.length > 0 ? { ok: false, errors } : { ok: true, manifest: m, schemas };
}

function resolveSchema(
  dir: string,
  schema: object,
  at: string,
  err: (code: ManifestErrorCode, path: string, message: string) => void,
): Record<string, unknown> | null {
  let s = schema as Record<string, unknown>;
  const ref = (schema as { $ref?: unknown }).$ref;
  if (typeof ref === 'string') {
    const full = insidePack(dir, ref);
    if (!full) {
      err('PATH_ESCAPE', at, `"${ref}" leaves the pack`);
      return null;
    }
    try {
      s = JSON.parse(readFileSync(full, 'utf8')) as Record<string, unknown>;
    } catch {
      err('TOOL_SCHEMA_INVALID', at, `"${ref}" is missing or not JSON`);
      return null;
    }
  }
  const ajv = createAjv();
  if (!ajv.validateSchema(s)) {
    err('TOOL_SCHEMA_INVALID', at, 'not a valid JSON Schema 2020-12');
    return null;
  }
  try {
    ajv.compile(s);
  } catch (e) {
    err('TOOL_SCHEMA_INVALID', at, (e as Error).message);
    return null;
  }
  return s;
}

const STOP_WORDS = new Set(
  'a an and are as at be by for from given in into is it its of on or the this that to with when you your can do does'.split(
    ' ',
  ),
);
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w && !STOP_WORDS.has(w)),
  );

export function jaccard(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  const inter = [...x].filter((w) => y.has(w)).length;
  const union = new Set([...x, ...y]).size;
  return union === 0 ? 0 : inter / union;
}

export function validatePackSet(manifests: PackManifest[]): ManifestError[] {
  const errors: ManifestError[] = [];
  const tools = manifests.flatMap((m) =>
    m.tools.map((t) => ({ key: `${m.id}.${t.name}`, description: t.description })),
  );
  const seen = new Set<string>();
  for (const t of tools) {
    if (seen.has(t.key))
      errors.push({ code: 'TOOL_NAME_DUPLICATE', path: t.key, message: `"${t.key}" is declared by two packs` });
    seen.add(t.key);
  }
  for (let i = 0; i < tools.length; i++)
    for (let j = i + 1; j < tools.length; j++) {
      const a = tools[i]!;
      const b = tools[j]!;
      if (a.key !== b.key && jaccard(a.description, b.description) > 0.6)
        errors.push({
          code: 'TOOL_OVERLAP',
          path: `${a.key}|${b.key}`,
          message: `"${a.key}" and "${b.key}" have near-identical descriptions`,
        });
    }
  return errors;
}
