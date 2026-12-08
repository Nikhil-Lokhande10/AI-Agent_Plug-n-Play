import { Writable } from 'node:stream';
import {
  compile,
  compileAllowedValues,
  loadSemanticLayer,
  SemanticLoadError,
  validateRequest,
} from '@wingman/semantic';
import { createLogger, fixedClock } from '@wingman/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Broker, runReadOnly, timestamptzToIso } from '../src/index.js';
import { type Env, KRISHI, LAYER_PATH, layerTables, SAHYADRI, startEnv, stopEnv, VIDARBHA } from './setup.js';

let env: Env;
beforeAll(async () => {
  env = await startEnv();
});
afterAll(() => stopEnv(env));

const superCount = async (sql: string, params: unknown[] = []) =>
  Number((await env.admin.query(sql, params)).rows[0].n);

describe('runReadOnly (01 §10.2)', () => {
  it('returns rows for the tenant only, as arrays with parsed types', async () => {
    const r = await env.broker.run(KRISHI, {
      sql: 'SELECT count(*) AS n, sum(duration_min) AS s, min(started_at) AS t, min(started_at)::date AS d FROM ops.flights',
      params: [],
      rowCap: 10,
    });
    expect(r.fields).toEqual(['n', 's', 't', 'd']);
    const [n, s, t, d] = r.rows[0]!;
    expect(n).toBe(await superCount('SELECT count(*) AS n FROM ops.flights WHERE operator_id = $1', [KRISHI]));
    expect(typeof s).toBe('number');
    expect(t).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.truncated).toBe(false);
  });

  it('caps rows and reports truncation', async () => {
    const r = await env.broker.run(KRISHI, { sql: 'SELECT id FROM ops.flights', params: [], rowCap: 5 });
    expect(r.rows).toHaveLength(5);
    expect(r.truncated).toBe(true);
  });

  it('a stopped run cancels its statement on the server at once', async () => {
    const stop = new AbortController();
    const t0 = performance.now();
    const p = env.broker.run(KRISHI, { sql: 'SELECT pg_sleep(4) AS z', params: [], rowCap: 1, signal: stop.signal });
    setTimeout(() => stop.abort(), 300);
    await expect(p).rejects.toMatchObject({ code: 'QUERY_FAILED', problem: { detail: 'the run was stopped' } });
    expect(performance.now() - t0).toBeLessThan(2000);
    const still = await superCount(
      "SELECT count(*) AS n FROM pg_stat_activity WHERE query LIKE '%pg_sleep(4)%' AND state = 'active' AND pid <> pg_backend_pid()",
    );
    expect(still).toBe(0);
    const pre = new AbortController();
    pre.abort();
    await expect(
      env.broker.run(KRISHI, { sql: 'SELECT 1 AS n', params: [], rowCap: 1, signal: pre.signal }),
    ).rejects.toMatchObject({
      code: 'QUERY_FAILED',
    });
    // The pool is healthy afterwards.
    expect((await env.broker.run(KRISHI, { sql: 'SELECT 1 AS n', params: [], rowCap: 1 })).rows).toEqual([[1]]);
  });

  it('a statement timeout gives QUERY_TIMEOUT', async () => {
    await expect(
      runReadOnly(env.broker.pool, {
        tenant: { setting: 'app.tenant', key: KRISHI },
        sql: 'SELECT pg_sleep(2)',
        params: [],
        rowCap: 1,
        timeoutMs: 200,
      }),
    ).rejects.toMatchObject({ code: 'QUERY_TIMEOUT' });
  });

  it('refuses ; -- /* and a missing tenant before sending anything', async () => {
    for (const sql of ['SELECT 1; SELECT 2', 'SELECT 1 -- x', 'SELECT /* x */ 1'])
      await expect(env.broker.run(KRISHI, { sql, params: [], rowCap: 1 })).rejects.toMatchObject({
        code: 'INPUT_INVALID',
      });
    await expect(env.broker.run(null, { sql: 'SELECT 1', params: [], rowCap: 1 })).rejects.toMatchObject({
      code: 'INPUT_INVALID',
    });
    await expect(env.broker.run('', { sql: 'SELECT 1', params: [], rowCap: 1 })).rejects.toMatchObject({
      code: 'INPUT_INVALID',
    });
  });

  it('a single-tenant source refuses a tenant key, and a shared source refuses none (11 §4.1)', async () => {
    const solo = new Broker({
      tenancy: { mode: 'single' },
      url: env.db.url('wingman_reader', 'demo_ops'),
      sourceName: 'solo',
      timeoutMs: 5000,
      clock: env.time.clock,
    });
    try {
      await expect(solo.run(KRISHI, { sql: 'SELECT 1', params: [], rowCap: 1 })).rejects.toMatchObject({
        code: 'INPUT_INVALID',
      });
      expect((await solo.run(null, { sql: 'SELECT 1 AS one', params: [], rowCap: 1 })).rows).toEqual([[1]]);
    } finally {
      await solo.close();
    }
  });

  it('a non-UUID tenant fails with QUERY_FAILED and no database text', async () => {
    const e = await env.broker
      .run('not-a-uuid', { sql: 'SELECT count(*) FROM ops.flights', params: [], rowCap: 1 })
      .catch((x) => x);
    expect(e.code).toBe('QUERY_FAILED');
    expect(e.problem.detail).not.toMatch(/uuid|syntax/i);
  });

  it('logs only the PostgreSQL error code at debug, never its message (audit V3)', async () => {
    let out = '';
    const sink = new Writable({
      write(chunk, _e, cb) {
        out += chunk.toString();
        cb();
      },
    });
    const b = new Broker({
      tenancy: { mode: 'shared_rls', setting: 'app.tenant', keyType: 'uuid' },
      url: env.db.url('wingman_reader', 'demo_ops'),
      sourceName: 'x',
      timeoutMs: 5000,
      clock: env.time.clock,
      logger: createLogger({ level: 'debug', destination: sink }),
    });
    try {
      await b.run(KRISHI, { sql: "SELECT 'Nashik-secret'::int", params: [], rowCap: 1 }).catch(() => undefined);
      expect(out).toContain('22P02');
      expect(out).not.toMatch(/Nashik-secret|invalid input/);
    } finally {
      await b.close();
    }
  });

  it('WINGMAN_ROW_CAP is a hard ceiling over any caller row cap (audit V4)', async () => {
    const b = new Broker({
      tenancy: { mode: 'shared_rls', setting: 'app.tenant', keyType: 'uuid' },
      url: env.db.url('wingman_reader', 'demo_ops'),
      sourceName: 'x',
      timeoutMs: 5000,
      clock: env.time.clock,
      rowCap: 3,
    });
    try {
      const r = await b.run(KRISHI, { sql: 'SELECT id FROM ops.flights', params: [], rowCap: 1000 });
      expect([r.rows.length, r.truncated]).toEqual([3, true]);
    } finally {
      await b.close();
    }
  });

  it('a data-modifying CTE fails and changes nothing', async () => {
    const before = await superCount('SELECT count(*) AS n FROM ops.flights');
    await expect(
      env.broker.run(KRISHI, {
        sql: 'WITH x AS (DELETE FROM ops.flights RETURNING *) SELECT * FROM x',
        params: [],
        rowCap: 1,
      }),
    ).rejects.toMatchObject({ code: 'QUERY_FAILED' });
    expect(await superCount('SELECT count(*) AS n FROM ops.flights')).toBe(before);
  });

  it('pooled connections never carry a tenant over (02 §7.3 item 5)', async () => {
    const one = { sql: 'SELECT count(*) FROM ops.flights', params: [], rowCap: 1 };
    const results = await Promise.all(
      [KRISHI, SAHYADRI, VIDARBHA, KRISHI, SAHYADRI].map((t) => env.broker.run(t, one)),
    );
    for (const [i, t] of [KRISHI, SAHYADRI, VIDARBHA, KRISHI, SAHYADRI].entries())
      expect(results[i]!.rows[0]![0]).toBe(
        await superCount('SELECT count(*) AS n FROM ops.flights WHERE operator_id = $1', [t]),
      );
    const c = await env.broker.pool.connect();
    try {
      expect((await c.query('SELECT count(*)::int AS n FROM ops.flights')).rows[0].n).toBe(0);
    } finally {
      c.release();
    }
  });

  it('rejects an expensive plan when maxCost is set', async () => {
    await expect(
      runReadOnly(env.broker.pool, {
        tenant: { setting: 'app.tenant', key: KRISHI },
        sql: 'SELECT * FROM ops.flights',
        params: [],
        rowCap: 1,
        timeoutMs: 5000,
        maxCost: 0.01,
      }),
    ).rejects.toMatchObject({ code: 'QUERY_TOO_EXPENSIVE' });
  });

  it('validates timeout and row cap', async () => {
    await expect(
      runReadOnly(env.broker.pool, {
        tenant: { setting: 'app.tenant', key: KRISHI },
        sql: 'SELECT 1',
        params: [],
        rowCap: 1,
        timeoutMs: 1,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    await expect(env.broker.run(KRISHI, { sql: 'SELECT 1', params: [], rowCap: 0 })).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
    });
  });
});

