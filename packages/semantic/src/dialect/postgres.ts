import { weekOffset } from '../calendar.js';
import type { CalendarSpec, KeyType, TimeColumnType } from '../types.js';
import type { Agg, Dialect, DialectGrain } from './types.js';

const IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/;
// Fixed lookup tables: the only literal text the compiler emits (01 §9.1 rule 3, 11 §6.3).
const AGG: Record<Agg, string> = {
  count: 'COUNT',
  count_distinct: 'COUNT',
  sum: 'SUM',
  avg: 'AVG',
  min: 'MIN',
  max: 'MAX',
};
const GRAIN: Record<string, string> = {
  day: "'day'",
  week: "'week'",
  month: "'month'",
  quarter: "'quarter'",
  year: "'year'",
};
const DAYS = [
  '',
  " + interval '1 days'",
  " + interval '2 days'",
  " + interval '3 days'",
  " + interval '4 days'",
  " + interval '5 days'",
  " + interval '6 days'",
];
const MONTHS = Array.from({ length: 12 }, (_, k) => `interval '${k} months'`);
const KEY_CAST: Record<KeyType, string> = { uuid: 'uuid', text: 'text', bigint: 'bigint' };
const TIME_CAST: Record<TimeColumnType, string> = {
  timestamptz: 'timestamptz',
  timestamp_local: 'timestamp',
  timestamp_utc: 'timestamp',
  date: 'date',
  epoch_s: 'bigint',
  epoch_ms: 'bigint',
};

export const postgresDialect: Dialect = {
  id: 'postgresql',
  capabilities: { aggregateFilter: true, rowLevelSecurity: true, transactionReadOnly: true, explainJson: true },
  ident(name) {
    if (!IDENT.test(name)) throw new Error(`invalid identifier ${JSON.stringify(name)}`);
    return `"${name.replace(/"/g, '""')}"`;
  },
  table(schema, name) {
    return schema === null ? this.ident(name) : `${this.ident(schema)}.${this.ident(name)}`;
  },
  param: (index, cast) => `$${index}::${cast}`,
  timeCast: (t) => TIME_CAST[t],
  localTime(col, t, tzParam) {
    if (t === 'timestamptz') return `(${col} AT TIME ZONE ${tzParam})`;
    if (t === 'timestamp_local') return col;
    if (t === 'timestamp_utc') return `((${col} AT TIME ZONE 'UTC') AT TIME ZONE ${tzParam})`;
    if (t === 'date') return `${col}::timestamp`;
    if (t === 'epoch_s') return `(to_timestamp(${col}) AT TIME ZONE ${tzParam})`;
    return `(to_timestamp(${col} / 1000.0) AT TIME ZONE ${tzParam})`;
  },
  needsTz: (t) => t !== 'timestamp_local' && t !== 'date',
  truncate(grain: DialectGrain, l: string, cal: CalendarSpec) {
    if (grain === 'week') {
      const o = weekOffset(cal.weekStart);
      return o === 0
        ? `(date_trunc('week', ${l}))::date`
        : `(date_trunc('week', ${l}${DAYS[o]})${(DAYS[o] as string).replace('+', '-')})::date`;
    }
    if (grain === 'fiscal_quarter' || grain === 'fiscal_year') {
      const k = cal.fiscalYearStartMonth - 1;
      const g = grain === 'fiscal_quarter' ? "'quarter'" : "'year'";
      return k === 0
        ? `(date_trunc(${g}, ${l}))::date`
        : `(date_trunc(${g}, ${l} - ${MONTHS[k]}) + ${MONTHS[k]})::date`;
    }
    return `(date_trunc(${GRAIN[grain]}, ${l}))::date`;
  },
  aggregate(agg, expr, condition, distinct) {
    const e = expr ?? '*';
    const d = distinct ? 'DISTINCT ' : '';
    if (condition === null) return `${AGG[agg]}(${d}${e})`;
    if (this.capabilities.aggregateFilter) return `${AGG[agg]}(${d}${e}) FILTER (WHERE ${condition})`;
    return `${AGG[agg]}(${d}CASE WHEN ${condition} THEN ${expr ?? '1'} END)`;
  },
  safeDivide: (num, den, k) => `((${num})::numeric * ${k} / NULLIF((${den})::numeric, 0))`,
  limit: (p) => `LIMIT ${p}`,
  tenantPredicate: (col, setting, keyType) => `${col} = current_setting('${setting}')::${KEY_CAST[keyType]}`,
  concat: (sepParam, cols) => `concat_ws(${sepParam}, ${cols.join(', ')})`,
  beginReadOnly: () => 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
  setTenant: (settingParam, keyParam) => `SELECT set_config(${settingParam}, ${keyParam}, true)`,
  statementTimeout: (ms) => `SET LOCAL statement_timeout = '${Math.trunc(ms)}ms'`,
  explain: (sql) => `EXPLAIN (FORMAT JSON) ${sql}`,
  catalogQueries: {
    columns: `SELECT c.table_schema AS schema, c.table_name AS "table", c.column_name AS "column",
        CASE WHEN c.data_type = 'USER-DEFINED' AND t.typtype = 'e' THEN 'enum' ELSE c.data_type END AS "dataType"
      FROM information_schema.columns c
      LEFT JOIN pg_type t ON t.typname = c.udt_name AND t.typnamespace = (SELECT oid FROM pg_namespace WHERE nspname = c.udt_schema)
      WHERE c.table_schema = ANY($1) ORDER BY 1, 2, c.ordinal_position`,
    tables: `SELECT n.nspname AS schema, c.relname AS "table", c.relkind::text AS kind,
        c.relrowsecurity AS "rlsEnabled", c.relforcerowsecurity AS "rlsForced",
        COALESCE((SELECT json_agg(u.cols) FROM (
          SELECT (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum) AS cols
          FROM pg_index i WHERE i.indrelid = c.oid AND (i.indisunique OR i.indisprimary) AND i.indpred IS NULL AND i.indexprs IS NULL) u), '[]') AS "uniqueKeys"
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname = ANY($1)`,
  },
};

/** The same dialect without FILTER: conditional aggregates use CASE (11 §6.4), as MySQL and SQL Server need. */
export const postgresCaseDialect: Dialect = {
  ...postgresDialect,
  capabilities: { ...postgresDialect.capabilities, aggregateFilter: false },
};
