import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, loadConfig, migrateCore } from '@wingman/core';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { ScriptedModel, scriptKey } from '@wingman/llm';
import { padOutput } from '@wingman/semantic';
import { fixedClock } from '@wingman/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditExport, backupCore, doctor, purgeRetention, restoreCore, supportBundle } from '../src/ops.js';

// T6.02: doctor, backup/restore drill, audit export, retention, support bundle on a real database.
const Q = 'How many flights did we complete last month?';
let db: TestDatabase;
const dir = mkdtempSync(join(tmpdir(), 'wingman-ops-'));
const clock = fixedClock('2026-11-15T10:00:00+05:30');
const env = () => ({
  WINGMAN_DEV_MODE: 'true',
  WINGMAN_HTTP_HOST: '127.0.0.1',
  WINGMAN_CORE_DB_URL: db.url('wingman_core_owner', 'wingman_core'),
  WINGMAN_DATA_DB_URL: db.url('wingman_reader', 'demo_ops'),
  WINGMAN_LLM_PROVIDER: 'scripted',
  WINGMAN_FIXED_NOW: '2026-11-15T10:00:00+05:30',
  WINGMAN_LOG_LEVEL: 'silent',
});

beforeAll(async () => {
  db = await startTestDatabase();
  const model = new ScriptedModel(
    new Map([
      [
        scriptKey(Q, null),
        padOutput({
          kind: 'query',
          query: { metrics: ['flight_count'], timeRange: { type: 'relative', token: 'last_month' } },
        }),
      ],
    ]),
  );
  const core = await createCore(loadConfig(env()), { model });
  const h = { 'x-dev-tenant': 'krishi', 'x-dev-user': 'dev1' };
  for (let i = 0; i < 3; i++) {
    const cid = (
      await core.app.inject({ method: 'POST', url: '/runtime/v1/conversations', headers: h, payload: {} })
    ).json().conversationId;
    await core.app.inject({
      method: 'POST',
      url: `/runtime/v1/conversations/${cid}/messages`,
      headers: { ...h, accept: 'text/event-stream' },
      payload: { text: Q },
    });
  }
  await core.app.close();
  await core.close();
}, 300_000);
afterAll(() => db?.stop());

const pool = (database = 'wingman_core') =>
  new pg.Pool({ connectionString: db.url('wingman_core_owner', database), max: 2 });

describe('operations (T6.02)', () => {
  it('doctor passes on a healthy dev install and names the fix when something is down', async () => {
    const checks = await doctor(loadConfig(env()), env());
    const byName = Object.fromEntries(checks.map((c) => [c.name, c.status]));
    expect(byName).toMatchObject({
      node: 'ok',
      'core-db': 'ok',
      migrations: 'ok',
      audit: 'ok',
      'source:demo-ops': 'ok',
    });
    const broken = await doctor(
      loadConfig({ ...env(), WINGMAN_CORE_DB_URL: 'postgres://nobody:x@127.0.0.1:1/none' }),
      env(),
    );
    expect(broken.find((c) => c.name === 'core-db')).toMatchObject({
      status: 'fail',
      fix: expect.stringContaining('WINGMAN_CORE_DB_URL'),
    });
    const bundle = supportBundle(broken, { ...env(), WINGMAN_LLM_API_KEY: 'sk-secret' }, clock);
    expect(JSON.stringify(bundle)).not.toMatch(/sk-secret|postgres:\/\//);
    expect(bundle.settings.WINGMAN_PACKS ?? '(absent)').toBeDefined();
  });

  it('backup → restore into an empty database reproduces every row and a valid audit chain', async () => {
    const src = pool();
    const file = join(dir, 'core.backup.jsonl');
    const counts = await backupCore(src, file, clock);
    expect(counts.runs).toBe(3);
    expect(counts.audit_log).toBeGreaterThanOrEqual(3);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);

    const admin = new pg.Client(db.url('postgres', 'postgres'));
    await admin.connect();
    await admin.query('CREATE DATABASE wingman_restore OWNER wingman_core_owner');
    await admin.end();
    const dst = pool('wingman_restore');
    await migrateCore(drizzle(dst));
    expect(await restoreCore(dst, file)).toMatchObject({ runs: 3, audit_log: counts.audit_log });
    for (const t of ['runs', 'conversations', 'audit_log']) {
      const a = await src.query(
        `SELECT md5(string_agg(to_jsonb(x)::text, '' ORDER BY to_jsonb(x)::text)) AS h FROM wingman.${t} x`,
      );
      const b = await dst.query(
        `SELECT md5(string_agg(to_jsonb(x)::text, '' ORDER BY to_jsonb(x)::text)) AS h FROM wingman.${t} x`,
      );
      expect(b.rows[0].h).toBe(a.rows[0].h);
    }
    await expect(restoreCore(dst, file)).rejects.toThrow(/not empty/); // never over existing data
    await dst.end();
    await src.end();
  });

  it('audit export verifies the chain and emits JSON lines or syslog', async () => {
    const p = pool();
    const jsonl = await auditExport(p, { since: null, format: 'jsonl', host: 'h1' });
    expect(JSON.parse(jsonl[0] as string)).toMatchObject({
      seq: expect.anything(),
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const syslog = await auditExport(p, { since: '2026-01-01T00:00:00Z', format: 'syslog', host: 'h1' });
    expect(syslog[0]).toMatch(
      /^<110>1 \S+ h1 wingman - run\.finished \[wingman@32473 seq="\d+" hash="[0-9a-f]{64}"\] \{/,
    );
    expect(await auditExport(p, { since: '2030-01-01T00:00:00Z', format: 'jsonl', host: 'h1' })).toEqual([]);
    await p.query(
      "UPDATE wingman.audit_log SET payload = jsonb_set(payload, '{outcome}', '\"tampered\"') WHERE seq = (SELECT min(seq) FROM wingman.audit_log)",
    );
    await expect(auditExport(p, { since: null, format: 'jsonl', host: 'h1' })).rejects.toThrow(/export refused/);
    await p.end();
  });

  it('retention: at least 180 days, dry run by default, never the audit log', async () => {
    const p = pool('wingman_restore');
    await expect(purgeRetention(p, clock, 90, true)).rejects.toThrow(/at least 180/);
    await p.query(
      "UPDATE wingman.conversations SET deleted_at = '2026-01-01T00:00:00Z' WHERE id = (SELECT id FROM wingman.conversations LIMIT 1)",
    );
    const audit = (await p.query('SELECT count(*)::int AS n FROM wingman.audit_log')).rows[0].n;
    expect(await purgeRetention(p, clock, 180, false)).toMatchObject({ applied: false, conversations: 1, runs: 1 });
    expect((await p.query('SELECT count(*)::int AS n FROM wingman.conversations')).rows[0].n).toBe(3);
    expect(await purgeRetention(p, clock, 180, true)).toMatchObject({ applied: true, conversations: 1 });
    expect((await p.query('SELECT count(*)::int AS n FROM wingman.conversations')).rows[0].n).toBe(2);
    expect((await p.query('SELECT count(*)::int AS n FROM wingman.audit_log')).rows[0].n).toBe(audit);
    await p.end();
  });

  it('the backup file holds no customer rows', () => {
    const text = readFileSync(join(dir, 'core.backup.jsonl'), 'utf8');
    expect(text.split('\n')[0]).toContain('wingman-core-backup');
    expect(text).not.toMatch(/SENTINEL/);
  });
});
