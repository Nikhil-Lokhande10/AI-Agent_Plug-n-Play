import type {
  CellValue,
  Column,
  ConversationDetail,
  ConversationSummary,
  DisplayParam,
  Feedback,
  MeResponse,
  Outcome,
  ResultBlock,
  RunStatus,
  RuntimeEvent,
  SessionResponse,
  StartersResponse,
} from '@wingman/shared';

export type {
  CellValue,
  Column,
  ConversationDetail,
  ConversationSummary,
  DisplayParam,
  Feedback,
  MeResponse,
  Outcome,
  ResultBlock,
  RunStatus,
  RuntimeEvent,
  SessionResponse,
  StartersResponse,
};

export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  instance?: string;
}

export interface StepItem {
  runId: string;
  stepId: string;
  kind: 'plan' | 'tool';
  name: string;
  status: 'started' | 'ok' | 'error' | 'cancelled';
  durationMs: number | null;
}

export interface RunTimings {
  planMs: number;
  queryMs: number;
  totalMs: number;
}

export type GeoJsonGeometry =
  | { type: 'Point'; coordinates: [number, number] }
  | { type: 'MultiPoint'; coordinates: [number, number][] }
  | { type: 'LineString'; coordinates: [number, number][] }
  | { type: 'MultiLineString'; coordinates: [number, number][][] }
  | { type: 'Polygon'; coordinates: [number, number][][] }
  | { type: 'MultiPolygon'; coordinates: [number, number][][][] };

export interface GeoJsonFeature {
  type: 'Feature';
  id?: string | number;
  geometry: GeoJsonGeometry;
  properties?: Record<string, string | number | boolean | null>;
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
}

/** Additive T3.03 map block rendered with MapLibre GL JS and customer/offline tiles. */
export interface MapBlockData {
  type: 'map';
  datasetId?: string;
  title?: string;
  geojson: GeoJsonFeatureCollection;
  bounds?: [number, number, number, number];
}

export type ExtendedBlock = ResultBlock | MapBlockData | { type: string; [key: string]: unknown };

/** `GET /runtime/v1/models`. */
export interface ModelInfo {
  id: string;
  size: string | null;
  vision: boolean;
  default: boolean;
}

/** PC control (computer-use-v1). */
export interface PcDevice {
  id: string;
  name: string;
  createdAt: string;
  connected: boolean;
}
export interface PcApp {
  name: string;
  tier: 'view' | 'click' | 'full';
}
export interface PcAction {
  kind: string;
  x?: number;
  y?: number;
  text?: string;
  keys?: string[];
  app?: string;
  count?: number;
  button?: string;
}
export interface PcStep {
  n: number;
  action: PcAction;
  target: string | null;
  app: string | null;
  ok: boolean;
  error: string | null;
}
export interface PcConfirm {
  confirmationId: string;
  n: number;
  action: PcAction;
  target: string | null;
  app: string | null;
  effect: string;
  /** What the form on the screen holds: who a message goes to and what it says. */
  fields?: { name: string; value: string }[];
  expiresAt: string;
}
export type PcOutcome = 'completed' | 'stopped' | 'limit' | 'refused' | 'failed' | 'handback';
export type PcEvent =
  | { event: 'cu.started'; data: { sessionId: string; model: string } }
  | { event: 'cu.step'; data: PcStep }
  | { event: 'cu.rejected'; data: { n: number; reason: string } }
  | { event: 'cu.confirm'; data: PcConfirm }
  | { event: 'cu.done'; data: { outcome: PcOutcome; reason: string; steps: number } };
/** One PC task as the chat shows it. Lives in this tab only; the audit log is the record. */
export interface PcTask {
  id: string;
  goal: string;
  device: string;
  /** Number of chat turns before it, so it keeps its place in the thread. */
  after: number;
  steps: PcStep[];
  confirm: PcConfirm | null;
  done: { outcome: PcOutcome; reason: string } | null;
}

export interface UiTurn {
  runId: string;
  question: string | null;
  createdAt: string;
  finishedAt: string | null;
  status: RunStatus;
  outcome: Outcome | null;
  blocks: ExtendedBlock[];
  feedback: Feedback | null;
  steps?: StepItem[];
  timings?: RunTimings;
}

export interface ConnectionItem {
  id: string;
  name: string;
  scopes: string[];
  connected: boolean;
}

export interface DevTenantInfo {
  slug: string;
  name: string;
  locale: string;
  source: string;
}

export interface ConfirmationDecisionResponse {
  status: string;
  blocks: ResultBlock[];
}