describe('allowed values (01 §10.4)', () => {
  it('are loaded per tenant and never mixed', async () => {
    const { loaded } = await layerTables(env.broker);
    const q = compileAllowedValues(loaded, 'district');
    expect(await env.broker.allowedValues(KRISHI, 'district', q)).toEqual({
      open: false,
      values: ['Ahmednagar', 'Jalgaon', 'Nashik'],
    });
    expect(await env.broker.allowedValues(SAHYADRI, 'district', q)).toEqual({
      open: false,
      values: ['Nashik', 'Pune', 'Satara'],
    });
    expect(await env.broker.allowedValues(VIDARBHA, 'district', q)).toEqual({
      open: false,
      values: ['Nagpur', 'Wardha'],
    });
  });

  it('are cached for 10 minutes, then reloaded', async () => {
    const q = { sql: 'SELECT DISTINCT crop FROM ops.spray_jobs ORDER BY 1', params: [] };
    const first = await env.broker.allowedValues(KRISHI, 'cache-test', q);
    await env.admin.query(
      "UPDATE ops.spray_jobs SET crop = 'zz-new' WHERE id = (SELECT id FROM ops.spray_jobs WHERE operator_id = $1 LIMIT 1)",
      [KRISHI],
    );
    expect(await env.broker.allowedValues(KRISHI, 'cache-test', q)).toEqual(first);
    env.time.advance(10 * 60 * 1000 + 1);
    const later = await env.broker.allowedValues(KRISHI, 'cache-test', q);
    expect(later).not.toEqual(first);
    expect(later.open === false && later.values).toContain('zz-new');
  });

  it('report open sets above 200 values', async () => {
    expect(
      await env.broker.allowedValues(KRISHI, 'ids', { sql: 'SELECT id::text FROM ops.flights', params: [] }),
    ).toEqual({ open: true });
  });
});

