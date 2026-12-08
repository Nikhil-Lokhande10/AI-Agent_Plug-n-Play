import { type ChatRequest, findPlannerTurn } from '@wingman/llm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cacheKey, normaliseQuestion } from '../src/loop/plan-cache.js';
import { ask, blocks, H, type Harness, newConversation, out, startHarness } from './harness.js';

// T3.11: plans are reused only on exact canonical intent, per tenant, after admin approval.
const LM = { type: 'relative', token: 'last_month' } as const;
const Q = 'How many flights did we complete last month?';
let plannerCalls = 0;
const script = (r: ChatRequest) => {
  plannerCalls++;
  const q = normaliseQuestion(findPlannerTurn(r.messages)?.question ?? '');
  if (q === normaliseQuestion(Q)) return out({ kind: 'query', query: { metrics: ['flight_count'], timeRange: LM } });
  if (q === 'and by district')
    return out({ kind: 'query', query: { metrics: ['flight_count'], dimensions: ['district'], timeRange: LM } });
  return undefined;
};
let h: Harness & { stop(): Promise<void> };
beforeAll(async () => {
  h = await startHarness(script);
});
afterAll(async () => h?.stop());

const asAdmin = (method: 'GET' | 'POST', url: string, roles = 'member,admin', tenant = 'krishi') =>
  h.core.app.inject({ method, url, headers: { 'x-dev-tenant': tenant, 'x-dev-user': 'boss', 'x-dev-roles': roles } });
const calls = async (text: string, tenant = 'krishi') => {
  const before = plannerCalls;
  const f = await ask(h, await newConversation(h, tenant), text, tenant);
  return {
    calls: plannerCalls - before,
    b: blocks(f),
    steps: f.filter((x) => x.event === 'step').map((x) => x.data.name),
  };
};

describe('plan cache and review queue (T3.11)', () => {
  it('a new plan waits for approval; then the exact intent skips the model', async () => {
    expect((await calls(Q)).calls).toBe(1);
    expect((await calls(Q)).calls).toBe(1); // pending: not reused

    expect((await asAdmin('GET', '/admin/v1/plans', 'member')).statusCode).toBe(403);
    const list = (await asAdmin('GET', '/admin/v1/plans')).json().plans;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      question: 'how many flights did we complete last month',
      status: 'pending',
      hits: 0,
    });
    expect(
      (await asAdmin('POST', `/admin/v1/plans/${list[0].id}/approve`, 'member,admin', 'sahyadri')).statusCode,
    ).toBe(404);
    expect((await asAdmin('POST', `/admin/v1/plans/${list[0].id}/approve`)).statusCode).toBe(204);

    const hit = await calls('  how many FLIGHTS did we complete last month  ');
    expect(hit.calls).toBe(0);
    expect(hit.steps).toEqual(['plan_cache', 'plan_cache', 'query_metric', 'query_metric']);
    expect(hit.b.map((x) => x.type)).toEqual(['text', 'kpi', 'sql', 'provenance']);
    expect((await asAdmin('GET', '/admin/v1/plans?status=approved')).json().plans[0].hits).toBe(1);
  });

  it('another tenant, another wording or another previous request never hits', async () => {
    expect((await calls(Q, 'sahyadri')).calls).toBe(1);
    expect((await calls('How many flights did we complete last month, roughly?')).calls).toBe(1);
    const cid = await newConversation(h);
    await ask(h, cid, Q); // cache hit
    const before = plannerCalls;
    await ask(h, cid, 'and by district');
    expect(plannerCalls - before).toBe(1);
  });

  it('a rejected plan is not reused; decisions are audited', async () => {
    const pending = (await asAdmin('GET', '/admin/v1/plans')).json().plans;
    for (const p of pending) expect((await asAdmin('POST', `/admin/v1/plans/${p.id}/reject`)).statusCode).toBe(204);
    expect((await calls('and by district')).calls).toBe(1);
    const c = new pg.Client(h.db.url('wingman_core_owner', 'wingman_core'));
    await c.connect();
    const a = await c.query(
      `SELECT action, count(*)::int AS n FROM wingman.audit_log WHERE action LIKE 'plan.%' GROUP BY action ORDER BY action`,
    );
    const hits = await c.query(`SELECT count(*)::int AS n FROM wingman.audit_log WHERE payload->>'planCache' = 'hit'`);
    await c.end();
    expect(a.rows).toEqual([
      { action: 'plan.approved', n: 1 },
      { action: 'plan.rejected', n: pending.length },
    ]);
    expect(hits.rows[0].n).toBe(2);
  });

  it('keys depend on every part of the scope and cannot collide by concatenation', () => {
    const s = { tenantId: 't', sourceId: 's', layerVersion: '1', policyVersion: 'p' };
    const k = cacheKey(s, 'Q?', null);
    expect(cacheKey(s, ' q ', null)).toBe(k);
    for (const other of [
      cacheKey({ ...s, tenantId: 'u' }, 'q', null),
      cacheKey({ ...s, layerVersion: '2' }, 'q', null),
      cacheKey({ ...s, policyVersion: 'p2' }, 'q', null),
      cacheKey(s, 'q', { metrics: ['x'] }),
      cacheKey({ ...s, sourceId: 's", "1' }, 'q', null),
    ])
      expect(other).not.toBe(k);
  });

  it('feedback reaches the review queue', async () => {
    const cid = await newConversation(h);
    const runId = (await ask(h, cid, Q))[0]?.data.runId;
    await h.core.app.inject({
      method: 'PUT',
      url: `/runtime/v1/runs/${runId}/feedback`,
      headers: H(),
      payload: { rating: 'down', comment: 'wrong period' },
    });
    const fb = (await asAdmin('GET', '/admin/v1/feedback')).json().feedback;
    expect(fb[0]).toMatchObject({ runId, rating: 'down', comment: 'wrong period' });
  });
});
