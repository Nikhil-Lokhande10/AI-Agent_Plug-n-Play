import type { Column, DisplayParam } from '@wingman/shared';
import { postgresDialect } from './dialect/postgres.js';
import type { Dialect, DialectGrain } from './dialect/types.js';
import { explain } from './explain.js';
import { metricEntity, timeColumn } from './load.js';
import type { AggregateMetric, ColumnFilter, Dimension, Entity, Expr, LoadedLayer, ValidatedRequest } from './types.js';
import { dimensionColumns } from './types.js';

export interface CompiledQuery {
  sql: string;
  params: unknown[];
  displayParams: DisplayParam[];
  columns: Column[];
  explanation: string;
}
export const PERIOD_LABEL: Record<string, string> = {
  day: 'Day',
  week: 'Week of',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
  fiscal_quarter: 'Fiscal quarter',
  fiscal_year: 'Fiscal year',
};
const DIM_CAST: Record<Dimension['dataType'], string> = {
  string: 'text',
  integer: 'bigint',
  boolean: 'boolean',
  date: 'date',
};
/** Enums and fixed-width PG char(N)/bpchar columns must cast to ::text so trailing spaces don't break bound comparisons. */
const needsTextCast = (t?: string): boolean =>
  t === 'enum' || t === 'character' || t === 'bpchar' || Boolean(t?.startsWith('character('));

/** Identifier quoting for callers outside a dialect (tests, scripts). */
export const quoteIdent = (s: string): string => `"${s.replace(/"/g, '""')}"`;
const num = (n: number): string => {
  if (!Number.isFinite(n)) throw new Error('non-finite constant');
  return String(n);
};

class Params {
  readonly values: unknown[] = [];
  readonly display: DisplayParam[] = [];
  constructor(private readonly d: Dialect) {}
  add(value: unknown, cast: string, note: string | null): string {
    this.values.push(value);
    const position = this.values.length;
    this.display.push({ position, value: Array.isArray(value) ? value.join(', ') : String(value), note });
    return this.d.param(position, cast);
  }
}

const castOf = (v: unknown) => (typeof v === 'number' ? 'numeric' : typeof v === 'boolean' ? 'boolean' : 'text');
const sameFilter = (a: ColumnFilter, b: ColumnFilter) => JSON.stringify(a) === JSON.stringify(b);

function filterSql(
  expr: string,
  f: { op: ColumnFilter['op']; values?: unknown[] },
  cast: string | null,
  p: Params,
  note: string | null,
): string {
  if (f.op === 'is_null') return `${expr} IS NULL`;
  if (f.op === 'is_not_null') return `${expr} IS NOT NULL`;
  const values = f.values ?? [];
  const c = cast ?? castOf(values[0]);
  if (f.op === 'eq' && values.length === 1) return `${expr} = ${p.add(values[0], c, note)}`;
  if (f.op === 'not_in') return `${expr} <> ALL(${p.add(values, `${c}[]`, note)})`;
  return `${expr} = ANY(${p.add(values, `${c}[]`, note)})`;
}

