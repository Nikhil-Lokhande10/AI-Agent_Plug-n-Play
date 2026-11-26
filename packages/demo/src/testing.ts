import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { seedDemoDatabase } from './seed.js';

const INIT_DIR = join(import.meta.dirname, '..', '..', '..', 'infrastructure', 'dev', 'postgres-init');
const PASSWORD = 'devpass';

export interface TestDatabase {
  container: StartedPostgreSqlContainer;
  /** Connection URL for a role and database in the container. */
  url(user: 'postgres' | 'wingman_reader' | 'wingman_core_owner', database: string): string;
  stop(): Promise<void>;
}

/**
 * Integration tests: PostgreSQL in a container with the dev init scripts, then
 * (unless seed is false) DDL, a scaled seed, RLS and grants on demo_ops.
 */
export async function startTestDatabase(opts: { scale?: number; seed?: boolean } = {}): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer('postgres:18-alpine')
    .withUsername('postgres')
    .withPassword(PASSWORD)
    .withDatabase('postgres')
    .withEnvironment({ WINGMAN_DEV_DB_PASSWORD: PASSWORD })
    .withCopyFilesToContainer([
      { source: join(INIT_DIR, '00-roles.sh'), target: '/docker-entrypoint-initdb.d/00-roles.sh', mode: 0o755 },
      { source: join(INIT_DIR, '01-databases.sql'), target: '/docker-entrypoint-initdb.d/01-databases.sql' },
    ])
    .start();
  const url = (user: string, database: string) =>
    `postgres://${user}:${PASSWORD}@${container.getHost()}:${container.getMappedPort(5432)}/${database}`;
  if (opts.seed !== false) await seedDemoDatabase(url('postgres', 'demo_ops'), { scale: opts.scale ?? 0.2 });
  return { container, url, stop: async () => void (await container.stop()) };
}
