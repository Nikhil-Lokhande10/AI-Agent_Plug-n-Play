import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { type DemoData, generateDemoData } from './generate.js';

export const DEMO_SQL_DIR = join(import.meta.dirname, '..', '..', '..', 'infrastructure', 'dev', 'demo-ops');
const sqlFile = (name: string) => readFileSync(join(DEMO_SQL_DIR, name), 'utf8');

const COLUMNS: Record<keyof DemoData, string[]> = {
  operators: ['id', 'name', 'home_state'],
  pilots: ['id', 'operator_id', 'name', 'home_district', 'joined_on', 'active'],
  drones: ['id', 'operator_id', 'serial', 'model', 'category', 'commissioned_on', 'status'],
  flights: [
    'id',
    'operator_id',
    'drone_id',
    'pilot_id',
    'started_at',
    'ended_at',
    'duration_min',
    'distance_km',
    'district',
    'mission_type',
    'status',
  ],
  spray_jobs: [
    'id',
    'operator_id',
    'flight_id',
    'crop',
    'chemical',
    'planned_area_ha',
    'sprayed_area_ha',
    'overlap_area_ha',
    'litres_used',
  ],
  incidents: ['id', 'operator_id', 'flight_id', 'occurred_at', 'severity', 'category', 'notes'],
  maintenance_events: ['id', 'operator_id', 'drone_id', 'performed_on', 'kind', 'cost_inr', 'downtime_hours'],
};

export const FINGERPRINT_SQL = `
SELECT 'flights' AS t, count(*) AS n, md5(string_agg(id::text, ',' ORDER BY id)) AS h, sum(duration_min)::text AS s FROM ops.flights
UNION ALL SELECT 'spray_jobs', count(*), md5(string_agg(id::text, ',' ORDER BY id)), sum(sprayed_area_ha)::text FROM ops.spray_jobs
UNION ALL SELECT 'incidents', count(*), md5(string_agg(id::text, ',' ORDER BY id)), count(*)::text FROM ops.incidents
UNION ALL SELECT 'maintenance_events', count(*), md5(string_agg(id::text, ',' ORDER BY id)), sum(cost_inr)::text FROM ops.maintenance_events
UNION ALL SELECT 'pilots', count(*), md5(string_agg(id::text, ',' ORDER BY id)), '' FROM ops.pilots
UNION ALL SELECT 'drones', count(*), md5(string_agg(id::text, ',' ORDER BY id)), '' FROM ops.drones`;

export type Fingerprint = { t: string; n: number; h: string; s: string }[];

export async function fingerprint(client: pg.ClientBase): Promise<Fingerprint> {
  const r = await client.query<{ t: string; n: string; h: string; s: string }>(FINGERPRINT_SQL);
  return r.rows.map((x) => ({ t: x.t, n: Number(x.n), h: x.h, s: x.s ?? '' }));
}

/** Drop and recreate schema ops, load the generated data, then apply RLS and grants (01 §22). */
export async function seedDemoDatabase(
  adminUrl: string,
  opts: { seed?: number; scale?: number } = {},
): Promise<{ counts: Record<string, number>; fingerprint: Fingerprint }> {
  const data = generateDemoData(opts.seed, opts.scale);
  const client = new pg.Client({ connectionString: adminUrl, application_name: 'wingman-demo-seed' });
  await client.connect();
  try {
    const su = await client.query<{ rolsuper: boolean }>('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
    if (!su.rows[0]?.rolsuper) throw new Error('demo seed must connect as the dev superuser (WINGMAN_DEMO_ADMIN_URL)');
    await client.query('BEGIN');
    await client.query('DROP SCHEMA IF EXISTS ops CASCADE');
    await client.query('SET LOCAL ROLE demo_owner');
    await client.query(sqlFile('ddl.sql'));
    await client.query('RESET ROLE');
    for (const table of Object.keys(COLUMNS) as (keyof DemoData)[]) {
      const cols = COLUMNS[table];
      const rows = data[table];
      for (let i = 0; i < rows.length; i += 500) {
        const batch = rows.slice(i, i + 500);
        const values = batch.map((_, r) => `(${cols.map((_, c) => `$${r * cols.length + c + 1}`).join(', ')})`);
        await client.query(`INSERT INTO ops.${table} (${cols.join(', ')}) VALUES ${values.join(', ')}`, batch.flat());
      }
    }
    await client.query(sqlFile('rls.sql'));
    await client.query(sqlFile('grants.sql'));
    await client.query('COMMIT');
    const counts = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length]));
    return { counts, fingerprint: await fingerprint(client) };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}
