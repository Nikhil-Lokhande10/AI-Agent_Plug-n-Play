import type { Column, DisplayParam, Grain } from '@wingman/shared';
import { explain } from './explain.js';
import { metricEntity, timeColumn } from './load.js';
import type { AggregateMetric, Entity, Expr, LoadedLayer, MetricFilter, ValidatedRequest } from './types.js';

export interface CompiledQuery {
  sql: string;
  params: unknown[];
  displayParams: DisplayParam[];
  columns: Column[];
  explanation: string;
}

// The only literal SQL text: fixed maps (01 §9.1 rule 3).
const AGG: Record<AggregateMetric['agg'], (e: string) => string> = {
  count: (e) => `COUNT(${e})`,
  count_distinct: (e) => `COUNT(DISTINCT ${e})`,
  sum: (e) => `SUM(${e})`,
  avg: (e) => `AVG(${e})`,
  min: (e) => `MIN(${e})`,
  max: (e) => `MAX(${e})`,
};
const GRAIN_WORD: Record<Grain, string> = {
  day: "'day'",
  week: "'week'",
  month: "'month'",
  quarter: "'quarter'",
  year: "'year'",
};
const TENANT_CAST = { uuid: 'uuid', text: 'text', bigint: 'bigint' } as const;
export const PERIOD_LABEL: Record<Grain, string> = {
  day: 'Day',
  week: 'Week of',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
};

export const quoteIdent = (s: string): string => `"${s.replace(/"/g, '""')}"`;
const col = (e: Entity, c: string) => `${e.alias}.${quoteIdent(c)}`;
const num = (n: number): string => {
  if (!Number.isFinite(n)) throw new Error('non-finite constant');
  return String(n);
};

class Params {
  readonly values: unknown[] = [];
  readonly display: DisplayParam[] = [];
  add(value: unknown, cast: string, note: string | null): string {
    this.values.push(value);
    const position = this.values.length;
    this.display.push({ position, value: Array.isArray(value) ? value.join(', ') : String(value), note });
    return `$${position}::${cast}`;
  }
}

const castOf = (v: unknown) => (typeof v === 'number' ? 'numeric' : typeof v === 'boolean' ? 'boolean' : 'text');

function filterSql(column: string, op: MetricFilter['op'], values: unknown[], p: Params, note: string | null): string {
  const cast = castOf(values[0]);
  if (op === 'eq' && values.length === 1) return `${column} = ${p.add(values[0], cast, note)}`;
  if (op === 'not_in') return `${column} <> ALL(${p.add(values, `${cast}[]`, note)})`;
  return `${column} = ANY(${p.add(values, `${cast}[]`, note)})`;
}

function exprSql(e: Expr, ent: Entity): string {
  if ('column' in e) return col(ent, e.column);
  if ('const' in e) return num(e.const);
  if ('add' in e) return `(${e.add.map((x) => exprSql(x, ent)).join(' + ')})`;
  if ('mul' in e) return `(${e.mul.map((x) => exprSql(x, ent)).join(' * ')})`;
  if ('sub' in e) return `(${exprSql(e.sub[0], ent)} - ${exprSql(e.sub[1], ent)})`;
  return `(${exprSql(e.div[0], ent)} / NULLIF(${exprSql(e.div[1], ent)}, 0))`;
}

const sameFilter = (a: MetricFilter, b: MetricFilter) => JSON.stringify(a) === JSON.stringify(b);

