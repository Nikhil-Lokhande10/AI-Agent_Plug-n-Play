import { describe, expect, it } from 'vitest';
import { consistencyProblems, type PlannerOutput, validateRequest } from '../src/index.js';
import { abs, CLOCK, demoLayer, krishiValues, q, rel } from './helpers.js';

const L = demoLayer();
const v = (query: Parameters<typeof q>[0]) => validateRequest(q(query), L, krishiValues, CLOCK);

describe('validateRequest (01 §7.2)', () => {
  it('accepts a plain request and resolves time', async () => {
    const r = await v({ metrics: ['flight_hours'], dimensions: ['district'], timeRange: rel('last_month') });
    if (!('ok' in r)) throw new Error(JSON.stringify(r));
    expect(r.ok.baseEntity).toBe('flights');
    expect(r.ok.time?.label).toBe('1–31 Oct 2026');
    expect(r.ok.notes).toEqual([]);
  });

  it('unknown metric or dimension → repair', async () => {
    expect(await v({ metrics: ['revenue'] })).toHaveProperty('repair');
    expect(await v({ metrics: ['flight_count'], dimensions: ['weather'] })).toHaveProperty('repair');
    expect(await v({ metrics: ['flight_count; DROP TABLE ops.flights'] })).toHaveProperty('repair');
    expect(await v({ metrics: ['flight_count', 'flight_count'] })).toHaveProperty('repair');
  });

  it('names inherited from Object.prototype are unknown, not valid (default deny)', async () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(await v({ metrics: [name] })).toHaveProperty('repair');
      expect(await v({ metrics: ['flight_count'], dimensions: [name] })).toHaveProperty('repair');
      expect(
        await v({ metrics: ['flight_count'], filters: [{ dimension: name, op: 'eq', values: ['x'] }] }),
      ).toHaveProperty('repair');
    }
  });

  it('a value clarification says which filter value it is about', async () => {
    const r = await v({
      metrics: ['flight_count'],
      filters: [{ dimension: 'district', op: 'in', values: ['Nashik', 'Pune'] }],
    });
    expect(r).toMatchObject({ clarify: { options: expect.any(Array) }, at: { filter: 0, value: 1 } });
  });

  it('unreachable dimension → refuse with a plain sentence', async () => {
    expect(
      await v({ metrics: ['maintenance_cost_inr'], dimensions: ['district'], timeRange: rel('this_year') }),
    ).toEqual({
      refuse: {
        reason: "Maintenance cost can't be split by district, because maintenance records aren't linked to districts.",
        code: 'DIMENSION_UNREACHABLE',
      },
    });
    const f = await v({
      metrics: ['maintenance_cost_inr'],
      filters: [{ dimension: 'pilot_name', op: 'eq', values: ['Sagar Kulkarni'] }],
    });
    expect(f).toMatchObject({ refuse: { code: 'DIMENSION_UNREACHABLE' } });
  });

  it('fuzzy value → canonical value with a note; exact match ignores case and accents', async () => {
    const r = await v({ metrics: ['flight_count'], filters: [{ dimension: 'district', op: 'eq', values: ['Nasik'] }] });
    expect(r).toMatchObject({ ok: { filters: [{ values: ['Nashik'] }] } });
    if ('ok' in r) expect(r.ok.notes).toContain("Interpreted 'Nasik' as 'Nashik'");
    const e = await v({
      metrics: ['flight_count'],
      filters: [{ dimension: 'district', op: 'eq', values: [' jalgáon '] }],
    });
    expect(e).toMatchObject({ ok: { filters: [{ values: ['Jalgaon'] }] } });
  });

  it('no match → clarify with only this tenant’s values', async () => {
    const r = await v({ metrics: ['flight_count'], filters: [{ dimension: 'district', op: 'eq', values: ['Pune'] }] });
    expect(r).toHaveProperty('clarify');
    if ('clarify' in r) expect([...r.clarify.options].sort()).toEqual(['Ahmednagar', 'Jalgaon', 'Nashik']);
    const inj = await v({
      metrics: ['flight_count'],
      filters: [{ dimension: 'district', op: 'eq', values: ["Nashik' OR '1'='1"] }],
    });
    expect(inj).toHaveProperty('clarify');
  });

  it('short inputs are not fuzzy-matched', async () => {
    expect(
      await v({ metrics: ['sprayed_area_ha'], filters: [{ dimension: 'crop', op: 'eq', values: ['gam'] }] }),
    ).toHaveProperty('clarify');
  });

  it('eq with several values becomes in; open value sets keep the typed value', async () => {
    const r = await v({
      metrics: ['flight_count'],
      filters: [{ dimension: 'district', op: 'eq', values: ['Nashik', 'Jalgaon'] }],
    });
    expect(r).toMatchObject({ ok: { filters: [{ op: 'in', values: ['Nashik', 'Jalgaon'] }] } });
    const open = await validateRequest(
      q({ metrics: ['flight_count'], filters: [{ dimension: 'pilot_name', op: 'eq', values: ['Anyone'] }] }),
      L,
      async () => ({ open: true }),
      CLOCK,
    );
    expect(open).toMatchObject({ ok: { filters: [{ values: ['Anyone'] }] } });
    if ('ok' in open) expect(open.ok.notes).toContain('No match will return no rows.');
  });

  it('non-time metric with a range or grain → refuse; without → ok', async () => {
    expect(await v({ metrics: ['active_drone_count'], timeRange: rel('last_month') })).toEqual({
      refuse: { reason: "'Active drones' is a current count and can't be filtered by date.", code: 'REQUEST_INVALID' },
    });
    expect(await v({ metrics: ['active_drone_count'], timeGrain: 'month' })).toHaveProperty('refuse');
    expect(await v({ metrics: ['active_drone_count'] })).toMatchObject({ ok: { time: null, timeLabel: 'right now' } });
  });

  it('null timeRange on a time-based metric means all time', async () => {
    expect(await v({ metrics: ['flight_count'] })).toMatchObject({
      ok: { time: null, notes: ['All available data.'] },
    });
  });

  it('orderBy must name a requested metric or dimension; limit alone defaults to the first metric desc', async () => {
    expect(
      await v({ metrics: ['flight_count'], orderBy: { by: 'metric', name: 'flight_hours', direction: 'desc' } }),
    ).toHaveProperty('repair');
    expect(await v({ metrics: ['flight_count'], dimensions: ['district'], limit: 3 })).toMatchObject({
      ok: { orderBy: { by: 'metric', name: 'flight_count', direction: 'desc' }, limit: 3 },
    });
  });

  it('grain plus two dimensions → refuse; metrics from different entities → refuse', async () => {
    expect(
      await v({ metrics: ['flight_count'], dimensions: ['district', 'mission_type'], timeGrain: 'month' }),
    ).toHaveProperty('refuse');
    expect(await v({ metrics: ['flight_count', 'incident_count'] })).toEqual({
      refuse: { reason: 'I can only combine metrics from the same area in one answer.', code: 'REQUEST_INVALID' },
    });
  });

  it('impossible or backwards absolute dates', async () => {
    expect(await v({ metrics: ['flight_count'], timeRange: abs('2026-02-30', '2026-03-01') })).toHaveProperty('repair');
    expect(await v({ metrics: ['flight_count'], timeRange: abs('2026-10-31', '2026-10-01') })).toHaveProperty(
      'clarify',
    );
  });

  it('date-column entities get date params', async () => {
    expect(await v({ metrics: ['maintenance_cost_inr'], timeRange: rel('this_year') })).toMatchObject({
      ok: { time: { fromParam: '2026-01-01', toExclusiveParam: '2026-11-16', columnType: 'date' } },
    });
  });
});

