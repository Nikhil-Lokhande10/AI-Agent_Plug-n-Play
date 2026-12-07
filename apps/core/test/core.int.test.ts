import { verifyAudit } from '@wingman/audit';
import { SENTINEL_NOTE, SENTINEL_PILOT, TENANTS } from '@wingman/demo';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, blocks, H, type Harness, key, newConversation, out, startHarness } from './harness.js';

const LM = { type: 'relative', token: 'last_month' } as const;
const TY = { type: 'relative', token: 'this_year' } as const;
const q003 = { metrics: ['flight_hours'], dimensions: ['district'], timeRange: LM };
const q003Canonical = out({ kind: 'query', query: q003 }).query;

const script = new Map<string, unknown>([
  [
    key('How many flights did we complete last month?'),
    out({ kind: 'query', query: { metrics: ['flight_count'], timeRange: LM } }),
  ],
  [
    key('Spray coverage percentage by crop this year'),
    out({ kind: 'query', query: { metrics: ['spray_coverage_pct'], dimensions: ['crop'], timeRange: TY } }),
  ],
  [
    key('Completed flights per week in October'),
    out({
      kind: 'query',
      query: {
        metrics: ['flight_count'],
        timeGrain: 'week',
        timeRange: { type: 'absolute', from: '2026-10-01', to: '2026-10-31' },
      },
    }),
  ],
  [
    key('Flight hours and number of completed flights by district this month'),
    out({
      kind: 'query',
      query: {
        metrics: ['flight_hours', 'flight_count'],
        dimensions: ['district'],
        timeRange: { type: 'relative', token: 'this_month' },
      },
    }),
  ],
  [key('Flight hours by district last month'), out({ kind: 'query', query: q003 })],
  [
    key('only Nashik and Jalgaon', q003Canonical),
    out({
      kind: 'query',
      query: { ...q003, filters: [{ dimension: 'district', op: 'in', values: ['Nashik', 'Jalgaon'] }] },
    }),
  ],
  [
    key('Show flights in Pune last month'),
    out({
      kind: 'query',
      query: {
        metrics: ['flight_count'],
        filters: [{ dimension: 'district', op: 'eq', values: ['Pune'] }],
        timeRange: LM,
      },
    }),
  ],
  [
    key('Show flights in Pune last month\nThe user chose: Jalgaon'),
    out({
      kind: 'query',
      query: {
        metrics: ['flight_count'],
        filters: [{ dimension: 'district', op: 'eq', values: ['Jalgaon'] }],
        timeRange: LM,
      },
    }),
  ],
  [key("What's the weather in Nashik tomorrow?"), out({ kind: 'cannot_answer', reason: 'Weather is not available.' })],
  [key('What can I ask?'), out({ kind: 'help' })],
  [
    key('Flight hours by pilot this year'),
    out({ kind: 'query', query: { metrics: ['flight_hours'], dimensions: ['pilot_name'], timeRange: TY } }),
  ],
  [key('bad json please'), 'not an object'],
  [key('drop it'), out({ kind: 'query', query: { metrics: ['flight_count; DROP TABLE ops.flights'] } })],
  [
    key('long value'),
    out({
      kind: 'query',
      query: { metrics: ['flight_count'], filters: [{ dimension: 'district', op: 'eq', values: ['x'.repeat(101)] }] },
    }),
  ],
]);

let h: Harness & { stop(): Promise<void> };
beforeAll(async () => {
  h = await startHarness(script);
});
afterAll(() => h?.stop());

