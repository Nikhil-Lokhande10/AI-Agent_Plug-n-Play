import { readFileSync } from 'node:fs';
import { ajvMessages, type Catalog, createAjv } from '@wingman/shared';
import Type from 'typebox';
import { parse } from 'yaml';
import { joinPaths, reachableDimensions } from './graph.js';
import type { Entity, Expr, LoadedLayer, Metric, SemanticLayer } from './types.js';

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

const S = Type.String({ minLength: 1 });
const strict = { additionalProperties: false } as const;
const StrList = Type.Array(Type.String());
const common = {
  label: S,
  description: S,
  synonyms: StrList,
  unit: Type.Union([Type.String(), Type.Null()]),
  decimals: Type.Integer({ minimum: 0, maximum: 6 }),
  timeBased: Type.Boolean(),
};
const LayerSchema = Type.Object(
  {
    version: S,
    dialect: Type.Literal('postgresql'),
    timezone: S,
    weekStart: Type.Literal('monday'),
    tenant: Type.Object(
      {
        setting: Type.Literal('app.tenant'),
        type: Type.Union([Type.Literal('uuid'), Type.Literal('text'), Type.Literal('bigint')]),
      },
      strict,
    ),
    entities: Type.Record(
      Type.String(),
      Type.Object(
        {
          schema: S,
          table: S,
          alias: S,
          primaryKey: S,
          tenantColumn: Type.Union([S, Type.Null()]),
          time: Type.Union([
            Type.Object({ column: S, type: Type.Union([Type.Literal('timestamptz'), Type.Literal('date')]) }, strict),
            Type.Object({ via: S }, strict),
            Type.Null(),
          ]),
        },
        strict,
      ),
    ),
    joins: Type.Array(
      Type.Object(
        { from: S, to: S, fromColumn: S, toColumn: S, kind: Type.Literal('many_to_one'), nullable: Type.Boolean() },
        strict,
      ),
    ),
    metrics: Type.Record(
      Type.String(),
      Type.Union([
        Type.Object(
          {
            type: Type.Literal('aggregate'),
            entity: S,
            agg: Type.Union(['count', 'count_distinct', 'sum', 'avg', 'min', 'max'].map((a) => Type.Literal(a))),
            expr: Type.Unknown(),
            filters: Type.Optional(
              Type.Array(
                Type.Object(
                  {
                    column: S,
                    op: Type.Union([Type.Literal('eq'), Type.Literal('in'), Type.Literal('not_in')]),
                    values: Type.Array(Type.Union([Type.String(), Type.Number(), Type.Boolean()]), { minItems: 1 }),
                  },
                  strict,
                ),
              ),
            ),
            scale: Type.Optional(
              Type.Union([
                Type.Object({ divideBy: Type.Number() }, strict),
                Type.Object({ multiplyBy: Type.Number() }, strict),
              ]),
            ),
            ...common,
          },
          strict,
        ),
        Type.Object(
          { type: Type.Literal('ratio'), numerator: S, denominator: S, multiplyBy: Type.Number(), ...common },
          strict,
        ),
      ]),
    ),
    dimensions: Type.Record(
      Type.String(),
      Type.Object(
        {
          entity: S,
          column: S,
          dataType: Type.Literal('string'),
          label: S,
          description: S,
          synonyms: StrList,
          sensitive: Type.Boolean(),
          maxValuesInPrompt: Type.Integer({ minimum: 0, maximum: 200 }),
          phrase: Type.String({ pattern: '\\{value\\}' }),
        },
        strict,
      ),
    ),
  },
  strict,
);
const checkShape = createAjv().compile(LayerSchema);

const NAME = /^[a-z][a-z0-9_]{1,47}$/;
const ALIAS = /^[a-z][a-z0-9_]{0,15}$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/;
const NUMERIC = ['numeric', 'integer', 'bigint', 'smallint', 'real', 'double precision'];
const STRING = ['text', 'character varying', 'character'];
const TENANT_TYPES: Record<string, string[]> = { uuid: ['uuid'], text: STRING, bigint: ['bigint'] };
const TIME_TYPES: Record<string, string> = { timestamptz: 'timestamp with time zone', date: 'date' };

