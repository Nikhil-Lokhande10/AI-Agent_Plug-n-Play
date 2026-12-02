import { type Clock, Temporal } from '@wingman/shared';
import type { CalendarSpec, TimeColumnType, TimeRange, Weekday } from './types.js';
import { WEEKDAYS } from './types.js';

type PD = Temporal.PlainDate;
const PlainDate = Temporal.PlainDate;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
export type DateOrder = 'dmy' | 'mdy';
export type RangeUnit = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'fiscal_quarter' | 'fiscal_year';
export type RangeKind =
  | { type: 'to_date'; unit: RangeUnit }
  | { type: 'whole'; unit: RangeUnit; count: number }
  | { type: 'days'; count: number };
export interface ResolvedRange {
  from: PD;
  toExclusive: PD;
  label: string;
  kind: RangeKind;
}

/** en-US reads month-day-year; everything else day-month-year (11 §3.6). */
export const dateOrder = (locale: string): DateOrder => (locale === 'en-US' ? 'mdy' : 'dmy');
export const monthName = (m: number) => MONTH_NAMES[m - 1] as string;
export const weekdayName = (d: PD) => (WEEKDAYS[d.dayOfWeek - 1] as string).replace(/^./, (c) => c.toUpperCase());
export const today = (clock: Clock, tz: string): PD => clock.now().toZonedDateTimeISO(tz).toPlainDate();

/** "15 Nov 2026" / "Nov 15, 2026"; ranges "1 Oct–15 Nov 2026" / "Oct 1–Nov 15, 2026" (inclusive end). */
export function rangeLabel(from: PD, lastDay: PD, order: DateOrder = 'dmy'): string {
  const m = (x: PD) => MONTHS[x.month - 1] as string;
  if (order === 'mdy') {
    if (from.equals(lastDay)) return `${m(from)} ${from.day}, ${from.year}`;
    if (from.year !== lastDay.year)
      return `${m(from)} ${from.day}, ${from.year}–${m(lastDay)} ${lastDay.day}, ${lastDay.year}`;
    if (from.month === lastDay.month) return `${m(from)} ${from.day}–${lastDay.day}, ${from.year}`;
    return `${m(from)} ${from.day}–${m(lastDay)} ${lastDay.day}, ${from.year}`;
  }
  const d = (x: PD) => `${x.day} ${m(x)}`;
  if (from.equals(lastDay)) return `${d(from)} ${from.year}`;
  if (from.year !== lastDay.year) return `${d(from)} ${from.year}–${d(lastDay)} ${lastDay.year}`;
  if (from.month === lastDay.month) return `${from.day}–${d(lastDay)} ${from.year}`;
  return `${d(from)}–${d(lastDay)} ${from.year}`;
}

/** Period labels for grain columns: "Week of 9 Nov 2026" / "Week of Nov 9, 2026", "Nov 2026", "Q4 2026", "FY 2026–27". */
export function periodLabel(start: PD, grain: string, cal: CalendarSpec, order: DateOrder): string {
  if (grain === 'day') return rangeLabel(start, start, order);
  if (grain === 'week') return `Week of ${rangeLabel(start, start, order)}`;
  if (grain === 'month') return `${MONTHS[start.month - 1]} ${start.year}`;
  if (grain === 'quarter') return `Q${Math.floor((start.month - 1) / 3) + 1} ${start.year}`;
  if (grain === 'year') return String(start.year);
  const fy = fiscalYearOf(start, cal);
  if (grain === 'fiscal_year') return fiscalYearLabel(fy, cal);
  return `Q${fiscalQuarterIndex(start, cal)} ${fiscalYearLabel(fy, cal)}`;
}

// ---- weeks and fiscal years ----
export const isoDay = (w: Weekday) => WEEKDAYS.indexOf(w) + 1;
/** Offset o used by week truncation: (8 − isoDay(weekStart)) mod 7 (11 §3.2). */
export const weekOffset = (w: Weekday) => (8 - isoDay(w)) % 7;
export const weekStartOf = (d: PD, w: Weekday) => d.subtract({ days: (d.dayOfWeek - isoDay(w) + 7) % 7 });

/** The calendar year a fiscal year starts in. */
export const fiscalYearOf = (d: PD, cal: CalendarSpec) => (d.month >= cal.fiscalYearStartMonth ? d.year : d.year - 1);
export const fiscalYearStart = (y: number, cal: CalendarSpec) =>
  PlainDate.from({ year: y, month: cal.fiscalYearStartMonth, day: 1 });
