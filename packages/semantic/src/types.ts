import type { Grain, OrderBy } from '@wingman/shared';

export type Expr =
  | { column: string }
  | { const: number }
  | { add: Expr[] }
  | { sub: [Expr, Expr] }
  | { mul: Expr[] }
  | { div: [Expr, Expr] };

export interface MetricFilter {
  column: string;
  op: 'eq' | 'in' | 'not_in';
  values: (string | number | boolean)[];
}

interface MetricCommon {
  label: string;
  description: string;
  synonyms: string[];
  unit: string | null;
  decimals: number;
  timeBased: boolean;
}
export interface AggregateMetric extends MetricCommon {
  type: 'aggregate';
  entity: string;
  agg: 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';
  expr: Expr;
  filters?: MetricFilter[];
  scale?: { divideBy: number } | { multiplyBy: number };
}
export interface RatioMetric extends MetricCommon {
  type: 'ratio';
  numerator: string;
  denominator: string;
  multiplyBy: number;
}
export type Metric = AggregateMetric | RatioMetric;

export type EntityTime = { column: string; type: 'timestamptz' | 'date' } | { via: string } | null;
export interface Entity {
  schema: string;
  table: string;
  alias: string;
  primaryKey: string;
  tenantColumn: string | null;
  time: EntityTime;
}
export interface Join {
  from: string;
  to: string;
  fromColumn: string;
  toColumn: string;
  kind: 'many_to_one';
  nullable: boolean;
}
export interface Dimension {
  entity: string;
  column: string;
  dataType: 'string';
  label: string;
  description: string;
  synonyms: string[];
  sensitive: boolean;
  maxValuesInPrompt: number;
  phrase: string;
}
export type TenantType = 'uuid' | 'text' | 'bigint';
export interface SemanticLayer {
  version: string;
  dialect: 'postgresql';
  timezone: string;
  weekStart: 'monday';
  tenant: { setting: 'app.tenant'; type: TenantType };
  entities: Record<string, Entity>;
  joins: Join[];
  metrics: Record<string, Metric>;
  dimensions: Record<string, Dimension>;
}

/** A layer that passed load-time validation, with derived join paths. */
export interface LoadedLayer {
  layer: SemanticLayer;
  /** entity → entity → the unique many-to-one path between them. */
  paths: Map<string, Map<string, Join[]>>;
  /** base entity → reachable dimension names. */
  reachable: Map<string, Set<string>>;
}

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
  op: 'eq' | 'in' | 'not_in';
  values: string[];
}
export interface PlannerQuery {
  metrics: string[];
  dimensions: string[];
  filters: RequestFilter[];
  timeRange: TimeRange | null;
  timeGrain: Grain | null;
  orderBy: OrderBy | null;
  limit: number | null;
}
export interface PlannerOutput {
  kind: 'query' | 'clarify' | 'cannot_answer' | 'help';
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
  columnType: 'timestamptz' | 'date';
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
  orderBy: OrderBy | null;
  limit: number | null;
  notes: string[];
  /** The planner query with canonical values: stored as the conversation's last request. */
  canonical: PlannerQuery;
}
