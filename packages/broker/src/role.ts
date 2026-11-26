import type { RoleCheckResult, TableRef } from '@wingman/pack-kit';
import type pg from 'pg';

const DANGEROUS = ['pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program', 'pg_write_all_data'];
const qualified = (t: { schema: string; table: string }) =>
  `"${t.schema.replace(/"/g, '""')}"."${t.table.replace(/"/g, '""')}"`;

/**
 * 01 §10.3: refuse to run with a reader role that could bypass isolation or write.
 * Every check runs as the reader itself.
 */
export async function checkReaderRole(pool: pg.Pool, tables: TableRef[]): Promise<RoleCheckResult> {
  const failures: RoleCheckResult['failures'] = [];
  const warnings: string[] = [];
  const fail = (code: string, detail: string) => failures.push({ code, detail });
  const c = await pool.connect();
  try {
    const role = (
      await c.query(
        'SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user',
      )
    ).rows[0];
    for (const [k, label] of [
      ['rolsuper', 'superuser'],
      ['rolbypassrls', 'BYPASSRLS'],
      ['rolcreaterole', 'CREATEROLE'],
      ['rolcreatedb', 'CREATEDB'],
    ] as const)
      if (role?.[k]) fail('ROLE_PRIVILEGED', `the reader role has ${label}`);

    for (const r of DANGEROUS) {
      const m = await c.query("SELECT pg_has_role(current_user, $1, 'MEMBER') AS m", [r]);
      if (m.rows[0]?.m) fail('ROLE_DANGEROUS_MEMBERSHIP', `the reader role is a member of ${r}`);
    }
    if ((await c.query("SELECT pg_has_role(current_user, 'pg_read_all_data', 'MEMBER') AS m")).rows[0]?.m)
      warnings.push('the reader role is a member of pg_read_all_data (RLS still applies)');
    const ext = await c.query("SELECT extname FROM pg_extension WHERE extname IN ('dblink', 'postgres_fdw')");
    for (const e of ext.rows) warnings.push(`extension ${e.extname} is installed`);

    for (const t of tables) {
      const w = await c.query(
        "SELECT has_table_privilege(current_user, $1, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS w",
        [qualified(t)],
      );
      if (w.rows[0]?.w) fail('ROLE_CAN_WRITE', `the reader can write to ${t.schema}.${t.table}`);
    }
    for (const s of [...new Set(tables.map((t) => t.schema))]) {
      const r = await c.query("SELECT has_schema_privilege(current_user, $1, 'CREATE') AS c", [s]);
      if (r.rows[0]?.c) fail('ROLE_CAN_CREATE', `the reader can create objects in schema ${s}`);
    }
    if ((await c.query("SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS c")).rows[0]?.c)
      fail('ROLE_CAN_CREATE', 'the reader can create schemas in the database');

    const owned = await c.query(
      `SELECT n.nspname AS s, c.relname AS t, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) AND n.nspname = ANY($1)`,
      [[...new Set(tables.map((t) => t.schema))]],
    );
    for (const o of owned.rows)
      if (!o.forced) fail('ROLE_OWNS_TABLE', `the reader owns ${o.s}.${o.t} without FORCE ROW LEVEL SECURITY`);

    const scoped = tables.filter((t) => t.tenantScoped);
    for (const t of scoped) {
      const r = await c.query(
        'SELECT relrowsecurity AS e, relforcerowsecurity AS f FROM pg_class WHERE oid = $1::regclass',
        [qualified(t)],
      );
      if (!r.rows[0]?.e || !r.rows[0]?.f) fail('RLS_MISSING', `${t.schema}.${t.table} needs RLS enabled and forced`);
    }
    if (scoped[0]) {
      await c.query('BEGIN READ ONLY');
      try {
        const n = await c.query(`SELECT count(*)::int AS n FROM ${qualified(scoped[0])}`);
        if (n.rows[0]?.n !== 0)
          fail('RLS_NOT_FAIL_CLOSED', `${scoped[0].schema}.${scoped[0].table} returns rows without a tenant`);
      } finally {
        await c.query('ROLLBACK');
      }
    }
  } finally {
    c.release();
  }
  return { ok: failures.length === 0, failures, warnings };
}
