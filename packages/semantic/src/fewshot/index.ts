import { metricEntity } from '../load.js';
import { padOutput } from '../planner.js';
import type { LoadedLayer, PlannerOutput } from '../types.js';

export interface FewShotExample {
  question: string;
  output: PlannerOutput;
}

/** 11 §7.4: reject any curated few-shot whose filter values match another tenant's private values. */
export function validateCuratedFewShots(curated: FewShotExample[], tenantValues: Map<string, Set<string>>): string[] {
  const counts = new Map<string, number>();
  for (const vals of tenantValues.values()) {
    for (const v of vals) counts.set(v.toLowerCase(), (counts.get(v.toLowerCase()) ?? 0) + 1);
  }
  const numTenants = tenantValues.size;
  const issues: string[] = [];
  for (const ex of curated) {
    if (ex.output.kind !== 'query' || !ex.output.query) continue;
    for (const f of ex.output.query.filters) {
      for (const v of f.values) {
        const c = counts.get(v.toLowerCase()) ?? 0;
        if (c > 0 && c < numTenants) {
          issues.push(`few-shot "${ex.question}" uses tenant-specific value "${v}" on dimension "${f.dimension}"`);
        }
      }
    }
  }
  return issues;
}

const lowerMetric = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);

/**
 * 11 §7.4: synthesize per-tenant few-shot examples up to 8 using only this tenant's own allowed values
 * (and curated examples first, if any). Output is deterministic across runs.
 */
export function synthesizeFewShots(opts: {
  loaded: LoadedLayer;
  allowedValues: Record<string, string[]>;
  curated?: FewShotExample[];
  maxCount?: number;
}): FewShotExample[] {
  const { loaded, allowedValues, curated = [], maxCount = 8 } = opts;
  const { layer } = loaded;
  const out: FewShotExample[] = [...curated];
  const seenQuestions = new Set(out.map((e) => e.question.toLowerCase()));
  if (out.length >= maxCount) return out.slice(0, maxCount);

  const timeMetrics = Object.entries(layer.metrics)
    .filter(([, m]) => m.timeBased)
    .map(([name]) => name);
  const allMetrics = Object.keys(layer.metrics);
  const metricPool = timeMetrics.length > 0 ? timeMetrics : allMetrics;
  if (metricPool.length === 0) return out;

  const pickDim = (mName: string) => {
    const m = layer.metrics[mName]!;
    const ent = metricEntity(layer, m);
    if (!ent) return null;
    const reach = loaded.reachable.get(ent) ?? new Set<string>();
    for (const dName of Object.keys(layer.dimensions)) {
      if (!reach.has(dName)) continue;
      const d = layer.dimensions[dName]!;
      if (d.sensitive || d.maxValuesInPrompt <= 0) continue;
      const vals = d.valueLabels
        ? Object.keys(d.valueLabels)
            .sort()
            .map((k) => d.valueLabels![k]!)
        : [...(allowedValues[dName] ?? [])].sort();
      if (vals.length > 0 && vals.length <= d.maxValuesInPrompt) {
        return { name: dName, dim: d, firstValue: vals[0]! };
      }
    }
    return null;
  };

  const candidates: FewShotExample[] = [];
  const metricAt = (i: number) => metricPool[i % metricPool.length]!;

  // S1: {metric} last month
  {
    const m = metricAt(0);
    candidates.push({
      question: `${layer.metrics[m]!.label} last month`,
      output: padOutput({
        kind: 'query',
        query: { metrics: [m], timeRange: { type: 'relative', token: 'last_month' } },
      }),
    });
  }
  // S2: {metric} by {dimension} this year
  {
    const m = metricAt(1);
    const d = pickDim(m);
    if (d) {
      candidates.push({
        question: `${layer.metrics[m]!.label} by ${d.dim.label.toLowerCase()} this year`,
        output: padOutput({
          kind: 'query',
          query: { metrics: [m], dimensions: [d.name], timeRange: { type: 'relative', token: 'this_year' } },
        }),
      });
    }
  }
  // S3: Which 3 {dimension} values had the highest {metric} in the last 30 days?
  {
    const m = metricAt(2);
    const d = pickDim(m);
    if (d) {
      candidates.push({
        question: `Which 3 ${d.dim.label.toLowerCase()} values had the highest ${lowerMetric(layer.metrics[m]!.label)} in the last 30 days?`,
        output: padOutput({
          kind: 'query',
          query: {
            metrics: [m],
            dimensions: [d.name],
            timeRange: { type: 'relative', token: 'last_n_days', n: 30 },
            orderBy: { by: 'metric', name: m, direction: 'desc' },
            limit: 3,
          },
        }),
      });
    }
  }
  // S4: {metric} per month this year
  {
    const m = metricAt(3);
    candidates.push({
      question: `${layer.metrics[m]!.label} per month this year`,
      output: padOutput({
        kind: 'query',
        query: { metrics: [m], timeGrain: 'month', timeRange: { type: 'relative', token: 'this_year' } },
      }),
    });
  }
  // S5: {metric} for {value} last quarter
  {
    const m = metricAt(4);
    const d = pickDim(m);
    if (d) {
      candidates.push({
        question: `${layer.metrics[m]!.label} for ${d.firstValue} last quarter`,
        output: padOutput({
          kind: 'query',
          query: {
            metrics: [m],
            filters: [{ dimension: d.name, op: 'eq', values: [d.firstValue] }],
            timeRange: { type: 'relative', token: 'last_quarter' },
          },
        }),
      });
    }
  }
  // S6: {metric} this month compared with last month
  {
    const m = metricAt(5);
    candidates.push({
      question: `${layer.metrics[m]!.label} this month compared with last month`,
      output: padOutput({
        kind: 'query',
        query: {
          metrics: [m],
          timeRange: { type: 'relative', token: 'this_month' },
          compare: { type: 'previous_period' },
        },
      }),
    });
  }
  // S7: What will the weather be tomorrow?
  {
    const entLabels = [
      ...new Set(
        metricPool.slice(0, 3).map((mName) => {
          const ent = metricEntity(layer, layer.metrics[mName]!);
          return ent ? layer.entities[ent]!.label.toLowerCase() : '';
        }),
      ),
    ].filter(Boolean);
    candidates.push({
      question: 'What will the weather be tomorrow?',
      output: padOutput({
        kind: 'cannot_answer',
        reason: `That isn't in this data. I can answer questions about ${entLabels.join(', ')}.`,
      }),
    });
  }
  // S8: How much did we do last week?
  if (timeMetrics.length >= 2) {
    candidates.push({
      question: 'How much did we do last week?',
      output: padOutput({
        kind: 'clarify',
        clarification: {
          question: 'Which metric would you like?',
          options: timeMetrics.slice(0, 3).map((m) => layer.metrics[m]!.label),
        },
      }),
    });
  }

  for (const c of candidates) {
    if (out.length >= maxCount) break;
    if (seenQuestions.has(c.question.toLowerCase())) continue;
    seenQuestions.add(c.question.toLowerCase());
    out.push(c);
  }
  return out;
}
