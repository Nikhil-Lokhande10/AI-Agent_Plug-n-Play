import { type Clock, newId, sha256, WingmanError } from '@wingman/shared';
import canonicalize from 'canonicalize';
import type pg from 'pg';

export const GENESIS_HASH = '0'.repeat(64);
const LOCK_KEY = 7_011_901; // pg_advisory_xact_lock key for the audit chain

export interface AuditEntry {
  tenantId: string;
  actor: string;
  action: string;
  runId: string | null;
  payload: Record<string, unknown>;
}

interface Hashed {
  id: string;
  at: string;
  tenant_id: string;
  actor: string;
  action: string;
  run_id: string | null;
  payload: unknown;
}

/** hash = sha256_hex(prev_hash + "\n" + JCS({ id, at, tenant_id, actor, action, run_id, payload })) */
export const chainHash = (prevHash: string, row: Hashed): string =>
  sha256(
    `${prevHash}\n${canonicalize({ id: row.id, at: row.at, tenant_id: row.tenant_id, actor: row.actor, action: row.action, run_id: row.run_id, payload: row.payload })}`,
  );

/** The `at` text form used both when hashing on write and when reading back on verify. */
const AT_SQL = `to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Append one entry: advisory lock, read the last hash, insert, all in one transaction (01 §19). */
export async function appendAudit(
  pool: pg.Pool,
  entry: AuditEntry,
  clock: Clock,
): Promise<{ seq: number; hash: string }> {
  const row: Hashed = {
    id: newId(),
    at: clock.now().toString({ smallestUnit: 'millisecond' }),
    tenant_id: entry.tenantId,
    actor: entry.actor,
    action: entry.action,
    run_id: entry.runId,
    payload: JSON.parse(JSON.stringify(entry.payload)),
  };
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
    const last = await c.query<{ hash: string }>('SELECT hash FROM wingman.audit_log ORDER BY seq DESC LIMIT 1');
    const prev = last.rows[0]?.hash ?? GENESIS_HASH;
    const hash = chainHash(prev, row);
    const ins = await c.query<{ seq: string }>(
      `INSERT INTO wingman.audit_log (id, at, tenant_id, actor, action, run_id, payload, prev_hash, hash)
       VALUES ($1, $2::timestamptz, $3, $4, $5, $6, $7::jsonb, $8, $9) RETURNING seq`,
      [row.id, row.at, row.tenant_id, row.actor, row.action, row.run_id, JSON.stringify(row.payload), prev, hash],
    );
    await c.query('COMMIT');
    return { seq: Number(ins.rows[0]?.seq), hash };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw new WingmanError('AUDIT_WRITE_FAILED', 'the audit entry could not be written', { cause: e });
  } finally {
    c.release();
  }
}

export type VerifyResult =
  | { ok: true; count: number }
  | { ok: false; count: number; brokenSeq: number; reason: string };

/** Walk the chain in seq order, recomputing every hash; report the first broken seq. */
export async function verifyAudit(pool: pg.Pool, batch = 1000): Promise<VerifyResult> {
  let prev = GENESIS_HASH;
  let after = 0;
  let count = 0;
  for (;;) {
    const r = await pool.query(
      `SELECT seq, id, ${AT_SQL} AS at, tenant_id, actor, action, run_id, payload, prev_hash, hash
       FROM wingman.audit_log WHERE seq > $1 ORDER BY seq LIMIT $2`,
      [after, batch],
    );
    for (const row of r.rows) {
      const seq = Number(row.seq);
      if (row.prev_hash !== prev)
        return { ok: false, count, brokenSeq: seq, reason: 'prev_hash does not match the previous entry' };
      if (chainHash(prev, row) !== row.hash)
        return { ok: false, count, brokenSeq: seq, reason: 'hash does not match the entry' };
      prev = row.hash;
      after = seq;
      count++;
    }
    if (r.rows.length < batch) return { ok: true, count };
  }
}
