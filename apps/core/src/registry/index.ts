import { join } from 'node:path';
import { type LoadedPack, type PackModule, validateManifest, validatePackSet } from '@wingman/pack-kit';
import { ajvMessages, createAjv, WingmanError } from '@wingman/shared';

// The packs this core knows how to load (01 §13 step 4). Third-party packs arrive in v2.
const KNOWN: Record<string, { dir: string; load: () => Promise<PackModule> }> = {
  sql: { dir: 'packs/sql', load: async () => (await import('@wingman/pack-sql')).sqlPack },
  charts: { dir: 'packs/charts', load: async () => (await import('@wingman/pack-charts')).chartsPack },
  calc: { dir: 'packs/calc', load: async () => (await import('@wingman/pack-calc')).calcPack },
  google: { dir: 'packs/google', load: async () => (await import('@wingman/pack-google')).googlePack },
};

export interface RegisteredPack extends LoadedPack {
  name: string;
  config: unknown;
}
export interface Registry {
  packs: RegisteredPack[];
  dataSource: RegisteredPack;
  visualizer: RegisteredPack | null;
}

/**
 * Load the enabled packs at boot: validate each manifest (including the core version), the set as a
 * whole, the module's tool keys and the pack config. Any problem refuses to start.
 */
export async function loadRegistry(names: string[], home: string, configs: Record<string, unknown>): Promise<Registry> {
  const packs: RegisteredPack[] = [];
  for (const name of names) {
    const known = KNOWN[name];
    if (!known) throw new WingmanError('PACK_LOAD_FAILED', `unknown pack "${name}"`);
    const v = validateManifest(join(home, known.dir));
    if (!v.ok)
      throw new WingmanError('PACK_INVALID', `${name}: ${v.errors.map((e) => `${e.code} ${e.path}`).join('; ')}`);
    let module: PackModule;
    try {
      module = await known.load();
    } catch (e) {
      throw new WingmanError('PACK_LOAD_FAILED', `${name} could not be imported`, { cause: e });
    }
    const keys = Object.keys(module.tools).sort().join(',');
    if (
      keys !==
      v.manifest.tools
        .map((t) => t.name)
        .sort()
        .join(',')
    )
      throw new WingmanError('PACK_INVALID', `${name}: module tools do not match the manifest`);
    const pack: RegisteredPack = { name, manifest: v.manifest, schemas: v.schemas, module, config: null };
    // Data-source packs are configured per source (11 §4.2): see validatePackConfig.
    if (!v.manifest.roles.includes('data-source')) pack.config = validatePackConfig(pack, configs[name] ?? {});
    packs.push(pack);
  }
  const overlap = validatePackSet(packs.map((p) => p.manifest));
  if (overlap.length > 0) throw new WingmanError('PACK_INVALID', overlap.map((e) => `${e.code} ${e.path}`).join('; '));
  const dataSources = packs.filter((p) => p.manifest.roles.includes('data-source'));
  if (dataSources.length !== 1) throw new WingmanError('PACK_INVALID', 'exactly one data-source pack must be enabled');
  return {
    packs,
    dataSource: dataSources[0]!,
    visualizer: packs.find((p) => p.manifest.roles.includes('visualizer')) ?? null,
  };
}

/** Validate one pack config against the manifest's configSchema, with top-level defaults applied. */
export function validatePackConfig(
  pack: Pick<RegisteredPack, 'name' | 'manifest'>,
  config: unknown,
): Record<string, unknown> {
  const check = createAjv().compile(pack.manifest.configSchema);
  const withDefaults = applyDefaults(pack.manifest.configSchema, (config ?? {}) as Record<string, unknown>);
  if (!check(withDefaults))
    throw new WingmanError('PACK_INVALID', `${pack.name} config: ${ajvMessages(check.errors).join('; ')}`);
  return withDefaults;
}

/** Top-level `default`s from the config schema (the only defaults pack configs use). */
function applyDefaults(schema: object, config: Record<string, unknown>): Record<string, unknown> {
  const props = (schema as { properties?: Record<string, { default?: unknown }> }).properties ?? {};
  const out = { ...config };
  for (const [k, p] of Object.entries(props)) if (out[k] === undefined && p.default !== undefined) out[k] = p.default;
  return out;
}

/** 01 §13 step 4: the enabled tools (≤ 20). Search-based selection comes in Milestone 2. */
const STOP = new Set([
  'a',
  'an',
  'the',
  'of',
  'in',
  'on',
  'for',
  'to',
  'and',
  'or',
  'by',
  'is',
  'what',
  'how',
  'me',
  'my',
  'our',
  'we',
  'with',
  'from',
  'it',
  'this',
  'that',
  'show',
  'give',
  'please',
]);
/** Lower-case words without stop words, with a light suffix strip so "totals" meets "total". */
const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => w.replace(/(ies|es|s|ing|ed)$/, '').padEnd(3, '_'));

/**
 * T3.10: at most `max` tools offered to one model call, chosen from the enabled packs. Each pack's
 * own tools for its role (the data source's planner tool, the visualizer) always come first; the rest are
 * ranked by how many question words their name and description share, ties in registry order.
 */
export function selectTools(question: string, registry: Registry, max = 20): { pack: string; tool: string }[] {
  const q = new Set(words(question));
  const always = new Set(
    [registry.dataSource, registry.visualizer].flatMap((p) =>
      p ? p.manifest.tools.map((t) => `${p.name}/${t.name}`) : [],
    ),
  );
  const scored = registry.packs.flatMap((p, pi) =>
    p.manifest.tools.map((t, ti) => {
      const doc = new Set(words(`${t.name.replace(/_/g, ' ')} ${t.description}`));
      const score = always.has(`${p.name}/${t.name}`)
        ? Number.POSITIVE_INFINITY
        : [...q].filter((w) => doc.has(w)).length;
      return { pack: p.name, tool: t.name, score, order: pi * 100 + ti };
    }),
  );
  return scored
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, max)
    .map(({ pack, tool }) => ({ pack, tool }));
}