/** 01 §9: a validated request → one parameterised SELECT. */
export function compile(v: ValidatedRequest, loaded: LoadedLayer, opts: { maxRows: number }): CompiledQuery {
  const { layer } = loaded;
  const p = new Params();
  const base = layer.entities[v.baseEntity] as Entity;
  const tc = timeColumn(loaded, v.baseEntity);
  const usesTime = v.time !== null || v.timeGrain !== null;

  // Required entities and their join edges, in path order.
  const required = [
    ...v.dimensions.map((d) => layer.dimensions[d]!.entity),
    ...v.filters.map((f) => layer.dimensions[f.dimension]!.entity),
    ...(usesTime && tc ? [tc.entity] : []),
  ];
  const joined: string[] = [v.baseEntity];
  const joinSql: string[] = [];
  for (const target of required) {
    if (target === v.baseEntity) continue;
    for (const j of loaded.paths.get(v.baseEntity)?.get(target) ?? []) {
      if (joined.includes(j.to)) continue;
      const to = layer.entities[j.to] as Entity;
      const from = layer.entities[j.from] as Entity;
      joinSql.push(
        `${j.nullable ? 'LEFT JOIN' : 'JOIN'} ${quoteIdent(to.schema)}.${quoteIdent(to.table)} AS ${to.alias} ON ${col(from, j.fromColumn)} = ${col(to, j.toColumn)}`,
      );
      joined.push(j.to);
    }
  }

  // Leaf aggregates and the filters common to all of them.
  const leaves = v.metrics.flatMap((m) => {
    const metric = layer.metrics[m]!;
    return metric.type === 'aggregate' ? [m] : [metric.numerator, metric.denominator];
  });
  const filtersOf = (m: string) => (layer.metrics[m] as AggregateMetric).filters ?? [];
  const common = filtersOf(leaves[0]!).filter((f) => leaves.every((l) => filtersOf(l).some((g) => sameFilter(f, g))));

  const select: string[] = [];
  const dimCount = v.dimensions.length;
  for (const d of v.dimensions) {
    const dim = layer.dimensions[d]!;
    select.push(`${col(layer.entities[dim.entity] as Entity, dim.column)} AS ${quoteIdent(d)}`);
  }
  const timeExpr = tc ? col(layer.entities[tc.entity] as Entity, tc.column) : '';
  if (v.timeGrain && tc) {
    const inner =
      tc.type === 'timestamptz'
        ? `${timeExpr} AT TIME ZONE ${p.add(layer.timezone, 'text', 'timezone')}`
        : `${timeExpr}::timestamp`;
    select.push(`(date_trunc(${GRAIN_WORD[v.timeGrain]}, ${inner}))::date AS "period"`);
  }
  const leafSql = (name: string): string => {
    const m = layer.metrics[name] as AggregateMetric;
    const ent = layer.entities[m.entity] as Entity;
    const own = filtersOf(name).filter((f) => !common.some((c) => sameFilter(f, c)));
    const where = own.map((f) => filterSql(col(ent, f.column), f.op, f.values, p, `${name} filter`));
    let s = AGG[m.agg](exprSql(m.expr, ent));
    if (where.length > 0) s += ` FILTER (WHERE ${where.join(' AND ')})`;
    if (m.scale && 'divideBy' in m.scale) s = `(${s})::numeric / ${num(m.scale.divideBy)}`;
    if (m.scale && 'multiplyBy' in m.scale) s = `(${s})::numeric * ${num(m.scale.multiplyBy)}`;
    return s;
  };
  for (const name of v.metrics) {
    const m = layer.metrics[name]!;
    const s =
      m.type === 'aggregate'
        ? leafSql(name)
        : `((${leafSql(m.numerator)})::numeric * ${num(m.multiplyBy)} / NULLIF((${leafSql(m.denominator)})::numeric, 0))`;
    select.push(`${s} AS ${quoteIdent(name)}`);
  }

  // WHERE: tenant, common metric filters, time, request filters.
  const where: string[] = [];
  for (const e of joined) {
    const ent = layer.entities[e] as Entity;
    if (ent.tenantColumn)
      where.push(`${col(ent, ent.tenantColumn)} = current_setting('app.tenant')::${TENANT_CAST[layer.tenant.type]}`);
  }
  const baseEnt = layer.entities[metricEntity(layer, layer.metrics[leaves[0]!]!) as string] as Entity;
  for (const f of common) where.push(filterSql(col(baseEnt, f.column), f.op, f.values, p, 'metric filter'));
  if (v.time && tc) {
    const cast = tc.type;
    where.push(`${timeExpr} >= ${p.add(v.time.fromParam, cast, 'from (inclusive)')}`);
    where.push(`${timeExpr} < ${p.add(v.time.toExclusiveParam, cast, 'to (exclusive)')}`);
  }
  for (const f of v.filters) {
    const dim = layer.dimensions[f.dimension]!;
    where.push(filterSql(col(layer.entities[dim.entity] as Entity, dim.column), f.op, f.values, p, dim.label));
  }

  // GROUP BY / ORDER BY ordinals: dimensions, then period, then metrics.
  const groupCount = dimCount + (v.timeGrain ? 1 : 0);
  const groupPos = Array.from({ length: groupCount }, (_, i) => i + 1);
  let order: string[] = [];
  if (v.orderBy) {
    const pos =
      v.orderBy.by === 'metric'
        ? groupCount + v.metrics.indexOf(v.orderBy.name) + 1
        : v.dimensions.indexOf(v.orderBy.name) + 1;
    order = [
      `${pos} ${v.orderBy.direction.toUpperCase()} NULLS LAST`,
      ...groupPos.filter((g) => g !== pos).map((g) => `${g} ASC`),
    ];
  } else if (v.timeGrain)
    order = [`${dimCount + 1} ASC`, ...groupPos.filter((g) => g <= dimCount).map((g) => `${g} ASC`)];
  else if (dimCount > 0) order = [`${groupCount + 1} DESC NULLS LAST`, ...groupPos.map((g) => `${g} ASC`)];

  const limit = v.limit ?? (groupCount > 0 ? opts.maxRows : null);
  const sql = [
    `SELECT ${select.join(',\n       ')}`,
    `FROM ${quoteIdent(base.schema)}.${quoteIdent(base.table)} AS ${base.alias}`,
    ...joinSql,
    where.length > 0 ? `WHERE ${where.join('\n  AND ')}` : '',
    groupCount > 0 ? `GROUP BY ${groupPos.join(', ')}` : '',
    order.length > 0 ? `ORDER BY ${order.join(', ')}` : '',
    limit !== null ? `LIMIT ${p.add(limit, 'int', 'row limit')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const columns: Column[] = [
    ...v.dimensions.map(
      (d): Column => ({
        key: d,
        label: layer.dimensions[d]!.label,
        kind: 'dimension',
        dataType: 'string',
        unit: null,
        decimals: null,
      }),
    ),
    ...(v.timeGrain
      ? [
          {
            key: 'period',
            label: PERIOD_LABEL[v.timeGrain],
            kind: 'period',
            dataType: 'date',
            unit: null,
            decimals: null,
          } as Column,
        ]
      : []),
    ...v.metrics.map((m): Column => {
      const metric = layer.metrics[m]!;
      return {
        key: m,
        label: metric.label,
        kind: 'measure',
        dataType: 'number',
        unit: metric.unit,
        decimals: metric.decimals,
      };
    }),
  ];
  return { sql, params: p.values, displayParams: p.display, columns, explanation: explain(v, loaded) };
}

/** Distinct values of one dimension for the current tenant (01 §10.4). */
export function compileAllowedValues(loaded: LoadedLayer, dimension: string): { sql: string; params: unknown[] } {
  const { layer } = loaded;
  const dim = Object.hasOwn(layer.dimensions, dimension) ? layer.dimensions[dimension] : undefined;
  if (!dim) throw new Error(`unknown dimension ${dimension}`);
  const e = layer.entities[dim.entity] as Entity;
  const c = col(e, dim.column);
  const where = [`${c} IS NOT NULL`];
  if (e.tenantColumn)
    where.unshift(`${col(e, e.tenantColumn)} = current_setting('app.tenant')::${TENANT_CAST[layer.tenant.type]}`);
  return {
    sql: `SELECT DISTINCT ${c} AS "v" FROM ${quoteIdent(e.schema)}.${quoteIdent(e.table)} AS ${e.alias} WHERE ${where.join(' AND ')} ORDER BY 1 LIMIT 201`,
    params: [],
  };
}
