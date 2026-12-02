import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import {
  approveLayer,
  bumpVersion,
  compile,
  draftItems,
  layerContentHash,
  migrateV1,
  parseLayerShape,
  parseSemanticLayer,
  postgresCaseDialect,
  SemanticLoadError,
  validateRequest,
} from '../src/index.js';
import { CLOCK, demoCatalog, krishiValues, LAYER_TEXT, mutatedLayer, q, rel } from './helpers.js';

const V1 = readFileSync(join(import.meta.dirname, 'fixtures', 'demo-ops.v1.yaml'), 'utf8');
const codes = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    if (e instanceof SemanticLoadError) return [...new Set(e.issues.map((i) => i.code))].sort();
    throw e;
  }
  return [];
};
const join2 = (over: Record<string, unknown>) => ({
  name: 'extra_join',
  from: 'flights',
  to: 'drones',
  on: [{ fromColumn: 'drone_id', toColumn: 'id' }],
  kind: 'many_to_one',
  nullable: false,
  verifyUnique: false,
  status: 'approved',
  ...over,
});

describe('schema v2 load rules (11 §2.2)', () => {
  it('SCHEMA_VERSION: a v1 file says to migrate', () => {
    expect(codes(() => parseSemanticLayer(V1, demoCatalog()))).toEqual(['SCHEMA_VERSION']);
    expect(() => parseSemanticLayer(V1, demoCatalog())).toThrow(/layer migrate/);
  });

  it('ALIAS_DUPLICATE: two joins with one name', () => {
    expect(
      codes(() =>
        mutatedLayer((y) =>
          y.joins.push(
            join2({ name: y.joins[0].name, to: 'pilots', on: [{ fromColumn: 'pilot_id', toColumn: 'id' }] }),
          ),
        ),
      ),
    ).toContain('ALIAS_DUPLICATE');
  });

  it('TABLE_REUSED_WITHOUT_ROLE: a second entity over a table, reached by no join', () => {
    expect(
      codes(() =>
        mutatedLayer((y) => (y.entities.drones_again = { ...y.entities.drones, alias: 'd2', label: 'Again' })),
      ),
    ).toEqual(['TABLE_REUSED_WITHOUT_ROLE']);
  });

  it('role entities: two entities over one table, each with its own join, load', () => {
    const c = demoCatalog();
    c.columns.push({ schema: 'ops', table: 'incidents', column: 'drone_id', dataType: 'uuid' });
    const l = mutatedLayer((y) => {
      y.entities.incident_drone = { ...y.entities.drones, alias: 'idr', label: 'Incident drone' };
      y.joins.push(join2({ name: 'incident_drone', from: 'incidents', to: 'incident_drone' }));
      y.dimensions.incident_drone_model = {
        ...y.dimensions.drone_model,
        entity: 'incident_drone',
        label: 'Incident drone model',
      };
    }, c);
    expect(l.reachable.get('incidents')?.has('incident_drone_model')).toBe(true);
    expect(l.reachable.get('incidents')?.has('drone_model')).toBe(true);
  });

  it('JOIN_COLUMNS and JOIN_KIND', () => {
    expect(
      codes(() =>
        mutatedLayer((y) =>
          y.joins.push(join2({ name: 'bad', from: 'incidents', on: [{ fromColumn: 'severity', toColumn: 'id' }] })),
        ),
      ),
    ).toContain('JOIN_COLUMNS');
    const c = demoCatalog();
    c.columns.push({ schema: 'ops', table: 'incidents', column: 'drone_model', dataType: 'text' });
    const nonUnique = (verifyUnique: boolean) => () =>
      mutatedLayer((y) => {
        y.entities.model_drone = { ...y.entities.drones, alias: 'md', label: 'Model drone' };
        y.joins.push(
          join2({
            name: 'model_drone',
            from: 'incidents',
            to: 'model_drone',
            on: [{ fromColumn: 'drone_model', toColumn: 'model' }],
            verifyUnique,
          }),
        );
      }, c);
    expect(codes(nonUnique(false))).toEqual(['JOIN_KIND']);
    expect(codes(nonUnique(true))).toEqual([]);
  });

  it('TIME_TYPE: the declared time type must match the column', () => {
    expect(codes(() => mutatedLayer((y) => (y.entities.flights.time.type = 'date')))).toEqual(['TIME_TYPE']);
  });

  it('COUNT_COMPOSITE and EXPR_INVALID for null expressions', () => {
    const c = demoCatalog();
    expect(
      codes(() =>
        mutatedLayer((y) => {
          y.entities.flights.primaryKey = ['id', 'operator_id'];
          y.metrics.pilot_count = { ...y.metrics.pilot_count, expr: null, agg: 'count_distinct' };
        }, c),
      ),
    ).toEqual(['COUNT_COMPOSITE']);
    expect(codes(() => mutatedLayer((y) => (y.metrics.flight_hours.expr = null)))).toEqual(['EXPR_INVALID']);
  });

  it('BASE_FILTER: values must match the operator', () => {
    expect(
      codes(() => mutatedLayer((y) => (y.entities.flights.baseFilters = [{ column: 'status', op: 'eq' }]))),
    ).toEqual(['BASE_FILTER']);
    expect(
      codes(() =>
        mutatedLayer((y) => (y.entities.flights.baseFilters = [{ column: 'status', op: 'is_null', values: ['x'] }])),
      ),
    ).toEqual(['BASE_FILTER']);
    expect(
      codes(() => mutatedLayer((y) => (y.entities.flights.baseFilters = [{ column: 'nope', op: 'is_null' }]))),
    ).toEqual(['COLUMN_MISSING']);
  });

  it('VALUE_LABELS: keys parse as the type; labels unique', () => {
    expect(codes(() => mutatedLayer((y) => (y.dimensions.district.valueLabels = { Nashik: 'N', Pune: 'n' })))).toEqual([
      'VALUE_LABELS',
    ]);
    const c = demoCatalog();
    c.columns.push({ schema: 'ops', table: 'drones', column: 'class_code', dataType: 'integer' });
    expect(
      codes(() =>
        mutatedLayer((y) => {
          y.dimensions.drone_class = {
            ...y.dimensions.drone_model,
            column: 'class_code',
            dataType: 'integer',
            valueLabels: { one: 'One' },
          };
        }, c),
      ),
    ).toEqual(['VALUE_LABELS']);
  });

  it('TENANCY: shared_rls needs scopes; single forbids them', () => {
    expect(codes(() => mutatedLayer((y) => (y.entities.flights.tenantScope = null)))).toEqual(['TENANCY']);
    expect(codes(() => mutatedLayer((y) => (y.tenancy = { mode: 'single' })))).toEqual(['TENANCY']);
  });

  it('GLOBAL_JOIN: a global entity may not join to a tenant entity', () => {
    expect(
      codes(() =>
        mutatedLayer((y) => {
          y.entities.drones.tenantScope = 'global';
          y.entities.drones.tenantColumn = null;
          y.joins.push(
            join2({ name: 'drone_back', from: 'drones', to: 'pilots', on: [{ fromColumn: 'id', toColumn: 'id' }] }),
          );
        }),
      ),
    ).toContain('GLOBAL_JOIN');
  });

  it('DRAFT_REFERENCE, LAYER_NOT_APPROVED and dev-mode skipping', () => {
    expect(codes(() => mutatedLayer((y) => (y.entities.drones.status = 'draft')))).toEqual([
      'DRAFT_REFERENCE',
      'LAYER_NOT_APPROVED',
    ]);
    const draftMetric = (y: Record<string, any>) => {
      y.metrics.flight_hours.status = 'draft';
    };
    expect(codes(() => mutatedLayer(draftMetric))).toEqual(['LAYER_NOT_APPROVED']);
    const y = parseLayerShape(LAYER_TEXT) as unknown as Record<string, any>;
    draftMetric(y);
    const dev = parseSemanticLayer(stringify(y), demoCatalog(), { devMode: true });
    expect(dev.skipped).toEqual(['metrics/flight_hours']);
    expect(dev.layer.metrics.flight_hours).toBeUndefined();
    expect(codes(() => mutatedLayer((m) => (m.approvedAt = null)))).toEqual(['LAYER_NOT_APPROVED']);
  });

  it('EXAMPLES and DIMENSION_COLUMNS and UNSUPPORTED_TYPE', () => {
    expect(codes(() => mutatedLayer((y) => (y.examples = ['one'])))).toEqual(['EXAMPLES']);
    expect(codes(() => mutatedLayer((y) => (y.dimensions.district.columns = ['district', 'status'])))).toEqual([
      'DIMENSION_COLUMNS',
    ]);
    const c = demoCatalog();
    c.columns.push({ schema: 'ops', table: 'flights', column: 'payload', dataType: 'jsonb' });
    expect(codes(() => mutatedLayer((y) => (y.dimensions.district.column = 'payload'), c))).toEqual([
      'UNSUPPORTED_TYPE',
    ]);
  });

  it('a columns dimension groups and filters on concat_ws with a bound separator', async () => {
    const c = demoCatalog();
    c.columns.push({ schema: 'ops', table: 'pilots', column: 'home_district', dataType: 'text' });
    const l = mutatedLayer((y) => {
      y.dimensions.pilot_full = {
        ...y.dimensions.pilot_name,
        column: undefined,
        columns: ['name', 'home_district'],
        separator: ' / ',
        label: 'Pilot and home',
      };
      delete y.dimensions.pilot_full.column;
    }, c);
    const r = await validateRequest(
      q({ metrics: ['flight_count'], dimensions: ['pilot_full'] }),
      l,
      krishiValues,
      CLOCK,
    );
    if (!('ok' in r)) throw new Error(JSON.stringify(r));
    const sql = compile(r.ok, l, { maxRows: 10 });
    expect(sql.sql).toContain('concat_ws($1::text, p."name", p."home_district") AS "pilot_full"');
    expect(sql.params[0]).toBe(' / ');
  });
});