function exprColumns(e: unknown, at: string, issue: (c: string, p: string, m: string) => void): string[] {
  if (e === null || typeof e !== 'object') {
    issue('EXPR_INVALID', at, 'expression must be an object');
    return [];
  }
  const o = e as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 1) {
    issue('EXPR_INVALID', at, 'expression must have exactly one key');
    return [];
  }
  const k = keys[0] as string;
  const v = o[k];
  if (k === 'column' && typeof v === 'string') return [v];
  if (k === 'const') {
    if (typeof v !== 'number' || !Number.isFinite(v)) issue('CONST_INVALID', at, 'constant must be a finite number');
    return [];
  }
  const arity = k === 'sub' || k === 'div' ? 2 : k === 'add' || k === 'mul' ? -1 : 0;
  if (arity === 0 || !Array.isArray(v) || (arity === 2 ? v.length !== 2 : v.length < 2)) {
    issue('EXPR_INVALID', at, `"${k}" is not a valid expression`);
    return [];
  }
  return v.flatMap((x, i) => exprColumns(x, `${at}/${k}/${i}`, issue));
}

export function parseSemanticLayer(text: string, catalog: Catalog): LoadedLayer {
  const raw: unknown = parse(text);
  if (!checkShape(raw))
    throw new SemanticLoadError(ajvMessages(checkShape.errors).map((m) => ({ code: 'SCHEMA', path: '/', message: m })));
  const layer = raw as SemanticLayer;
  const issues: LayerIssue[] = [];
  const issue = (code: string, path: string, message: string) => issues.push({ code, path, message });

  const colType = (e: Entity, col: string) =>
    catalog.columns.find((c) => c.schema === e.schema && c.table === e.table && c.column === col)?.dataType;
  const needColumn = (entityName: string, col: string, at: string, types?: string[]) => {
    const e = layer.entities[entityName];
    if (!e) return issue('ENTITY_UNKNOWN', at, `entity "${entityName}" does not exist`);
    if (!IDENT.test(col)) return issue('IDENT_INVALID', at, `"${col}" is not a plain identifier`);
    if (!catalog.columns.some((c) => c.schema === e.schema && c.table === e.table)) return; // reported as TABLE_MISSING
    const t = colType(e, col);
    if (t === undefined) return issue('COLUMN_MISSING', at, `column ${e.schema}.${e.table}.${col} does not exist`);
    if (types && !types.includes(t))
      issue('TYPE_MISMATCH', at, `${e.schema}.${e.table}.${col} is ${t}, expected ${types.join('/')}`);
  };

  // 1–2: entities, columns, aliases
  const aliases = new Set<string>();
  for (const [name, e] of Object.entries(layer.entities)) {
    const at = `/entities/${name}`;
    if (!ALIAS.test(e.alias)) issue('ALIAS_INVALID', `${at}/alias`, `"${e.alias}" must match ${ALIAS}`);
    if (aliases.has(e.alias)) issue('ALIAS_DUPLICATE', `${at}/alias`, `alias "${e.alias}" is used twice`);
    aliases.add(e.alias);
    if (!IDENT.test(e.schema) || !IDENT.test(e.table)) {
      issue('IDENT_INVALID', at, 'schema and table must be plain identifiers');
      continue;
    }
    if (!catalog.columns.some((c) => c.schema === e.schema && c.table === e.table)) {
      issue('TABLE_MISSING', at, `table ${e.schema}.${e.table} does not exist`);
      continue;
    }
    needColumn(name, e.primaryKey, `${at}/primaryKey`);
    if (e.tenantColumn !== null) {
      needColumn(name, e.tenantColumn, `${at}/tenantColumn`, TENANT_TYPES[layer.tenant.type]);
      const t = catalog.tables.find((x) => x.schema === e.schema && x.table === e.table);
      if (!t?.rlsEnabled || !t.rlsForced)
        issue('RLS_MISSING', at, `${e.schema}.${e.table} needs RLS enabled and forced`);
    }
    if (e.time && 'column' in e.time)
      needColumn(name, e.time.column, `${at}/time`, [TIME_TYPES[e.time.type] as string]);
  }

  // 3: joins
  const names = Object.keys(layer.entities);
  for (const [i, j] of layer.joins.entries()) {
    const at = `/joins/${i}`;
    const from = layer.entities[j.from];
    const to = layer.entities[j.to];
    if (!from || !to) {
      issue('ENTITY_UNKNOWN', at, `join ${j.from} -> ${j.to} names an unknown entity`);
      continue;
    }
    needColumn(j.from, j.fromColumn, `${at}/fromColumn`);
    needColumn(j.to, j.toColumn, `${at}/toColumn`);
    const a = colType(from, j.fromColumn);
    const b = colType(to, j.toColumn);
    if (a && b && a !== b) issue('TYPE_MISMATCH', at, `join columns have different types (${a} vs ${b})`);
  }
  const { paths, issues: graphIssues } = joinPaths(
    names,
    layer.joins.filter((j) => layer.entities[j.from] && layer.entities[j.to]),
  );
  issues.push(...graphIssues);

  // 5: time via
  const timeOf = (entity: string) => {
    const t = layer.entities[entity]?.time;
    if (!t || !('via' in t)) return t ?? null;
    const target = layer.entities[t.via]?.time;
    return target && 'column' in target && paths.get(entity)?.has(t.via) ? target : undefined;
  };
  for (const [name, e] of Object.entries(layer.entities))
    if (e.time && 'via' in e.time && timeOf(name) === undefined)
      issue(
        'TIME_INVALID',
        `/entities/${name}/time`,
        `"via: ${e.time.via}" must name a joined entity with its own time column`,
      );

  // 4–7: metrics, dimensions, names
  const seenNames = new Set<string>();
  const nameCheck = (n: string, at: string) => {
    if (!NAME.test(n)) issue('NAME_INVALID', at, `"${n}" must match ${NAME}`);
    if (seenNames.has(n)) issue('NAME_DUPLICATE', at, `"${n}" is used twice`);
    seenNames.add(n);
  };
  for (const [name, m] of Object.entries(layer.metrics)) {
    const at = `/metrics/${name}`;
    nameCheck(name, at);
    const entity = metricEntity(layer, m);
    if (m.type === 'ratio') {
      const parts = [layer.metrics[m.numerator], layer.metrics[m.denominator]];
      if (parts.some((p) => p?.type !== 'aggregate'))
        issue('RATIO_INVALID', at, 'numerator and denominator must be existing aggregate metrics');
      else if (parts[0]?.type === 'aggregate' && parts[1]?.type === 'aggregate' && parts[0].entity !== parts[1].entity)
        issue('RATIO_INVALID', at, 'numerator and denominator must use the same entity');
      if (!Number.isFinite(m.multiplyBy)) issue('CONST_INVALID', at, 'multiplyBy must be finite');
    } else {
      if (!layer.entities[m.entity]) issue('ENTITY_UNKNOWN', at, `entity "${m.entity}" does not exist`);
      else {
        const cols = exprColumns(m.expr, `${at}/expr`, issue);
        const types = m.agg === 'count' || m.agg === 'count_distinct' ? undefined : NUMERIC;
        for (const c of cols) needColumn(m.entity, c, `${at}/expr`, types);
        for (const [i, f] of (m.filters ?? []).entries()) needColumn(m.entity, f.column, `${at}/filters/${i}`);
      }
      if (m.scale) {
        const n = 'divideBy' in m.scale ? m.scale.divideBy : m.scale.multiplyBy;
        if (!Number.isFinite(n) || ('divideBy' in m.scale && n === 0))
          issue('CONST_INVALID', `${at}/scale`, 'scale must be finite and non-zero');
      }
    }
    if (entity && layer.entities[entity]) {
      const t = timeOf(entity);
      if (m.timeBased && !t) issue('TIME_INVALID', at, `time-based metric needs a time column on "${entity}"`);
      if (!m.timeBased && layer.entities[entity]?.time !== null)
        issue('TIME_INVALID', at, `"${name}" is not time-based but "${entity}" has a time column`);
    }
  }
  for (const [name, d] of Object.entries(layer.dimensions)) {
    nameCheck(name, `/dimensions/${name}`);
    needColumn(d.entity, d.column, `/dimensions/${name}/column`, STRING);
  }

  if (issues.length > 0) throw new SemanticLoadError(issues);
  return { layer, paths, reachable: reachableDimensions(names, paths, layer.dimensions) };
}

