import { type ChatRequest, findPlannerTurn, scriptKey } from '@wingman/llm';
import {
  ConversationDetailSchema,
  ConversationSummarySchema,
  createAjv,
  ListConversationsResponseSchema,
  MeResponseSchema,
  ProblemSchema,
  RuntimeEventSchema,
  StartersResponseSchema,
  TurnSchema,
} from '@wingman/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, blocks, H, type Harness, key, newConversation, out, startHarness } from './harness.js';

// docs/contracts/runtime-api-v1.md, end to end through Fastify inject with the scripted planner.
const LM = { type: 'relative', token: 'last_month' } as const;
const q003 = { metrics: ['flight_hours'], dimensions: ['district'], timeRange: LM };
const q003Canonical = out({ kind: 'query', query: q003 }).query;
const SLOW = 'Take your time';
const script = new Map<string, unknown>([
  [
    key('How many flights did we complete last month?'),
    out({ kind: 'query', query: { metrics: ['flight_count'], timeRange: LM } }),
  ],
  [key('Flight hours by district last month'), out({ kind: 'query', query: q003 })],
  [
    key('only Nashik and Jalgaon', q003Canonical),
    out({
      kind: 'query',
      query: { ...q003, filters: [{ dimension: 'district', op: 'in', values: ['Nashik', 'Jalgaon'] }] },
    }),
  ],
  [key('100% of hours by district last month'), out({ kind: 'query', query: q003 })],
]);
/** SLOW never answers until the run's signal aborts; everything else comes from the map. */
const planner = (req: ChatRequest) => {
  const t = findPlannerTurn(req.messages);
  if (t?.question === SLOW)
    return new Promise((_, reject) => req.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
  return t ? script.get(scriptKey(t.question, t.previous)) : undefined;
};

const ajv = createAjv();
const valid = (schema: object, value: unknown) => {
  const v = ajv.compile(schema);
  expect(v(value), JSON.stringify(v.errors)).toBe(true);
};

let h: Harness & { stop(): Promise<void> };
beforeAll(async () => {
  h = await startHarness(planner);
});
afterAll(async () => h?.stop());

const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, user = 'dev1') =>
  h.core.app.inject({
    method,
    url,
    // A request without a body carries no content-type, as a browser's fetch sends it.
    headers: payload ? { ...H(), 'x-dev-user': user } : { 'x-dev-tenant': 'krishi', 'x-dev-user': user },
    ...(payload ? { payload } : {}),
  });
const send = (cid: string, payload: object, user = 'dev1') =>
  h.core.app.inject({
    method: 'POST',
    url: `/runtime/v1/conversations/${cid}/messages`,
    headers: { ...H(), 'x-dev-user': user, accept: 'text/event-stream' },
    payload,
  });
const detail = async (cid: string) => (await call('GET', `/runtime/v1/conversations/${cid}`)).json();