describe('layer migrate and approve (11 §2.6, 12 §2.7)', () => {
  it('v1 → v2 is deterministic and matches the committed snapshot', () => {
    const out = migrateV1(V1, { fiscalStart: 4, id: 'demo-ops' });
    expect(out).toBe(migrateV1(V1, { fiscalStart: 4, id: 'demo-ops' }));
    expect(out).toMatchSnapshot();
    const l = parseLayerShape(out);
    expect(l.calendar).toEqual({
      timezone: 'Asia/Kolkata',
      weekStart: 'monday',
      fiscalYearStartMonth: 4,
      fiscalYearLabel: 'start_end',
    });
    expect(l.tenancy).toEqual({ mode: 'shared_rls', setting: 'app.tenant', keyType: 'uuid' });
    expect(l.status).toBe('draft');
    expect(draftItems(l)).toEqual([]);
  });

  it('migrating v2 input explains itself', () => {
    expect(() => migrateV1(LAYER_TEXT)).toThrow(/already schema v2/);
  });

  it('approve stamps a hash and bumps the version only when content changed', () => {
    const l = parseLayerShape(LAYER_TEXT);
    expect(layerContentHash(l)).toBe(l.contentHash);
    const same = approveLayer(l, { by: 'x', at: '2026-12-02T00:00:00Z', today: '2026-12-02' });
    expect(same.version).toBe(l.version);
    const changed = approveLayer(
      { ...l, label: 'Changed' },
      { by: 'x', at: '2026-12-02T00:00:00Z', today: '2026-12-02' },
    );
    expect(changed.version).toBe('2026-12-02.1');
    expect(changed.contentHash).not.toBe(l.contentHash);
    expect(bumpVersion('2026-12-02.3', '2026-12-02')).toBe('2026-12-02.4');
    const all = approveLayer(
      { ...l, metrics: { ...l.metrics, flight_hours: { ...l.metrics.flight_hours!, status: 'draft' } } },
      { by: 'x', at: 'a', today: '2026-12-02', all: true },
    );
    expect(draftItems(all)).toEqual([]);
  });
});

describe('dialect: the CASE path (11 §6.4)', () => {
  it('conditional aggregates use CASE when FILTER is unavailable', async () => {
    const l = mutatedLayer(() => {});
    const r = await validateRequest(
      q({ metrics: ['flight_count', 'aborted_flight_count'], timeRange: rel('this_year') }),
      l,
      krishiValues,
      CLOCK,
    );
    if (!('ok' in r)) throw new Error('invalid');
    const sql = compile(r.ok, l, { maxRows: 10, dialect: postgresCaseDialect }).sql;
    expect(sql).toContain('COUNT(CASE WHEN f."status" = $1::text THEN f."id" END)');
    expect(sql).not.toContain('FILTER');
  });
});
