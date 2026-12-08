import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startExecutor } from '@wingman/executor';
import { type ChatRequest, findPlannerTurn } from '@wingman/llm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { findHome } from '../src/index.js';
import { STEP_SYSTEM } from '../src/loop/steps.js';
import { ask, blocks, type Harness, newConversation, out, startHarness } from './harness.js';

// T4.01: the model chains calculation tools after the data answer, through the real executor.
const LM = { type: 'relative', token: 'last_month' } as const;
const steps: Record<string, unknown[]> = {
  'Median flights per district last month': [
    {
      action: 'tool',
      tool: 'column_stats',
      input: { dataset: '$dataset', column: 'flight_count', stat: 'median', p: null },
    },
    { action: 'finish', tool: null, input: null },
  ],
  'What is 18% of 240000?': [
    {
      action: 'tool',
      tool: 'calculate',
      input: { expression: { fn: 'percent_of', args: [{ num: 18 }, { num: 240000 }] } },
    },
    { action: 'finish', tool: null, input: null },
  ],
  'Flights per district last month, badly': [
    { action: 'tool', tool: 'column_stats', input: { dataset: '$dataset', column: 'flight_count', stat: 'mode' } },
  ],
  'Flights per district last month, unknown tool': [{ action: 'tool', tool: 'delete_everything', input: {} }],
};
const stepCalls: ChatRequest[] = [];
const script = (r: ChatRequest) => {
  if (r.system === STEP_SYSTEM) {
    stepCalls.push(r);
    const q = /STEP QUESTION: (.*)$/s.exec(r.messages[0]?.content ?? '')?.[1] ?? '';
    const n = stepCalls.filter((c) => c.messages[0]?.content.endsWith(q)).length - 1;
    return steps[q]?.[n] ?? { action: 'finish', tool: null, input: null };
  }
  const q = findPlannerTurn(r.messages)?.question ?? '';
  if (q === 'What is 18% of 240000?') return out({ kind: 'general' });
  if (q.startsWith('Median flights per district') || q.startsWith('Flights per district'))
    return out({ kind: 'query', query: { metrics: ['flight_count'], dimensions: ['district'], timeRange: LM } });
  return undefined;
};

const root = findHome();
let dir: string;
let server: Server;
let h: Harness & { stop(): Promise<void> };
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wingman-steps-'));
  mkdirSync(join(dir, 'sources'));
  copyFileSync(join(root, 'deploy/dev/sources/demo-ops.yaml'), join(dir, 'sources/demo-ops.yaml'));
  const t = parse(readFileSync(join(root, 'deploy/dev/tenants.yaml'), 'utf8')) as { tenants: { source: string }[] };
  writeFileSync(join(dir, 'tenants.yaml'), stringify({ tenants: t.tenants.filter((x) => x.source === 'demo-ops') }));
  writeFileSync(
    join(dir, 'policy.yaml'),
    stringify({
      policyVersion: '2026-12-08.1',
      roles: { member: { tools: ['pdrl.sql/*', 'pdrl.charts/*', 'pdrl.calc/*'], metrics: { 'demo-ops': '*' } } },
    }),
  );
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\wingman-steps-${process.pid}` : join(dir, 'exec.sock');
  server = await startExecutor({ socketPath: socket });
  h = await startHarness(script, {
    env: { WINGMAN_DEPLOY_DIR: dir, WINGMAN_PACKS: 'sql,charts,calc', WINGMAN_EXECUTOR_SOCKET: socket },
  });
});
afterAll(async () => {
  await h?.stop();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const run = async (q: string) => {
  const f = await ask(h, await newConversation(h), q);
  return {
    b: blocks(f),
    tools: f.filter((x) => x.event === 'step' && x.data.status === 'ok').map((x) => x.data.name),
    done: f.at(-1)?.data,
  };
};

describe('multi-step tool loop (T4.01)', () => {
  it('chains a statistic after the data answer; the step planner never sees values', async () => {
    const r = await run('Median flights per district last month');
    expect(r.tools).toEqual([
      'planner',
      'query_metric',
      'recommend_chart',
      'step_planner',
      'column_stats',
      'step_planner',
    ]);
    const kpi = r.b.find((x) => x.type === 'kpi');
    expect(kpi?.label).toMatch(/^Median of /);
    expect(r.done).toMatchObject({ outcome: 'answered', llm: { calls: 3 } });
    const prompt = JSON.stringify(stepCalls[0]);
    expect(prompt).toContain('flight_count');
    expect(prompt).not.toMatch(/Nashik|Jalgaon|Ahmednagar/); // column names only, never row values
  });

  it('a calculation on numbers from the question replaces the general answer', async () => {
    const r = await run('What is 18% of 240000?');
    expect(r.b.map((x) => x.type)).toEqual(['text', 'kpi']);
    expect(r.b[1]).toMatchObject({ value: 43200 });
    expect(r.b.some((x) => x.origin === 'general')).toBe(false);
  });

  it('a bad step input or an unknown tool stops the steps; the data answer stands', async () => {
    for (const q of ['Flights per district last month, badly', 'Flights per district last month, unknown tool']) {
      const r = await run(q);
      expect(r.done).toMatchObject({ outcome: 'answered' });
      expect(r.b.map((x) => x.type).slice(0, 4)).toEqual(['text', 'table', 'sql', 'provenance']);
      expect(r.b.some((x) => x.type === 'kpi')).toBe(false);
    }
  });

  it('past 80% of the token budget no step is planned', async () => {
    const deps = h.core.deps as { turnTokenBudget?: number };
    deps.turnTokenBudget = 0;
    const r = await run('Median flights per district last month');
    deps.turnTokenBudget = 24_000;
    expect(r.tools).not.toContain('step_planner');
    expect(r.done).toMatchObject({ llm: { calls: 1 } });
  });
});
