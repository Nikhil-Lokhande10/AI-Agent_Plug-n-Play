import { Temporal } from '@wingman/shared';
import pg from 'pg';

const NUMERIC = 1700;
const INT8 = 20;
const DATE = 1082;
const TIMESTAMPTZ = 1184;

/** '2026-10-01 04:30:00+00' → '2026-10-01T04:30:00Z' (an ISO instant). */
export function timestamptzToIso(v: string): string {
  const s = v.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  return Temporal.Instant.from(s).toString();
}

const parsers: Record<number, (v: string) => unknown> = {
  [NUMERIC]: (v) => Number(v),
  [INT8]: (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : v),
  [DATE]: (v) => v,
  [TIMESTAMPTZ]: timestamptzToIso,
};

/** Type parsers for this pool only; the global pg.types registry is left alone. */
const types = {
  getTypeParser: (oid: number, format?: 'text' | 'binary') =>
    parsers[oid] ?? (pg.types.getTypeParser as (o: number, f?: string) => (v: string) => unknown)(oid, format),
};

/** One pool per data source, logging in as the read-only reader role (01 §10.1); connects on first use. */
export function createDataPool(url: string, max = 5): pg.Pool {
  return new pg.Pool({
    connectionString: url,
    application_name: 'wingman-broker',
    max,
    connectionTimeoutMillis: 5000,
    types: types as unknown as pg.CustomTypesConfig,
  });
}
