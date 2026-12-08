import { mulberry32 } from '@wingman/demo';
import { describe, expect, it } from 'vitest';
import {
  type AllowedValuesFn,
  compile,
  compileAllowedValues,
  type PlannerQuery,
  quoteIdent,
  validateRequest,
} from '../src/index.js';
import { CASES } from './compile-cases.js';
import { CLOCK, demoLayer, KRISHI_VALUES, krishiValues, mutatedLayer, q, rel } from './helpers.js';

const L = demoLayer();
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
async function compiled(query: PlannerQuery, values: AllowedValuesFn = krishiValues) {
  const r = await validateRequest(query, L, values, CLOCK);
  if (!('ok' in r)) throw new Error(JSON.stringify(r));
  return compile(r.ok, L, { maxRows: 1000 });
}

describe('compiler', () => {
  it('worked example 01 §9.3 (flight hours by district, last month)', async () => {
    const c = await compiled(CASES['02-flight-hours-by-district-last-month']!);
    expect(norm(c.sql)).toBe(
      norm(`SELECT f."district" AS "district",
       (SUM(f."duration_min"))::numeric / 60 AS "flight_hours"
FROM "ops"."flights" AS f
WHERE f."operator_id" = current_setting('app.tenant')::uuid
  AND f."status" = $1::text
  AND f."started_at" >= $2::timestamptz AND f."started_at" < $3::timestamptz
GROUP BY 1
ORDER BY 2 DESC NULLS LAST, 1 ASC
LIMIT $4::int`),
    );
    expect(c.params).toEqual(['completed', '2026-10-01T00:00:00+05:30', '2026-11-01T00:00:00+05:30', 1000]);
    expect(c.columns.map((x) => [x.key, x.kind, x.unit])).toEqual([
      ['district', 'dimension', null],
      ['flight_hours', 'measure', 'h'],
    ]);
    expect(c.explanation).toBe(
      'Calculates total duration of completed flights, in hours, grouped by district, for 1–31 Oct 2026, in your organisation only.',
    );
    expect(c.displayParams.map((p) => p.value)).toEqual([
      'completed',
      '2026-10-01T00:00:00+05:30',
      '2026-11-01T00:00:00+05:30',
      '1000',
    ]);
  });

  it.each(Object.keys(CASES))('snapshot %s', async (name) => {
    const c = await compiled(CASES[name]!);
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('mixed-filter ratio: FILTER on the numerator only; shared filters go to WHERE', async () => {
    const ratio = await compiled(CASES['05-ratio-mixed-filters']!);
    expect(ratio.sql).toContain(
      'COUNT(f."id") FILTER (WHERE f."status" = $1::text))::numeric * 100 / NULLIF((COUNT(f."id"))::numeric, 0)',
    );
    const shared = await compiled(CASES['07-two-metrics-shared-filter']!);
    expect(shared.sql).not.toContain('FILTER');
    const diff = await compiled(CASES['08-two-metrics-different-filters']!);
    expect(diff.sql.match(/FILTER/g)).toHaveLength(2);
  });

  it('a hostile value is a bind parameter, never SQL text', async () => {
    const evil = "Nashik' OR '1'='1";
    const c = await compiled(
      q({ metrics: ['flight_count'], filters: [{ dimension: 'district', op: 'eq', values: [evil] }] }),
      async () => ({ open: true }),
    );
    expect(c.sql).not.toContain('Nashik');
    expect(c.params).toContain(evil);
  });

  it('a boolean dimension is selected as text, so result cells stay string|number|null', async () => {
    const BL = mutatedLayer((y) => {
      y.dimensions.pilot_active = {
        ...y.dimensions.district,
        entity: 'pilots',
        column: 'active',
        dataType: 'boolean',
        label: 'Pilot active',
        synonyms: [],
        phrase: 'pilot active {value}',
      };
    });
    const r = await validateRequest(
      q({ metrics: ['flight_count'], dimensions: ['pilot_active'] }),
      BL,
      async () => ({ open: true }),
      CLOCK,
    );
    if (!('ok' in r)) throw new Error(JSON.stringify(r));
    const c = compile(r.ok, BL, { maxRows: 1000 });
    expect(norm(c.sql)).toContain('CAST(p."active" AS text) AS "pilot_active"');
  });

  it('quotes identifiers defensively', () => {
    expect(quoteIdent('a"b')).toBe('"a""b"');
  });

  it('series ordering and the period column label', async () => {
    const c = await compiled(q({ metrics: ['flight_count'], timeGrain: 'week', timeRange: rel('this_month') }));
    expect(c.sql).toContain(`date_trunc('week'`);
    expect(c.columns[0]).toMatchObject({ key: 'period', label: 'Week of', kind: 'period', dataType: 'date' });
    expect(c.sql).toContain('ORDER BY 1 ASC');
  });

  it('ascending order by a dimension, with the other groupings as tie-breakers', async () => {
    const c = await compiled(
      q({
        metrics: ['flight_count'],
        dimensions: ['district', 'mission_type'],
        orderBy: { by: 'dimension', name: 'mission_type', direction: 'asc' },
      }),
    );
    expect(c.sql).toContain('ORDER BY 2 ASC NULLS LAST, 1 ASC');
  });

  it('allowed-values query is tenant-scoped and capped at 201', () => {
    expect(compileAllowedValues(L, 'drone_model').sql).toBe(
      `SELECT DISTINCT d."model" AS "v" FROM "ops"."drones" AS d WHERE d."operator_id" = current_setting('app.tenant')::uuid AND d."model" IS NOT NULL ORDER BY 1 LIMIT 201`,
    );
    expect(() => compileAllowedValues(L, 'nope')).toThrow();
  });

  it('casts character/bpchar columns to ::text in compile and compileAllowedValues', async () => {
    const bpcharLoaded = {
      ...L,
      columnTypes: new Map(L.columnTypes ?? []).set('drones.model', 'character'),
    };
    const r = await validateRequest(
      q({ metrics: ['flight_count'], filters: [{ dimension: 'drone_model', op: 'eq', values: ['Nigrani Q4'] }] }),
      bpcharLoaded,
      krishiValues,
      CLOCK,
    );
    if (!('ok' in r)) throw new Error(JSON.stringify(r));
    expect(compile(r.ok, bpcharLoaded, { maxRows: 100 }).sql).toContain('d."model"::text = $2::text');
    expect(compileAllowedValues(bpcharLoaded, 'drone_model').sql).toContain('SELECT DISTINCT d."model"::text AS "v"');
  });
});

describe('SQL-safety property test (01 §9.4, 02 §7.4)', () => {
  // Deterministic PRNG so failures reproduce.
  const rand = mulberry32(42);
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const HOSTILE = ["x'; DROP TABLE ops.flights; --", '/* c */', "O'Brien", '$1', '"quoted"'];
  const TOKENS = [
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
  ];

  function randomQuery(): PlannerQuery {
    const byEntity = new Map<string, string[]>();
    for (const [name, m] of Object.entries(L.layer.metrics)) {
      const e = m.type === 'aggregate' ? m.entity : (L.layer.metrics[m.numerator] as { entity: string }).entity;
      byEntity.set(e, [...(byEntity.get(e) ?? []), name]);
    }
    const entity = pick([...byEntity.keys()]);
    const pool = byEntity.get(entity)!;
    const metrics = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(pool)))];
    const timeBased = metrics.every((m) => L.layer.metrics[m]!.timeBased);
    const reach = [...(L.reachable.get(entity) ?? [])];
    const grain = timeBased && rand() < 0.4 ? pick(['day', 'week', 'month', 'quarter', 'year'] as const) : null;
    const dims = reach.length
      ? [...new Set(Array.from({ length: Math.floor(rand() * (grain ? 2 : 3)) }, () => pick(reach)))]
      : [];
    const filters = reach.length
      ? Array.from({ length: Math.floor(rand() * 3) }, () => {
          const d = pick(reach);
          const values = [pick([...(KRISHI_VALUES[d] ?? ['x']), ...HOSTILE]), pick(HOSTILE)];
          return { dimension: d, op: pick(['eq', 'in', 'not_in'] as const), values };
        })
      : [];
    const orderBy =
      rand() < 0.5 ? { by: 'metric' as const, name: pick(metrics), direction: pick(['asc', 'desc'] as const) } : null;
    return q({
      metrics,
      dimensions: dims,
      filters,
      timeGrain: grain,
      timeRange: timeBased && rand() < 0.8 ? rel(pick(TOKENS)) : null,
      orderBy,
      limit: rand() < 0.5 ? 1 + Math.floor(rand() * 100) : null,
    });
  }

  it('500 random requests: no quotes outside fixed literals, no comments or semicolons, placeholders = params', async () => {
    let compiledCount = 0;
    for (let i = 0; i < 500; i++) {
      const r = await validateRequest(randomQuery(), L, async () => ({ open: true }), CLOCK);
      if (!('ok' in r)) continue;
      const c = compile(r.ok, L, { maxRows: 1000 });
      compiledCount++;
      const stripped = c.sql.replace(/'app\.tenant'/g, '').replace(/'(day|week|month|quarter|year)'/g, '');
      expect(stripped).not.toContain("'");
      expect(c.sql).not.toMatch(/;|--|\/\*/);
      const placeholders = new Set([...c.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
      expect(placeholders.size).toBe(c.params.length);
      expect(Math.max(0, ...placeholders)).toBe(c.params.length);
    }
    expect(compiledCount).toBeGreaterThan(300);
  });
});
