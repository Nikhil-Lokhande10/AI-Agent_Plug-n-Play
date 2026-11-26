import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkReaderRole, createDataPool } from '../src/index.js';
import { type Env, layerTables, startEnv, stopEnv } from './setup.js';

// 02 §7.3 item 7: the reader-role check passes on the right setup, and each misconfiguration yields its code.
let env: Env;
let tables: Awaited<ReturnType<typeof layerTables>>['tables'];
beforeAll(async () => {
  env = await startEnv();
  tables = (await layerTables(env.broker)).tables;
});
afterAll(() => stopEnv(env));

/** Create a login role that looks like the reader, apply `setup`, and run the check as it. */
async function checkAs(name: string, setup: string[], extraTables = tables) {
  await env.admin.query(`CREATE ROLE ${name} LOGIN PASSWORD 'devpass'`);
  for (const s of [
    `GRANT CONNECT ON DATABASE demo_ops TO ${name}`,
    `GRANT USAGE ON SCHEMA ops TO ${name}`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA ops TO ${name}`,
    ...setup,
  ])
    await env.admin.query(s);
  const pool = createDataPool(env.db.url('wingman_reader', 'demo_ops').replace('wingman_reader', name));
  try {
    return await checkReaderRole(pool, extraTables);
  } finally {
    await pool.end();
  }
}
const codes = (r: { failures: { code: string }[] }) => [...new Set(r.failures.map((f) => f.code))];

describe('checkReaderRole (01 §10.3)', () => {
  it('passes for wingman_reader', async () => {
    const r = await env.broker.checkRole(tables);
    expect(r.failures).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('superuser → ROLE_PRIVILEGED', async () => {
    expect(codes(await checkAs('r_super', ['ALTER ROLE r_super SUPERUSER']))).toContain('ROLE_PRIVILEGED');
  });

  it('BYPASSRLS → ROLE_PRIVILEGED', async () => {
    expect(codes(await checkAs('r_bypass', ['ALTER ROLE r_bypass BYPASSRLS'])).sort()).toEqual([
      'RLS_NOT_FAIL_CLOSED',
      'ROLE_PRIVILEGED',
    ]);
  });

  it('write grant → ROLE_CAN_WRITE', async () => {
    expect(codes(await checkAs('r_write', ['GRANT INSERT ON ops.flights TO r_write']))).toEqual(['ROLE_CAN_WRITE']);
  });

  it('CREATE on schema → ROLE_CAN_CREATE', async () => {
    expect(codes(await checkAs('r_create', ['GRANT CREATE ON SCHEMA ops TO r_create']))).toEqual(['ROLE_CAN_CREATE']);
  });

  it('owning a table without FORCE → ROLE_OWNS_TABLE', async () => {
    const r = await checkAs('r_owner', [
      'CREATE TABLE ops.r_owned (operator_id uuid)',
      'ALTER TABLE ops.r_owned OWNER TO r_owner',
      'ALTER TABLE ops.r_owned ENABLE ROW LEVEL SECURITY',
    ]);
    await env.admin.query('DROP TABLE ops.r_owned');
    expect(codes(r)).toEqual(['ROLE_OWNS_TABLE']);
  });

  it('RLS disabled on one table → RLS_MISSING', async () => {
    await env.admin.query('ALTER TABLE ops.incidents NO FORCE ROW LEVEL SECURITY');
    try {
      expect(codes(await env.broker.checkRole(tables))).toEqual(['RLS_MISSING']);
    } finally {
      await env.admin.query('ALTER TABLE ops.incidents FORCE ROW LEVEL SECURITY');
    }
  });

  it('RLS off on the first tenant table → RLS_MISSING and RLS_NOT_FAIL_CLOSED', async () => {
    const first = tables.find((t) => t.tenantScoped)!;
    await env.admin.query(`ALTER TABLE ops.${first.table} DISABLE ROW LEVEL SECURITY`);
    try {
      expect(codes(await env.broker.checkRole(tables)).sort()).toEqual(['RLS_MISSING', 'RLS_NOT_FAIL_CLOSED']);
    } finally {
      await env.admin.query(`ALTER TABLE ops.${first.table} ENABLE ROW LEVEL SECURITY`);
    }
  });

  it('membership in pg_read_server_files → ROLE_DANGEROUS_MEMBERSHIP', async () => {
    expect(codes(await checkAs('r_files', ['GRANT pg_read_server_files TO r_files']))).toEqual([
      'ROLE_DANGEROUS_MEMBERSHIP',
    ]);
  });

  it('pg_read_all_data is only a warning', async () => {
    const r = await checkAs('r_readall', ['GRANT pg_read_all_data TO r_readall']);
    expect(r.ok).toBe(true);
    expect(r.warnings.join()).toMatch(/pg_read_all_data/);
  });
});
