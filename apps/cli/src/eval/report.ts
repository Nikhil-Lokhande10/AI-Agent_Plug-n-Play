import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { systemClock } from '@wingman/shared';
import { percentile } from './grade.js';
import type { EvalRun, ItemResult } from './runner.js';

export interface Metrics {
  items: number;
  correct: number;
  wrong: number;
  accuracy: number;
  coverage: number;
  wrongAnswerRate: number;
  refusalPrecision: number | null;
  followupAccuracy: number | null;
  retrievalRecall: number | null;
  retrievalRetryRate: number;
  fullCatalogRetries: number;
  p50TotalMs: number;
  p95TotalMs: number;
  p50PlanMs: number;
  p95PlanMs: number;
  p50PromptTokens: number;
  p95PromptTokens: number;
  callsPerItem: number;
  repairsPerItem: number;
  stability: number | null;
  crossTenantOptions: string[];
}

const ratio = (a: number, b: number) => (b === 0 ? 0 : a / b);
const isWrong = (r: ItemResult) => r.status === 'wrong_shape' || r.status === 'wrong_values';

/** 02 §5.6: accuracy = correct ÷ (correct + wrong); coverage = (correct + wrong) ÷ in-scope items. */
export function metrics(results: ItemResult[]): Metrics {
  const inScope = results.filter((r) => r.set !== 'refuse' && r.set !== 'followups');
  const refuse = results.filter((r) => r.set === 'refuse');
  const follow = results.filter((r) => r.set === 'followups');
  const correct = inScope.filter((r) => r.status === 'correct').length;
  const wrong = inScope.filter(isWrong).length;
  const fCorrect = follow.filter((r) => r.status === 'correct').length;
  const fWrong = follow.filter(isWrong).length;
  const groups = new Map<string, string[]>();
  for (const r of results)
    groups.set(`${r.set}:${r.id}`, [...(groups.get(`${r.set}:${r.id}`) ?? []), `${r.run.outcome}:${r.status}`]);
  const repeats = Math.max(...results.map((r) => r.repeat + 1), 1);
  const withRetrieved = inScope.filter((r) => r.run.retrieved !== null);
  const recallHits = withRetrieved.filter((r) => {
    const req = r.expectedRequest as { metrics?: string[]; dimensions?: string[] } | null;
    if (!req || !r.run.retrieved) return false;
    const ms = new Set(r.run.retrieved.metrics);
    const ds = new Set(r.run.retrieved.dimensions);
    return (req.metrics ?? []).every((m) => ms.has(m)) && (req.dimensions ?? []).every((d) => ds.has(d));
  }).length;
  const fullCatalogRetries = results.filter((r) => r.run.retrievalRetry).length;
  return {
    items: inScope.length,
    correct,
    wrong,
    accuracy: ratio(correct, correct + wrong),
    coverage: ratio(correct + wrong, inScope.length),
    wrongAnswerRate: ratio(wrong, inScope.length),
    refusalPrecision: refuse.length ? ratio(refuse.filter((r) => r.status === 'passed').length, refuse.length) : null,
    followupAccuracy: follow.length ? ratio(fCorrect, fCorrect + fWrong) : null,
    retrievalRecall: withRetrieved.length ? ratio(recallHits, withRetrieved.length) : null,
    retrievalRetryRate: ratio(fullCatalogRetries, results.length),
    fullCatalogRetries,
    p50TotalMs: percentile(
      results.map((r) => r.run.totalMs),
      50,
    ),
    p95TotalMs: percentile(
      results.map((r) => r.run.totalMs),
      95,
    ),
    p50PlanMs: percentile(
      results.map((r) => r.run.planMs),
      50,
    ),
    p95PlanMs: percentile(
      results.map((r) => r.run.planMs),
      95,
    ),
    p50PromptTokens: percentile(
      results.map((r) => r.run.promptTokens),
      50,
    ),
    p95PromptTokens: percentile(
      results.map((r) => r.run.promptTokens),
      95,
    ),
    callsPerItem: ratio(
      results.reduce((s, r) => s + r.run.llmCalls, 0),
      results.length,
    ),
    repairsPerItem: ratio(
      results.reduce((s, r) => s + Math.max(0, r.run.llmCalls - 1), 0),
      results.length,
    ),
    stability:
      repeats > 1 ? ratio([...groups.values()].filter((g) => new Set(g).size === 1).length, groups.size) : null,
    crossTenantOptions: [...new Set(results.flatMap((r) => r.leaks.map((l) => `${r.id}: ${l}`)))],
  };
}