export const loadSemanticLayer = (path: string, catalog: Catalog): LoadedLayer =>
  parseSemanticLayer(readFileSync(path, 'utf8'), catalog);

/** The entity a metric is computed on (a ratio uses its numerator's entity). */
export function metricEntity(layer: SemanticLayer, m: Metric): string | undefined {
  if (m.type === 'aggregate') return m.entity;
  const n = layer.metrics[m.numerator];
  return n?.type === 'aggregate' ? n.entity : undefined;
}

/** The time column for a base entity, following `via`. */
export function timeColumn(
  loaded: LoadedLayer,
  entity: string,
): { entity: string; column: string; type: 'timestamptz' | 'date' } | null {
  const t = loaded.layer.entities[entity]?.time;
  if (!t) return null;
  if ('column' in t) return { entity, ...t };
  const target = loaded.layer.entities[t.via]?.time;
  return target && 'column' in target ? { entity: t.via, ...target } : null;
}

export type { Expr };

/** The database schemas a layer file uses, for reading the catalog before a full load. */
export function layerSchemas(path: string): string[] {
  const raw = parse(readFileSync(path, 'utf8')) as { entities?: Record<string, { schema?: unknown }> };
  return [...new Set(Object.values(raw?.entities ?? {}).map((e) => String(e?.schema)))];
}
