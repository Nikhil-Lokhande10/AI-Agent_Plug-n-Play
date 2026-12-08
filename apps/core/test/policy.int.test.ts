import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { createCore, findHome, loadConfig } from '../src/index.js';
import { blocks, H, type Harness, key, newConversation, out, parseSse, startHarness } from './harness.js';

// T3.05: default deny per pack, tool and metric per role; every decision explained and audited.
const LM = { type: 'relative', token: 'last_month' } as const;
const script = new Map<string, unknown>([
  [
    key('Flights by district last month'),
    out({ kind: 'query', query: { metrics: ['flight_count'], dimensions: ['district'], timeRange: LM } }),
  ],
  [key('Flight hours last month'), out({ kind: 'query', query: { metrics: ['flight_hours'], timeRange: LM } })],
  [key('What can I ask?'), out({ kind: 'help' })],
]);
const root = findHome();
let dir: string;
let h: Harness & { stop(): Promise<void> };

const POLICY = {
  policyVersion: '2026-12-07.1',
  roles: {
    member: { tools: ['pdrl.sql/*', 'pdrl.charts/*'], metrics: { 'demo-ops': '*' } },
    counter: { tools: ['pdrl.sql/query_metric'], metrics: { 'demo-ops': ['flight_count'] } },
    nobody: { tools: [], metrics: {} },
  },
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wingman-policy-'));
  mkdirSync(join(dir, 'sources'));
  copyFileSync(join(root, 'deploy/dev/sources/demo-ops.yaml'), join(dir, 'sources/demo-ops.yaml'));
  const tenants = parse(readFileSync(join(root, 'deploy/dev/tenants.yaml'), 'utf8')) as {
    tenants: { source: string }[];
  };
  writeFileSync(
    join(dir, 'tenants.yaml'),
    stringify({ tenants: tenants.tenants.filter((t) => t.source === 'demo-ops') }),
  );
  writeFileSync(join(dir, 'policy.yaml'), stringify(POLICY));
  h = await startHarness(script, { env: { WINGMAN_DEPLOY_DIR: dir } });
});
afterAll(async () => {
  await h?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const askAs = async (roles: string, text: string) => {
  const cid = await newConversation(h);
  const r = await h.core.app.inject({
    method: 'POST',
    url: `/runtime/v1/conversations/${cid}/messages`,
    headers: { ...H(), 'x-dev-roles': roles, accept: 'text/event-stream' },
    payload: { text },
  });
  const frames = parseSse(r.body);
  return { frames, b: blocks(frames), runId: frames[0]?.data.runId as string };
};
const auditPolicy = async (runId: string) => {
  const c = new pg.Client(h.db.url('wingman_core_owner', 'wingman_core'));
  await c.connect();
  const r = await c.query(`SELECT payload FROM wingman.audit_log WHERE run_id = $1 AND action = 'run.finished'`, [
    runId,
  ]);
  await c.end();
  return r.rows[0]?.payload.policy;
};

describe('policy engine (T3.05)', () => {
  it('a granted role gets the answer and the chart; each decision is audited with its reason', async () => {
    const { b, runId } = await askAs('member', 'Flights by district last month');
    expect(b.map((x) => x.type)).toContain('chart');
    const p = await auditPolicy(runId);
    expect(p).toMatchObject({ version: '2026-12-07.1', decision: 'allow' });
    expect(p.decisions.map((d: { subject: string; allow: boolean }) => [d.subject, d.allow])).toEqual([
      ['tool pdrl.sql/query_metric', true],
      ['metrics on demo-ops', true],
      ['tool pdrl.charts/recommend_chart', true],
    ]);
    expect(p.decisions[0].reason).toBe('role "member" grants pdrl.sql/*');
  });

  it('a role without the query tool is refused before any model call', async () => {
    const calls = h.model.calls.length;
    const { b, frames, runId } = await askAs('nobody', 'Flights by district last month');
    expect(b).toEqual([{ type: 'refusal', reason: expect.stringMatching(/^You don't have access to this/) }]);
    expect(frames.at(-1)?.data.outcome).toBe('refused');
    expect(h.model.calls.length).toBe(calls);
    const p = await auditPolicy(runId);
    expect(p.decision).toBe('deny');
    expect(p.decisions[0].reason).toBe('no role of the user ("nobody") grants pdrl.sql/query_metric');
  });

  it('metrics, help and charts each need their own grant', async () => {
    const ok = await askAs('counter', 'Flights by district last month');
    expect(ok.b.map((x) => x.type)).toEqual(['text', 'table', 'sql', 'provenance']); // no chart grant
    const okPolicy = await auditPolicy(ok.runId);
    expect(okPolicy.decisions.at(-1)).toMatchObject({ subject: 'tool pdrl.charts/recommend_chart', allow: false });

    const hours = await askAs('counter', 'Flight hours last month');
    // The metric is outside this role's catalog, so the plan is refused before any query (and never runs).
    expect(hours.b).toEqual([{ type: 'refusal', reason: expect.any(String) }]);
    expect(hours.b[0].reason).not.toContain('flight_hours');
    expect((await auditPolicy(hours.runId)).decision).toBe('allow'); // only the tool check ran; no data was read

    const help = await askAs('counter', 'What can I ask?');
    expect(help.b).toEqual([{ type: 'refusal', reason: expect.stringMatching(/^You don't have access/) }]);

    // Roles combine: counter + member may do what member may.
    expect((await askAs('counter,member', 'Flight hours last month')).b.map((x) => x.type)).toContain('kpi');
  });

  it('the planner only sees the metrics the user may use', async () => {
    const before = h.model.calls.length;
    await askAs('counter', 'Flights by district last month');
    const catalog = h.model.calls
      .slice(before)
      .flatMap((c) => c.messages)
      .find((m) => m.content.startsWith('CATALOG'));
    expect(catalog?.content).toContain('- flight_count |');
    expect(catalog?.content).not.toContain('- flight_hours |');
    const all = h.model.calls.length;
    await askAs('member', 'Flights by district last month');
    const full = h.model.calls
      .slice(all)
      .flatMap((c) => c.messages)
      .find((m) => m.content.startsWith('CATALOG'));
    expect(full?.content).toContain('- flight_hours |');
  });

  it('bad X-Dev-Roles is refused', async () => {
    const cid = await newConversation(h);
    const r = await h.core.app.inject({
      method: 'POST',
      url: `/runtime/v1/conversations/${cid}/messages`,
      headers: { ...H(), 'x-dev-roles': 'Admin!', accept: 'text/event-stream' },
      payload: { text: 'Flights by district last month' },
    });
    expect(r.statusCode).toBe(401);
  });

  it('a policy naming an unknown metric or tool, or no policy at all, refuses to start', async () => {
    const env = {
      WINGMAN_DEV_MODE: 'true',
      WINGMAN_CORE_DB_URL: h.db.url('wingman_core_owner', 'wingman_core'),
      WINGMAN_DATA_DB_URL: h.db.url('wingman_reader', 'demo_ops'),
      WINGMAN_LLM_PROVIDER: 'scripted',
      WINGMAN_DEPLOY_DIR: dir,
    };
    const boot = async (policy: unknown) => {
      if (policy === null) rmSync(join(dir, 'policy.yaml'));
      else writeFileSync(join(dir, 'policy.yaml'), stringify(policy));
      return createCore(loadConfig(env)).then(
        async (core) => {
          await core.close();
          return null;
        },
        (e: { problem?: { code: string }; message: string }) => [e.problem?.code, e.message],
      );
    };
    const typo = { ...POLICY, roles: { r: { tools: [], metrics: { 'demo-ops': ['flight_cout'] } } } };
    expect(await boot(typo)).toEqual(['CONFIG_INVALID', expect.stringContaining('unknown metric flight_cout')]);
    const tool = { ...POLICY, roles: { r: { tools: ['pdrl.sql/drop_table'], metrics: {} } } };
    expect(await boot(tool)).toEqual(['CONFIG_INVALID', expect.stringContaining('unknown tool pdrl.sql/drop_table')]);
    expect(await boot(null)).toEqual(['CONFIG_INVALID', expect.stringContaining('policy.yaml is missing')]);
    writeFileSync(join(dir, 'policy.yaml'), stringify(POLICY));
  });
});