const pct = (x: number | null) => (x === null ? '—' : `${(x * 100).toFixed(1)}%`);
const breakdown = (title: string, results: ItemResult[], key: (r: ItemResult) => string) => {
  const keys = [...new Set(results.map(key))].sort();
  const rows = keys.map((k) => {
    const m = metrics(results.filter((r) => key(r) === k));
    return `| ${k} | ${m.items} | ${pct(m.accuracy)} | ${pct(m.coverage)} |`;
  });
  return [`### By ${title}`, '', `| ${title} | items | accuracy | coverage |`, '|---|---|---|---|', ...rows, ''];
};

function gitCommit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/** Count cells that differ between expected and actual row matrices (11 §10.4). */
export function countDifferingCells(expected: unknown[][] | null, actual: unknown[][] | null): number {
  const e = expected ?? [];
  const a = actual ?? [];
  const rows = Math.max(e.length, a.length);
  let diff = 0;
  for (let r = 0; r < rows; r++) {
    const er = e[r] ?? [];
    const ar = a[r] ?? [];
    const cols = Math.max(er.length, ar.length);
    for (let c = 0; c < cols; c++) {
      if (JSON.stringify(er[c]) !== JSON.stringify(ar[c])) diff++;
    }
  }
  return diff;
}

function redactRequestShape(req: unknown): unknown {
  if (!req || typeof req !== 'object') return req;
  const r = req as Record<string, unknown>;
  const target = r.query && typeof r.query === 'object' ? (r.query as Record<string, unknown>) : r;
  const filters = Array.isArray(target.filters)
    ? target.filters.map((f: Record<string, unknown>) => ({
        dimension: f.dimension,
        op: f.op,
        valueCount: Array.isArray(f.values) ? f.values.length : 0,
      }))
    : undefined;
  return {
    ...(r.kind !== undefined ? { kind: r.kind } : {}),
    metrics: target.metrics,
    dimensions: target.dimensions,
    ...(filters !== undefined ? { filters } : {}),
    timeRange: target.timeRange,
    timeGrain: target.timeGrain,
    compare: target.compare,
    orderBy: target.orderBy,
    limit: target.limit,
  };
}

/** 11 §10.4: redact all cell values and option lists before serializing a confidential eval run. */
export function redactEvalRun(run: EvalRun): EvalRun {
  return {
    ...run,
    calls: [],
    results: run.results.map((r) => ({
      ...r,
      expectedRequest: redactRequestShape(r.expectedRequest),
      expectedRows: null,
      leaks: [],
      run: {
        ...r.run,
        rows: null,
        options: [],
        plannerOutput: redactRequestShape(r.run.plannerOutput),
      },
    })),
  };
}

