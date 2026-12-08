export type PlanStatus = 'pending' | 'approved' | 'rejected';

export interface AdminPlanItem {
  id: string;
  question: string;
  status: PlanStatus;
  sourceId: string;
  layerVersion: string;
  policyVersion: string;
  plannerOutput: unknown;
  hits: number;
  fromRun: string | null;
}

export interface AdminFeedbackItem {
  runId: string;
  question: string | null;
  outcome: string | null;
  rating: 'up' | 'down';
  comment: string | null;
  at: string;
}

export interface HealthResponse {
  status: 'ok' | 'degraded' | 'down';
  checks: {
    coreDb: 'ok' | 'down';
    sources: Record<string, { status: string; layerVersion: string | null }>;
    llm: 'reachable' | 'unreachable' | 'not_checked';
  };
}

export interface PackConfigProperty {
  type?: 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  default?: string | number | boolean;
  enum?: string[];
}

export interface PackAdminItem {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  sku: string;
  permissions: {
    connections: string[];
    egress: string[];
    oauth?: string[];
    executor?: boolean;
  };
  configSchema: {
    type: 'object';
    properties?: Record<string, PackConfigProperty>;
  };
  config: Record<string, string | number | boolean>;
}

export interface LayerReviewItem {
  sourceId: string;
  layerId: string;
  version: string;
  approved: boolean;
  approvedBy: string | null;
  entities: number;
  metrics: number;
  dimensions: number;
  sensitiveColumns: number;
  needsDecisionCount: number;
}

export interface AuditTraceEntry {
  seq: number;
  at: string;
  actor: string;
  action: string;
  runId: string | null;
  policyDecision: 'allow' | 'deny' | null;
  planCache: 'hit' | 'miss' | null;
  tainted: boolean;
}

export interface EvalSummaryItem {
  dataset: string;
  model: string;
  accuracyPct: number;
  coveragePct: number;
  wrongRatePct: number;
  refusalPrecisionPct: number;
  followUpPct: number;
}

export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
}