describe('semantic layer against the live catalog', () => {
  it('loads, and a compiled request matches the superuser count', async () => {
    const { loaded } = await layerTables(env.broker);
    const r = await validateRequest(
      {
        metrics: ['flight_count'],
        dimensions: [],
        filters: [],
        timeRange: null,
        timeGrain: null,
        compare: null,
        orderBy: null,
        limit: null,
      },
      loaded,
      async () => ({ open: true }),
      fixedClock('2026-11-15T10:00:00+05:30'),
    );
    if (!('ok' in r)) throw new Error('invalid');
    const c = compile(r.ok, loaded, { maxRows: 1000 });
    const out = await env.broker.run(KRISHI, { sql: c.sql, params: c.params, rowCap: 1000 });
    expect(out.rows[0]![0]).toBe(
      await superCount("SELECT count(*) AS n FROM ops.flights WHERE operator_id = $1 AND status = 'completed'", [
        KRISHI,
      ]),
    );
  });

  it('fails with a clear message when a column is dropped', async () => {
    await env.admin.query('ALTER TABLE ops.flights RENAME COLUMN district TO district_gone');
    try {
      const catalog = await env.broker.catalog(['ops']);
      expect(() => loadSemanticLayer(LAYER_PATH, catalog)).toThrow(SemanticLoadError);
      expect(() => loadSemanticLayer(LAYER_PATH, catalog)).toThrow(/ops\.flights\.district does not exist/);
    } finally {
      await env.admin.query('ALTER TABLE ops.flights RENAME COLUMN district_gone TO district');
    }
  });
});

it('timestamptzToIso handles short offsets', () => {
  expect(timestamptzToIso('2026-10-01 04:30:00+00')).toBe('2026-10-01T04:30:00Z');
  expect(timestamptzToIso('2026-10-01 10:00:00+05:30')).toBe('2026-10-01T04:30:00Z');
});
