import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema.js';

export { schema };
export type CoreDb = NodePgDatabase<typeof schema>;

// Resolves to apps/core/src/db/migrations from both src/db and dist/db.
const MIGRATIONS = fileURLToPath(new URL('../../src/db/migrations', import.meta.url));

export function createCoreDb(url: string): { pool: pg.Pool; db: CoreDb } {
  const pool = new pg.Pool({ connectionString: url, application_name: 'wingman-core', max: 10 });
  return { pool, db: drizzle(pool, { schema }) };
}

/** Forward-only migrations (01 §18). Safe to run on every boot. */
export async function migrateCore(db: CoreDb): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS });
}

/** Dev mode: upsert the tenants bound in tenants.yaml (11 §4.3), replacing any hard-coded list. */
export async function upsertTenants(
  db: CoreDb,
  tenants: { slug: string; id: string; name: string; source: string; dataTenantKey: string | null; locale: string }[],
): Promise<void> {
  for (const t of tenants) {
    const values = { displayName: t.name, dataTenantKey: t.dataTenantKey, sourceId: t.source, locale: t.locale };
    await db
      .insert(schema.tenants)
      .values({ id: t.id, slug: t.slug, ...values })
      .onConflictDoUpdate({ target: schema.tenants.slug, set: values });
  }
}

/** T6.02: migrations shipped with this build vs applied to the core database. */
export async function migrationStatus(pool: pg.Pool): Promise<{ available: number; applied: number }> {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] };
  const r = await pool
    .query<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')
    .catch(() => ({ rows: [{ n: 0 }] }));
  return { available: journal.entries.length, applied: r.rows[0]?.n ?? 0 };
}
