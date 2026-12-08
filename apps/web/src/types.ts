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
