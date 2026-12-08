import { readFileSync, writeFileSync } from 'node:fs';
import { verifyAudit } from '@wingman/audit';
import { type CoreConfig, loadDeployment, migrateCore, migrationStatus } from '@wingman/core';
import { executorQuery } from '@wingman/executor';
import { licenceState } from '@wingman/license';
import { loadKeyring } from '@wingman/secrets';
import { type Clock, Temporal, WingmanError } from '@wingman/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

// T6.02 operations: doctor, backup / restore, upgrade, audit export, retention, support bundle.
// Nothing here prints a secret, a connection string or a row value from a customer database.

export interface Check {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  fix?: string;
}

const ok = (name: string, detail: string): Check => ({ name, status: 'ok', detail });
const bad = (name: string, status: 'warn' | 'fail', detail: string, fix: string): Check => ({
  name,
  status,
  detail,
  fix,
});

/** `wingman doctor`: every check with a fix hint. Fails only on what stops the product working. */
export async function doctor(config: CoreConfig, env: Record<string, string | undefined>): Promise<Check[]> {
  const checks: Check[] = [];
  const [maj = 0, min = 0] = process.versions.node.split('.').map(Number);
  checks.push(
    maj > 24 || (maj === 24 && min >= 23)
      ? ok('node', `Node ${process.versions.node}`)
      : bad('node', 'fail', `Node ${process.versions.node}`, 'Install Node.js 24.23 or later.'),
  );

  const core = new pg.Pool({ connectionString: config.coreDbUrl, max: 1, connectionTimeoutMillis: 5000 });
  try {
    const r = await core.query<{ now: Date }>('SELECT now() AS now');
    checks.push(ok('core-db', 'core database reachable'));
    const m = await migrationStatus(core);
    checks.push(
      m.applied === m.available
        ? ok('migrations', `${m.applied}/${m.available} applied`)
        : bad(
            'migrations',
            m.applied > m.available ? 'fail' : 'warn',
            `${m.applied}/${m.available} applied`,
            m.applied > m.available
              ? 'The database is newer than this build: install the matching version.'
              : 'Run `wingman upgrade` (or start the core, which migrates).',
          ),
    );
    const skewS = Math.abs((r.rows[0]?.now.getTime() ?? 0) - config.clock.now().epochMilliseconds) / 1000;
    checks.push(
      skewS <= 5
        ? ok('clock', `skew ${skewS.toFixed(1)} s with the database`)
        : bad(
            'clock',
            skewS > 60 ? 'fail' : 'warn',
            `skew ${skewS.toFixed(1)} s with the database`,
            'Enable NTP time sync on this host and the database host.',
          ),
    );
    const a = await verifyAudit(core);
    checks.push(
      a.ok
        ? ok('audit', `chain intact (${a.count} entries)`)
        : bad(
            'audit',
            'fail',
            `chain broken at seq ${a.brokenSeq}`,
            'Treat as a security incident; compare with the SIEM copy.',
          ),
    );
  } catch {
    checks.push(
      bad(
        'core-db',
        'fail',
        'core database unreachable',
        'Check WINGMAN_CORE_DB_URL, the database host, port, firewall and credentials.',
      ),
    );
  } finally {
    await core.end();
  }

  try {
    const d = loadDeployment(config.deployDir, config.home);
    for (const s of d.sources.values()) {
      const url = env[s.connection.urlEnv];
      if (!url) {
        checks.push(
          bad(
            `source:${s.id}`,
            s.trial ? 'warn' : 'fail',
            `${s.connection.urlEnv} is not set`,
            `Set ${s.connection.urlEnv} to the reader-role URL.`,
          ),
        );
        continue;
      }
      const p = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 });
      try {
        await p.query('SELECT 1');
        checks.push(ok(`source:${s.id}`, 'reachable (run `wingman db check-role` for privileges)'));
      } catch {
        checks.push(bad(`source:${s.id}`, 'fail', 'unreachable', 'Check the URL, network path and the reader role.'));
      } finally {
        await p.end();
      }
    }
  } catch (e) {
    checks.push(bad('deployment', 'fail', (e as Error).message, 'Fix the files under WINGMAN_DEPLOY_DIR.'));
  }

  if (config.llm.provider === 'ollama') {
    try {
      const r = await fetch(`${config.llm.baseUrl.replace(/\/+$/, '')}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      checks.push(
        r.ok
          ? ok('model', `Ollama reachable at ${new URL(config.llm.baseUrl).host}`)
          : bad('model', 'fail', `Ollama answered ${r.status}`, 'Check the Ollama service.'),
      );
    } catch {
      checks.push(
        bad(
          'model',
          'fail',
          'model server unreachable',
          'Start Ollama or fix WINGMAN_LLM_BASE_URL (proxy settings: NO_PROXY).',
        ),
      );
    }
  } else checks.push(ok('model', `provider ${config.llm.provider} (not probed)`));

  if (config.executorSocket) {
    try {
      await executorQuery(config.executorSocket, { op: 'query', tables: [], sql: 'SELECT 1', maxRows: 1 }, 5000);
      checks.push(ok('executor', 'executor answers'));
    } catch {
      checks.push(
        bad('executor', 'fail', 'executor unreachable', 'Start the executor container and share its socket volume.'),
      );
    }
  }

  if (config.licence) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(readFileSync(config.licence.file, 'utf8'));
    } catch {
      raw = null;
    }
    const s = licenceState(
      raw,
      readFileSync(config.licence.publicKeyFile, 'utf8'),
      config.clock,
      config.licence.installId,
    );
    checks.push(
      s.status === 'valid'
        ? s.daysLeft < 30
          ? bad(
              'licence',
              'warn',
              `valid, ${s.daysLeft} days left`,
              'Run `wingman licence request` and send the file to PDRL.',
            )
          : ok('licence', `valid, ${s.daysLeft} days left`)
        : s.status === 'grace'
          ? bad('licence', 'warn', `expired ${-s.daysLeft} days ago (grace)`, 'Renew the licence now.')
          : bad('licence', 'fail', 'reason' in s ? s.reason : 'not valid', 'Install a valid licence file.'),
    );
  }
  if (config.keyringFile) {
    try {
      loadKeyring(config.keyringFile);
      checks.push(ok('keyring', 'token vault keyring readable'));
    } catch {
      checks.push(
        bad('keyring', 'fail', 'keyring missing or invalid', 'Restore the keyring file from your secret store.'),
      );
    }
  }
  const proxy = env.HTTPS_PROXY ?? env.https_proxy;
  checks.push(ok('proxy', proxy ? `HTTPS proxy configured (${new URL(proxy).host})` : 'no HTTPS proxy'));
  return checks;
}

// ── backup and restore of the core database (customer data sources are never backed up here) ──

/** Every core table in foreign-key order. A table missing from this list makes backup fail, so nothing is skipped silently. */
export const CORE_TABLES = [
  'tenants',
  'conversations',
  'context_records',
  'runs',
  'run_feedback',
  'plan_cache',
  'sessions',
  'assertion_ids',
  'connector_tokens',
  'oauth_states',
  'confirmations',
  'devices',
  'pairing_codes',
  'audit_log',
] as const;
const CHUNK = 500;

export async function backupCore(pool: pg.Pool, file: string, clock: Clock): Promise<Record<string, number>> {
  const t = await pool.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'wingman' AND table_type = 'BASE TABLE'",
  );
  const unknown = t.rows.map((r) => r.table_name).filter((n) => !(CORE_TABLES as readonly string[]).includes(n));
  if (unknown.length > 0) throw new WingmanError('INTERNAL', `backup does not know tables: ${unknown.join(', ')}`);
  const m = await migrationStatus(pool);
  const lines = [
    JSON.stringify({
      kind: 'wingman-core-backup',
      version: 1,
      createdAt: clock.now().toString(),
      migrations: m.applied,
    }),
  ];
  const counts: Record<string, number> = {};
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); // one consistent snapshot
    for (const name of CORE_TABLES) {
      const order = name === 'audit_log' ? ' ORDER BY seq' : '';
      const r = await c.query<{ j: unknown }>(`SELECT to_jsonb(x) AS j FROM wingman.${name} x${order}`);
      counts[name] = r.rows.length;
      for (let i = 0; i < r.rows.length; i += CHUNK)
        lines.push(JSON.stringify({ table: name, rows: r.rows.slice(i, i + CHUNK).map((x) => x.j) }));
    }
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 }); // holds question text and sealed tokens
  return counts;
}

/** Restore into a migrated, empty core database; the audit chain is verified afterwards. */
export async function restoreCore(pool: pg.Pool, file: string): Promise<Record<string, number>> {
  const [head, ...rest] = readFileSync(file, 'utf8').trim().split('\n');
  const h = JSON.parse(head ?? '{}') as { kind?: string; migrations?: number };
  if (h.kind !== 'wingman-core-backup') throw new WingmanError('INPUT_INVALID', 'not a Wingman core backup');
  const m = await migrationStatus(pool);
  if (m.applied !== h.migrations)
    throw new WingmanError('INPUT_INVALID', `backup is at migration ${h.migrations}, the database at ${m.applied}`);
  const c = await pool.connect();
  const counts: Record<string, number> = {};
  try {
    await c.query('BEGIN');
    for (const name of CORE_TABLES) {
      const n = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM wingman.${name}`);
      if ((n.rows[0]?.n ?? 0) > 0 && name !== 'tenants')
        throw new WingmanError('INPUT_INVALID', `wingman.${name} is not empty; restore needs an empty database`);
    }
    await c.query('DELETE FROM wingman.tenants'); // dev boots upsert tenants; the backup's rows win
    for (const line of rest) {
      const { table, rows } = JSON.parse(line) as { table: string; rows: unknown[] };
      if (!(CORE_TABLES as readonly string[]).includes(table))
        throw new WingmanError('INPUT_INVALID', `unknown table ${table}`);
      await c.query(
        `INSERT INTO wingman.${table} SELECT * FROM jsonb_populate_recordset(NULL::wingman.${table}, $1::jsonb)`,
        [JSON.stringify(rows)],
      );
      counts[table] = (counts[table] ?? 0) + rows.length;
    }
    await c.query(
      "SELECT setval(pg_get_serial_sequence('wingman.audit_log', 'seq'), GREATEST((SELECT max(seq) FROM wingman.audit_log), 1))",
    );
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  const a = await verifyAudit(pool);
  if (!a.ok) throw new WingmanError('INTERNAL', `restored audit chain is broken at seq ${a.brokenSeq}`);
  return counts;
}

