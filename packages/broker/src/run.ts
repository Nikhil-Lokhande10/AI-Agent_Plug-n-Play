import type { QueryRows } from '@wingman/pack-kit';
import { type CellValue, type Logger, monotonicMs, WingmanError } from '@wingman/shared';
import type pg from 'pg';

export interface ReadOnlyQuery {
  /** shared_rls: the setting to set and the key; single: null (no setting). */
  tenant: { setting: string; key: string } | null;
  sql: string;
  params: unknown[];
  rowCap: number;
  timeoutMs: number;
  maxCost?: number | null;
  /** When it aborts, the running statement is cancelled on the server (pg_cancel_backend). */
  signal?: AbortSignal;
}

const SETTING = /^[a-z_]+\.[a-z_]+$/;
const int = (n: number, lo: number, hi: number, what: string) => {
  if (!Number.isInteger(n) || n < lo || n > hi)
    throw new WingmanError('CONFIG_INVALID', `${what} must be an integer in ${lo}..${hi}`);
  return n;
};

/**
 * 01 §10.2: one read-only, repeatable-read transaction with timeouts and the tenant set
 * transaction-locally. Never retries. Never returns PostgreSQL's error text.
 */
export async function runReadOnly(pool: pg.Pool, q: ReadOnlyQuery, logger?: Logger): Promise<QueryRows> {
  if (q.tenant !== null && (typeof q.tenant.key !== 'string' || q.tenant.key === '' || !SETTING.test(q.tenant.setting)))
    throw new WingmanError('INPUT_INVALID', 'a tenant is required');
  if (/;|--|\/\*/.test(q.sql)) throw new WingmanError('INPUT_INVALID', 'statement contains a forbidden token');
  const timeout = int(q.timeoutMs, 100, 60_000, 'statement timeout');
  const cap = int(q.rowCap, 1, 100_000, 'row cap');

  if (q.signal?.aborted) throw new WingmanError('QUERY_FAILED', 'the run was stopped');
  const client = await pool.connect();
  let broken: Error | undefined;
  let stopped = false;
  // A stopped run releases its database work at once instead of waiting for the statement timeout.
  const pid = (client as unknown as { processID?: number }).processID;
  const onAbort = () => {
    stopped = true;
    if (pid) pool.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => undefined);
  };
  q.signal?.addEventListener('abort', onAbort, { once: true });
  const started = monotonicMs();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query(`SET LOCAL statement_timeout = '${timeout}ms'`);
    await client.query(`SET LOCAL lock_timeout = '1000ms'`);
    await client.query(`SET LOCAL idle_in_transaction_session_timeout = '${timeout * 2}ms'`);
    if (q.tenant) await client.query('SELECT set_config($1, $2, true)', [q.tenant.setting, q.tenant.key]);
    let explainCost: number | null = null;
    if (q.maxCost != null) {
      const plan = await client.query<{ 'QUERY PLAN': [{ Plan: { 'Total Cost': number } }] }>(
        `EXPLAIN (FORMAT JSON) ${q.sql}`,
        q.params,
      );
      explainCost = plan.rows[0]?.['QUERY PLAN'][0]?.Plan['Total Cost'] ?? 0;
      if (explainCost > q.maxCost) {
        const err = new WingmanError(
          'QUERY_TOO_EXPENSIVE',
          'This question would read too much data. Try a shorter period or add a filter.',
        ) as WingmanError & { explainCost?: number };
        err.explainCost = explainCost;
        throw err;
      }
    }
    const r = await client.query<CellValue[]>({
      text: `SELECT * FROM (${q.sql}) AS q LIMIT ${cap + 1}`,
      values: q.params,
      rowMode: 'array',
    });
    await client.query('COMMIT');
    const truncated = r.rows.length > cap;
    const rows = truncated ? r.rows.slice(0, cap) : r.rows;
    return {
      fields: r.fields.map((f) => f.name),
      rows,
      rowCount: rows.length,
      truncated,
      ms: monotonicMs() - started,
      explainCost,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch((re: Error) => {
      broken = re;
    });
    if (e instanceof WingmanError) throw e;
    const code = (e as { code?: string }).code ?? 'unknown';
    logger?.debug({ pgCode: code }, 'query failed'); // never the message: it can quote values
    if (code === '57014' && stopped) throw new WingmanError('QUERY_FAILED', 'the run was stopped');
    if (code === '57014') throw new WingmanError('QUERY_TIMEOUT', 'the query took too long');
    throw new WingmanError('QUERY_FAILED', `the query failed (PostgreSQL ${code})`);
  } finally {
    q.signal?.removeEventListener('abort', onAbort);
    client.release(broken);
  }
}
