import type { AllowedValues, BrokerHandle, QueryRows, TableRef } from '@wingman/pack-kit';
import { postgresDialect, type Tenancy } from '@wingman/semantic';
import { type Catalog, type Clock, type Logger, WingmanError } from '@wingman/shared';
import type pg from 'pg';
import { createDataPool } from './pool.js';
import { checkReaderRole } from './role.js';
import { runReadOnly } from './run.js';

const TEN_MINUTES_MS = 10 * 60 * 1000;

export interface BrokerOptions {
  url: string;
  /** The source id (shown in provenance). */
  sourceName: string;
  /** From the source's semantic layer (11 §4.1). */
  tenancy: Tenancy;
  timeoutMs: number;
  maxCost?: number | null;
  /** Hard ceiling on rows returned to any caller (WINGMAN_ROW_CAP). */
  rowCap?: number;
  /** Pool size (WINGMAN_SOURCE_POOL_MAX, 11 §4.2). */
  poolMax?: number;
  clock: Clock;
  logger?: Logger;
}

/** Owns the data pool and the per-tenant allowed-values cache; hands packs tenant-bound handles. */
export class Broker {
  readonly pool: pg.Pool;
  readonly #values = new Map<string, { at: number; value: AllowedValues }>();

  constructor(readonly opts: BrokerOptions) {
    this.pool = createDataPool(opts.url, opts.poolMax);
  }

  /** shared_rls needs the tenant's key; a single-tenant source takes none (11 §4.1). */
  async run(
    tenantKey: string | null,
    q: { sql: string; params: unknown[]; rowCap: number; signal?: AbortSignal },
  ): Promise<QueryRows> {
    const t = this.opts.tenancy;
    if (t.mode === 'shared_rls' && (typeof tenantKey !== 'string' || tenantKey === ''))
      throw new WingmanError('INPUT_INVALID', 'a tenant is required');
    if (t.mode === 'single' && tenantKey !== null)
      throw new WingmanError('INPUT_INVALID', 'a single-tenant source takes no tenant key');
    return runReadOnly(
      this.pool,
      {
        tenant: t.mode === 'shared_rls' ? { setting: t.setting, key: tenantKey as string } : null,
        ...q,
        rowCap: Math.min(q.rowCap, this.opts.rowCap ?? q.rowCap),
        timeoutMs: this.opts.timeoutMs,
        maxCost: this.opts.maxCost ?? null,
      },
      this.opts.logger,
    );
  }

  /** 01 §10.4: distinct values per (tenant, key), cached 10 minutes, never shared across tenants. */
  async allowedValues(
    tenantKey: string | null,
    key: string,
    q: { sql: string; params: unknown[] },
  ): Promise<AllowedValues> {
    const cacheKey = JSON.stringify([tenantKey ?? '-', key]);
    const now = this.opts.clock.now().epochMilliseconds;
    const hit = this.#values.get(cacheKey);
    if (hit && now - hit.at < TEN_MINUTES_MS) return hit.value;
    const r = await this.run(tenantKey, { ...q, rowCap: 201 });
    const value: AllowedValues =
      r.rows.length > 200 ? { open: true } : { open: false, values: r.rows.map((row) => String(row[0])) };
    this.#values.set(cacheKey, { at: now, value });
    return value;
  }

  async catalog(schemas: string[]): Promise<Catalog> {
    const q = postgresDialect.catalogQueries;
    const cols = await this.pool.query(q.columns, [schemas]);
    const tables = await this.pool.query(q.tables, [schemas]);
    return { columns: cols.rows, tables: tables.rows };
  }

  checkRole(tables: TableRef[]) {
    return checkReaderRole(this.pool, tables);
  }

  /** A handle for one tenant: packs can never choose or change the tenant. */
  handle(tenantKey: string | null): BrokerHandle {
    return {
      sourceName: this.opts.sourceName,
      runReadOnly: (q) => this.run(tenantKey, q),
      allowedValues: (key, q) => this.allowedValues(tenantKey, key, q),
      catalog: (schemas) => this.catalog(schemas),
      checkRole: (tables) => this.checkRole(tables),
    };
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