/**
 * `wingman upgrade` (database part): backup first, then the pending migrations (drizzle runs them in one
 * transaction, so a failure leaves the database as it was). Image signature checks come with T6.03.
 */
export async function upgradeCore(pool: pg.Pool, backupFile: string, clock: Clock) {
  const before = await migrationStatus(pool);
  await backupCore(pool, backupFile, clock);
  await migrateCore(drizzle(pool));
  const after = await migrationStatus(pool);
  return { from: before.applied, to: after.applied, backupFile };
}

/** `wingman audit export`: JSON lines (or RFC 5424 syslog lines) for a SIEM, after verifying the chain. */
export async function auditExport(
  pool: pg.Pool,
  opts: { since: string | null; format: 'jsonl' | 'syslog'; host: string },
): Promise<string[]> {
  const v = await verifyAudit(pool);
  if (!v.ok) throw new WingmanError('INTERNAL', `audit chain broken at seq ${v.brokenSeq}; export refused`);
  const r = await pool.query(
    `SELECT seq, id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, tenant_id, actor, action, run_id, payload, prev_hash, hash
     FROM wingman.audit_log WHERE ($1::timestamptz IS NULL OR at >= $1::timestamptz) ORDER BY seq`,
    [opts.since],
  );
  return r.rows.map((row) =>
    opts.format === 'jsonl'
      ? JSON.stringify(row)
      : `<110>1 ${row.at} ${opts.host} wingman - ${row.action} [wingman@32473 seq="${row.seq}" hash="${row.hash}"] ${JSON.stringify(row)}`,
  );
}

