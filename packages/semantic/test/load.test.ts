import { describe, expect, it } from 'vitest';
import { loadSemanticLayer, parseSemanticLayer, SemanticLoadError } from '../src/index.js';
import { demoCatalog, demoLayer, LAYER_PATH, LAYER_TEXT, mutatedLayer } from './helpers.js';

const codes = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    if (e instanceof SemanticLoadError) return [...new Set(e.issues.map((i) => i.code))];
    throw e;
  }
  return [];
};

describe('semantic layer loader', () => {
  it('loads the demo layer from disk', () => {
    const l = loadSemanticLayer(LAYER_PATH, demoCatalog());
    expect(l.layer.version).toBe('2026-12-01.1');
    expect(Object.keys(l.layer.metrics)).toHaveLength(21);
  });

  it('derives the reachability table of 02 §3', () => {
    const r = demoLayer().reachable;
    const flights = ['district', 'mission_type', 'flight_status', 'drone_model', 'drone_category', 'pilot_name'];
    const set = (e: string) => [...(r.get(e) ?? [])].sort();
    expect(set('flights')).toEqual([...flights].sort());
    expect(set('spray_jobs')).toEqual(['crop', 'chemical', ...flights].sort());
    expect(set('incidents')).toEqual(['incident_severity', 'incident_category', ...flights].sort());
    expect(set('maintenance')).toEqual(['maintenance_kind', 'drone_model', 'drone_category'].sort());
    expect(set('drones')).toEqual(['drone_model', 'drone_category'].sort());
  });

  it('finds the two-hop path incidents → flights → drones', () => {
    expect(
      demoLayer()
        .paths.get('incidents')
        ?.get('drones')
        ?.map((j) => `${j.from}->${j.to}`),
    ).toEqual(['incidents->flights', 'flights->drones']);
  });

  it('AMBIGUOUS_JOIN_PATH: a second route from incidents to drones', () => {
    const c = demoCatalog();
    c.columns.push({ schema: 'ops', table: 'incidents', column: 'drone_id', dataType: 'uuid' });
    expect(
      codes(() =>
        mutatedLayer(
          (y) =>
            y.joins.push({
              name: 'incidents_drones_2',
              from: 'incidents',
              to: 'drones',
              on: [{ fromColumn: 'drone_id', toColumn: 'id' }],
              kind: 'many_to_one',
              nullable: false,
              verifyUnique: false,
              status: 'approved',
            }),
          c,
        ),
      ),
    ).toEqual(['AMBIGUOUS_JOIN_PATH']);
  });

  it('JOIN_CYCLE', () => {
    const c = demoCatalog();
    c.columns.push({ schema: 'ops', table: 'drones', column: 'last_flight_id', dataType: 'uuid' });
    expect(
      codes(() =>
        mutatedLayer(
          (y) =>
            y.joins.push({
              name: 'drones_flights_2',
              from: 'drones',
              to: 'flights',
              on: [{ fromColumn: 'last_flight_id', toColumn: 'id' }],
              kind: 'many_to_one',
              nullable: false,
              verifyUnique: false,
              status: 'approved',
            }),
          c,
        ),
      ),
    ).toContain('JOIN_CYCLE');
  });

  it('COLUMN_MISSING', () => {
    const c = demoCatalog();
    c.columns = c.columns.filter((x) => !(x.table === 'flights' && x.column === 'district'));
    expect(codes(() => parseSemanticLayer(LAYER_TEXT, c))).toEqual(['COLUMN_MISSING']);
  });

  it('TABLE_MISSING', () => {
    const c = demoCatalog();
    c.columns = c.columns.filter((x) => x.table !== 'maintenance_events');
    c.tables = c.tables.filter((x) => x.table !== 'maintenance_events');
    expect(codes(() => parseSemanticLayer(LAYER_TEXT, c))).toEqual(['TABLE_MISSING']);
  });

  it('ALIAS_INVALID and ALIAS_DUPLICATE', () => {
    expect(codes(() => mutatedLayer((y) => (y.entities.flights.alias = 'F-1')))).toEqual(['ALIAS_INVALID']);
    expect(codes(() => mutatedLayer((y) => (y.entities.drones.alias = 'f')))).toEqual(['ALIAS_DUPLICATE']);
  });

  it('RATIO_INVALID: a ratio of a ratio', () => {
    expect(codes(() => mutatedLayer((y) => (y.metrics.litres_per_ha.numerator = 'abort_rate_pct')))).toEqual([
      'RATIO_INVALID',
    ]);
  });

  it('RATIO_INVALID: parts on different entities', () => {
    expect(codes(() => mutatedLayer((y) => (y.metrics.litres_per_ha.denominator = 'flight_count')))).toEqual([
      'RATIO_INVALID',
    ]);
  });

  it('TIME_INVALID: non-time metric on an entity with a time column', () => {
    expect(codes(() => mutatedLayer((y) => (y.metrics.flight_count.timeBased = false)))).toEqual(['TIME_INVALID']);
  });

  it('TIME_INVALID: time-based metric without a time column', () => {
    expect(codes(() => mutatedLayer((y) => (y.metrics.active_drone_count.timeBased = true)))).toEqual(['TIME_INVALID']);
  });

  it('RLS_MISSING', () => {
    const c = demoCatalog();
    c.tables = c.tables.map((t) => (t.table === 'spray_jobs' ? { ...t, rlsForced: false } : t));
    expect(codes(() => parseSemanticLayer(LAYER_TEXT, c))).toEqual(['RLS_MISSING']);
  });

  it('TYPE_MISMATCH, NAME_INVALID, CONST_INVALID, EXPR_INVALID, IDENT_INVALID', () => {
    expect(codes(() => mutatedLayer((y) => (y.metrics.flight_hours.expr = { column: 'district' })))).toEqual([
      'TYPE_MISMATCH',
    ]);
    expect(codes(() => mutatedLayer((y) => (y.dimensions.Bad = { ...y.dimensions.district })))).toEqual([
      'NAME_INVALID',
    ]);
    // v2 (11 §2.2): names are unique within their own kind, so a dimension may share a metric's name.
    expect(codes(() => mutatedLayer((y) => (y.dimensions.flight_count = { ...y.dimensions.district })))).toEqual([]);
    expect(codes(() => mutatedLayer((y) => (y.metrics.flight_hours.scale = { divideBy: 0 })))).toEqual([
      'CONST_INVALID',
    ]);
    expect(codes(() => mutatedLayer((y) => (y.metrics.flight_hours.expr = { pow: [] })))).toEqual(['EXPR_INVALID']);
    expect(codes(() => mutatedLayer((y) => (y.dimensions.district.column = 'district"; drop')))).toEqual([
      'IDENT_INVALID',
    ]);
  });

  it('reports every failure together, and rejects a malformed file with SCHEMA', () => {
    const e = codes(() =>
      mutatedLayer((y) => {
        y.entities.flights.alias = 'F-1';
        y.metrics.flight_count.timeBased = false;
      }),
    );
    expect(e.sort()).toEqual(['ALIAS_INVALID', 'TIME_INVALID']);
    expect(codes(() => mutatedLayer((y) => (y.dialect = 'mysql')))).toEqual(['SCHEMA']);
  });
});
