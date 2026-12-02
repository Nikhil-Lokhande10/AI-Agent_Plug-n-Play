import type { Catalog, CatalogTable } from '@wingman/shared';
import type { ColumnFilter, Dimension, Entity, Expr, SemanticLayer } from './types.js';

/** Load-time rules against the live catalog (01 §6.2 adapted to v2, plus 11 §2.2). */
export type Issue = (code: string, path: string, message: string) => void;

const NAME = /^[a-z][a-z0-9_]{1,47}$/;
const ALIAS = /^[a-z][a-z0-9_]{0,15}$/;
export const IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/;
const INTEGER = ['smallint', 'integer', 'bigint'];
const TEXT = ['text', 'character varying', 'character'];
const NUMERIC = [...INTEGER, 'numeric', 'real', 'double precision'];
const UNSUPPORTED = ['ARRAY', 'json', 'jsonb', 'bytea', 'tsvector', 'xml', 'USER-DEFINED'];
const TENANT_TYPES: Record<string, string[]> = { uuid: ['uuid'], text: TEXT, bigint: INTEGER };
const TIME_TYPES: Record<string, string[]> = {
  timestamptz: ['timestamp with time zone'],
  timestamp_local: ['timestamp without time zone'],
  timestamp_utc: ['timestamp without time zone'],
  date: ['date'],
  epoch_s: ['integer', 'bigint'],
  epoch_ms: ['bigint'],
};
const DIM_TYPES: Record<string, string[]> = {
  string: [...TEXT, 'enum'],
  integer: INTEGER,
  boolean: ['boolean'],
  date: ['date'],
};
const family = (t: string) => (INTEGER.includes(t) ? 'integer' : TEXT.includes(t) ? 'text' : t);