export const fiscalQuarterIndex = (d: PD, cal: CalendarSpec) =>
  Math.floor(((d.month - cal.fiscalYearStartMonth + 12) % 12) / 3) + 1;
export function fiscalYearLabel(startYear: number, cal: CalendarSpec): string {
  const s = cal.fiscalYearStartMonth;
  const end = s === 1 ? startYear : startYear + 1;
  if (cal.fiscalYearLabel === 'end_year' || s === 1) return `FY ${end}`;
  return `FY ${startYear}–${String(end % 100).padStart(2, '0')}`;
}
const fiscalQuarterStart = (d: PD, cal: CalendarSpec) => {
  const fy = fiscalYearStart(fiscalYearOf(d, cal), cal);
  return fy.add({ months: (fiscalQuarterIndex(d, cal) - 1) * 3 });
};

/** Resolve a planner time range in the layer calendar: half-open [from, toExclusive) of local dates (11 §3.1). */
export function resolveTimeRange(
  range: TimeRange,
  opts: { clock: Clock; calendar: CalendarSpec; order?: DateOrder },
): { ok: ResolvedRange; notes: string[] } | { clarify: string } {
  const cal = opts.calendar;
  const order = opts.order ?? 'dmy';
  const t = today(opts.clock, cal.timezone);
  const tomorrow = t.add({ days: 1 });
  const notes: string[] = [];
  const done = (from: PD, toEx: PD, kind: RangeKind, label?: string) => ({
    ok: { from, toExclusive: toEx, kind, label: label ?? rangeLabel(from, toEx.subtract({ days: 1 }), order) },
    notes,
  });
  if (range.type === 'absolute') {
    const from = PlainDate.from(range.from as string);
    const last = PlainDate.from(range.to as string);
    if (PlainDate.compare(from, last) > 0)
      return { clarify: `The start date ${range.from} is after the end date ${range.to}. Which dates did you mean?` };
    let to = last.add({ days: 1 });
    if (PlainDate.compare(to, tomorrow) > 0) {
      to = tomorrow;
      notes.push('Range ends today.');
    }
    if (PlainDate.compare(from, to) >= 0)
      return { clarify: `The range starting ${range.from} is in the future. Which dates did you mean?` };
    return done(from, to, absoluteKind(from, to));
  }
  const monday = weekStartOf(t, cal.weekStart);
  const month1 = t.with({ day: 1 });
  const quarter1 = t.with({ month: Math.floor((t.month - 1) / 3) * 3 + 1, day: 1 });
  const year1 = t.with({ month: 1, day: 1 });
  const fy1 = fiscalYearStart(fiscalYearOf(t, cal), cal);
  const fq1 = fiscalQuarterStart(t, cal);
  const fyl = fiscalYearLabel(fiscalYearOf(t, cal), cal);
  const n = range.n ?? 1;
  switch (range.token) {
    case 'today':
      return done(t, tomorrow, { type: 'to_date', unit: 'day' });
    case 'yesterday':
      return done(t.subtract({ days: 1 }), t, { type: 'whole', unit: 'day', count: 1 });
    case 'this_week':
      return done(monday, tomorrow, { type: 'to_date', unit: 'week' });
    case 'last_week':
      return done(monday.subtract({ days: 7 }), monday, { type: 'whole', unit: 'week', count: 1 });
    case 'this_month':
      return done(month1, tomorrow, { type: 'to_date', unit: 'month' });
    case 'last_month':
      return done(month1.subtract({ months: 1 }), month1, { type: 'whole', unit: 'month', count: 1 });
    case 'this_quarter':
      return done(quarter1, tomorrow, { type: 'to_date', unit: 'quarter' });
    case 'last_quarter':
      return done(quarter1.subtract({ months: 3 }), quarter1, { type: 'whole', unit: 'quarter', count: 1 });
    case 'this_year':
      return done(year1, tomorrow, { type: 'to_date', unit: 'year' });
    case 'last_year':
      return done(year1.subtract({ years: 1 }), year1, { type: 'whole', unit: 'year', count: 1 });
    case 'last_n_days':
      return done(t.subtract({ days: n - 1 }), tomorrow, { type: 'days', count: n });
    case 'last_n_months':
      // 01 §8.1: includes the current (partial) month, so it is a day range, not whole months.
      return done(month1.subtract({ months: n - 1 }), tomorrow, {
        type: 'days',
        count: month1.subtract({ months: n - 1 }).until(tomorrow).days,
      });
    case 'this_fiscal_year':
      return done(fy1, tomorrow, { type: 'to_date', unit: 'fiscal_year' }, `${fyl} (to date)`);
    case 'last_fiscal_year': {
      const from = fy1.subtract({ years: 1 });
      return done(from, fy1, { type: 'whole', unit: 'fiscal_year', count: 1 }, fiscalYearLabel(from.year, cal));
    }
    case 'this_fiscal_quarter':
      return done(
        fq1,
        tomorrow,
        { type: 'to_date', unit: 'fiscal_quarter' },
        `Q${fiscalQuarterIndex(t, cal)} ${fyl} (to date)`,
      );
    case 'last_fiscal_quarter': {
      const from = fq1.subtract({ months: 3 });
      return done(
        from,
        fq1,
        { type: 'whole', unit: 'fiscal_quarter', count: 1 },
        `Q${fiscalQuarterIndex(from, cal)} ${fiscalYearLabel(fiscalYearOf(from, cal), cal)}`,
      );
    }
    default:
      throw new Error(`unknown time token ${range.token}`);
  }
}

