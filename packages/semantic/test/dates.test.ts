import { fixedClock } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { resolveTime } from '../src/index.js';
import { abs, CLOCK, rel } from './helpers.js';

const tz = 'Asia/Kolkata';
const run = (range: ReturnType<typeof rel>, clock = CLOCK, timezone = tz) => {
  const r = resolveTime(range!, { clock, timezone, columnType: 'timestamptz' });
  if ('clarify' in r) throw new Error(r.clarify);
  return r;
};

// 01 §8.3 (clock 2026-11-15T10:00+05:30, a Sunday)
const TABLE: [string, ReturnType<typeof rel>, string, string, string][] = [
  ['today', rel('today'), '2026-11-15', '2026-11-16', '15 Nov 2026'],
  ['yesterday', rel('yesterday'), '2026-11-14', '2026-11-15', '14 Nov 2026'],
  ['this_week', rel('this_week'), '2026-11-09', '2026-11-16', '9–15 Nov 2026'],
  ['last_week', rel('last_week'), '2026-11-02', '2026-11-09', '2–8 Nov 2026'],
  ['this_month', rel('this_month'), '2026-11-01', '2026-11-16', '1–15 Nov 2026'],
  ['last_month', rel('last_month'), '2026-10-01', '2026-11-01', '1–31 Oct 2026'],
  ['this_quarter', rel('this_quarter'), '2026-10-01', '2026-11-16', '1 Oct–15 Nov 2026'],
  ['last_quarter', rel('last_quarter'), '2026-07-01', '2026-10-01', '1 Jul–30 Sep 2026'],
  ['this_year', rel('this_year'), '2026-01-01', '2026-11-16', '1 Jan–15 Nov 2026'],
  ['last_year', rel('last_year'), '2025-01-01', '2026-01-01', '1 Jan–31 Dec 2025'],
  ['last_n_days 30', rel('last_n_days', 30), '2026-10-17', '2026-11-16', '17 Oct–15 Nov 2026'],
  ['last_n_days 90', rel('last_n_days', 90), '2026-08-18', '2026-11-16', '18 Aug–15 Nov 2026'],
  ['last_n_months 3', rel('last_n_months', 3), '2026-09-01', '2026-11-16', '1 Sep–15 Nov 2026'],
  ['absolute Oct', abs('2026-10-01', '2026-10-31'), '2026-10-01', '2026-11-01', '1–31 Oct 2026'],
  ['absolute clamped', abs('2026-11-01', '2026-12-31'), '2026-11-01', '2026-11-16', '1–15 Nov 2026'],
];

describe('date resolver (01 §8.3)', () => {
  it.each(TABLE)('%s', (_name, range, from, toExclusive, label) => {
    const r = run(range);
    expect([r.ok.from, r.ok.toExclusive, r.ok.label]).toEqual([from, toExclusive, label]);
    expect(r.ok.fromParam).toBe(`${from}T00:00:00+05:30`);
    expect(r.ok.toExclusiveParam).toBe(`${toExclusive}T00:00:00+05:30`);
  });

  it('notes a clamped range', () => {
    expect(run(abs('2026-11-01', '2026-12-31')).notes).toEqual(['Range ends today.']);
    expect(run(abs('2026-10-01', '2026-10-31')).notes).toEqual([]);
  });

  it('a backwards or future range asks for clarification', () => {
    const opts = { clock: CLOCK, timezone: tz, columnType: 'timestamptz' as const };
    expect(resolveTime(abs('2026-10-31', '2026-10-01')!, opts)).toHaveProperty('clarify');
    expect(resolveTime(abs('2027-01-01', '2027-01-31')!, opts)).toHaveProperty('clarify');
  });

  it('extra: last_month on 1 Jan just after midnight', () => {
    const r = run(rel('last_month'), fixedClock('2026-01-01T00:30:00+05:30'));
    expect([r.ok.from, r.ok.toExclusive]).toEqual(['2025-12-01', '2026-01-01']);
    expect(r.ok.label).toBe('1–31 Dec 2025');
  });

  it('extra: this_quarter on the last minute of Q1', () => {
    const r = run(rel('this_quarter'), fixedClock('2026-03-31T23:59:00+05:30'));
    expect([r.ok.from, r.ok.toExclusive]).toEqual(['2026-01-01', '2026-04-01']);
  });

  it('extra: DST timezone carries the offset of each date', () => {
    const r = run(rel('this_month'), fixedClock('2026-03-29T12:00:00+02:00'), 'Europe/Berlin');
    expect(r.ok.fromParam).toBe('2026-03-01T00:00:00+01:00');
    expect(r.ok.toExclusiveParam).toBe('2026-03-30T00:00:00+02:00');
  });

  it('date columns get plain dates and labels span years', () => {
    const r = resolveTime(rel('this_year')!, { clock: CLOCK, timezone: tz, columnType: 'date' });
    if ('clarify' in r) throw new Error();
    expect([r.ok.fromParam, r.ok.toExclusiveParam]).toEqual(['2026-01-01', '2026-11-16']);
    expect(run(abs('2025-12-01', '2026-01-15')).ok.label).toBe('1 Dec 2025–15 Jan 2026');
  });
});
