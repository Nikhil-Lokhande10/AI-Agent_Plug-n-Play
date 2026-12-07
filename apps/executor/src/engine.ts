import { DuckDBInstance, DuckDBTypeId } from '@duckdb/node-api';
import { type CellValue, type Logger, monotonicMs, WingmanError } from '@wingman/shared';
import type { QueryRequest, QueryResult, Table } from './protocol.js';

export interface EngineLimits {
  timeoutMs: number;
  memoryLimit: string; // DuckDB size, e.g. "256MB"
  threads: number;
  maxCells: number; // input cells across all tables
}

export const DEFAULT_LIMITS: EngineLimits = {
  timeoutMs: 10_000,
  memoryLimit: '256MB',
  threads: 1,
  maxCells: 2_000_000,
};

/**
 * A fresh in-memory DuckDB per request, locked before any table or query exists: no file system,
 * no network, no extension install or autoload, settings frozen (docs/contracts/executor-v1.md §3).
 */
async function lockedDatabase(limits: EngineLimits) {
  return DuckDBInstance.create(':memory:', {
    enable_external_access: 'false',
    autoinstall_known_extensions: 'false',
    autoload_known_extensions: 'false',
    allow_community_extensions: 'false',
    allow_unsigned_extensions: 'false',
    memory_limit: limits.memoryLimit,
    threads: String(limits.threads),
    lock_configuration: 'true',
  });
}

const quote = (name: string) => `"${name}"`; // names already match ^[a-z_][a-z0-9_]{0,62}$

const NUMERIC = new Set<number>([
  DuckDBTypeId.BIGINT,
  DuckDBTypeId.HUGEINT,
  DuckDBTypeId.UBIGINT,
  DuckDBTypeId.UHUGEINT,
  DuckDBTypeId.DECIMAL,
]);

const invalid = (detail: string) => new WingmanError('INPUT_INVALID', detail);

function cell(t: Table['columns'][number]['type'], v: CellValue, where: string) {
  if (v === null) return;
  const ok =
    t === 'DOUBLE'
      ? typeof v === 'number' && Number.isFinite(v)
      : t === 'BIGINT'
        ? typeof v === 'number' && Number.isSafeInteger(v)
        : typeof v === 'string';
  if (!ok) throw invalid(`${where} does not match ${t}`);
}

/** Run one query over the request's tables. Errors carry no DuckDB message (it can quote values). */
export async function runQuery(req: QueryRequest, limits: EngineLimits, logger?: Logger): Promise<QueryResult> {
  if (/;|--|\/\*/.test(req.sql)) throw invalid('statement contains a forbidden token');
  const cells = req.tables.reduce((n, t) => n + t.rows.length * t.columns.length, 0);
  if (cells > limits.maxCells) throw new WingmanError('LIMIT_EXCEEDED', 'the tables are too large');
  const started = monotonicMs();
  const db = await lockedDatabase(limits);
  const conn = await db.connect();
  const timer = setTimeout(() => conn.interrupt(), limits.timeoutMs);
  try {
    for (const t of req.tables) {
      await conn.run(
        `CREATE TABLE ${quote(t.name)} (${t.columns.map((c) => `${quote(c.name)} ${c.type}`).join(', ')})`,
      );
      const ap = await conn.createAppender(t.name);
      t.rows.forEach((row, i) => {
        if (row.length !== t.columns.length) throw invalid(`${t.name} row ${i + 1} has ${row.length} cells`);
        t.columns.forEach((c, j) => {
          const v = row[j] as CellValue;
          cell(c.type, v, `${t.name} row ${i + 1} column ${c.name}`);
          if (v === null) ap.appendNull();
          else if (c.type === 'DOUBLE') ap.appendDouble(v as number);
          else if (c.type === 'BIGINT') ap.appendBigInt(BigInt(v as number));
          else ap.appendVarchar(v as string); // VARCHAR, and DATE / TIMESTAMPTZ cast by the appender
        });
        ap.endRow();
      });
      ap.closeSync();
    }
    const r = await conn.runAndReadAll(`SELECT * FROM (${req.sql}) AS q LIMIT ${req.maxRows + 1}`);
    const numeric = r.columnTypes().map((t) => NUMERIC.has(t.typeId));
    // Cells are string | number | null like every dataset: large integers and decimals become numbers,
    // booleans and nested values become their text.
    const all = r.getRowsJson().map((row) =>
      row.map((v, j): CellValue => {
        if (v === null || typeof v === 'number') return v;
        if (typeof v === 'string') return numeric[j] ? Number(v) : v;
        return typeof v === 'boolean' ? String(v) : JSON.stringify(v);
      }),
    );
    const truncated = all.length > req.maxRows;
    return {
      ok: true,
      columns: r.columnNames(),
      rows: truncated ? all.slice(0, req.maxRows) : all,
      truncated,
      ms: Math.round(monotonicMs() - started),
    };
  } catch (e) {
    if (e instanceof WingmanError) throw e;
    const kind = /^([A-Za-z ]+ Error)/.exec(String((e as Error).message))?.[1] ?? 'Error';
    logger?.debug({ kind }, 'executor.query_failed'); // the kind only, never the message
    if (kind === 'INTERRUPT Error') throw new WingmanError('QUERY_TIMEOUT', 'the calculation took too long');
    if (kind === 'Out of Memory Error')
      throw new WingmanError('LIMIT_EXCEEDED', 'the calculation needs too much memory');
    throw new WingmanError('QUERY_FAILED', 'the executor could not run the calculation');
  } finally {
    clearTimeout(timer);
    conn.closeSync();
    db.closeSync();
  }
}
