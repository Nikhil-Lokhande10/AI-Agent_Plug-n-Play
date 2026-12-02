import type { SemanticLayer, Status } from '@wingman/semantic';

export type ColumnClass = 'excluded' | 'sensitive' | 'open';

export interface ClassifiedColumn {
  classification: ColumnClass;
  reasons: string[];
}

export interface IntrospectedColumn {
  name: string;
  /** Formatted SQL type with typmod, e.g. character varying(45), numeric(5,2). */
  sqlType: string;
  /** Normalized type matching semantic catalog (e.g. text, character varying, integer, numeric, enum, ARRAY). */
  dataType: string;
  typmod: number;
  nullable: boolean;
  defaultExpr: string | null;
  comment: string | null;
  enumLabels: string[] | null;
}

export interface IntrospectedFk {
  name: string;
  columns: {
    fromColumn: string;
    toSchema: string;
    toTable: string;
    toColumn: string;
  }[];
  nullable: boolean;
}

export interface IntrospectedIndex {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
}

export interface IntrospectedPolicy {
  name: string;
  command: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'ALL';
}

export interface TablePrivileges {
  select: boolean;
  insert: boolean;
  update: boolean;
  delete: boolean;
}

export interface IntrospectedTable {
  schema: string;
  name: string;
  /** r table, p partitioned table, v view, m materialized view, f foreign table */
  kind: 'r' | 'p' | 'v' | 'm' | 'f';
  owner: string;
  rlsEnabled: boolean;
  rlsForced: boolean;
  reloptions: string[];
  partitionParent: { schema: string; name: string } | null;
  partitionChildren: { schema: string; name: string }[];
  comment: string | null;
  tuplesEstimate: number;
  columns: IntrospectedColumn[];
  primaryKey: string[];
  uniqueKeys: string[][];
  foreignKeys: IntrospectedFk[];
  indexes: IntrospectedIndex[];
  /** Policy names and commands only; never policy expressions (12 §2.2). */
  policies: IntrospectedPolicy[];
  privileges: TablePrivileges;
}

export interface ExcludedRelation {
  schema: string;
  name: string;
  kind: string;
  reason: string;
}

export interface IntrospectedCatalog {
  version: 1;
  server: { version: string };
  database: { timezone: string; extensions: string[] };
  schemas: string[];
  tables: IntrospectedTable[];
  excluded: ExcludedRelation[];
}

export interface ColumnProfile {
  nullFraction: number;
  nonNullCount: number;
  distinctCount: number | null;
  distinctSampled: boolean;
  min: string | null;
  max: string | null;
  avgLength: number | null;
  /** Sampled counts per pattern name; never stores values (12 §2.3, §2.5). */
  patternHits: Record<string, number>;
  sampleRowCount: number;
  epochKind: 'epoch_s' | 'epoch_ms' | null;
}

export interface TableProfile {
  rowCount: number;
  estimated: boolean;
  sampleRows: number;
  columns: Record<string, ColumnProfile>;
}

export interface DatabaseProfile {
  version: 1;
  tenancy: 'single' | 'shared_rls';
  tenant: string | null;
  sampleLimit: number;
  sampleMethod: 'first_n_deterministic';
  tables: Record<string, TableProfile>;
}

export interface SourceAddOptions {
  id: string;
  name?: string | undefined;
  dialect: 'postgresql';
  urlEnv: string;
  confidential?: boolean | undefined;
  trial?: boolean | undefined;
  tenancy?: 'single' | 'shared_rls' | undefined;
  home: string;
  deployDir: string;
  env?: Record<string, string | undefined> | undefined;
}

export interface DraftOptions {
  sourceId: string;
  tenantColumn?: string | undefined;
  version?: string | undefined;
}

export interface DraftSummary {
  entities: number;
  joins: number;
  metrics: number;
  dimensions: number;
  excludedColumns: number;
  sensitiveColumns: number;
  needsDecision: number;
}

export interface DraftResult {
  yamlText: string;
  layer: SemanticLayer;
  summary: DraftSummary;
  classifications: Record<string, Record<string, ClassifiedColumn>>;
  excludedColumnsUsed: Set<string>;
}

export type LintSeverity = 'error' | 'warning' | 'note';

export interface LintFinding {
  severity: LintSeverity;
  code: string;
  path: string;
  message: string;
}

export interface LintResult {
  ok: boolean;
  errors: LintFinding[];
  warnings: LintFinding[];
  notes: LintFinding[];
  needsDecisionCount: number;
}

export interface DiffChange {
  kind: 'calendar' | 'tenancy' | 'entity' | 'join' | 'metric' | 'dimension' | 'examples';
  name: string;
  change: 'added' | 'removed' | 'changed';
  details: string[];
}

export interface ImpactedEvalItem {
  file: string;
  id: string;
  references: string[];
}

export interface DiffResult {
  changes: DiffChange[];
  impactedEvals: ImpactedEvalItem[];
}

export interface SourceCheckResult {
  sourceId: string;
  connectionOk: boolean;
  ok: boolean;
  roleCheck: {
    ok: boolean;
    failures: { code: string; detail: string }[];
    warnings: string[];
  } | null;
  lint: LintResult | null;
  verifyUnique: { join: string; tenant: string; ok: boolean; duplicates: number }[];
  missingAnalyze: string[];
  warnings: string[];
  errors: string[];
}

export interface LabellingCallLog {
  entity: string;
  prompt: string;
  attempts: number;
  ok: boolean;
}

export interface LabellingStats {
  attempted: number;
  succeeded: number;
  failed: number;
  calls: LabellingCallLog[];
}

export type ItemStatus = Status;
