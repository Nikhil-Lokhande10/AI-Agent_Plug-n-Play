import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fingerprint, seedDemoDatabase, TENANTS } from '../src/index.js';
import { startTestDatabase, type TestDatabase } from '../src/testing.js';

// 02 §2.6 determinism and 02 §7.3 items 1–6 (database level).
const TABLES = ['operators', 'pilots', 'drones', 'flights', 'spray_jobs', 'incidents', 'maintenance_events'];
let db: TestDatabase;
let admin: pg.Client;
let reader: pg.Client;

const inTenant = async (c: pg.Client, tenant: string | null, sql: string) => {
  await c.query('BEGIN READ ONLY');
  try {
    if (tenant !== null) await c.query("SELECT set_config('app.tenant', $1, true)", [tenant]);
    return (await c.query(sql)).rows;
  } finally {
    await c.query('ROLLBACK');
  }
};
const count = async (c: pg.Client, tenant: string | null, table: string) =>
  Number((await inTenant(c, tenant, `SELECT count(*) AS n FROM ops.${table}`))[0].n);

beforeAll(async () => {
  db = await startTestDatabase({ scale: 0.2 });
  admin = new pg.Client(db.url('postgres', 'demo_ops'));
  reader = new pg.Client(db.url('wingman_reader', 'demo_ops'));
  await admin.connect();
  await reader.connect();
});
afterAll(async () => {
  await reader?.end();
  await admin?.end();
  await db?.stop();
});

describe('seed determinism', () => {
  it('re-seeding twice gives identical fingerprints', async () => {
    const a = await seedDemoDatabase(db.url('postgres', 'demo_ops'), { scale: 0.2 });
    const b = await seedDemoDatabase(db.url('postgres', 'demo_ops'), { scale: 0.2 });
    expect(b.fingerprint).toEqual(a.fingerprint);
    expect(await fingerprint(admin)).toEqual(a.fingerprint);
  });
});

describe('tenant isolation (02 §7.3)', () => {
  it('1. no tenant set → 0 rows in every table', async () => {
    for (const t of TABLES) expect(await count(reader, null, t)).toBe(0);
  });

  it('2. each tenant sees exactly its own rows', async () => {
    for (const tenant of TENANTS)
      for (const t of TABLES) {
        const col = t === 'operators' ? 'id' : 'operator_id';
        const truth = Number(
          (await admin.query(`SELECT count(*) AS n FROM ops.${t} WHERE ${col} = $1`, [tenant.id])).rows[0].n,
        );
        expect(await count(reader, tenant.id, t)).toBe(truth);
        if (t === 'flights') expect(truth).toBeGreaterThan(0);
      }
  });

  it('3. empty tenant → 0 rows, no error', async () => {
    for (const t of TABLES) expect(await count(reader, '', t)).toBe(0);
  });

  it('4. a non-UUID tenant fails instead of returning rows', async () => {
    await expect(count(reader, 'not-a-uuid', 'flights')).rejects.toThrow(/uuid/i);
  });

  it('5. pooled connection reuse never carries a tenant over', async () => {
    const [a, b] = TENANTS;
    const bTruth = Number(
      (await admin.query('SELECT count(*) AS n FROM ops.flights WHERE operator_id = $1', [b!.id])).rows[0].n,
    );
    await count(reader, a!.id, 'flights');
    expect(await count(reader, b!.id, 'flights')).toBe(bTruth);
    expect(await count(reader, null, 'flights')).toBe(0);
    expect((await reader.query("SELECT current_setting('app.tenant', true) AS v")).rows[0].v).toBe('');
  });

  it('6. the reader cannot write, escalate or read pg_authid', async () => {
    const deny = /permission denied|must be|read-only/i;
    const id = TENANTS[0]!.id;
    await expect(
      reader.query(
        `INSERT INTO ops.operators (id, name, home_state) VALUES ('${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}', 'x', 'y')`,
      ),
    ).rejects.toThrow(deny);
    await expect(reader.query(`UPDATE ops.flights SET district = 'x' WHERE operator_id = '${id}'`)).rejects.toThrow(
      deny,
    );
    await expect(reader.query('DELETE FROM ops.flights')).rejects.toThrow(deny);
    await expect(reader.query('TRUNCATE ops.flights')).rejects.toThrow(deny);
    await expect(reader.query('SET ROLE demo_owner')).rejects.toThrow(deny);
    await expect(reader.query('SELECT * FROM pg_authid')).rejects.toThrow(deny);
    await expect(reader.query('CREATE TABLE public.x (a int)')).rejects.toThrow(deny);
  });

  it('the reader cannot connect to the core database', async () => {
    const c = new pg.Client(db.url('wingman_reader', 'wingman_core'));
    await expect(c.connect()).rejects.toThrow(/permission denied/i);
  });
});