describe('runtime API v1', () => {
  it('GET /me and /starters', async () => {
    const me = (await call('GET', '/runtime/v1/me')).json();
    valid(MeResponseSchema, me);
    expect(me).toMatchObject({ tenant: { slug: 'krishi', locale: 'en-IN' }, user: { ref: 'dev1' } });
    const st = (await call('GET', '/runtime/v1/starters')).json();
    valid(StartersResponseSchema, st);
    expect(st.starters.length).toBeGreaterThanOrEqual(3);
  });

  it('streams step events, stores the turn, sets the title, and validates every event', async () => {
    const cid = await newConversation(h);
    const frames = await ask(h, cid, 'How many flights did we complete last month?');
    for (const f of frames) valid(RuntimeEventSchema, { event: f.event, data: f.data });
    const d = await detail(cid);
    valid(ConversationDetailSchema, d);
    expect(d.conversation.title).toBe('How many flights did we complete last month?');
    expect(d.turns).toHaveLength(1);
    expect(d.turns[0]).toMatchObject({ status: 'done', outcome: 'answered', feedback: null });
    expect(d.turns[0].blocks).toEqual(blocks(frames));
    const run = (await call('GET', `/runtime/v1/runs/${d.turns[0].runId}`)).json();
    valid(TurnSchema, run);
    expect(run).toEqual(d.turns[0]);
  });

  it('lists, pages and searches only the caller’s conversations', async () => {
    const a = await newConversation(h);
    await ask(h, a, 'Flight hours by district last month');
    const b = await newConversation(h);
    await ask(h, b, '100% of hours by district last month');
    const all = (await call('GET', '/runtime/v1/conversations')).json();
    valid(ListConversationsResponseSchema, all);
    expect(all.conversations.slice(0, 2).map((c: { id: string }) => c.id)).toEqual([b, a]);

    const p1 = (await call('GET', '/runtime/v1/conversations?limit=1')).json();
    expect(p1.conversations.map((c: { id: string }) => c.id)).toEqual([b]);
    const p2 = (await call('GET', `/runtime/v1/conversations?limit=1&cursor=${p1.nextCursor}`)).json();
    expect(p2.conversations.map((c: { id: string }) => c.id)).toEqual([a]);

    const search = async (q: string) =>
      (await call('GET', `/runtime/v1/conversations?query=${encodeURIComponent(q)}`))
        .json()
        .conversations.map((c: { id: string }) => c.id);
    expect(await search('FLIGHT HOURS BY')).toEqual([a]);
    expect(await search('100%')).toEqual([b]); // % is plain text, not a wildcard
    expect(await search('%')).toEqual([b]);
    expect(await search('_')).toEqual([]);

    expect((await call('GET', '/runtime/v1/conversations', undefined, 'someone-else')).json().conversations).toEqual(
      [],
    );
    for (const bad of ['limit=0', 'limit=101', 'limit=x', 'cursor=bm9wZQ', 'query=', 'other=1'])
      expect((await call('GET', `/runtime/v1/conversations?${bad}`)).statusCode).toBe(400);
  });

  it('renames and soft-deletes; others get 404 and nothing leaks', async () => {
    const cid = await newConversation(h);
    const r = await call('PATCH', `/runtime/v1/conversations/${cid}`, { title: '  My chat  ' });
    valid(ConversationSummarySchema, r.json());
    expect(r.json().title).toBe('My chat');
    expect((await call('PATCH', `/runtime/v1/conversations/${cid}`, { title: '   ' })).statusCode).toBe(400);
    expect((await call('PATCH', `/runtime/v1/conversations/${cid}`, { title: 'x', extra: 1 })).statusCode).toBe(400);
    for (const [method, payload] of [
      ['GET', undefined],
      ['PATCH', { title: 'mine now' }],
      ['DELETE', undefined],
    ] as const) {
      const other = await call(method, `/runtime/v1/conversations/${cid}`, payload, 'someone-else');
      expect(other.statusCode).toBe(404);
      valid(ProblemSchema, other.json());
      expect(other.json().code).toBe('NOT_FOUND');
    }
    expect((await call('DELETE', `/runtime/v1/conversations/${cid}`)).statusCode).toBe(204);
    expect((await call('GET', `/runtime/v1/conversations/${cid}`)).statusCode).toBe(404);
    const ids = (await call('GET', '/runtime/v1/conversations')).json().conversations.map((c: { id: string }) => c.id);
    expect(ids).not.toContain(cid);
    expect((await call('GET', '/runtime/v1/conversations/not-a-uuid')).statusCode).toBe(404);
  });

  it('feedback: put, replace, delete; owner only', async () => {
    const cid = await newConversation(h);
    await ask(h, cid, 'How many flights did we complete last month?');
    const runId = (await detail(cid)).turns[0].runId;
    const url = `/runtime/v1/runs/${runId}/feedback`;
    expect((await call('PUT', url, { rating: 'down', comment: 'wrong month' })).statusCode).toBe(204);
    expect((await detail(cid)).turns[0].feedback).toEqual({ rating: 'down', comment: 'wrong month' });
    expect((await call('PUT', url, { rating: 'up', comment: null })).statusCode).toBe(204);
    expect((await detail(cid)).turns[0].feedback).toEqual({ rating: 'up', comment: null });
    expect((await call('PUT', url, { rating: 'meh', comment: null })).statusCode).toBe(400);
    expect((await call('PUT', url, { rating: 'up', comment: 'x'.repeat(1001) })).statusCode).toBe(400);
    expect((await call('PUT', url, { rating: 'up', comment: null }, 'someone-else')).statusCode).toBe(404);
    expect((await call('DELETE', url)).statusCode).toBe(204);
    expect((await detail(cid)).turns[0].feedback).toBeNull();
  });

  it('regenerates the latest answer with the context from before it', async () => {
    const cid = await newConversation(h);
    await ask(h, cid, 'Flight hours by district last month');
    await ask(h, cid, 'only Nashik and Jalgaon');
    const [first, second] = (await detail(cid)).turns;
    // Only the latest finished turn can be replaced.
    expect((await send(cid, { text: 'only Nashik and Jalgaon', replacesRunId: first.runId })).statusCode).toBe(400);
    const r = await send(cid, { text: 'only Nashik and Jalgaon', replacesRunId: second.runId });
    expect(r.statusCode).toBe(200);
    const d = await detail(cid);
    expect(d.turns.map((t: { runId: string }) => t.runId)).toEqual([first.runId, expect.any(String)]);
    expect(d.turns[1].runId).not.toBe(second.runId);
    // The follow-up was resolved against the first request again, so it filters, not a fresh question.
    const table = d.turns[1].blocks.find((b: { type: string }) => b.type === 'table');
    expect(table.rows.map((row: unknown[]) => row[0]).sort()).toEqual(['Jalgaon', 'Nashik']);
  });

  it('cancel stops a running run within 2 s and releases the conversation', async () => {
    const cid = await newConversation(h);
    const streaming = send(cid, { text: SLOW });
    let runId: string | undefined;
    for (let i = 0; i < 100 && !runId; i++) {
      await new Promise((r) => setTimeout(r, 20));
      runId = (await detail(cid)).turns[0]?.runId;
    }
    expect(runId).toBeDefined();
    expect((await send(cid, { text: 'How many flights did we complete last month?' })).statusCode).toBe(409);
    expect((await call('POST', `/runtime/v1/runs/${runId}/cancel`, {}, 'someone-else')).statusCode).toBe(404);
    const t0 = performance.now();
    expect((await call('POST', `/runtime/v1/runs/${runId}/cancel`, {})).statusCode).toBe(202);
    const res = await streaming;
    expect(performance.now() - t0).toBeLessThan(2000);
    const events = res.body
      .split('\n\n')
      .filter((f) => f.startsWith('id:'))
      .map((f) => /event: (\S+)/.exec(f)?.[1]);
    expect(events.at(-1)).toBe('run.cancelled');
    expect(res.body).toContain('"status":"cancelled"');
    const turn = (await call('GET', `/runtime/v1/runs/${runId}`)).json();
    valid(TurnSchema, turn);
    expect(turn).toMatchObject({ status: 'cancelled', outcome: null });
    expect((await call('PUT', `/runtime/v1/runs/${runId}/feedback`, { rating: 'up', comment: null })).statusCode).toBe(
      400,
    );
    // Cancelling again is a no-op, and the conversation takes a new question.
    expect((await call('POST', `/runtime/v1/runs/${runId}/cancel`, {})).statusCode).toBe(202);
    expect((await send(cid, { text: 'How many flights did we complete last month?' })).statusCode).toBe(200);
  });
});
