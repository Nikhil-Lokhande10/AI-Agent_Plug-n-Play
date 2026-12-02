import { fixedClock, Temporal } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import {
  boundValue,
  type CalendarSpec,
  dateOrder,
  fiscalYearLabel,
  periodLabel,
  previousPeriod,
  rangeLabel,
  resolveTimeRange,
  samePeriodLastYear,
  weekOffset,
} from '../src/index.js';
import { abs, CLOCK, rel } from './helpers.js';

const IST: CalendarSpec = {
  timezone: 'Asia/Kolkata',
  weekStart: 'monday',
  fiscalYearStartMonth: 1,
  fiscalYearLabel: 'start_end',
};
const PD = (s: string) => Temporal.PlainDate.from(s);
const run = (range: ReturnType<typeof rel>, clock = CLOCK, calendar = IST, order: 'dmy' | 'mdy' = 'dmy') => {
  const r = resolveTimeRange(range!, { clock, calendar, order });
  if ('clarify' in r) throw new Error(r.clarify);
  return r;
};
const span = (r: ReturnType<typeof run>) => [r.ok.from.toString(), r.ok.toExclusive.toString(), r.ok.label];

// 01 §8.3 (clock 2026-11-15T10:00+05:30, a Sunday) — unchanged by Milestone 2.
const M1: [string, ReturnType<typeof rel>, string, string, string][] = [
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

describe('date resolver (01 §8.3, on the 11 §3 calendar)', () => {
  it.each(M1)('%s', (_n, range, from, to, label) => {
    const r = run(range);
    expect(span(r)).toEqual([from, to, label]);
    expect(boundValue(r.ok.from, 'timestamptz', 'Asia/Kolkata')).toBe(`${from}T00:00:00+05:30`);
  });

  it('notes a clamped range; backwards or future ranges clarify', () => {
    expect(run(abs('2026-11-01', '2026-12-31')).notes).toEqual(['Range ends today.']);
    const o = { clock: CLOCK, calendar: IST };
    expect(resolveTimeRange(abs('2026-10-31', '2026-10-01')!, o)).toHaveProperty('clarify');
    expect(resolveTimeRange(abs('2027-01-01', '2027-01-31')!, o)).toHaveProperty('clarify');
  });

  it('01 §8.3 extra cases', () => {
    expect(span(run(rel('last_month'), fixedClock('2026-01-01T00:30:00+05:30'))).slice(0, 2)).toEqual([
      '2025-12-01',
      '2026-01-01',
    ]);
    expect(span(run(rel('this_quarter'), fixedClock('2026-03-31T23:59:00+05:30'))).slice(0, 2)).toEqual([
      '2026-01-01',
      '2026-04-01',
    ]);
    const berlin = { ...IST, timezone: 'Europe/Berlin' };
    const r = run(rel('this_month'), fixedClock('2026-03-29T12:00:00+02:00'), berlin);
    expect(boundValue(r.ok.from, 'timestamptz', 'Europe/Berlin')).toBe('2026-03-01T00:00:00+01:00');
    expect(boundValue(r.ok.toExclusive, 'timestamptz', 'Europe/Berlin')).toBe('2026-03-30T00:00:00+02:00');
  });
});

describe('fiscal tokens (11 §3.4)', () => {
  const india: CalendarSpec = { ...IST, fiscalYearStartMonth: 4 };
  it.each([
    ['this_fiscal_year', '2026-04-01', '2026-11-16', 'FY 2026–27 (to date)'],
    ['last_fiscal_year', '2025-04-01', '2026-04-01', 'FY 2025–26'],
    ['this_fiscal_quarter', '2026-10-01', '2026-11-16', 'Q3 FY 2026–27 (to date)'],
    ['last_fiscal_quarter', '2026-07-01', '2026-10-01', 'Q2 FY 2026–27'],
  ])('India, s=4, start_end: %s', (token, from, to, label) => {
    expect(span(run(rel(token), CLOCK, india))).toEqual([from, to, label]);
  });

  const ny: CalendarSpec = {
    timezone: 'America/New_York',
    weekStart: 'sunday',
    fiscalYearStartMonth: 7,
    fiscalYearLabel: 'end_year',
  };
  const nyClock = fixedClock('2026-03-10T09:00:00-04:00');
  it('New York, Sunday weeks, s=7, end_year, across the DST change', () => {
    expect(span(run(rel('this_week'), nyClock, ny)).slice(0, 2)).toEqual(['2026-03-08', '2026-03-11']);
    expect(span(run(rel('last_week'), nyClock, ny)).slice(0, 2)).toEqual(['2026-03-01', '2026-03-08']);
    expect(span(run(rel('this_fiscal_year'), nyClock, ny))).toEqual(['2025-07-01', '2026-03-11', 'FY 2026 (to date)']);
    expect(span(run(rel('last_fiscal_quarter'), nyClock, ny))).toEqual(['2025-10-01', '2026-01-01', 'Q2 FY 2026']);
    const y = run(rel('yesterday'), nyClock, ny);
    expect(span(y).slice(0, 2)).toEqual(['2026-03-09', '2026-03-10']);
    expect(boundValue(y.ok.from, 'timestamptz', ny.timezone)).toBe('2026-03-09T00:00:00-04:00');
    const w = run(rel('this_week'), nyClock, ny);
    expect(boundValue(w.ok.from, 'timestamptz', ny.timezone)).toBe('2026-03-08T00:00:00-05:00');
    expect(boundValue(w.ok.toExclusive, 'timestamptz', ny.timezone)).toBe('2026-03-11T00:00:00-04:00');
  });

  it('s=1 still says FY', () => {
    const cal = { ...ny, fiscalYearStartMonth: 1 };
    expect(span(run(rel('this_fiscal_year'), nyClock, cal))).toEqual(['2026-01-01', '2026-03-11', 'FY 2026 (to date)']);
    expect(fiscalYearLabel(2026, { ...cal, fiscalYearLabel: 'start_end' })).toBe('FY 2026');
  });
});

describe('previous period and same period last year (11 §3.5)', () => {
  const rows: [string, ReturnType<typeof rel>, [string, string], [string, string]][] = [
    ['this_month', rel('this_month'), ['2026-10-01', '2026-10-16'], ['2025-11-01', '2025-11-16']],
    ['last_month', rel('last_month'), ['2026-09-01', '2026-10-01'], ['2025-10-01', '2025-11-01']],
    ['this_quarter', rel('this_quarter'), ['2026-07-01', '2026-08-16'], ['2025-10-01', '2025-11-16']],
    ['this_week', rel('this_week'), ['2026-11-02', '2026-11-09'], ['2025-11-09', '2025-11-16']],
    ['last_n_days 30', rel('last_n_days', 30), ['2026-09-17', '2026-10-17'], ['2025-10-17', '2025-11-16']],
    ['absolute 7 days', abs('2026-10-05', '2026-10-11'), ['2026-09-28', '2026-10-05'], ['2025-10-05', '2025-10-12']],
    ['absolute quarter', abs('2026-01-01', '2026-03-31'), ['2025-10-01', '2026-01-01'], ['2025-01-01', '2025-04-01']],
    ['this_year', rel('this_year'), ['2025-01-01', '2025-11-16'], ['2025-01-01', '2025-11-16']],
  ];
  it.each(rows)('%s', (_n, range, prev, sply) => {
    const r = run(range).ok;
    const p = previousPeriod(r);
    const s = samePeriodLastYear(r);
    expect([p.from.toString(), p.toExclusive.toString()]).toEqual(prev);
    expect([s.from.toString(), s.toExclusive.toString()]).toEqual(sply);
  });
  it('to-date clamping and Feb 29', () => {
    const r = run(rel('this_month'), fixedClock('2024-03-31T10:00:00+05:30')).ok;
    const p = previousPeriod(r);
    expect([p.from.toString(), p.toExclusive.toString()]).toEqual(['2024-02-01', '2024-03-01']);
    const t = run(rel('today'), fixedClock('2024-02-29T10:00:00+05:30')).ok;
    const s = samePeriodLastYear(t);
    expect([s.from.toString(), s.toExclusive.toString()]).toEqual(['2023-02-28', '2023-03-01']);
  });
});

describe('labels, bounds and week offsets', () => {
  it('dmy and mdy orders', () => {
    expect(dateOrder('en-US')).toBe('mdy');
    expect(dateOrder('en-GB')).toBe('dmy');
    expect(rangeLabel(PD('2026-11-15'), PD('2026-11-15'), 'mdy')).toBe('Nov 15, 2026');
    expect(rangeLabel(PD('2026-10-01'), PD('2026-11-15'), 'mdy')).toBe('Oct 1–Nov 15, 2026');
    expect(rangeLabel(PD('2025-12-01'), PD('2026-01-15'), 'mdy')).toBe('Dec 1, 2025–Jan 15, 2026');
    expect(rangeLabel(PD('2026-11-01'), PD('2026-11-15'), 'mdy')).toBe('Nov 1–15, 2026');
    expect(rangeLabel(PD('2025-12-01'), PD('2026-01-15'), 'dmy')).toBe('1 Dec 2025–15 Jan 2026');
  });
  it('period labels', () => {
    const cal: CalendarSpec = { ...IST, fiscalYearStartMonth: 4 };
    expect(periodLabel(PD('2026-11-09'), 'week', cal, 'dmy')).toBe('Week of 9 Nov 2026');
    expect(periodLabel(PD('2026-11-09'), 'week', cal, 'mdy')).toBe('Week of Nov 9, 2026');
    expect(periodLabel(PD('2026-11-01'), 'month', cal, 'dmy')).toBe('Nov 2026');
    expect(periodLabel(PD('2026-10-01'), 'quarter', cal, 'dmy')).toBe('Q4 2026');
    expect(periodLabel(PD('2026-04-01'), 'fiscal_year', cal, 'dmy')).toBe('FY 2026–27');
    expect(periodLabel(PD('2026-10-01'), 'fiscal_quarter', cal, 'dmy')).toBe('Q3 FY 2026–27');
  });
  it('bounds for every time-column type', () => {
    const d = PD('2026-03-09');
    expect(boundValue(d, 'date', 'America/New_York')).toBe('2026-03-09');
    expect(boundValue(d, 'timestamp_local', 'America/New_York')).toBe('2026-03-09 00:00:00');
    expect(boundValue(d, 'timestamp_utc', 'America/New_York')).toBe('2026-03-09 04:00:00');
    expect(boundValue(d, 'epoch_s', 'UTC')).toBe(String(Date.UTC(2026, 2, 9) / 1000));
    expect(boundValue(d, 'epoch_ms', 'UTC')).toBe(String(Date.UTC(2026, 2, 9)));
  });
  it('a skipped midnight moves forward (America/Havana, 2026-03-08)', () => {
    expect(boundValue(PD('2026-03-08'), 'timestamptz', 'America/Havana')).toBe('2026-03-08T01:00:00-04:00');
  });
  it('week offsets', () => {
    expect([weekOffset('monday'), weekOffset('sunday'), weekOffset('saturday')]).toEqual([0, 1, 2]);
  });
});
