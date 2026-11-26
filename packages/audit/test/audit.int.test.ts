import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { fixedClock } from '@wingman/shared';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { appendAudit, chainHash, GENESIS_HASH, verifyAudit } from '../src/index.js';

// The same shape the core migration creates (01 §19).
const DDL = `CREATE SCHEMA IF NOT EXISTS wingman;
CREATE TABLE IF NOT EXISTS wingman.audit_log (
  seq bigserial PRIMARY KEY, id uuid NOT NULL, at timestamptz NOT NULL, tenant_id uuid NOT NULL, actor text NOT NULL,
  action text NOT NULL, run_id uuid, payload jsonb NOT NULL, prev_hash char(64) NOT NULL, hash char(64) NOT NULL)`;
const TENANT = '0b7f1a2e-0001-4000-8000-000000000001';
const clock = fixedClock('2026-11-15T10:00:00.123+05:30');

let db: TestDatabase;
let pool: pg.Pool;
beforeAll(async () => {
  db = await startTestDatabase({ seed: false });
  pool = new pg.Pool({ connectionString: db.url('wingman_core_owner', 'wingman_core'), max: 20 });
  await pool.query(DDL);
});
afterAll(async () => {
  await pool?.end();
  await db?.stop();
});
beforeEach(async () => {
  await pool.query('TRUNCATE wingman.audit_log RESTART IDENTITY');
});

const entry = (i: number) => ({
  tenantId: TENANT,
  actor: 'user:dev1',
  action: 'run.finished',
  runId: null,
  payload: { outcome: 'answered', n: i, metrics: ['flight_count'], nested: { b: 1, a: [1.5, 'x'] } },
});

describe('audit chain (01 §19)', () => {
  it('an empty log verifies; the first entry chains from genesis', async () => {
    expect(await verifyAudit(pool)).toEqual({ ok: true, count: 0 });
    await appendAudit(pool, entry(0), clock);
    const r = await pool.query('SELECT prev_hash FROM wingman.audit_log');
    expect(r.rows[0].prev_hash).toBe(GENESIS_HASH);
  });

  it('a chain of 1,000 entries verifies (read in batches)', async () => {
    for (let i = 0; i < 1000; i++) await appendAudit(pool, entry(i), clock);
    expect(await verifyAudit(pool, 128)).toEqual({ ok: true, count: 1000 });
  }, 120_000);

  it('detects an edited payload', async () => {
    for (let i = 0; i < 5; i++) await appendAudit(pool, entry(i), clock);
    await pool.query(
      `UPDATE wingman.audit_log SET payload = jsonb_set(payload, '{outcome}', '"refused"') WHERE seq = 3`,
    );
    expect(await verifyAudit(pool)).toMatchObject({ ok: false, brokenSeq: 3 });
  });

  it('detects a deleted row', async () => {
    for (let i = 0; i < 5; i++) await appendAudit(pool, entry(i), clock);
    await pool.query('DELETE FROM wingman.audit_log WHERE seq = 2');
    expect(await verifyAudit(pool)).toMatchObject({ ok: false, brokenSeq: 3 });
  });

  it('detects reordered rows', async () => {
    for (let i = 0; i < 5; i++) await appendAudit(pool, entry(i), clock);
    await pool.query('UPDATE wingman.audit_log SET seq = -seq WHERE seq IN (2, 4)');
    await pool.query('UPDATE wingman.audit_log SET seq = CASE seq WHEN -2 THEN 4 ELSE 2 END WHERE seq IN (-2, -4)');
    expect(await verifyAudit(pool)).toMatchObject({ ok: false, brokenSeq: 2 });
  });

  it('20 concurrent writers still produce a valid chain', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => appendAudit(pool, entry(i), clock)));
    expect(await verifyAudit(pool)).toEqual({ ok: true, count: 20 });
  });

  it('a failed write is AUDIT_WRITE_FAILED', async () => {
    await expect(appendAudit(pool, { ...entry(0), tenantId: 'not-a-uuid' }, clock)).rejects.toMatchObject({
      code: 'AUDIT_WRITE_FAILED',
    });
  });

  it('the hash is over canonical JSON (key order does not matter)', () => {
    const base = { id: 'i', at: 'a', tenant_id: 't', actor: 'x', action: 'y', run_id: null };
    expect(chainHash(GENESIS_HASH, { ...base, payload: { a: 1, b: 2 } })).toBe(
      chainHash(GENESIS_HASH, { ...base, payload: { b: 2, a: 1 } }),
    );
  });
});
