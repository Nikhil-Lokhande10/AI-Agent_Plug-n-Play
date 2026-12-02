import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Catalog, fixedClock } from '@wingman/shared';
import { parse, stringify } from 'yaml';
import { type LoadedLayer, type PlannerQuery, parseSemanticLayer } from '../src/index.js';

export const LAYER_PATH = join(import.meta.dirname, '..', '..', '..', 'deploy', 'dev', 'semantic', 'demo-ops.yaml');
export const LAYER_TEXT = readFileSync(LAYER_PATH, 'utf8');
export const CLOCK = fixedClock('2026-11-15T10:00:00+05:30');

const TS = 'timestamp with time zone';
const TABLES: Record<string, Record<string, string>> = {
  operators: { id: 'uuid', name: 'text', home_state: 'text' },
  pilots: {
    id: 'uuid',
    operator_id: 'uuid',
    name: 'text',
    home_district: 'text',
    joined_on: 'date',
    active: 'boolean',
  },
  drones: {
    id: 'uuid',
    operator_id: 'uuid',
    serial: 'text',
    model: 'text',
    category: 'text',
    commissioned_on: 'date',
    status: 'text',
  },
  flights: {
    id: 'uuid',
    operator_id: 'uuid',
    drone_id: 'uuid',
    pilot_id: 'uuid',
    started_at: TS,
    ended_at: TS,
    duration_min: 'numeric',
    distance_km: 'numeric',
    district: 'text',
    mission_type: 'text',
    status: 'text',
  },
  spray_jobs: {
    id: 'uuid',
    operator_id: 'uuid',
    flight_id: 'uuid',
    crop: 'text',
    chemical: 'text',
    planned_area_ha: 'numeric',
    sprayed_area_ha: 'numeric',
    overlap_area_ha: 'numeric',
    litres_used: 'numeric',
  },
  incidents: {
    id: 'uuid',
    operator_id: 'uuid',
    flight_id: 'uuid',
    occurred_at: TS,
    severity: 'text',
    category: 'text',
    notes: 'text',
  },
  maintenance_events: {
    id: 'uuid',
    operator_id: 'uuid',
    drone_id: 'uuid',
    performed_on: 'date',
    kind: 'text',
    cost_inr: 'numeric',
    downtime_hours: 'numeric',
  },
};

/** The demo_ops catalog as the broker would read it (02 §1.1), RLS enabled and forced. */
export function demoCatalog(): Catalog {
  return {
    columns: Object.entries(TABLES).flatMap(([table, cols]) =>
      Object.entries(cols).map(([column, dataType]) => ({ schema: 'ops', table, column, dataType })),
    ),
    tables: Object.keys(TABLES).map((table) => ({
      schema: 'ops',
      table,
      kind: 'r',
      rlsEnabled: true,
      rlsForced: true,
      uniqueKeys: [['id']],
    })),
  };
}

export const demoLayer = (): LoadedLayer => parseSemanticLayer(LAYER_TEXT, demoCatalog());

/** Load the demo layer after mutating its parsed YAML. */
export function mutatedLayer(mutate: (y: Record<string, any>) => void, catalog = demoCatalog()): LoadedLayer {
  const y = parse(LAYER_TEXT);
  mutate(y);
  return parseSemanticLayer(stringify(y), catalog);
}

/** A planner query with omitted fields padded to null / []. */
export const q = (p: Partial<PlannerQuery> & { metrics: string[] }): PlannerQuery => ({
  dimensions: [],
  filters: [],
  timeRange: null,
  timeGrain: null,
  compare: null,
  orderBy: null,
  limit: null,
  ...p,
});
export const rel = (token: string, n: number | null = null) =>
  ({ type: 'relative', token, n, from: null, to: null }) as PlannerQuery['timeRange'];
export const abs = (from: string, to: string) =>
  ({ type: 'absolute', token: null, n: null, from, to }) as PlannerQuery['timeRange'];

/** Allowed values as krishi would see them. */
export const KRISHI_VALUES: Record<string, string[]> = {
  district: ['Ahmednagar', 'Jalgaon', 'Nashik'],
  mission_type: ['spray', 'survey', 'surveillance', 'training'],
  flight_status: ['aborted', 'completed', 'failed'],
  drone_model: ['Krishak 10L', 'Krishak 16L', 'Nigrani Q4', 'Sarvekshan S2'],
  drone_category: ['agri', 'survey', 'surveillance'],
  pilot_name: ['Aarav Deshmukh', 'Sagar Kulkarni', 'ZZSENTINEL Pilot'],
  crop: ['cotton', 'gram', 'grapes', 'onion', 'paddy', 'soybean', 'sugarcane', 'wheat'],
  chemical: ['Azoxystrobin', 'Mancozeb'],
  incident_severity: ['critical', 'major', 'minor'],
  incident_category: ['battery', 'collision', 'gps', 'hard_landing', 'link_loss', 'other'],
  maintenance_kind: ['inspection', 'repair', 'scheduled'],
};
export const krishiValues = async (d: string) => ({ open: false as const, values: KRISHI_VALUES[d] ?? [] });
