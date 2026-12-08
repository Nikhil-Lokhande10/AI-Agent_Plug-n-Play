import type { Grain, OrderBy } from '@wingman/shared';

// ---- semantic layer schema v2 (docs/build/11 §2) ----

export type Expr =
  | { column: string }
  | { const: number }
  | { add: Expr[] }
  | { sub: [Expr, Expr] }
  | { mul: Expr[] }
  | { div: [Expr, Expr] };

export type Status = 'draft' | 'approved';
export type FilterOp = 'eq' | 'in' | 'not_in' | 'is_null' | 'is_not_null';
export interface ColumnFilter {
  column: string;
  op: FilterOp;
  values?: (string | number | boolean)[];
}
/** A metric's own condition (e.g. status = completed). */
export type MetricFilter = ColumnFilter;
/** An always-applied predicate on an entity (e.g. deleted_at is_null). */
export type BaseFilter = ColumnFilter;

interface MetricCommon {
  label: string;
  description: string;
  synonyms: string[];
  unit: string | null;
  decimals: number;
  timeBased: boolean;
  status: Status;
  overrideReason?: string;
}
export interface AggregateMetric extends MetricCommon {
  type: 'aggregate';
  entity: string;
  agg: 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';
  /** null only for count → count(*). */
  expr: Expr | null;
  filters?: MetricFilter[];
  scale?: { divideBy: number } | { multiplyBy: number } | null;
}
export interface RatioMetric extends MetricCommon {
  type: 'ratio';
  numerator: string;
  denominator: string;
  multiplyBy: number;
}
export type Metric = AggregateMetric | RatioMetric;

export const TIME_COLUMN_TYPES = [
  'timestamptz',
  'timestamp_local',
  'timestamp_utc',
  'date',
  'epoch_s',
  'epoch_ms',
] as const;
export type TimeColumnType = (typeof TIME_COLUMN_TYPES)[number];
export type EntityTime = { column: string; type: TimeColumnType } | { via: string } | null;
export interface Entity {
  table: { schema: string; name: string };
  alias: string;
  label: string;
  description: string;
  primaryKey: string[];
  tenantScope: 'tenant' | 'global' | null;
  tenantColumn: string | null;
  baseFilters: BaseFilter[];
  time: EntityTime;
  status: Status;
}
export interface Join {
  name: string;
  from: string;
  to: string;
  on: { fromColumn: string; toColumn: string }[];
  kind: 'many_to_one' | 'one_to_one';
  nullable: boolean;
  verifyUnique: boolean;
  status: Status;
}
export type DimensionType = 'string' | 'integer' | 'boolean' | 'date';
export interface Dimension {
  entity: string;
  /** Exactly one of `column` or `columns` (2–4 text columns joined by `separator`). */
  column?: string;
  columns?: string[];
  separator?: string;
  dataType: DimensionType;
  label: string;
  description: string;
  synonyms: string[];
  sensitive: boolean;
  maxValuesInPrompt: number;
  phrase: string;
  valueLabels?: Record<string, string>;
  nullLabel?: string;
  status: Status;
  overrideReason?: string;
}
export const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export interface CalendarSpec {
  timezone: string;
  weekStart: Weekday;
  fiscalYearStartMonth: number;
  fiscalYearLabel: 'start_end' | 'end_year';
}
export type KeyType = 'uuid' | 'text' | 'bigint';
export type Tenancy = { mode: 'single' } | { mode: 'shared_rls'; setting: string; keyType: KeyType };
export interface SemanticLayer {
  schemaVersion: 2;
  id: string;
  version: string;
  label: string;
  description: string;
  dialect: 'postgresql';
  status: Status;
  approvedBy: string | null;
  approvedAt: string | null;
  contentHash: string | null;
  calendar: CalendarSpec;
  tenancy: Tenancy;
  entities: Record<string, Entity>;
  joins: Join[];
  metrics: Record<string, Metric>;
  dimensions: Record<string, Dimension>;
  examples: string[];
}

/** A layer that passed load-time validation, with derived join paths. */
export interface LoadedLayer {
  layer: SemanticLayer;
  /** entity → entity → the unique path between them. */
  paths: Map<string, Map<string, Join[]>>;
  /** base entity → reachable dimension names. */
  reachable: Map<string, Set<string>>;
  /** Draft items skipped in dev mode (11 §2.2 LAYER_NOT_APPROVED). */
  skipped: string[];
  /** SQL type of every entity column, keyed "entity.column" ('enum' for enum types). */
  columnTypes?: Map<string, string>;
  /** Verified-unique joins disabled at runtime (11 §2.4). */
  disabledJoins?: Set<string>;
  /** Full reachable dimensions before disabling joins, for accurate refusal messages (11 §7.3). */
  allReachable?: Map<string, Set<string>>;
}

/** The SQL expression for a dimension's value: its column, or its columns joined. */
export const dimensionColumns = (d: Dimension): string[] => (d.columns ? d.columns : [d.column as string]);

// ---- planner output (01 §7.1) ----
export const RELATIVE_TOKENS = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'this_quarter',
  'last_quarter',
  'this_year',
  'last_year',
  'last_n_days',
  'last_n_months',
  'this_fiscal_quarter',
  'last_fiscal_quarter',
  'this_fiscal_year',
  'last_fiscal_year',
] as const;
export type RelativeToken = (typeof RELATIVE_TOKENS)[number];
export interface TimeRange {
  type: 'relative' | 'absolute';
  token: RelativeToken | null;
  n: number | null;
  from: string | null;
  to: string | null;
}
export interface RequestFilter {
  dimension: string;
  op: 'eq' | 'in' | 'not_in' | 'is_null' | 'is_not_null';
  values: string[];
}
export type CompareType = 'previous_period' | 'same_period_last_year';
export interface PlannerQuery {
  metrics: string[];
  dimensions: string[];
  filters: RequestFilter[];
  timeRange: TimeRange | null;
  timeGrain: Grain | null;
  compare: { type: CompareType } | null;
  orderBy: OrderBy | null;
  limit: number | null;
}
export interface PlannerOutput {
  kind: 'query' | 'clarify' | 'cannot_answer' | 'help' | 'general';
  query: PlannerQuery | null;
  clarification: { question: string; options: string[] } | null;
  reason: string | null;
}

export interface ResolvedTime {
  from: string; // YYYY-MM-DD, inclusive
  toExclusive: string; // YYYY-MM-DD
  fromParam: string;
  toExclusiveParam: string;
  label: string;
  columnType: TimeColumnType;
  kind: import('./calendar.js').RangeKind;
}
export interface ValidatedRequest {
  baseEntity: string;
  metrics: string[];
  dimensions: string[];
  filters: RequestFilter[]; // canonical values
  time: ResolvedTime | null;
  /** Human time label, also when time is null ("all time", "current"). */
  timeLabel: string;
  timeGrain: Grain | null;
  compare: { type: CompareType } | null;
  compareTime: ResolvedTime | null;
  orderBy: OrderBy | null;
  limit: number | null;
  notes: string[];
  /** The planner query with canonical values: stored as the conversation's last request. */
  canonical: PlannerQuery;
}
