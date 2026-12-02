import type { CalendarSpec, KeyType, TimeColumnType } from '../types.js';

export type Agg = 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';
export type DialectGrain = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'fiscal_quarter' | 'fiscal_year';

/**
 * Every database-specific string the compiler and broker emit (docs/build/11 §5).
 * Values never pass through here as text: they are always bind parameters.
 */
export interface Dialect {
  readonly id: 'postgresql';
  readonly capabilities: {
    aggregateFilter: boolean;
    rowLevelSecurity: boolean;
    transactionReadOnly: boolean;
    explainJson: boolean;
  };
  /** Quoted identifier; rejects names failing the layer identifier regex. */
  ident(name: string): string;
  table(schema: string | null, name: string): string;
  param(index: number, cast: string): string;
  /** The cast for a range bound on a time column of this type. */
  timeCast(t: TimeColumnType): string;
  /** The column as local wall time in the layer zone (11 §6.1). */
  localTime(col: string, t: TimeColumnType, tzParam: string): string;
  /** Whether localTime() uses the time-zone parameter. */
  needsTz(t: TimeColumnType): boolean;
  /** A date-typed expression truncating local time to a grain (11 §6.3). */
  truncate(grain: DialectGrain, localExpr: string, cal: CalendarSpec): string;
  /** An aggregate, with an optional condition as FILTER or CASE (11 §6.4). */
  aggregate(agg: Agg, expr: string | null, condition: string | null, distinct: boolean): string;
  safeDivide(num: string, den: string, multiplyBy: number): string;
  limit(param: string): string;
  /** The explicit tenant predicate (the setting name is validated at load). */
  tenantPredicate(col: string, setting: string, keyType: KeyType): string;
  concat(sepParam: string, cols: string[]): string;
  // broker side
  beginReadOnly(): string;
  setTenant(settingParam: string, keyParam: string): string;
  statementTimeout(ms: number): string;
  explain(sql: string): string;
  /** Introspection queries; each takes $1 = text[] of schema names (12 §2.2). */
  catalogQueries: { columns: string; tables: string };
}
