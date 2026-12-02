import type { RoleCheckResult, TableRef } from '@wingman/pack-kit';
import type pg from 'pg';

const DANGEROUS = ['pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program', 'pg_write_all_data'];
const qualified = (t: { schema: string; table: string }) =>
  `"${t.schema.replace(/"/g, '""')}"."${t.table.replace(/"/g, '""')}"`;

/**
 * 01 §10.3 + 11 §4.4: refuse to run with a reader role that could bypass isolation or write.
 * Every check runs as the reader itself. Warnings start with their code.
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

    // 11 §4.4: relation kinds, RLS, views, materialized views, partitions. `tenantScoped` is only
    // ever true on a shared_rls source, so a single-tenant source skips every RLS row.
    const scoped = tables.filter((t) => t.tenantScoped);
    for (const t of tables) {
      const name = `${t.schema}.${t.table}`;
      const r = (
        await c.query(
          `SELECT relkind AS k, relrowsecurity AS e, relforcerowsecurity AS f, coalesce(reloptions, '{}') AS o
           FROM pg_class WHERE oid = $1::regclass`,
          [qualified(t)],
        )
      ).rows[0] as { k: string; e: boolean; f: boolean; o: string[] } | undefined;
      if (!r) continue; // the layer loader already reported a missing table
      if (!['r', 'p', 'v', 'm'].includes(r.k)) {
        fail(
          'UNSUPPORTED_RELATION',
          `${name} is a relation of kind "${r.k}" (only tables, partitioned tables and views)`,
        );
        continue;
      }
      if (!t.tenantScoped) continue;
      if (r.k === 'v') {
        if (!r.o.some((x) => /^security_invoker=(true|on|1)$/i.test(x)))
          fail('VIEW_BYPASSES_RLS', `${name} is a view without security_invoker=true, so it reads as its owner`);
        continue;
      }
      if (r.k === 'm') {
        fail('MATVIEW_TENANT_DATA', `${name} is a materialized view; it cannot carry row-level security`);
        continue;
      }
      if (!r.e)
        fail('GLOBAL_TABLE_UNDECLARED', `${name} has no RLS; mark it tenantScope: global if it holds no tenant data`);
      if (!r.e || !r.f) fail('RLS_MISSING', `${name} needs RLS enabled and forced`);
      if (r.k === 'p') {
        const parts = await c.query(
          `WITH RECURSIVE p(oid) AS (SELECT inhrelid FROM pg_inherits WHERE inhparent = $1::regclass
             UNION SELECT i.inhrelid FROM pg_inherits i JOIN p ON i.inhparent = p.oid)
           SELECT n.nspname AS s, c.relname AS t FROM p JOIN pg_class c ON c.oid = p.oid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE has_table_privilege(current_user, c.oid, 'SELECT') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`,
          [qualified(t)],
        );
        for (const x of parts.rows)
          fail('PARTITION_EXPOSED', `partition ${x.s}.${x.t} of ${name} is readable and lacks forced RLS`);
      }
      const guard = await c.query(
        `SELECT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = $1::regclass AND NOT p.polpermissive
           AND p.polcmd IN ('r', '*')
           AND (0 = ANY (p.polroles) OR EXISTS (SELECT 1 FROM unnest(p.polroles) AS r(oid) WHERE pg_has_role(current_user, r.oid, 'MEMBER')))) AS g`,
        [qualified(t)],
      );
      if (!guard.rows[0]?.g)
        warnings.push(`GUARD_POLICY_MISSING: ${name} has no RESTRICTIVE SELECT policy that applies to the reader`);
    }
    const used = new Set(tables.map((t) => `${t.schema}.${t.table}`));
    const readable = await c.query(
      `SELECT n.nspname AS s, c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition
         AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
         AND has_table_privilege(current_user, c.oid, 'SELECT') ORDER BY 1, 2`,
    );
    const extra = readable.rows.map((x) => `${x.s}.${x.t}`).filter((x) => !used.has(x));
    if (extra.length > 0)
      warnings.push(
        `EXTRA_GRANTS: the reader can SELECT ${extra.length} table(s) the layer does not use: ${extra.join(', ')}`,
      );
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