export function checkCatalog(layer: SemanticLayer, catalog: Catalog, issue: Issue): void {
  const tableOf = (e: Entity): CatalogTable | undefined =>
    catalog.tables.find((t) => t.schema === e.table.schema && t.table === e.table.name);
  const colType = (e: Entity, col: string) =>
    catalog.columns.find((c) => c.schema === e.table.schema && c.table === e.table.name && c.column === col)?.dataType;
  const needColumn = (
    entity: string,
    col: string,
    at: string,
    types?: string[],
    code = 'TYPE_MISMATCH',
  ): string | undefined => {
    const e = layer.entities[entity];
    if (!e) return void issue('ENTITY_UNKNOWN', at, `entity "${entity}" does not exist`);
    if (!IDENT.test(col)) return void issue('IDENT_INVALID', at, `"${col}" is not a plain identifier`);
    if (!tableOf(e)) return; // reported as TABLE_MISSING
    const t = colType(e, col);
    if (t === undefined)
      return void issue('COLUMN_MISSING', at, `column ${e.table.schema}.${e.table.name}.${col} does not exist`);
    if (UNSUPPORTED.includes(t))
      return void issue('UNSUPPORTED_TYPE', at, `${col} is ${t}, which the layer cannot use`);
    if (types && !types.includes(t)) issue(code, at, `${e.table.name}.${col} is ${t}, expected ${types.join('/')}`);
    return t;
  };
  const filters = (entity: string, fs: ColumnFilter[], at: string, code: string) =>
    fs.forEach((f, i) => {
      needColumn(entity, f.column, `${at}/${i}`);
      const nullOp = f.op === 'is_null' || f.op === 'is_not_null';
      if (nullOp ? (f.values?.length ?? 0) > 0 : (f.values?.length ?? 0) === 0)
        issue(code, `${at}/${i}`, nullOp ? `"${f.op}" takes no values` : `"${f.op}" needs values`);
    });

  // Entities: names, aliases, tables, keys, tenancy, time, base filters.
  const aliases = new Set<string>();
  const byTable = new Map<string, string[]>();
  for (const [name, e] of Object.entries(layer.entities)) {
    const at = `/entities/${name}`;
    if (!NAME.test(name)) issue('NAME_INVALID', at, `"${name}" must match ${NAME}`);
    if (!ALIAS.test(e.alias)) issue('ALIAS_INVALID', `${at}/alias`, `"${e.alias}" must match ${ALIAS}`);
    if (aliases.has(e.alias)) issue('ALIAS_DUPLICATE', `${at}/alias`, `alias "${e.alias}" is used twice`);
    aliases.add(e.alias);
    if (!IDENT.test(e.table.schema) || !IDENT.test(e.table.name)) {
      issue('IDENT_INVALID', at, 'schema and table must be plain identifiers');
      continue;
    }
    const key = `${e.table.schema}.${e.table.name}`;
    byTable.set(key, [...(byTable.get(key) ?? []), name]);
    const t = tableOf(e);
    if (!t) {
      issue('TABLE_MISSING', at, `table ${key} does not exist`);
      continue;
    }
    for (const k of e.primaryKey) needColumn(name, k, `${at}/primaryKey`);
    if (layer.tenancy.mode === 'single' && (e.tenantScope !== null || e.tenantColumn !== null))
      issue('TENANCY', at, 'in single mode tenantScope and tenantColumn must be null');
    if (layer.tenancy.mode === 'shared_rls') {
      if (e.tenantScope === null) issue('TENANCY', at, 'shared_rls needs tenantScope on every entity');
      if (e.tenantScope === 'tenant') {
        if (!e.tenantColumn) issue('TENANCY', at, 'tenantScope tenant needs tenantColumn');
        else needColumn(name, e.tenantColumn, `${at}/tenantColumn`, TENANT_TYPES[layer.tenancy.keyType]);
        if ((t.kind === 'r' || t.kind === 'p') && !(t.rlsEnabled && t.rlsForced))
          issue('RLS_MISSING', at, `${key} needs RLS enabled and forced`);
      }
    }
    if (e.time && 'column' in e.time)
      needColumn(name, e.time.column, `${at}/time`, TIME_TYPES[e.time.type], 'TIME_TYPE');
    filters(name, e.baseFilters, `${at}/baseFilters`, 'BASE_FILTER');
  }

  // Joins.
  const joinNames = new Set<string>();
  const targets = new Set<string>();
  for (const [i, j] of layer.joins.entries()) {
    const at = `/joins/${i}`;
    if (joinNames.has(j.name)) issue('ALIAS_DUPLICATE', at, `join name "${j.name}" is used twice`);
    joinNames.add(j.name);
    const from = layer.entities[j.from];
    const to = layer.entities[j.to];
    if (!from || !to) {
      issue('ENTITY_UNKNOWN', at, `join ${j.name} names an unknown entity`);
      continue;
    }
    targets.add(j.to);
    for (const p of j.on) {
      const a = needColumn(j.from, p.fromColumn, `${at}/on`);
      const b = needColumn(j.to, p.toColumn, `${at}/on`);
      if (a && b && family(a) !== family(b))
        issue('JOIN_COLUMNS', at, `join columns have different types (${a} vs ${b})`);
    }
    const cols = j.on.map((p) => p.toColumn).sort();
    const unique = tableOf(to)?.uniqueKeys.some((k) => [...k].sort().join() === cols.join());
    if (tableOf(to) && !unique && !j.verifyUnique)
      issue(
        'JOIN_KIND',
        at,
        `${to.table.name}(${cols.join(', ')}) is not a primary key or unique; set verifyUnique if it is unique in practice`,
      );
    if (from.tenantScope === 'global' && to.tenantScope === 'tenant')
      issue('GLOBAL_JOIN', at, `a global entity (${j.from}) may not join to a tenant entity (${j.to})`);
  }
  for (const [table, names] of byTable)
    if (names.length > 1 && names.some((n) => !targets.has(n)))
      issue(
        'TABLE_REUSED_WITHOUT_ROLE',
        `/entities/${names.join(',')}`,
        `${table} is used by ${names.length} entities; each role entity must be reached by its own join`,
      );

  // Metrics.
  for (const [name, m] of Object.entries(layer.metrics)) {
    const at = `/metrics/${name}`;
    if (!NAME.test(name)) issue('NAME_INVALID', at, `"${name}" must match ${NAME}`);
    if (m.type === 'ratio') {
      const parts = [layer.metrics[m.numerator], layer.metrics[m.denominator]];
      if (parts.some((p) => p?.type !== 'aggregate'))
        issue('RATIO_INVALID', at, 'numerator and denominator must be existing aggregate metrics');
      else if (parts[0]?.type === 'aggregate' && parts[1]?.type === 'aggregate' && parts[0].entity !== parts[1].entity)
        issue('RATIO_INVALID', at, 'numerator and denominator must use the same entity');
      if (!Number.isFinite(m.multiplyBy)) issue('CONST_INVALID', at, 'multiplyBy must be finite');
      continue;
    }
    const e = layer.entities[m.entity];
    if (!e) {
      issue('ENTITY_UNKNOWN', at, `entity "${m.entity}" does not exist`);
      continue;
    }
    if (m.expr === null) {
      if (m.agg === 'count_distinct' && e.primaryKey.length > 1)
        issue('COUNT_COMPOSITE', at, 'count_distinct over a composite key needs an expression');
      else if (m.agg !== 'count' && m.agg !== 'count_distinct')
        issue('EXPR_INVALID', at, `"${m.agg}" needs an expression`);
    } else {
      const numeric = m.agg === 'count' || m.agg === 'count_distinct' ? undefined : NUMERIC;
      for (const c of exprColumns(m.expr, `${at}/expr`, issue)) needColumn(m.entity, c, `${at}/expr`, numeric);
    }
    filters(m.entity, m.filters ?? [], `${at}/filters`, 'BASE_FILTER');
    if (m.scale) {
      const n = 'divideBy' in m.scale ? m.scale.divideBy : m.scale.multiplyBy;
      if (!Number.isFinite(n) || ('divideBy' in m.scale && n === 0))
        issue('CONST_INVALID', `${at}/scale`, 'scale must be finite and non-zero');
    }
  }

  // Dimensions.
  for (const [name, d] of Object.entries(layer.dimensions)) checkDimension(name, d, needColumn, issue);
}

