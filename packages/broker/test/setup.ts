import { join } from 'node:path';
import { TENANTS } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { loadSemanticLayer } from '@wingman/semantic';
import { type Clock, Temporal } from '@wingman/shared';
import pg from 'pg';
import { Broker } from '../src/index.js';

export const LAYER_PATH = join(import.meta.dirname, '..', '..', '..', 'deploy', 'dev', 'semantic', 'demo-ops.yaml');
export const [KRISHI, SAHYADRI, VIDARBHA] = TENANTS.map((t) => t.id) as [string, string, string];

/** A clock tests can move forward. */
export function movableClock(iso = '2026-11-15T10:00:00+05:30') {
  let now = Temporal.Instant.from(iso);
  const clock: Clock = { now: () => now };
  return {
    clock,
    advance: (ms: number) => {
      now = now.add({ milliseconds: ms });
    },
  };
}

export interface Env {
  db: TestDatabase;
  admin: pg.Client;
  broker: Broker;
  time: ReturnType<typeof movableClock>;
}

export async function startEnv(): Promise<Env> {
  const db = await startTestDatabase();
  const admin = new pg.Client(db.url('postgres', 'demo_ops'));
  await admin.connect();
  const time = movableClock();
  const broker = new Broker({
    url: db.url('wingman_reader', 'demo_ops'),
    sourceName: 'demo_ops',
    timeoutMs: 5000,
    clock: time.clock,
  });
  return { db, admin, broker, time };
}

export async function stopEnv(env: Env | undefined) {
  await env?.broker.close();
  await env?.admin.end();
  await env?.db.stop();
}

export async function layerTables(broker: Broker) {
  const loaded = loadSemanticLayer(LAYER_PATH, await broker.catalog(['ops']));
  return {
    loaded,
    tables: Object.values(loaded.layer.entities).map((e) => ({
      schema: e.schema,
      table: e.table,
      tenantScoped: e.tenantColumn !== null,
    })),
  };
}
