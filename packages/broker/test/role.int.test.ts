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

  it('RLS off on the first tenant table → GLOBAL_TABLE_UNDECLARED, RLS_MISSING and RLS_NOT_FAIL_CLOSED', async () => {
    const first = tables.find((t) => t.tenantScoped)!;
    await env.admin.query(`ALTER TABLE ops.${first.table} DISABLE ROW LEVEL SECURITY`);
    try {
      expect(codes(await env.broker.checkRole(tables)).sort()).toEqual([
        'GLOBAL_TABLE_UNDECLARED',
        'RLS_MISSING',
        'RLS_NOT_FAIL_CLOSED',
      ]);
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

// 11 §4.4 / §11.2: each v2 code from throwaway objects in a scratch schema the reader can read.
const POLICY = "USING (tid = NULLIF(current_setting('app.tenant', true), '')::uuid)";
async function scratch(ddl: string[], refs: { table: string; tenantScoped: boolean }[]) {
  await env.admin.query('CREATE SCHEMA rc');
  try {
    for (const s of ['GRANT USAGE ON SCHEMA rc TO wingman_reader', ...ddl]) await env.admin.query(s);
    return await env.broker.checkRole(refs.map((r) => ({ schema: 'rc', ...r })));
  } finally {
    await env.admin.query('DROP SCHEMA rc CASCADE');
  }
}
const tenantTable = (name: string) => [
  `CREATE TABLE rc.${name} (tid uuid)`,
  `ALTER TABLE rc.${name} ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE rc.${name} FORCE ROW LEVEL SECURITY`,
  `CREATE POLICY p ON rc.${name} FOR SELECT ${POLICY}`,
  `GRANT SELECT ON rc.${name} TO wingman_reader`,
];

describe('checkReaderRole v2 (11 §4.4)', () => {
  it('the demo passes, with GUARD_POLICY_MISSING only as a warning', async () => {
    const r = await env.broker.checkRole(tables);
    expect(r.ok).toBe(true);
    expect(r.warnings.filter((w) => w.startsWith('GUARD_POLICY_MISSING')).length).toBeGreaterThan(0);
    // the demo grants SELECT on ops.operators, which the layer does not use
    expect(r.warnings.filter((w) => w.startsWith('EXTRA_GRANTS'))).toEqual([
      'EXTRA_GRANTS: the reader can SELECT 1 table(s) the layer does not use: ops.operators',
    ]);
  });

  it('a RESTRICTIVE guard policy clears GUARD_POLICY_MISSING', async () => {
    const r = await scratch(
      [...tenantTable('g'), `CREATE POLICY guard ON rc.g AS RESTRICTIVE FOR SELECT ${POLICY}`],
      [{ table: 'g', tenantScoped: true }],
    );
    expect(r.failures).toEqual([]);
    expect(r.warnings.join()).not.toMatch(/GUARD_POLICY_MISSING/);
  });

  it('a view without security_invoker → VIEW_BYPASSES_RLS; with it, no failure', async () => {
    const owner = await scratch(
      [...tenantTable('t'), 'CREATE VIEW rc.v AS SELECT * FROM rc.t', 'GRANT SELECT ON rc.v TO wingman_reader'],
      [{ table: 'v', tenantScoped: true }],
    );
    expect(codes(owner)).toEqual(['VIEW_BYPASSES_RLS']);
    const invoker = await scratch(
      [
        ...tenantTable('t'),
        'CREATE VIEW rc.v WITH (security_invoker = true) AS SELECT * FROM rc.t',
        'GRANT SELECT ON rc.v TO wingman_reader',
      ],
      [{ table: 'v', tenantScoped: true }],
    );
    expect(codes(invoker)).toEqual([]);
  });

  it('a materialized view with tenant data → MATVIEW_TENANT_DATA', async () => {
    const r = await scratch(
      [
        ...tenantTable('t'),
        'CREATE MATERIALIZED VIEW rc.m AS SELECT * FROM rc.t',
        'GRANT SELECT ON rc.m TO wingman_reader',
      ],
      [{ table: 'm', tenantScoped: true }],
    );
    expect(codes(r)).toEqual(['MATVIEW_TENANT_DATA']);
  });

  it('a readable partition without forced RLS → PARTITION_EXPOSED', async () => {
    const r = await scratch(
      [
        'CREATE TABLE rc.p (tid uuid, d date) PARTITION BY RANGE (d)',
        "CREATE TABLE rc.p2026 PARTITION OF rc.p FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')",
        'ALTER TABLE rc.p ENABLE ROW LEVEL SECURITY',
        'ALTER TABLE rc.p FORCE ROW LEVEL SECURITY',
        `CREATE POLICY p ON rc.p FOR SELECT ${POLICY}`,
        'GRANT SELECT ON rc.p, rc.p2026 TO wingman_reader',
      ],
      [{ table: 'p', tenantScoped: true }],
    );
    expect(codes(r)).toEqual(['PARTITION_EXPOSED']);
    expect(r.failures[0]!.detail).toMatch(/rc\.p2026/);
  });

  it('a tenant table without RLS → GLOBAL_TABLE_UNDECLARED; the same table declared global passes', async () => {
    const ddl = ['CREATE TABLE rc.g (tid uuid)', 'GRANT SELECT ON rc.g TO wingman_reader'];
    expect(codes(await scratch(ddl, [{ table: 'g', tenantScoped: true }])).sort()).toEqual([
      'GLOBAL_TABLE_UNDECLARED',
      'RLS_MISSING',
    ]);
    expect(codes(await scratch(ddl, [{ table: 'g', tenantScoped: false }]))).toEqual([]);
  });

  it('a single-tenant source skips the RLS rows but keeps the privilege checks', async () => {
    // layerTables() marks nothing tenantScoped in single mode; a write grant still fails.
    const r = await scratch(
      ['CREATE TABLE rc.s (x int)', 'GRANT SELECT, INSERT ON rc.s TO wingman_reader'],
      [{ table: 's', tenantScoped: false }],
    );
    expect(codes(r)).toEqual(['ROLE_CAN_WRITE']);
  });

  it('a foreign table → UNSUPPORTED_RELATION', async () => {
    const available = (await env.admin.query("SELECT 1 FROM pg_available_extensions WHERE name = 'postgres_fdw'"))
      .rowCount;
    if (!available) return; // recorded in PROGRESS: the postgres:18-alpine image ships postgres_fdw
    await env.admin.query('CREATE EXTENSION postgres_fdw');
    try {
      const r = await scratch(
        [
          "CREATE SERVER rc_srv FOREIGN DATA WRAPPER postgres_fdw OPTIONS (dbname 'demo_ops')",
          'CREATE FOREIGN TABLE rc.f (x int) SERVER rc_srv',
          'GRANT SELECT ON rc.f TO wingman_reader',
        ],
        [{ table: 'f', tenantScoped: false }],
      );
      expect(codes(r)).toEqual(['UNSUPPORTED_RELATION']);
    } finally {
      await env.admin.query('DROP EXTENSION postgres_fdw CASCADE');
    }
  });

  it('SELECT on a table the layer does not use → EXTRA_GRANTS warning, not a failure', async () => {
    await env.admin.query('CREATE SCHEMA rc');
    try {
      for (const s of [
        'GRANT USAGE ON SCHEMA rc TO wingman_reader',
        'CREATE TABLE rc.unused (x int)',
        'GRANT SELECT ON rc.unused TO wingman_reader',
      ])
        await env.admin.query(s);
      const r = await env.broker.checkRole(tables);
      expect(r.ok).toBe(true);
      expect(r.warnings.find((w) => w.startsWith('EXTRA_GRANTS'))).toMatch(/ops\.operators, rc\.unused$/);
    } finally {
      await env.admin.query('DROP SCHEMA rc CASCADE');
    }
  });
});