describe('consistency rules (01 §7.1)', () => {
  const base: PlannerOutput = {
    kind: 'query',
    query: q({ metrics: ['flight_count'] }),
    clarification: null,
    reason: null,
  };
  it('accepts consistent outputs', () => {
    expect(consistencyProblems(base)).toEqual([]);
    expect(consistencyProblems({ kind: 'help', query: null, clarification: null, reason: null })).toEqual([]);
  });
  it.each<[string, PlannerOutput]>([
    ['query without query', { ...base, query: null }],
    ['query with reason', { ...base, reason: 'x' }],
    ['clarify without clarification', { ...base, kind: 'clarify', query: null }],
    ['cannot_answer without reason', { ...base, kind: 'cannot_answer', query: null }],
    ['help with query', { ...base, kind: 'help' }],
    [
      'relative without token',
      {
        ...base,
        query: q({
          metrics: ['flight_count'],
          timeRange: { type: 'relative', token: null, n: null, from: null, to: null },
        }),
      },
    ],
    [
      'relative with from',
      {
        ...base,
        query: q({
          metrics: ['flight_count'],
          timeRange: { type: 'relative', token: 'today', n: null, from: '2026-01-01', to: null },
        }),
      },
    ],
    ['last_n_days without n', { ...base, query: q({ metrics: ['flight_count'], timeRange: rel('last_n_days') }) }],
    ['today with n', { ...base, query: q({ metrics: ['flight_count'], timeRange: rel('today', 3) }) }],
    [
      'absolute without to',
      {
        ...base,
        query: q({
          metrics: ['flight_count'],
          timeRange: { type: 'absolute', token: null, n: null, from: '2026-01-01', to: null },
        }),
      },
    ],
    [
      'absolute with token',
      {
        ...base,
        query: q({
          metrics: ['flight_count'],
          timeRange: { type: 'absolute', token: 'today', n: null, from: '2026-01-01', to: '2026-01-02' },
        }),
      },
    ],
  ])('%s', (_n, o) => {
    expect(consistencyProblems(o).length).toBeGreaterThan(0);
  });
});