/** Absolute ranges that are exactly whole aligned months, quarters or years are tagged as such. */
function absoluteKind(from: PD, to: PD): RangeKind {
  const months = (to.year - from.year) * 12 + to.month - from.month;
  if (from.day === 1 && to.day === 1 && months > 0) {
    if (from.month === 1 && months % 12 === 0) return { type: 'whole', unit: 'year', count: months / 12 };
    if ((from.month - 1) % 3 === 0 && months % 3 === 0) return { type: 'whole', unit: 'quarter', count: months / 3 };
    return { type: 'whole', unit: 'month', count: months };
  }
  return { type: 'days', count: from.until(to).days };
}

const shift = (d: PD, unit: RangeUnit, count: number, sign: 1 | -1): PD => {
  const n = count * sign;
  if (unit === 'day') return d.add({ days: n });
  if (unit === 'week') return d.add({ days: 7 * n });
  if (unit === 'month') return d.add({ months: n });
  if (unit === 'quarter' || unit === 'fiscal_quarter') return d.add({ months: 3 * n });
  return d.add({ years: n });
};

/** 11 §3.5: the period before a range of the same kind, clamped for to-date ranges. */
export function previousPeriod(r: Pick<ResolvedRange, 'from' | 'toExclusive' | 'kind'>): { from: PD; toExclusive: PD } {
  if (r.kind.type === 'days')
    return {
      from: r.from.subtract({ days: r.kind.count }),
      toExclusive: r.toExclusive.subtract({ days: r.kind.count }),
    };
  if (r.kind.type === 'whole') {
    const { unit, count } = r.kind;
    return { from: shift(r.from, unit, count, -1), toExclusive: shift(r.toExclusive, unit, count, -1) };
  }
  const from = shift(r.from, r.kind.unit, 1, -1);
  const span = r.from.until(r.toExclusive).days;
  const end = from.add({ days: span });
  return { from, toExclusive: PlainDate.compare(end, r.from) < 0 ? end : r.from };
}

export const samePeriodLastYear = (r: Pick<ResolvedRange, 'from' | 'toExclusive'>) => ({
  from: r.from.subtract({ years: 1 }),
  toExclusive: r.toExclusive.subtract({ years: 1 }),
});

/** The bound value for a range predicate on a column of the given time type (11 §6.1). Instants use local midnight. */
export function boundValue(date: PD, type: TimeColumnType, tz: string): string {
  if (type === 'date') return date.toString();
  if (type === 'timestamp_local') return `${date.toString()} 00:00:00`;
  const zdt = date.toZonedDateTime({ timeZone: tz, plainTime: '00:00' });
  if (type === 'timestamptz') return zdt.toString({ timeZoneName: 'never', smallestUnit: 'second' });
  if (type === 'timestamp_utc')
    return zdt
      .toInstant()
      .toZonedDateTimeISO('UTC')
      .toPlainDateTime()
      .toString({ smallestUnit: 'second' })
      .replace('T', ' ');
  const ms = zdt.epochMilliseconds;
  return String(type === 'epoch_ms' ? ms : Math.floor(ms / 1000));
}