function checkDimension(
  name: string,
  d: Dimension,
  needColumn: (entity: string, col: string, at: string, types?: string[]) => string | undefined,
  issue: Issue,
) {
  const at = `/dimensions/${name}`;
  if (!NAME.test(name)) issue('NAME_INVALID', at, `"${name}" must match ${NAME}`);
  if ((d.column === undefined) === (d.columns === undefined))
    return issue('DIMENSION_COLUMNS', at, 'give exactly one of column or columns');
  if (d.columns) {
    if (d.columns.length < 2 || d.columns.length > 4) issue('DIMENSION_COLUMNS', at, 'columns needs 2–4 columns');
    if (d.dataType !== 'string' || d.valueLabels)
      issue('DIMENSION_COLUMNS', at, 'a columns dimension is a string without valueLabels');
    if (d.separator === undefined) issue('DIMENSION_COLUMNS', at, 'a columns dimension needs a separator');
    for (const c of d.columns) needColumn(d.entity, c, `${at}/columns`, TEXT);
  } else needColumn(d.entity, d.column as string, `${at}/column`, DIM_TYPES[d.dataType]);
  if (d.valueLabels) {
    const parse: Record<string, (k: string) => boolean> = {
      string: () => true,
      integer: (k) => /^-?\d+$/.test(k),
      boolean: (k) => k === 'true' || k === 'false',
      date: (k) => /^\d{4}-\d{2}-\d{2}$/.test(k),
    };
    const bad = Object.keys(d.valueLabels).filter((k) => !parse[d.dataType]?.(k));
    if (bad.length) issue('VALUE_LABELS', `${at}/valueLabels`, `keys ${bad.join(', ')} are not ${d.dataType}`);
    const labels = Object.values(d.valueLabels).map((l) => l.toLowerCase());
    if (new Set(labels).size !== labels.length) issue('VALUE_LABELS', `${at}/valueLabels`, 'labels must be unique');
  }
}

export function exprColumns(e: unknown, at: string, issue: Issue): string[] {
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
  return (v as Expr[]).flatMap((x, i) => exprColumns(x, `${at}/${k}/${i}`, issue));
}
