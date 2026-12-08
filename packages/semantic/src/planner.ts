import type { PlannerOutput, PlannerQuery, TimeRange } from './types.js';

/** 01 §7.1 consistency rules, checked after schema validation. Each message is repairable. */
export function consistencyProblems(o: PlannerOutput): string[] {
  const p: string[] = [];
  if (o.kind === 'query') {
    if (o.query === null) p.push('kind "query" needs a non-null "query".');
    if (o.clarification !== null || o.reason !== null)
      p.push('kind "query" needs "clarification" and "reason" to be null.');
  }
  if (o.kind === 'clarify' && o.clarification === null) p.push('kind "clarify" needs a non-null "clarification".');
  if (o.kind === 'cannot_answer' && o.reason === null) p.push('kind "cannot_answer" needs a non-null "reason".');
  for (const k of ['help', 'general'] as const)
    if (o.kind === k && (o.query !== null || o.clarification !== null || o.reason !== null))
      p.push(`kind "${k}" needs "query", "clarification" and "reason" to be null.`);

  const t = o.query?.timeRange;
  if (t?.type === 'relative') {
    if (t.token === null) p.push('a relative timeRange needs a "token".');
    if (t.from !== null || t.to !== null) p.push('a relative timeRange needs "from" and "to" to be null.');
    const needsN = t.token === 'last_n_days' || t.token === 'last_n_months';
    if (needsN && t.n === null) p.push(`token "${t.token}" needs "n".`);
    if (!needsN && t.n !== null) p.push(`token "${t.token}" needs "n" to be null.`);
  }
  if (t?.type === 'absolute') {
    if (t.from === null || t.to === null) p.push('an absolute timeRange needs "from" and "to".');
    if (t.token !== null || t.n !== null) p.push('an absolute timeRange needs "token" and "n" to be null.');
  }
  for (const f of o.query?.filters ?? []) {
    if ((f.op === 'is_null' || f.op === 'is_not_null') && f.values.length > 0)
      p.push(`filter op "${f.op}" requires "values" to be [].`);
    if ((f.op === 'eq' || f.op === 'in' || f.op === 'not_in') && f.values.length === 0)
      p.push(`filter op "${f.op}" requires at least one value.`);
  }
  return p;
}

type PartialQuery = Partial<Omit<PlannerQuery, 'timeRange'>> & {
  metrics: string[];
  timeRange?: Partial<TimeRange> & Pick<TimeRange, 'type'>;
};

/** Pad a short-hand query (golden sets, few-shots) to the full planner shape: omitted → null / []. */
export function padQuery(p: PartialQuery): PlannerQuery {
  const t = p.timeRange;
  return {
    metrics: p.metrics,
    dimensions: p.dimensions ?? [],
    filters: p.filters ?? [],
    timeRange: t
      ? { type: t.type, token: t.token ?? null, n: t.n ?? null, from: t.from ?? null, to: t.to ?? null }
      : null,
    timeGrain: p.timeGrain ?? null,
    compare: p.compare ?? null,
    orderBy: p.orderBy ?? null,
    limit: p.limit ?? null,
  };
}

/** Pad a short-hand planner output. */
export function padOutput(o: {
  kind: PlannerOutput['kind'];
  query?: PartialQuery | null;
  clarification?: PlannerOutput['clarification'];
  reason?: string | null;
}): PlannerOutput {
  return {
    kind: o.kind,
    query: o.query ? padQuery(o.query) : null,
    clarification: o.clarification ?? null,
    reason: o.reason ?? null,
  };
}