export const MIN_RETENTION_DAYS = 180;

/**
 * Retention: conversations soft-deleted more than `days` ago are removed with their runs, feedback,
 * context and confirmations; expired sessions and sign-in states too. The audit log is never touched.
 */
export async function purgeRetention(pool: pg.Pool, clock: Clock, days: number, apply: boolean) {
  if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS)
    throw new WingmanError('INPUT_INVALID', `retention must be at least ${MIN_RETENTION_DAYS} days`);
  const cutoff = clock
    .now()
    .subtract({ hours: days * 24 })
    .toString();
  const now = clock.now().toString();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const conv = `SELECT id FROM wingman.conversations WHERE deleted_at IS NOT NULL AND deleted_at < $1::timestamptz`;
    const n = async (sql: string, p: unknown[]) => (await c.query(sql, p)).rowCount ?? 0;
    const result = {
      runFeedback: await n(
        `DELETE FROM wingman.run_feedback WHERE run_id IN (SELECT id FROM wingman.runs WHERE conversation_id IN (${conv}))`,
        [cutoff],
      ),
      confirmations: await n(`DELETE FROM wingman.confirmations WHERE conversation_id IN (${conv})`, [cutoff]),
      contexts: await n(`DELETE FROM wingman.context_records WHERE conversation_id IN (${conv})`, [cutoff]),
      runs: await n(`DELETE FROM wingman.runs WHERE conversation_id IN (${conv})`, [cutoff]),
      conversations: await n(`DELETE FROM wingman.conversations WHERE id IN (${conv})`, [cutoff]),
      sessions: await n('DELETE FROM wingman.sessions WHERE expires_at < $1::timestamptz OR revoked_at IS NOT NULL', [
        now,
      ]),
      oauthStates: await n('DELETE FROM wingman.oauth_states WHERE expires_at < $1::timestamptz', [now]),
    };
    await c.query(apply ? 'COMMIT' : 'ROLLBACK');
    return { applied: apply, cutoff, ...result };
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