/** 01 §9 + 11 §6: a validated request → one parameterised SELECT, through a dialect. */
export function compile(
  v: ValidatedRequest,
  loaded: LoadedLayer,
  opts: { maxRows: number; dialect?: Dialect },
): CompiledQuery {
  const d = opts.dialect ?? postgresDialect;
  const { layer } = loaded;
  const p = new Params(d);
  const ent = (name: string) => layer.entities[name] as Entity;
  const col = (e: Entity, c: string) => `${e.alias}.${d.ident(c)}`;
  const exprSql = (e: Expr, en: Entity): string => {
    if ('column' in e) return col(en, e.column);
    if ('const' in e) return num(e.const);
    if ('add' in e) return `(${e.add.map((x) => exprSql(x, en)).join(' + ')})`;
    if ('mul' in e) return `(${e.mul.map((x) => exprSql(x, en)).join(' * ')})`;
    if ('sub' in e) return `(${exprSql(e.sub[0], en)} - ${exprSql(e.sub[1], en)})`;
    return `(${exprSql(e.div[0], en)} / NULLIF(${exprSql(e.div[1], en)}, 0))`;
  };
  const dimExpr = (dim: Dimension): string => {
    const e = ent(dim.entity);
    if (dim.columns)
      return d.concat(
        p.add(dim.separator ?? ' ', 'text', 'separator'),
        dim.columns.map((c) => col(e, c)),
      );
    const c = col(e, dim.column as string);
    return needsTextCast(loaded.columnTypes?.get(`${dim.entity}.${dim.column}`)) ? `${c}::text` : c;
  };
  const base = ent(v.baseEntity);
  const tc = timeColumn(loaded, v.baseEntity);
  const usesTime = v.time !== null || v.timeGrain !== null;

  // Required entities and their join edges, in path order.
  const required = [
    ...v.dimensions.map((x) => layer.dimensions[x]!.entity),
    ...v.filters.map((f) => layer.dimensions[f.dimension]!.entity),
    ...(usesTime && tc ? [tc.entity] : []),
  ];
  const joined: string[] = [v.baseEntity];
  const joinSql: string[] = [];
  for (const target of required) {
    if (target === v.baseEntity) continue;
    for (const j of loaded.paths.get(v.baseEntity)?.get(target) ?? []) {
      if (joined.includes(j.to)) continue;
      const to = ent(j.to);
      const from = ent(j.from);
      const on = j.on.map((c) => `${col(from, c.fromColumn)} = ${col(to, c.toColumn)}`).join(' AND ');
      joinSql.push(
        `${j.nullable ? 'LEFT JOIN' : 'JOIN'} ${d.table(to.table.schema, to.table.name)} AS ${to.alias} ON ${on}`,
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
  // pg returns booleans as JS booleans; result cells are string | number | null, so they go out as text.
  for (const x of v.dimensions) {
    const dim = layer.dimensions[x]!;
    select.push(`${dim.dataType === 'boolean' ? `CAST(${dimExpr(dim)} AS text)` : dimExpr(dim)} AS ${d.ident(x)}`);
  }
  const timeExpr = tc ? col(ent(tc.entity), tc.column) : '';
  const compareMode = v.compare !== null && v.time !== null && v.compareTime !== null && tc !== null;
  let curWin = '';
  let prevWin = '';
  if (compareMode && v.time && v.compareTime && tc) {
    const cast = d.timeCast(tc.type);
    const c1 = p.add(v.time.fromParam, cast, 'current from (inclusive)');
    const c2 = p.add(v.time.toExclusiveParam, cast, 'current to (exclusive)');
    const p1 = p.add(v.compareTime.fromParam, cast, 'previous from (inclusive)');
    const p2 = p.add(v.compareTime.toExclusiveParam, cast, 'previous to (exclusive)');
    curWin = `${timeExpr} >= ${c1} AND ${timeExpr} < ${c2}`;
    prevWin = `${timeExpr} >= ${p1} AND ${timeExpr} < ${p2}`;
  } else if (v.timeGrain && tc) {
    const tz = d.needsTz(tc.type) ? p.add(layer.calendar.timezone, 'text', 'timezone') : '';
    select.push(
      `${d.truncate(v.timeGrain as DialectGrain, d.localTime(timeExpr, tc.type, tz), layer.calendar)} AS "period"`,
    );
  }
  const leafSql = (name: string, windowCond?: string): string => {
    const m = layer.metrics[name] as AggregateMetric;
    const en = ent(m.entity);
    const own = filtersOf(name).filter((f) => !common.some((c) => sameFilter(f, c)));
    const cond = own.map((f) => filterSql(col(en, f.column), f, null, p, `${name} filter`));
    if (windowCond) cond.push(windowCond);
    const expr =
      m.expr !== null ? exprSql(m.expr, en) : m.agg === 'count_distinct' ? col(en, en.primaryKey[0] as string) : null;
    let s = d.aggregate(m.agg, expr, cond.length > 0 ? cond.join(' AND ') : null, m.agg === 'count_distinct');
    if (m.scale && 'divideBy' in m.scale) s = `(${s})::numeric / ${num(m.scale.divideBy)}`;
    if (m.scale && 'multiplyBy' in m.scale) s = `(${s})::numeric * ${num(m.scale.multiplyBy)}`;
    return s;
  };
  for (const name of v.metrics) {
    const m = layer.metrics[name]!;
    if (compareMode) {
      const exprOf = (win: string) =>
        m.type === 'aggregate'
          ? leafSql(name, win)
          : d.safeDivide(leafSql(m.numerator, win), leafSql(m.denominator, win), m.multiplyBy);
      select.push(`${exprOf(curWin)} AS ${d.ident(name)}`);
      select.push(`${exprOf(prevWin)} AS ${d.ident(`${name}__previous`)}`);
    } else {
      const s =
        m.type === 'aggregate'
          ? leafSql(name)
          : d.safeDivide(leafSql(m.numerator), leafSql(m.denominator), m.multiplyBy);
      select.push(`${s} AS ${d.ident(name)}`);
    }
  }

  // WHERE: tenant, base filters, common metric filters, time, request filters.
  const where: string[] = [];
  if (layer.tenancy.mode === 'shared_rls')
    for (const e of joined) {
      const en = ent(e);
      if (en.tenantScope === 'tenant' && en.tenantColumn)
        where.push(d.tenantPredicate(col(en, en.tenantColumn), layer.tenancy.setting, layer.tenancy.keyType));
    }
  for (const e of joined)
    for (const f of ent(e).baseFilters) where.push(filterSql(col(ent(e), f.column), f, null, p, `${e} base filter`));
  const baseEnt = ent(metricEntity(layer, layer.metrics[leaves[0]!]!) as string);
  for (const f of common) where.push(filterSql(col(baseEnt, f.column), f, null, p, 'metric filter'));
  if (compareMode) {
    where.push(`((${curWin}) OR (${prevWin}))`);
  } else if (v.time && tc) {
    const cast = d.timeCast(tc.type);
    where.push(`${timeExpr} >= ${p.add(v.time.fromParam, cast, 'from (inclusive)')}`);
    where.push(`${timeExpr} < ${p.add(v.time.toExclusiveParam, cast, 'to (exclusive)')}`);
  }
  for (const f of v.filters) {
    const dim = layer.dimensions[f.dimension]!;
    where.push(filterSql(dimExpr(dim), f, DIM_CAST[dim.dataType], p, dim.label));
  }

  // GROUP BY / ORDER BY ordinals: dimensions, then period, then metrics.
  const groupCount = dimCount + (v.timeGrain ? 1 : 0);
  const groupPos = Array.from({ length: groupCount }, (_, i) => i + 1);
  const limit = v.limit ?? (groupCount > 0 ? opts.maxRows : null);
  let sql: string;
  if (compareMode) {
    const innerSql = [
      `SELECT ${select.join(',\n       ')}`,
      `FROM ${d.table(base.table.schema, base.table.name)} AS ${base.alias}`,
      ...joinSql,
      where.length > 0 ? `WHERE ${where.join('\n  AND ')}` : '',
      dimCount > 0 ? `GROUP BY ${groupPos.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const outerSelect: string[] = [
      ...v.dimensions.map((x) => `q.${d.ident(x)} AS ${d.ident(x)}`),
      ...v.metrics.flatMap((m) => {
        const curCol = `q.${d.ident(m)}`;
        const prevCol = `q.${d.ident(`${m}__previous`)}`;
        const metric = layer.metrics[m]!;
        const chg =
          metric.type === 'ratio'
            ? `(${curCol} - ${prevCol})`
            : `((${curCol} - ${prevCol})::numeric * 100.0 / NULLIF((${prevCol})::numeric, 0))`;
        return [
          `${curCol} AS ${d.ident(m)}`,
          `${prevCol} AS ${d.ident(`${m}__previous`)}`,
          `${chg} AS ${d.ident(`${m}__change`)}`,
        ];
      }),
    ];
    let outerOrder: string[] = [];
    if (v.orderBy) {
      const pos =
        v.orderBy.by === 'metric'
          ? dimCount + v.metrics.indexOf(v.orderBy.name) * 3 + 1
          : v.dimensions.indexOf(v.orderBy.name) + 1;
      outerOrder = [
        `${pos} ${v.orderBy.direction.toUpperCase()} NULLS LAST`,
        ...groupPos.filter((g) => g !== pos).map((g) => `${g} ASC`),
      ];
    } else if (dimCount > 0) {
      outerOrder = [`${dimCount + 1} DESC NULLS LAST`, ...groupPos.map((g) => `${g} ASC`)];
    }
    sql = [
      `SELECT ${outerSelect.join(',\n       ')}`,
      `FROM (\n${innerSql}\n) AS q`,
      outerOrder.length > 0 ? `ORDER BY ${outerOrder.join(', ')}` : '',
      limit !== null ? d.limit(p.add(limit, 'int', 'row limit')) : '',
    ]
      .filter(Boolean)
      .join('\n');
  } else {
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

    sql = [
      `SELECT ${select.join(',\n       ')}`,
      `FROM ${d.table(base.table.schema, base.table.name)} AS ${base.alias}`,
      ...joinSql,
      where.length > 0 ? `WHERE ${where.join('\n  AND ')}` : '',
      groupCount > 0 ? `GROUP BY ${groupPos.join(', ')}` : '',
      order.length > 0 ? `ORDER BY ${order.join(', ')}` : '',
      limit !== null ? d.limit(p.add(limit, 'int', 'row limit')) : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const columns: Column[] = [
    ...v.dimensions.map((x): Column => {
      const dim = layer.dimensions[x]!;
      return {
        key: x,
        label: dim.label,
        kind: 'dimension',
        dataType:
          dim.dataType === 'string'
            ? 'string'
            : dim.dataType === 'date'
              ? 'date'
              : dim.dataType === 'integer'
                ? 'number'
                : 'string',
        unit: null,
        decimals: null,
        ...(dim.valueLabels ? { valueLabels: dim.valueLabels } : {}),
      };
    }),
    ...(v.timeGrain
      ? [
          {
            key: 'period',
            label: PERIOD_LABEL[v.timeGrain] as string,
            kind: 'period',
            dataType: 'date',
            unit: null,
            decimals: null,
          } as Column,
        ]
      : []),
    ...v.metrics.flatMap((m): Column[] => {
      const metric = layer.metrics[m]!;
      if (compareMode && v.compareTime) {
        return [
          {
            key: m,
            label: metric.label,
            kind: 'measure',
            dataType: 'number',
            unit: metric.unit,
            decimals: metric.decimals,
          },
          {
            key: `${m}__previous`,
            label: `${metric.label} (${v.compareTime.label})`,
            kind: 'measure',
            dataType: 'number',
            unit: metric.unit,
            decimals: metric.decimals,
          },
          {
            key: `${m}__change`,
            label: 'Change',
            kind: 'measure',
            dataType: 'number',
            unit: metric.type === 'ratio' ? 'pp' : '%',
            decimals: 1,
            changeKind: metric.type === 'ratio' ? 'points' : 'percent',
          },
        ];
      }
      return [
        {
          key: m,
          label: metric.label,
          kind: 'measure',
          dataType: 'number',
          unit: metric.unit,
          decimals: metric.decimals,
        },
      ];
    }),
  ];
  return { sql, params: p.values, displayParams: p.display, columns, explanation: explain(v, loaded) };
}

/** Distinct values of one dimension for the current tenant (01 §10.4); tenant and base filters applied. */
export function compileAllowedValues(
  loaded: LoadedLayer,
  dimension: string,
  dialect: Dialect = postgresDialect,
): { sql: string; params: unknown[] } {
  const d = dialect;
  const { layer } = loaded;
  const dim = Object.hasOwn(layer.dimensions, dimension) ? layer.dimensions[dimension] : undefined;
  if (!dim) throw new Error(`unknown dimension ${dimension}`);
  const e = layer.entities[dim.entity] as Entity;
  const col = (c: string) => `${e.alias}.${d.ident(c)}`;
  const params: unknown[] = [];
  const cols = dimensionColumns(dim).map(col);
  let c = cols[0] as string;
  if (dim.columns) {
    params.push(dim.separator ?? ' ');
    c = d.concat(d.param(1, 'text'), cols);
  } else if (needsTextCast(loaded.columnTypes?.get(`${dim.entity}.${dim.column}`))) c = `${c}::text`;
  const where = cols.map((x) => `${x} IS NOT NULL`);
  if (layer.tenancy.mode === 'shared_rls' && e.tenantScope === 'tenant' && e.tenantColumn)
    where.unshift(d.tenantPredicate(col(e.tenantColumn), layer.tenancy.setting, layer.tenancy.keyType));
  for (const f of e.baseFilters) {
    if (f.op === 'is_null') where.push(`${col(f.column)} IS NULL`);
    else if (f.op === 'is_not_null') where.push(`${col(f.column)} IS NOT NULL`);
    else {
      params.push(f.op === 'eq' ? f.values?.[0] : f.values);
      const cast = castOf(f.values?.[0]);
      const ph = d.param(params.length, f.op === 'eq' ? cast : `${cast}[]`);
      where.push(
        f.op === 'eq'
          ? `${col(f.column)} = ${ph}`
          : f.op === 'in'
            ? `${col(f.column)} = ANY(${ph})`
            : `${col(f.column)} <> ALL(${ph})`,
      );
    }
  }
  return {
    sql: `SELECT DISTINCT ${c} AS "v" FROM ${d.table(e.table.schema, e.table.name)} AS ${e.alias} WHERE ${where.join(' AND ')} ORDER BY 1 LIMIT 201`,
    params,
  };
}

/** 11 §2.4: runtime uniqueness check for a `verifyUnique: true` join, per (source, tenant). */
export function compileVerifyUnique(
  loaded: LoadedLayer,
  joinName: string,
  dialect: Dialect = postgresDialect,
): { sql: string; params: unknown[] } {
  const d = dialect;
  const { layer } = loaded;
  const j = layer.joins.find((x) => x.name === joinName);
  if (!j) throw new Error(`unknown join ${joinName}`);
  const to = layer.entities[j.to] as Entity;
  const p = new Params(d);
  const col = (c: string) => `${to.alias}.${d.ident(c)}`;
  const where: string[] = [];
  if (layer.tenancy.mode === 'shared_rls' && to.tenantScope === 'tenant' && to.tenantColumn)
    where.push(d.tenantPredicate(col(to.tenantColumn), layer.tenancy.setting, layer.tenancy.keyType));
  for (const f of to.baseFilters) where.push(filterSql(col(f.column), f, null, p, `${j.to} base filter`));
  const groupCols = j.on.map((c) => col(c.toColumn)).join(', ');
  const sql = [
    'SELECT 1',
    `FROM ${d.table(to.table.schema, to.table.name)} AS ${to.alias}`,
    where.length > 0 ? `WHERE ${where.join('\n  AND ')}` : '',
    `GROUP BY ${groupCols}`,
    'HAVING COUNT(*) > 1',
    'LIMIT 1',
  ]
    .filter(Boolean)
    .join('\n');
  return { sql, params: p.values };
}
