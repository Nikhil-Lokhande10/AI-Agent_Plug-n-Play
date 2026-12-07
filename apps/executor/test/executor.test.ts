import { mkdtempSync, writeFileSync } from 'node:fs';
import { connect, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from '../src/engine.js';
import {
  executorQuery,
  type QueryRequest,
  QueryResponseSchema,
  runQuery,
  secretLikeEnv,
  startExecutor,
} from '../src/index.js';

const tmp = mkdtempSync(join(tmpdir(), 'wingman-exec-'));
const socketPath =
  process.platform === 'win32' ? `\\\\.\\pipe\\wingman-exec-${process.pid}-${Date.now()}` : join(tmp, 'executor.sock');
const sales: QueryRequest['tables'][number] = {
  name: 'sales',
  columns: [
    { name: 'day', type: 'DATE' },
    { name: 'store', type: 'VARCHAR' },
    { name: 'amount', type: 'DOUBLE' },
    { name: 'units', type: 'BIGINT' },
  ],
  rows: [
    ['2026-10-01', 'North', 120.5, 3],
    ['2026-10-01', 'South', 80, 2],
    ['2026-10-02', 'North', 99.5, 1],
    ['2026-10-02', 'South', null, null],
  ],
};
const q = (sql: string, over: Partial<QueryRequest> = {}): QueryRequest => ({
  op: 'query',
  tables: [sales],
  sql,
  maxRows: 100,
  ...over,
});
const code = async (p: Promise<unknown>) => ((await p.catch((e: { code: string }) => e)) as { code: string }).code;
let server: Server;

beforeAll(async () => {
  server = await startExecutor({ socketPath, limits: { timeoutMs: 1_500 } });
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('executor engine (T3.01)', () => {
  it('runs a query over the given tables with dataset-shaped cells', async () => {
    const r = await runQuery(
      q(
        'SELECT store, sum(amount) AS total, sum(units) AS units, min(day) AS first FROM sales GROUP BY store ORDER BY store',
      ),
      DEFAULT_LIMITS,
    );
    expect(r.columns).toEqual(['store', 'total', 'units', 'first']);
    expect(r.rows).toEqual([
      ['North', 220, 4, '2026-10-01'],
      ['South', 80, 2, '2026-10-01'],
    ]);
    expect(r.truncated).toBe(false);
    const b = await runQuery(q('SELECT amount > 90 AS big FROM sales ORDER BY day, store LIMIT 1'), DEFAULT_LIMITS);
    expect(b.rows).toEqual([['true']]);
  });

  it('caps rows and refuses bad input', async () => {
    const r = await runQuery(q('SELECT * FROM range(10)', { maxRows: 3 }), DEFAULT_LIMITS);
    expect(r).toMatchObject({ truncated: true, rows: [[0], [1], [2]] });
    expect(await code(runQuery(q('SELECT 1; SELECT 2'), DEFAULT_LIMITS))).toBe('INPUT_INVALID');
    expect(await code(runQuery(q('SELECT 1 -- x'), DEFAULT_LIMITS))).toBe('INPUT_INVALID');
    const badRow = { ...sales, rows: [['2026-10-01', 'North', 'lots', 1]] };
    expect(await code(runQuery(q('SELECT 1', { tables: [badRow] }), DEFAULT_LIMITS))).toBe('INPUT_INVALID');
    const shortRow = { ...sales, rows: [['2026-10-01']] };
    expect(await code(runQuery(q('SELECT 1', { tables: [shortRow] }), DEFAULT_LIMITS))).toBe('INPUT_INVALID');
    const fractional = { ...sales, rows: [['2026-10-01', 'North', 1, 1.5]] };
    expect(await code(runQuery(q('SELECT 1', { tables: [fractional] }), DEFAULT_LIMITS))).toBe('INPUT_INVALID');
    expect(await code(runQuery(q('SELECT 1'), { ...DEFAULT_LIMITS, maxCells: 4 }))).toBe('LIMIT_EXCEEDED');
    expect(await code(runQuery(q('SELECT * FROM nope'), DEFAULT_LIMITS))).toBe('QUERY_FAILED');
  });

  it('sandbox: no files, no network, no extensions, no settings changes', async () => {
    const secret = join(tmp, 'secret.csv');
    writeFileSync(secret, 'a\n1\n');
    const p = secret.replace(/\\/g, '/');
    for (const sql of [
      `SELECT * FROM read_csv('${p}')`,
      `SELECT * FROM '${p}'`,
      `SELECT * FROM read_text('${p}')`,
      "SELECT * FROM read_csv('https://example.com/x.csv')",
    ])
      expect(await code(runQuery(q(sql), DEFAULT_LIMITS)), sql).toBe('QUERY_FAILED');
    const setting = await runQuery(q("SELECT current_setting('enable_external_access') AS v"), DEFAULT_LIMITS);
    expect(setting.rows).toEqual([['false']]);
    // Statements other than a single SELECT cannot run: the SQL is wrapped as a subquery.
    for (const sql of [
      "COPY sales TO 'x.csv'",
      'INSTALL httpfs',
      "ATTACH 'x.db'",
      'SET enable_external_access = true',
      'PRAGMA version',
    ])
      expect(await code(runQuery(q(sql), DEFAULT_LIMITS)), sql).toBe('QUERY_FAILED');
  });

  it('interrupts a long calculation and stops one that needs too much memory', async () => {
    const t0 = performance.now();
    const slow = q('SELECT count(*) FROM range(100000000000) a');
    expect(await code(runQuery(slow, { ...DEFAULT_LIMITS, timeoutMs: 300 }))).toBe('QUERY_TIMEOUT');
    expect(performance.now() - t0).toBeLessThan(5_000);
    const big = q('SELECT list(range) AS l FROM range(400000000)');
    expect(['LIMIT_EXCEEDED', 'QUERY_FAILED']).toContain(
      await code(runQuery(big, { ...DEFAULT_LIMITS, memoryLimit: '64MB' })),
    );
  });
});

describe('executor service over the socket', () => {
  it('answers a query with a schema-valid response', async () => {
    const r = await executorQuery(socketPath, q('SELECT count(*) AS n FROM sales'));
    expect(r.rows).toEqual([[4]]);
    const { createAjv } = await import('@wingman/shared');
    expect(createAjv().compile(QueryResponseSchema)(r)).toBe(true);
  });

  it('returns problems for invalid requests, without running them', async () => {
    expect(await code(executorQuery(socketPath, { ...q('SELECT 1'), op: 'drop' } as unknown as QueryRequest))).toBe(
      'INPUT_INVALID',
    );
    expect(await code(executorQuery(socketPath, q('SELECT 1', { maxRows: 0 })))).toBe('INPUT_INVALID');
    expect(await code(executorQuery(socketPath, q('SELECT count(*) FROM range(100000000000)')))).toBe('QUERY_TIMEOUT');
  });

  // Windows named pipes (dev) have no half-close, so the client writes and waits; on Linux it can also end.
  const raw = (bytes: Buffer, end = false) =>
    new Promise<string>((resolve) => {
      const s = connect(socketPath);
      let got = Buffer.alloc(0);
      s.on('connect', () => (end ? s.end(bytes) : s.write(bytes)));
      s.on('data', (c) => {
        got = Buffer.concat([got, c]);
      });
      s.on('close', () => resolve(got.subarray(4).toString('utf8')));
      s.on('error', () => resolve(''));
    });

  it('refuses an oversized frame from its header, and garbage', async () => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(64 * 1024 * 1024);
    expect(JSON.parse(await raw(head)).problem.code).toBe('LIMIT_EXCEEDED');
    const junk = Buffer.concat([Buffer.from([0, 0, 0, 10]), Buffer.from('{not json}')]);
    expect(JSON.parse(await raw(junk)).problem.code).toBe('INPUT_INVALID');
    if (process.platform !== 'win32')
      expect(JSON.parse(await raw(Buffer.from([0, 0]), true))).toMatchObject({ ok: false }); // ended early
  });

  it('a client gets INTERNAL when nothing listens', async () => {
    const nowhere = process.platform === 'win32' ? '\\\\.\\pipe\\wingman-nowhere' : join(tmp, 'nowhere.sock');
    expect(await code(executorQuery(nowhere, q('SELECT 1')))).toBe('INTERNAL');
  });
});

describe('executor environment', () => {
  it('flags anything that looks like a credential', () => {
    expect(
      secretLikeEnv({
        PATH: '/bin',
        WINGMAN_EXECUTOR_SOCKET: '/run/x',
        WINGMAN_CORE_DB_URL: 'postgres://x',
        WINGMAN_SRC_PAGILA_URL: 'postgres://y',
        WINGMAN_LLM_API_KEY: 'k',
        POSTGRES_PASSWORD: 'p',
        GITHUB_TOKEN: 't',
        EMPTY_SECRET: '',
      }),
    ).toEqual([
      'WINGMAN_CORE_DB_URL',
      'WINGMAN_SRC_PAGILA_URL',
      'WINGMAN_LLM_API_KEY',
      'POSTGRES_PASSWORD',
      'GITHUB_TOKEN',
    ]);
  });
});
