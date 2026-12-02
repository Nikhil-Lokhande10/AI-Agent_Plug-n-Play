import { readFileSync } from 'node:fs';
import { ajvMessages, type Catalog, createAjv } from '@wingman/shared';
import { parse } from 'yaml';
import { joinPaths, reachableDimensions } from './graph.js';
import { checkCatalog } from './rules.js';
import { LayerSchemaV2 } from './schema-v2.js';
import type { LoadedLayer, Metric, SemanticLayer, TimeColumnType } from './types.js';

export interface LayerIssue {
  code: string;
  path: string;
  message: string;
}
export class SemanticLoadError extends Error {
  constructor(readonly issues: LayerIssue[]) {
    super(`semantic layer is invalid:\n${issues.map((i) => `- [${i.code}] ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'SemanticLoadError';
  }
}
export interface LoadOptions {
  /** Dev mode skips draft items (with a warning) instead of refusing the layer (11 §2.2 LAYER_NOT_APPROVED). */
  devMode?: boolean;
}

const checkShape = createAjv().compile(LayerSchemaV2);

/** Parse and validate the YAML structure only (no catalog): used by migrate, lint and approve. */
export function parseLayerShape(text: string): SemanticLayer {
  const raw = parse(text) as { schemaVersion?: unknown } | null;
  if (raw?.schemaVersion !== 2)
    throw new SemanticLoadError([
      {
        code: 'SCHEMA_VERSION',
        path: '/schemaVersion',
        message: 'this is not a schema v2 layer; run `wingman layer migrate <in.yaml> <out.yaml>`',
      },
    ]);
  if (!checkShape(raw))
    throw new SemanticLoadError(ajvMessages(checkShape.errors).map((m) => ({ code: 'SCHEMA', path: '/', message: m })));
  const layer = raw as unknown as SemanticLayer;
  layer.calendar.fiscalYearLabel ??= 'start_end';
  return layer;
}

/** Every item still marked draft, as "kind/name". */
export function draftItems(layer: SemanticLayer): string[] {
  const kinds = { entities: layer.entities, metrics: layer.metrics, dimensions: layer.dimensions } as const;
  const out = Object.entries(kinds).flatMap(([k, items]) =>
    Object.entries(items as Record<string, { status: string }>)
      .filter(([, v]) => v.status === 'draft')
      .map(([n]) => `${k}/${n}`),
  );
  return [...out, ...layer.joins.filter((j) => j.status === 'draft').map((j) => `joins/${j.name}`)];
}

export function parseSemanticLayer(text: string, catalog: Catalog, opts: LoadOptions = {}): LoadedLayer {
  let layer = parseLayerShape(text);
  const issues: LayerIssue[] = [];
  const issue = (code: string, path: string, message: string) => issues.push({ code, path, message });

  // Approval: approved items may not refer to drafts; outside dev mode nothing may be a draft.
  const draft = (kind: 'entities' | 'metrics' | 'dimensions', n: string) =>
    (layer[kind] as Record<string, { status: string }>)[n]?.status === 'draft';
  for (const [n, m] of Object.entries(layer.metrics)) {
    if (m.status !== 'approved') continue;
    const refs =
      m.type === 'ratio'
        ? [draft('metrics', m.numerator), draft('metrics', m.denominator)]
        : [draft('entities', m.entity)];
    if (refs.some(Boolean)) issue('DRAFT_REFERENCE', `/metrics/${n}`, 'an approved metric refers to a draft item');
  }
  for (const [n, d] of Object.entries(layer.dimensions))
    if (d.status === 'approved' && draft('entities', d.entity))
      issue('DRAFT_REFERENCE', `/dimensions/${n}`, 'an approved dimension refers to a draft entity');
  for (const j of layer.joins)
    if (j.status === 'approved' && (draft('entities', j.from) || draft('entities', j.to)))
      issue('DRAFT_REFERENCE', `/joins/${j.name}`, 'an approved join refers to a draft entity');
  const drafts = draftItems(layer);
  if (!opts.devMode && (drafts.length > 0 || !layer.approvedAt))
    issue(
      'LAYER_NOT_APPROVED',
      '/status',
      drafts.length ? `draft items: ${drafts.join(', ')}` : 'the layer has not been approved (`wingman layer approve`)',
    );
  if (opts.devMode && drafts.length > 0) layer = withoutDrafts(layer);
  if (layer.status === 'approved' && layer.examples.length < 3)
    issue('EXAMPLES', '/examples', 'approval needs at least 3 examples');
  for (const [i, ex] of layer.examples.entries())
    if (ex.length > 200) issue('EXAMPLES', `/examples/${i}`, 'examples are at most 200 characters');

  checkCatalog(layer, catalog, issue);

  // Join graph: one path from any entity to any other (role entities resolve ambiguity).
  const names = Object.keys(layer.entities);
  const { paths, issues: graphIssues } = joinPaths(
    names,
    layer.joins.filter((j) => layer.entities[j.from] && layer.entities[j.to]),
  );
  for (const g of graphIssues) {
    const target = g.path.split('->')[1] ?? '';
    const table = layer.entities[target]?.table.name ?? target;
    issues.push(
      g.code === 'AMBIGUOUS_JOIN_PATH'
        ? { ...g, message: `${g.message}; create a role entity over ${table} for each path` }
        : g,
    );
  }

  // Time: via targets need their own time column; timeBased follows the entity.
  const columnTypes = new Map<string, string>();
  for (const [name, e] of Object.entries(layer.entities))
    for (const c of catalog.columns)
      if (c.schema === e.table.schema && c.table === e.table.name) columnTypes.set(`${name}.${c.column}`, c.dataType);
  const loaded: LoadedLayer = { layer, paths, reachable: new Map(), skipped: opts.devMode ? drafts : [], columnTypes };
  for (const [name, e] of Object.entries(layer.entities))
    if (e.time && 'via' in e.time && timeColumn(loaded, name) === null)
      issue(
        'TIME_INVALID',
        `/entities/${name}/time`,
        `"via: ${e.time.via}" must name a joined entity with its own time column`,
      );
  for (const [name, m] of Object.entries(layer.metrics)) {
    const entity = metricEntity(layer, m);
    if (!entity || !layer.entities[entity]) continue;
    const t = timeColumn(loaded, entity);
    if (m.timeBased && !t)
      issue('TIME_INVALID', `/metrics/${name}`, `time-based metric needs a time column on "${entity}"`);
    if (!m.timeBased && layer.entities[entity]?.time !== null)
      issue('TIME_INVALID', `/metrics/${name}`, `"${name}" is not time-based but "${entity}" has a time column`);
  }

  if (issues.length > 0) throw new SemanticLoadError(issues);
  loaded.reachable = reachableDimensions(names, paths, layer.dimensions);
  return loaded;
}

function withoutDrafts(layer: SemanticLayer): SemanticLayer {
  const keep = <T extends { status: string }>(r: Record<string, T>) =>
    Object.fromEntries(Object.entries(r).filter(([, v]) => v.status === 'approved'));
  return {
    ...layer,
    entities: keep(layer.entities),
    metrics: keep(layer.metrics),
    dimensions: keep(layer.dimensions),
    joins: layer.joins.filter((j) => j.status === 'approved'),
  };
}

export const loadSemanticLayer = (path: string, catalog: Catalog, opts: LoadOptions = {}): LoadedLayer =>
  parseSemanticLayer(readFileSync(path, 'utf8'), catalog, opts);

/** Return a view of the loaded layer with failing verified-unique joins disabled (11 §2.4). */
export function withoutDisabledJoins(loaded: LoadedLayer, disabled: ReadonlySet<string>): LoadedLayer {
  if (disabled.size === 0) return loaded;
  const names = Object.keys(loaded.layer.entities);
  const activeJoins = loaded.layer.joins.filter((j) => !disabled.has(j.name));
  const { paths } = joinPaths(names, activeJoins);
  const reachable = reachableDimensions(names, paths, loaded.layer.dimensions);
  return {
    ...loaded,
    paths,
    reachable,
    allReachable: loaded.allReachable ?? loaded.reachable,
    disabledJoins: new Set(disabled),
  };
}

/** The entity a metric is computed on (a ratio uses its numerator's entity). */
export function metricEntity(layer: SemanticLayer, m: Metric): string | undefined {
  if (m.type === 'aggregate') return m.entity;
  const n = layer.metrics[m.numerator];
  return n?.type === 'aggregate' ? n.entity : undefined;
}

/** The time column for a base entity, following `via` along the unique join path. */
export function timeColumn(
  loaded: Pick<LoadedLayer, 'layer' | 'paths'>,
  entity: string,
): { entity: string; column: string; type: TimeColumnType } | null {
  const t = loaded.layer.entities[entity]?.time;
  if (!t) return null;
  if ('column' in t) return { entity, ...t };
  const target = loaded.layer.entities[t.via]?.time;
  return target && 'column' in target && loaded.paths.get(entity)?.has(t.via) ? { entity: t.via, ...target } : null;
}

/** The database schemas a layer file uses, for reading the catalog before a full load. */
export function layerSchemas(path: string): string[] {
  const raw = parse(readFileSync(path, 'utf8')) as { entities?: Record<string, { table?: { schema?: unknown } }> };
  return [...new Set(Object.values(raw?.entities ?? {}).map((e) => String(e?.table?.schema)))];
}

/** The tables a layer reads, for the reader-role check (01 §10.3, 11 §4.4). */
export const layerTables = (layer: SemanticLayer) =>
  Object.values(layer.entities).map((e) => ({
    schema: e.table.schema,
    table: e.table.name,
    tenantScoped: layer.tenancy.mode === 'shared_rls' && e.tenantScope === 'tenant',
  }));
