import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TENANTS } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { type ChatRequest, findPlannerTurn, ScriptedModel } from '@wingman/llm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { type Core, createCore, loadConfig } from '../src/index.js';
import { ask, blocks, type Harness, newConversation, out, writeOpenPolicy } from './harness.js';

const root = join(import.meta.dirname, '..', '..', '..');
let db: TestDatabase;
let dir: string;
let core: Core;
const calls: ChatRequest[] = [];

function makeModel() {
  return new ScriptedModel((req: ChatRequest) => {
    calls.push(req);
    const q = findPlannerTurn(req.messages)?.question ?? '';
    if (q === 'How did we perform overall?') {
      // Simulate cannot_answer when the catalog is truncated (missing maintenance_cost_inr),
      // then succeed when retried with the full catalog.
      if (!req.messages.at(-1)!.content.includes('maintenance_cost_inr')) {
        return out({ kind: 'cannot_answer', reason: 'not in subset' });
      }
      return out({
        kind: 'query',
        query: { metrics: ['maintenance_cost_inr'], timeRange: { type: 'relative', token: 'last_month' } },
      });
    }
    return out({
      kind: 'query',
      query: { metrics: ['flight_count'], timeRange: { type: 'relative', token: 'last_month' } },
    });
  });
}

beforeAll(async () => {
  db = await startTestDatabase({ scale: 0.2 });
  dir = mkdtempSync(join(tmpdir(), 'wingman-step2b-'));
  writeOpenPolicy(dir, ['demo-ops']);
  mkdirSync(join(dir, 'sources'), { recursive: true });
  const srcRaw = parse(readFileSync(join(root, 'deploy', 'dev', 'sources', 'demo-ops.yaml'), 'utf8')) as Record<
    string,
    unknown
  >;
  // Force retrieval truncation and synthesized per-tenant few-shots (no curated file)
  srcRaw.fewshot = null;
  srcRaw.retrieval = { maxMetrics: 2, maxDimensions: 2, fullCatalogBelow: 0 };
  writeFileSync(join(dir, 'sources', 'demo-ops.yaml'), stringify(srcRaw));
  const tenantsRaw = parse(readFileSync(join(root, 'deploy', 'dev', 'tenants.yaml'), 'utf8')) as {
    tenants: Array<{ source: string }>;
  };
  writeFileSync(
    join(dir, 'tenants.yaml'),
    stringify({ tenants: tenantsRaw.tenants.filter((t) => t.source === 'demo-ops') }),
  );

  const cfg = loadConfig({
    WINGMAN_CORE_DB_URL: db.url('wingman_core_owner', 'wingman_core'),
    WINGMAN_DATA_DB_URL: db.url('wingman_reader', 'demo_ops'),
    WINGMAN_DEPLOY_DIR: dir,
    WINGMAN_FIXED_NOW: '2026-11-15T10:00:00+05:30',
    WINGMAN_DEV_MODE: 'true',
    WINGMAN_LLM_PROVIDER: 'scripted',
    WINGMAN_LOG_LEVEL: 'silent',
  });
  core = await createCore(cfg, { model: makeModel() });
});

afterAll(async () => {
  await core?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('Step 2B: full-catalog retry (11 §7.5) and per-tenant few-shot isolation (11 §11.4)', () => {
  it('retries once with the full catalog when truncated catalog returns cannot_answer', async () => {
    const h: Harness = { db, core, model: makeModel(), logs: () => '', script: new Map() };
    const before = calls.length;
    const events = await ask(h, await newConversation(h, 'krishi'), 'How did we perform overall?', 'krishi');
    const b = blocks(events);
    expect(b.map((x) => x.type)).toEqual(['text', 'kpi', 'sql', 'provenance']);
    const prov = b[3] as { retrieval?: { truncated: boolean } };
    expect(prov.retrieval?.truncated).toBe(true);
    const done = events.at(-1)?.data as { outcome: string; llm: { calls: number; retrievalRetry: boolean } };
    expect(done.outcome).toBe('answered');
    expect(done.llm.calls).toBe(2);
    expect(done.llm.retrievalRetry).toBe(true);
    // First call saw truncated catalog without maintenance_cost_inr; second saw full catalog
    expect(calls[before]!.messages.at(-1)!.content).not.toContain('maintenance_cost_inr');
    expect(calls[before + 1]!.messages.at(-1)!.content).toContain('maintenance_cost_inr');
    // 11 §7.2: the system prompt and the few-shots are identical on both calls; only the catalog changed.
    expect(calls[before + 1]!.system).toBe(calls[before]!.system);
    expect(calls[before + 1]!.messages.slice(0, -1)).toEqual(calls[before]!.messages.slice(0, -1));
  });

  it('per-tenant synthesized few-shots never cross tenants (krishi vs sahyadri)', async () => {
    const h: Harness = { db, core, model: makeModel(), logs: () => '', script: new Map() };
    const kStart = calls.length;
    await ask(h, await newConversation(h, 'krishi'), 'Completed flights last month', 'krishi');
    const kMsgs = JSON.stringify(calls[kStart]!.messages);

    const sStart = calls.length;
    await ask(h, await newConversation(h, 'sahyadri'), 'Completed flights last month', 'sahyadri');
    const sMsgs = JSON.stringify(calls[sStart]!.messages);

    expect(kMsgs).toContain('Ahmednagar');
    for (const v of ['Pune', 'Satara', 'Nagpur', 'Wardha']) expect(kMsgs).not.toContain(v);
    for (const v of ['Ahmednagar', 'Jalgaon', 'Nagpur', 'Wardha']) expect(sMsgs).not.toContain(v);
    expect(TENANTS[0]!.slug).toBe('krishi');
  });
});
