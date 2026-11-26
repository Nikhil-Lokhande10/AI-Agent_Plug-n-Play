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

/** Dev only: the three demo tenants (02 §2.2), keyed by their operator UUIDs. */
export const DEMO_TENANTS = [
  { slug: 'krishi', displayName: 'Krishi Drone Services', key: '0b7f1a2e-0001-4000-8000-000000000001' },
  { slug: 'sahyadri', displayName: 'Sahyadri Aerial', key: '0b7f1a2e-0002-4000-8000-000000000002' },
  { slug: 'vidarbha', displayName: 'Vidarbha AgriTech', key: '0b7f1a2e-0003-4000-8000-000000000003' },
];

export async function seedDemoTenants(db: CoreDb): Promise<void> {
  for (const t of DEMO_TENANTS)
    await db
      .insert(schema.tenants)
      .values({ id: t.key, slug: t.slug, displayName: t.displayName, dataTenantKey: t.key })
      .onConflictDoUpdate({ target: schema.tenants.slug, set: { displayName: t.displayName, dataTenantKey: t.key } });
}
