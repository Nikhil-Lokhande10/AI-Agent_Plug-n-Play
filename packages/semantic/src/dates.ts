import { type Clock, Temporal } from '@wingman/shared';
import type { ResolvedTime, TimeRange } from './types.js';

type PlainDate = Temporal.PlainDate;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 Nov 2026", "1–31 Oct 2026", "1 Oct–15 Nov 2026", "1 Dec 2025–15 Jan 2026" (inclusive end). */
export function rangeLabel(from: PlainDate, lastDay: PlainDate): string {
  const d = (x: PlainDate) => `${x.day} ${MONTHS[x.month - 1]}`;
  if (from.equals(lastDay)) return `${d(from)} ${from.year}`;
  if (from.year !== lastDay.year) return `${d(from)} ${from.year}–${d(lastDay)} ${lastDay.year}`;
  if (from.month === lastDay.month) return `${from.day}–${d(lastDay)} ${from.year}`;
  return `${d(from)}–${d(lastDay)} ${from.year}`;
}

export const today = (clock: Clock, tz: string): PlainDate => clock.now().toZonedDateTimeISO(tz).toPlainDate();

function relative(token: string, n: number | null, t: PlainDate): [PlainDate, PlainDate] {
  const tomorrow = t.add({ days: 1 });
  const monday = t.subtract({ days: t.dayOfWeek - 1 });
  const month1 = t.with({ day: 1 });
  const quarter1 = t.with({ month: Math.floor((t.month - 1) / 3) * 3 + 1, day: 1 });
  const year1 = t.with({ month: 1, day: 1 });
  switch (token) {
    case 'today':
      return [t, tomorrow];
    case 'yesterday':
      return [t.subtract({ days: 1 }), t];
    case 'this_week':
      return [monday, tomorrow];
    case 'last_week':
      return [monday.subtract({ days: 7 }), monday];
    case 'this_month':
      return [month1, tomorrow];
    case 'last_month':
      return [month1.subtract({ months: 1 }), month1];
    case 'this_quarter':
      return [quarter1, tomorrow];
    case 'last_quarter':
      return [quarter1.subtract({ months: 3 }), quarter1];
    case 'this_year':
      return [year1, tomorrow];
    case 'last_year':
      return [year1.subtract({ years: 1 }), year1];
    case 'last_n_days':
      return [t.subtract({ days: (n as number) - 1 }), tomorrow];
    case 'last_n_months':
      return [month1.subtract({ months: (n as number) - 1 }), tomorrow];
    default:
      throw new Error(`unknown time token ${token}`);
  }
}

/** Local midnight of `date` in `tz` with that date's offset, e.g. 2026-10-01T00:00:00+05:30. */
export const midnightParam = (date: PlainDate, tz: string): string =>
  date.toZonedDateTime({ timeZone: tz }).toString({ timeZoneName: 'never', smallestUnit: 'second' });

/**
 * Resolve a planner time range to a half-open [from, toExclusive) in the layer timezone (01 §8).
 * Returns a clarification when an absolute range is backwards.
 */
export function resolveTime(
  range: TimeRange,
  opts: { clock: Clock; timezone: string; columnType: 'timestamptz' | 'date' },
): { ok: ResolvedTime; notes: string[] } | { clarify: string } {
  const t = today(opts.clock, opts.timezone);
  const notes: string[] = [];
  let from: PlainDate;
  let to: PlainDate;
  if (range.type === 'relative') [from, to] = relative(range.token as string, range.n, t);
  else {
    from = Temporal.PlainDate.from(range.from as string);
    const last = Temporal.PlainDate.from(range.to as string);
    if (Temporal.PlainDate.compare(from, last) > 0)
      return { clarify: `The start date ${range.from} is after the end date ${range.to}. Which dates did you mean?` };
    to = last.add({ days: 1 });
    const cap = t.add({ days: 1 });
    if (Temporal.PlainDate.compare(to, cap) > 0) {
      to = cap;
      notes.push('Range ends today.');
    }
    if (Temporal.PlainDate.compare(from, to) >= 0)
      return { clarify: `The range starting ${range.from} is in the future. Which dates did you mean?` };
  }
  const param = (d: PlainDate) => (opts.columnType === 'date' ? d.toString() : midnightParam(d, opts.timezone));
  return {
    ok: {
      from: from.toString(),
      toExclusive: to.toString(),
      fromParam: param(from),
      toExclusiveParam: param(to),
      label: rangeLabel(from, to.subtract({ days: 1 })),
      columnType: opts.columnType,
    },
    notes,
  };
}
