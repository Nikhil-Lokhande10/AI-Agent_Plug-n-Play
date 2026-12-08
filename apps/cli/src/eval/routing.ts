import { readFileSync } from 'node:fs';
import { createCore, loadConfig, type SseEvent } from '@wingman/core';
import { type ChatRequest, findPlannerTurn, ScriptedModel } from '@wingman/llm';
import { padOutput } from '@wingman/semantic';
import { parse } from 'yaml';

export interface RoutingEvalItem {
  id: string;
  expectedRoute: 'general' | 'data';
  category: string;
  question: string;
  script?: Record<string, unknown>;
}

export interface RoutingEvalFile {
  version: number;
  clock: string;
  tenant: string;
  items: RoutingEvalItem[];
}

export interface RoutingItemResult {
  id: string;
  expectedRoute: 'general' | 'data';
  actualRoute: 'general' | 'data' | 'refused' | 'failed';
  pass: boolean;
  planMs: number;
  outcome: string;
}

export interface RoutingEvalReport {
  provider: string;
  model: string;
  total: number;
  passed: number;
  accuracyPct: number;
  generalAccuracyPct: number;
  dataAccuracyPct: number;
  falseGeneralCount: number;
  p50PlanMs: number;
  p95PlanMs: number;
  results: RoutingItemResult[];
}

export function loadRoutingEvalSet(path: string): RoutingEvalFile {
  return parse(readFileSync(path, 'utf8')) as RoutingEvalFile;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export async function runRoutingEval(options: {
  setPath: string;
  provider: 'scripted' | 'ollama';
  model?: string;
  baseUrl?: string;
  env: Record<string, string | undefined>;
}): Promise<RoutingEvalReport> {
  const file = loadRoutingEvalSet(options.setPath);
  const byQuestion = new Map(file.items.map((item) => [item.question, item]));

  const scripted =
    options.provider === 'scripted'
      ? new ScriptedModel((req: ChatRequest) => {
          if (req.system.startsWith('GENERAL ANSWER MODE')) {
            const q = req.messages[0]?.content.slice('GENERAL QUESTION: '.length) ?? '';
            return { answer: `General explanation for: ${q}` };
          }
          const q = findPlannerTurn(req.messages)?.question ?? '';
          const item = byQuestion.get(q);
          if (!item) return undefined;
          if (item.expectedRoute === 'general') {
            return padOutput({ kind: 'general' } as never);
          }
          return item.script ? padOutput(item.script as never) : undefined;
        })
      : undefined;

  const config = loadConfig({
    ...options.env,
    WINGMAN_FIXED_NOW: file.clock,
    WINGMAN_ALLOW_REMOTE_MODELS: 'false',
    WINGMAN_LLM_PROVIDER: options.provider,
    WINGMAN_LOG_LEVEL: 'warn',
    ...(options.model ? { WINGMAN_LLM_MODEL: options.model } : {}),
    ...(options.baseUrl ? { WINGMAN_LLM_BASE_URL: options.baseUrl } : {}),
  });
  const core = await createCore(config, {
    ...(scripted ? { model: scripted } : {}),
  });

  const results: RoutingItemResult[] = [];
  try {
    for (const item of file.items) {
      const conv = await core.app.inject({
        method: 'POST',
        url: '/runtime/v1/conversations',
        headers: { 'x-dev-tenant': file.tenant, 'x-dev-user': 'eval-routing', 'content-type': 'application/json' },
        payload: '{}',
      });
      const { conversationId } = conv.json() as { conversationId: string };

      const res = await core.app.inject({
        method: 'POST',
        url: `/runtime/v1/conversations/${conversationId}/messages`,
        headers: {
          'x-dev-tenant': file.tenant,
          'x-dev-user': 'eval-routing',
          accept: 'text/event-stream',
          'content-type': 'application/json',
        },
        payload: JSON.stringify({ text: item.question }),
      });

      const frames = res.body
        .split(/\r?\n\r?\n/)
        .map((chunk) => {
          const eventLine = chunk.split(/\r?\n/).find((l) => l.startsWith('event:'));
          const dataLine = chunk.split(/\r?\n/).find((l) => l.startsWith('data:'));
          if (!eventLine || !dataLine) return null;
          return { event: eventLine.slice(6).trim(), data: JSON.parse(dataLine.slice(5).trim()) } as SseEvent;
        })
        .filter((f): f is SseEvent => f !== null);

      const blocks = frames
        .filter((f): f is Extract<SseEvent, { event: 'block' }> => f.event === 'block')
        .map((f) => f.data.block);
      const completed = frames.find(
        (f): f is Extract<SseEvent, { event: 'run.completed' }> => f.event === 'run.completed',
      );

      const hasGeneral = blocks.some((b) => b.type === 'text' && b.origin === 'general');
      const hasData = blocks.some(
        (b) => b.type === 'sql' || b.type === 'provenance' || b.type === 'kpi' || b.type === 'table',
      );
      const outcome = completed?.data.outcome ?? 'failed';

      const actualRoute: RoutingItemResult['actualRoute'] =
        hasGeneral && !hasData
          ? 'general'
          : hasData && !hasGeneral
            ? 'data'
            : outcome === 'refused'
              ? 'refused'
              : 'failed';

      results.push({
        id: item.id,
        expectedRoute: item.expectedRoute,
        actualRoute,
        pass: actualRoute === item.expectedRoute,
        planMs: completed?.data.timings.planMs ?? 0,
        outcome,
      });
    }
  } finally {
    await core.close();
  }

  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  const genItems = results.filter((r) => r.expectedRoute === 'general');
  const dataItems = results.filter((r) => r.expectedRoute === 'data');
  const falseGeneralCount = dataItems.filter((r) => r.actualRoute === 'general').length;
  const sortedPlanMs = results.map((r) => r.planMs).sort((a, b) => a - b);

  return {
    provider: options.provider,
    model: options.model ?? 'scripted',
    total,
    passed,
    accuracyPct: Number(((passed / total) * 100).toFixed(1)),
    generalAccuracyPct: Number(((genItems.filter((r) => r.pass).length / genItems.length) * 100).toFixed(1)),
    dataAccuracyPct: Number(((dataItems.filter((r) => r.pass).length / dataItems.length) * 100).toFixed(1)),
    falseGeneralCount,
    p50PlanMs: percentile(sortedPlanMs, 50),
    p95PlanMs: percentile(sortedPlanMs, 95),
    results,
  };
}