const SAFE_ENV =
  /^(NODE_ENV|WINGMAN_(DEV_MODE|HTTP_HOST|HTTP_PORT|PACKS|DEPLOY_DIR|LLM_PROVIDER|LLM_MODEL|LLM_STRUCTURED|ROW_CAP|SOURCE_POOL_MAX|LOG_LEVEL|STORE_QUESTION_TEXT|SOVEREIGN|TURN_TOKEN_BUDGET|INSTALL_ID))$/;

/** `wingman support-bundle`: doctor results, versions and settings, with every secret-capable value withheld. */
export function supportBundle(checks: Check[], env: Record<string, string | undefined>, clock: Clock) {
  const settings = Object.fromEntries(
    Object.keys(env)
      .filter((k) => k.startsWith('WINGMAN_') || k === 'NODE_ENV')
      .sort()
      .map((k) => [k, SAFE_ENV.test(k) ? env[k] : env[k] ? '(set, withheld)' : '(empty)']),
  );
  return {
    kind: 'wingman-support-bundle',
    createdAt: clock.now().toString(),
    node: process.versions.node,
    platform: `${process.platform}-${process.arch}`,
    checks,
    settings,
  };
}

export const isoOrNull = (s: string | undefined) => (s ? Temporal.Instant.from(s).toString() : null);
