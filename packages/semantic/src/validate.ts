import { type Clock, type ProblemCode, Temporal } from '@wingman/shared';
import {
  boundValue,
  type DateOrder,
  previousPeriod,
  rangeLabel,
  resolveTimeRange,
  samePeriodLastYear,
} from './calendar.js';
import { metricEntity, timeColumn } from './load.js';
import type { LoadedLayer, PlannerQuery, RequestFilter, ResolvedTime, ValidatedRequest } from './types.js';
import { matchValue } from './values.js';

export type AllowedValuesResult = { open: true } | { open: false; values: string[] };
export type AllowedValuesFn = (dimension: string) => Promise<AllowedValuesResult>;
export type Validation =
  | { ok: ValidatedRequest }
  | { clarify: { question: string; options: string[] }; at?: { filter: number; value: number } }
  | { refuse: { reason: string; code: ProblemCode } }
  | { repair: string[] };

const plural = (s: string) => (s.endsWith('s') ? s : `${s}s`);
const dupes = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);

/** 01 §7.2: semantic validation of a schema-valid, consistent planner query. */
export async function validateRequest(
  q: PlannerQuery,
  loaded: LoadedLayer,
  allowedValues: AllowedValuesFn,
  clock: Clock,
  order: DateOrder = 'dmy',
): Promise<Validation> {
  const { layer } = loaded;
  const metricNames = Object.keys(layer.metrics);
  const dimNames = Object.keys(layer.dimensions);

  // 1. Metrics
  const unknownMetrics = q.metrics.filter((m) => !Object.hasOwn(layer.metrics, m));
  if (unknownMetrics.length > 0)
    return { repair: unknownMetrics.map((m) => `Unknown metric "${m}". Valid metrics: ${metricNames.join(', ')}.`) };
  if (dupes(q.metrics).length > 0) return { repair: [`Metric "${dupes(q.metrics)[0]}" is listed twice.`] };
  const metrics = q.metrics.map((m) => layer.metrics[m]!);
  const base = metricEntity(layer, metrics[0]!) as string;
  if (metrics.some((m) => metricEntity(layer, m) !== base))
    return {
      refuse: { reason: 'I can only combine metrics from the same area in one answer.', code: 'REQUEST_INVALID' },
    };
  const reach = loaded.reachable.get(base) ?? new Set<string>();
  const first = metrics[0]!;

  // 2–3. Dimensions and filter dimensions
  const used = [...q.dimensions, ...q.filters.map((f) => f.dimension)];
  const unknownDims = [...new Set(used.filter((d) => !Object.hasOwn(layer.dimensions, d)))];
  if (unknownDims.length > 0)
    return { repair: unknownDims.map((d) => `Unknown dimension "${d}". Valid dimensions: ${dimNames.join(', ')}.`) };
  if (dupes(q.dimensions).length > 0) return { repair: [`Dimension "${dupes(q.dimensions)[0]}" is listed twice.`] };
  for (const [d, verb] of [
    ...q.dimensions.map((d) => [d, 'split'] as const),
    ...q.filters.map((f) => [f.dimension, 'filtered'] as const),
  ]) {
    if (reach.has(d)) continue;
    const dim = layer.dimensions[d]!.label.toLowerCase();
    if (loaded.allReachable?.get(base)?.has(d))
      return {
        refuse: {
          reason: `This needs ${dim}, which is unavailable right now.`,
          code: 'DIMENSION_UNREACHABLE',
        },
      };
    return {
      refuse: {
        reason: `${first.label} can't be ${verb} by ${dim}, because ${base} records aren't linked to ${plural(dim)}.`,
        code: 'DIMENSION_UNREACHABLE',
      },
    };
  }

  // 3. Filter values against this tenant's allowed values
  const notes: string[] = [];
  const filters: RequestFilter[] = [];
  for (const [fi, f] of q.filters.entries()) {
    const dimension = layer.dimensions[f.dimension]!;
    if (f.op === 'is_null' || f.op === 'is_not_null') {
      if (f.values.length > 0) return { repair: [`"${f.op}" takes no values: use "values": [].`] };
      filters.push({ dimension: f.dimension, op: f.op, values: [] });
      continue;
    }
    if (dimension.valueLabels) {
      // 11 §2.5: a closed set; the planner may give a label or a raw value; bind the raw value.
      const labels = dimension.valueLabels;
      const raw: string[] = [];
      for (const [vi, v] of f.values.entries()) {
        const byKey = Object.keys(labels).find((k) => k.toLowerCase() === v.trim().toLowerCase());
        const m =
          byKey !== undefined ? { value: labels[byKey] as string, note: null } : matchValue(v, Object.values(labels));
        if ('options' in m)
          return {
            at: { filter: fi, value: vi },
            clarify: {
              question: `I couldn't find "${v}" in ${dimension.label.toLowerCase()}. Did you mean one of these?`,
              options: Object.values(labels).slice(0, 5),
            },
          };
        if (m.note) notes.push(m.note);
        const key = Object.keys(labels).find((k) => labels[k] === m.value) as string;
        if (!raw.includes(key)) raw.push(key);
      }
      filters.push({ dimension: f.dimension, op: f.op === 'eq' && raw.length > 1 ? 'in' : f.op, values: raw });
      continue;
    }
    const allowed = await allowedValues(f.dimension);
    if (allowed.open) {
      notes.push('No match will return no rows.');
      filters.push({ ...f, values: [...f.values] });
      continue;
    }
    const values: string[] = [];
    for (const [vi, v] of f.values.entries()) {
      const m = matchValue(v, allowed.values);
      if ('options' in m) {
        const dim = layer.dimensions[f.dimension]!;
        return {
          at: { filter: fi, value: vi },
          clarify: {
            question: `I couldn't find "${v}" in ${dim.label.toLowerCase()}. Did you mean one of these?`,
            options: m.options,
          },
        };
      }
      if (m.note) notes.push(m.note);
      if (!values.includes(m.value)) values.push(m.value);
    }
    filters.push({ dimension: f.dimension, op: f.op === 'eq' && values.length > 1 ? 'in' : f.op, values });
  }

  // 4. Time & compare-to (11 §6.5)
  const tc = timeColumn(loaded, base);
  const nonTime = metrics.find((m) => !m.timeBased);
  if (nonTime && (q.timeRange !== null || q.timeGrain !== null || q.compare !== null))
    return {
      refuse: {
        reason: `'${nonTime.label}' is a current count and can't be filtered by date.`,
        code: 'REQUEST_INVALID',
      },
    };
  if (q.compare !== null) {
    if (q.timeRange === null) return { repair: ['compare requires a non-null timeRange.'] };
    if (q.timeGrain !== null) return { repair: ['compare cannot be used with timeGrain; set timeGrain to null.'] };
  }
  let time: ResolvedTime | null = null;
  let compareTime: ResolvedTime | null = null;
  let timeLabel = nonTime ? 'right now' : 'all time';
  if (q.timeRange && tc) {
    const r = q.timeRange;
    if (r.type === 'absolute' && [r.from, r.to].some((d) => !isRealDate(d)))
      return { repair: ['timeRange "from" and "to" must be real calendar dates (YYYY-MM-DD).'] };
    const res = resolveTimeRange(r, { clock, calendar: layer.calendar, order });
    if ('clarify' in res) return { clarify: { question: res.clarify, options: [] } };
    const tz = layer.calendar.timezone;
    time = {
      from: res.ok.from.toString(),
      toExclusive: res.ok.toExclusive.toString(),
      fromParam: boundValue(res.ok.from, tc.type, tz),
      toExclusiveParam: boundValue(res.ok.toExclusive, tc.type, tz),
      label: res.ok.label,
      columnType: tc.type,
      kind: res.ok.kind,
    };
    timeLabel = res.ok.label;
    notes.push(...res.notes);
    if (q.compare !== null) {
      const cmp = q.compare.type === 'previous_period' ? previousPeriod(res.ok) : samePeriodLastYear(res.ok);
      compareTime = {
        from: cmp.from.toString(),
        toExclusive: cmp.toExclusive.toString(),
        fromParam: boundValue(cmp.from, tc.type, tz),
        toExclusiveParam: boundValue(cmp.toExclusive, tc.type, tz),
        label: rangeLabel(cmp.from, cmp.toExclusive.subtract({ days: 1 }), order),
        columnType: tc.type,
        kind: res.ok.kind,
      };
    }
  } else if (q.timeRange && !tc && loaded.disabledJoins?.size) {
    return {
      refuse: {
        reason: `This needs ${first.label.toLowerCase()}, which is unavailable right now.`,
        code: 'DIMENSION_UNREACHABLE',
      },
    };
  } else if (!nonTime) notes.push('All available data.');

  // 5. Order and limit
  let orderBy = q.orderBy;
  if (orderBy) {
    const pool = orderBy.by === 'metric' ? q.metrics : q.dimensions;
    if (!pool.includes(orderBy.name))
      return {
        repair: [
          `orderBy "${orderBy.name}" must be one of the requested ${orderBy.by}s: ${pool.join(', ') || '(none)'}.`,
        ],
      };
  } else if (q.limit !== null) orderBy = { by: 'metric', name: q.metrics[0]!, direction: 'desc' };

  // 6. Shape caps
  if (q.timeGrain !== null && q.dimensions.length >= 2)
    return { refuse: { reason: 'Too many groupings for one answer; drop one.', code: 'REQUEST_INVALID' } };

  const canonical: PlannerQuery = { ...q, filters, orderBy };
  return {
    ok: {
      baseEntity: base,
      metrics: [...q.metrics],
      dimensions: [...q.dimensions],
      filters,
      time,
      timeLabel,
      timeGrain: q.timeGrain,
      compare: q.compare,
      compareTime,
      orderBy,
      limit: q.limit,
      notes,
      canonical,
    },
  };
}

function isRealDate(d: string | null): boolean {
  try {
    return d !== null && Temporal.PlainDate.from(d, { overflow: 'reject' }).toString() === d;
  } catch {
    return false;
  }
}