/** 02 §6 + 11 §10.4: reports/eval-... or reports/local/<source>/eval-... for confidential sources. */
export function writeReports(run: EvalRun, outDir: string): { json: string; md: string; m: Metrics } {
  const m = metrics(run.results);
  const confidential = Boolean(run.meta.confidential);
  const effectiveOutDir =
    confidential && !/[\\/]local([\\/]|$)/.test(outDir)
      ? join(outDir, 'local', run.meta.sourceId ?? 'confidential')
      : outDir;
  const now = systemClock.now().toString({ smallestUnit: 'second' });
  const stamp = now.replace(/[-:]/g, '').replace(/Z$/, 'Z');
  const base = join(
    effectiveOutDir,
    `eval-${stamp}-${run.meta.provider}-${run.meta.model.replace(/[^A-Za-z0-9._-]/g, '_')}`,
  );
  mkdirSync(effectiveOutDir, { recursive: true });
  const commit = gitCommit();
  const payload = confidential ? redactEvalRun(run) : run;
  const jsonResults = confidential
    ? payload.results.map((r, idx) => {
        const raw = run.results[idx]!;
        return {
          ...r,
          expectedRowCount: raw.expectedRows?.length ?? 0,
          actualRowCount: raw.run.rows?.length ?? 0,
          differingCells: countDifferingCells(raw.expectedRows, raw.run.rows),
        };
      })
    : payload.results;
  writeFileSync(
    `${base}.json`,
    `${JSON.stringify({ date: now, commit, meta: run.meta, metrics: m, results: jsonResults }, null, 2)}\n`,
  );

  const inScope = run.results.filter((r) => r.set !== 'refuse' && r.set !== 'followups');
  const failures = run.results.filter((r) => !['correct', 'passed'].includes(r.status));
  const md = [
    `# Eval report — ${run.meta.provider} / ${run.meta.model}`,
    '',
    `- Date: ${now} · commit ${commit} · base URL host ${run.meta.baseUrlHost} · repeat ${run.meta.repeat} · clock ${run.meta.clock}`,
    `- Seed fingerprint: ${run.meta.fingerprint}`,
    `- Semantic layer: ${run.meta.semanticLayerVersion}`,
    ...(run.meta.notYetSpecified > 0 ? [`- Not yet specified (TODO): ${run.meta.notYetSpecified}`] : []),
    '',
    '## Summary',
    '',
    '| accuracy | coverage | wrong-answer rate | refusal precision | follow-up accuracy | retrieval recall@K | retry rate | full-catalog retries | p50 / p95 total | p50 / p95 plan | p50 / p95 prompt tokens | model calls / item | repairs / item | stability |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    `| ${pct(m.accuracy)} (${m.correct}/${m.correct + m.wrong}) | ${pct(m.coverage)} | ${pct(m.wrongAnswerRate)} | ${pct(m.refusalPrecision)} | ${pct(m.followupAccuracy)} | ${pct(m.retrievalRecall)} | ${pct(m.retrievalRetryRate)} | ${m.fullCatalogRetries} | ${m.p50TotalMs} / ${m.p95TotalMs} ms | ${m.p50PlanMs} / ${m.p95PlanMs} ms | ${m.p50PromptTokens} / ${m.p95PromptTokens} | ${m.callsPerItem.toFixed(2)} | ${m.repairsPerItem.toFixed(2)} | ${pct(m.stability)} |`,
    '',
    ...breakdown('split', inScope, (r) => r.split),
    ...breakdown('category', inScope, (r) => r.category),
    ...breakdown('tenant', inScope, (r) => r.tenant),
    '## Failures',
    '',
    ...(failures.length === 0
      ? ['None.', '']
      : failures.flatMap((f) => (confidential ? redactedFailureBlock(f) : failureBlock(f)))),
    '## Leak check',
    '',
    m.crossTenantOptions.length === 0
      ? '0 cross-tenant options.'
      : confidential
        ? `${m.crossTenantOptions.length} cross-tenant option count(s) (redacted).`
        : m.crossTenantOptions.map((l) => `- ${l}`).join('\n'),
    '',
  ].join('\n');
  writeFileSync(`${base}.md`, md);
  return { json: `${base}.json`, md: `${base}.md`, m };
}

function redactedFailureBlock(r: ItemResult): string[] {
  const j = (x: unknown) => JSON.stringify(x);
  const cols = r.run.columns?.join(', ') || '(none)';
  const diffCells = countDifferingCells(r.expectedRows, r.run.rows);
  return [
    `### ${r.id} (${r.set}, ${r.tenant}, repeat ${r.repeat + 1}) — ${r.status}`,
    '',
    `- Question: ${r.question}`,
    `- Outcome: ${r.run.outcome}${r.run.problemCode ? ` (${r.run.problemCode})` : ''}`,
    `- Expected shape: \`${j(redactRequestShape(r.expectedRequest))}\``,
    `- Actual shape: \`${j(redactRequestShape(r.run.plannerOutput))}\``,
    ...(r.run.sql ? ['', '```sql', r.run.sql, '```'] : []),
    `- Columns: ${cols} · Expected rows: ${r.expectedRows?.length ?? 0} · Actual rows: ${r.run.rows?.length ?? 0} · Differing cells: ${diffCells}`,
    '',
  ];
}

function failureBlock(r: ItemResult): string[] {
  const j = (x: unknown) => JSON.stringify(x);
  return [
    `### ${r.id} (${r.set}, ${r.tenant}, repeat ${r.repeat + 1}) — ${r.status}`,
    '',
    `- Question: ${r.question}`,
    `- Outcome: ${r.run.outcome}${r.run.problemCode ? ` (${r.run.problemCode})` : ''}${r.run.options.length ? ` · options: ${j(r.run.options)}` : ''}`,
    `- Expected request: \`${j(r.expectedRequest)}\``,
    `- Planner output: \`${j(r.run.plannerOutput)}\``,
    ...(r.run.sql ? ['', '```sql', r.run.sql, '```'] : []),
    `- Expected rows (first 5): \`${j(r.expectedRows?.slice(0, 5) ?? null)}\``,
    `- Actual rows (first 5): \`${j(r.run.rows?.slice(0, 5) ?? null)}\``,
    '',
  ];
}