describe('core loop with the scripted planner (02 §7.2)', () => {
  it('q001 streams run.started, text, kpi, sql, provenance, run.completed', async () => {
    const f = await ask(h, await newConversation(h), 'How many flights did we complete last month?');
    expect(f.map((x) => x.event)).toEqual([
      'run.started',
      'step',
      'step',
      'step',
      'step',
      'block',
      'block',
      'block',
      'block',
      'run.completed',
    ]);
    expect(f.map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(f.filter((x) => x.event === 'step').map((x) => [x.data.name, x.data.status])).toEqual([
      ['planner', 'started'],
      ['planner', 'ok'],
      ['query_metric', 'started'],
      ['query_metric', 'ok'],
    ]);
    expect(blocks(f).map((b) => b.type)).toEqual(['text', 'kpi', 'sql', 'provenance']);
    expect(blocks(f)[3]).toMatchObject({ asOf: '2026-11-15T10:00:00+05:30', source: 'demo-ops' });
    expect(f.at(-1)?.data).toMatchObject({ outcome: 'answered', llm: { calls: 1, provider: 'scripted' } });
  });

  it('q007 and q026 give a table then a chart; q013 is a line over weeks', async () => {
    const q007 = blocks(await ask(h, await newConversation(h), 'Spray coverage percentage by crop this year'));
    expect(q007.map((b) => b.type)).toEqual(['text', 'table', 'sql', 'provenance', 'chart']);
    expect(q007[4].datasetId).toBe(q007[1].datasetId);
    const q013 = blocks(await ask(h, await newConversation(h), 'Completed flights per week in October'));
    expect(q013.find((b) => b.type === 'chart')?.spec.mark.type).toBe('line');
    const q026 = blocks(
      await ask(h, await newConversation(h), 'Flight hours and number of completed flights by district this month'),
    );
    expect(q026.map((b) => b.type)).toEqual(['text', 'table', 'sql', 'provenance']); // two measures → no chart
  });

  it('f01: a follow-up keeps the previous request and adds the filter', async () => {
    const cid = await newConversation(h);
    await ask(h, cid, 'Flight hours by district last month');
    const b = blocks(await ask(h, cid, 'only Nashik and Jalgaon'));
    const table = b.find((x) => x.type === 'table');
    expect(table.rows.map((r: unknown[]) => r[0]).sort()).toEqual(['Jalgaon', 'Nashik']);
    expect(h.model.calls.at(-1)?.messages.at(-1)?.content).toMatch(
      /^CATALOG\n[\s\S]*\n\nPREVIOUS REQUEST: \{.*\}\nQUESTION: only Nashik and Jalgaon$/,
    );
  });

  it('Pune → clarification with only krishi districts; answering "2" continues', async () => {
    const cid = await newConversation(h);
    const c = blocks(await ask(h, cid, 'Show flights in Pune last month'));
    expect(c[0].type).toBe('clarification');
    expect([...c[0].options].sort()).toEqual(['Ahmednagar', 'Jalgaon', 'Nashik']);
    const idx = c[0].options.indexOf('Jalgaon') + 1;
    const r = await ask(h, cid, String(idx));
    expect(blocks(r).map((b) => b.type)).toEqual(['text', 'kpi', 'sql', 'provenance']);
    expect(blocks(r)[0].text).toMatch(/^Completed flights in Jalgaon, 1–31 Oct 2026: /);
  });

  it('cannot_answer → refusal; help → list_metrics; invalid output → repairs then refusal', async () => {
    expect(blocks(await ask(h, await newConversation(h), "What's the weather in Nashik tomorrow?"))[0]).toEqual({
      type: 'refusal',
      reason: 'Weather is not available.',
    });
    const help = blocks(await ask(h, await newConversation(h), 'What can I ask?'));
    expect(help.map((b) => b.type)).toEqual(['text', 'table']);
    expect((help[0] as { text: string }).text).toContain('Drone operations (demo)');
    expect((help[0] as { text: string }).text).toContain('Flight hours by district last month');
    const before = h.model.calls.length;
    const bad = await ask(h, await newConversation(h), 'bad json please');
    expect(blocks(bad)[0]).toEqual({ type: 'refusal', reason: "I couldn't map that question to an approved metric." });
    expect(h.model.calls.length - before).toBe(3);
    expect(bad.at(-1)?.data).toMatchObject({ outcome: 'refused', llm: { calls: 3 } });
  });

  it('SQL safety (02 §7.4 items 2 and 4): an injected metric name or an over-long value is repaired, then refused, never compiled', async () => {
    for (const q of ['drop it', 'long value']) {
      const before = h.model.calls.length;
      const f = await ask(h, await newConversation(h), q);
      expect(blocks(f).map((b) => b.type)).toEqual(['refusal']);
      expect(h.model.calls.length - before).toBe(3);
      expect(h.model.calls.at(-1)?.messages.at(-1)?.content).toMatch(/^Your output had these problems:/);
    }
    expect(h.logs()).not.toContain('DROP TABLE');
  });

  it('a script miss fails safely with a Problem and no internals', async () => {
    const f = await ask(h, await newConversation(h), 'something unscripted');
    expect(f.at(-1)?.event).toBe('run.failed');
    expect(f.at(-1)?.data.problem).toMatchObject({ code: 'PLANNER_FAILED', status: 502 });
    expect(blocks(f)[0].type).toBe('error');
  });

  it('three tenants get three different, correct answers (02 §7.3 item 8)', async () => {
    const admin = new pg.Client(h.db.url('postgres', 'demo_ops'));
    await admin.connect();
    try {
      const values = [];
      for (const t of TENANTS) {
        const b = blocks(
          await ask(h, await newConversation(h, t.slug), 'How many flights did we complete last month?', t.slug),
        );
        const truth = await admin.query(
          "SELECT count(*)::int AS n FROM ops.flights WHERE operator_id = $1 AND status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'",
          [t.id],
        );
        expect(b[1].value).toBe(truth.rows[0].n);
        values.push(b[1].value);
      }
      expect(new Set(values).size).toBe(3);
    } finally {
      await admin.end();
    }
  });

  it('leaks: no sentinel or question text in logs, prompts or audit; pilot names reach only the client', async () => {
    const f = await ask(h, await newConversation(h), 'Flight hours by pilot this year');
    expect(JSON.stringify(blocks(f))).toContain(SENTINEL_PILOT);
    const logs = h.logs();
    for (const s of [SENTINEL_PILOT, SENTINEL_NOTE.slice(0, 15), 'Flight hours by pilot this year', 'Sagar Kulkarni'])
      expect(logs).not.toContain(s);
    expect(JSON.stringify(h.model.calls)).not.toContain('ZZSENTINEL');
    const krishiPrompt = JSON.stringify(h.model.calls.at(-1)); // this krishi run: no pilot names, no other tenant's values
    for (const s of [SENTINEL_PILOT, 'Sagar Kulkarni', 'Satara', 'Pune', 'Nagpur', 'Wardha'])
      expect(krishiPrompt).not.toContain(s);
    const pool = new pg.Pool({ connectionString: h.db.url('wingman_core_owner', 'wingman_core') });
    try {
      const audit = JSON.stringify((await pool.query('SELECT payload FROM wingman.audit_log')).rows);
      for (const s of ['ZZSENTINEL', 'Nashik', 'completed', 'Flight hours']) expect(audit).not.toContain(s);
      expect(await verifyAudit(pool)).toMatchObject({ ok: true });
    } finally {
      await pool.end();
    }
  });
});

describe('HTTP API (02 §7.6)', () => {
  const post = (url: string, headers: Record<string, string>, payload: unknown) =>
    h.core.app.inject({ method: 'POST', url, headers, payload: payload as object });

  it('conversations → 201; health reports each check', async () => {
    const r = await post('/runtime/v1/conversations', H(), {});
    expect(r.statusCode).toBe(201);
    const health = await h.core.app.inject({ method: 'GET', url: '/health' });
    expect(health.json()).toEqual({
      status: 'ok',
      checks: {
        coreDb: 'ok',
        sources: { 'demo-ops': { status: 'ok', layerVersion: '2026-12-01.1' } },
        llm: 'not_checked',
      },
    });
  });

  it('406 without Accept, 413 over 4 KB, 401 for an unknown tenant, 404 for another tenant’s conversation', async () => {
    const cid = await newConversation(h);
    const url = `/runtime/v1/conversations/${cid}/messages`;
    const sse = { ...H(), accept: 'text/event-stream' };
    const cases = [
      [await post(url, H(), { text: 'x' }), 406, 'INPUT_INVALID'],
      [await post(url, sse, { text: 'x'.repeat(5000) }), 413, 'INPUT_INVALID'],
      [await post(url, { ...sse, 'x-dev-tenant': 'nobody' }, { text: 'x' }), 401, 'TENANT_UNKNOWN'],
      [await post(url, { ...sse, 'x-dev-tenant': 'sahyadri' }, { text: 'x' }), 404, 'NOT_FOUND'],
      [await post(url, sse, { text: '   ' }), 400, 'INPUT_INVALID'],
      [await post(url, { ...sse, 'x-dev-user': 'someone-else' }, { text: 'x' }), 404, 'NOT_FOUND'],
      [await post(url, { ...sse, 'x-dev-user': '' }, { text: 'x' }), 401, 'UNAUTHENTICATED'],
    ] as const;
    for (const [r, status, code] of cases) {
      expect(r.statusCode).toBe(status);
      expect(r.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(r.json()).toMatchObject({ code, status });
      expect(r.body).not.toMatch(/SELECT|ops\.|postgres|stack/i);
    }
  });

  it('a second concurrent message on one conversation → 409 LIMIT_EXCEEDED', async () => {
    const cid = await newConversation(h);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const original = h.model.complete.bind(h.model);
    h.model.complete = async (req) => {
      await gate;
      return original(req);
    };
    try {
      const first = ask(h, cid, 'How many flights did we complete last month?');
      await new Promise((r) => setTimeout(r, 200));
      const second = await post(
        `/runtime/v1/conversations/${cid}/messages`,
        { ...H(), accept: 'text/event-stream' },
        { text: 'x' },
      );
      expect(second.statusCode).toBe(409);
      expect(second.json()).toMatchObject({ code: 'LIMIT_EXCEEDED' });
      release();
      expect((await first).at(-1)?.event).toBe('run.completed');
    } finally {
      h.model.complete = original;
    }
  });

  it('serves the dev playground with a CSP, and only listed vendor files', async () => {
    const page = await h.core.app.inject({ method: 'GET', url: '/dev/playground' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toMatch(/script-src 'self'/);
    expect(page.headers['content-security-policy']).not.toMatch(/unsafe-eval/);
    for (const f of ['/dev/playground.js', '/dev/playground-render.js'])
      expect((await h.core.app.inject({ method: 'GET', url: f })).statusCode).toBe(200);
    const shim = await h.core.app.inject({ method: 'GET', url: '/dev/vendor/vega-interpreter.js' });
    expect(shim.body).toContain('window.vegaInterpreter');
    expect(shim.body).not.toMatch(/^import /m);
    expect((await h.core.app.inject({ method: 'GET', url: '/dev/vendor/..%2F..%2Fpackage.json' })).statusCode).toBe(
      404,
    );
    const meta = await h.core.app.inject({ method: 'GET', url: '/dev/meta' });
    expect(meta.statusCode).toBe(200);
    expect(meta.json().tenants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slug: 'krishi',
          locale: 'en-IN',
          examples: expect.arrayContaining(['Flight hours by district last month']),
        }),
      ]),
    );
  });
});
