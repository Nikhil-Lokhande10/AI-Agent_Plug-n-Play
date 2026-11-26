import { resolve } from 'node:path';
import { verifyAudit } from '@wingman/audit';
import { Broker } from '@wingman/broker';
import { createCoreDb, findHome, migrateCore, seedDemoTenants } from '@wingman/core';
import { seedDemoDatabase } from '@wingman/demo';
import { validateManifest, validatePackSet } from '@wingman/pack-kit';
import { layerSchemas, loadSemanticLayer } from '@wingman/semantic';
import { systemClock } from '@wingman/shared';
import pg from 'pg';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return v;
};
const home = () => process.env.WINGMAN_HOME ?? findHome();

/** wingman demo seed: dev only. Recreates demo_ops, prints counts and the fingerprint (01 §22). */
export async function demoSeed(opts: { seed: string; scale: string }): Promise<number> {
  if (process.env.WINGMAN_DEV_MODE !== 'true') throw new Error('demo seed refuses to run unless WINGMAN_DEV_MODE=true');
  const r = await seedDemoDatabase(need('WINGMAN_DEMO_ADMIN_URL'), {
    seed: Number(opts.seed),
    scale: Number(opts.scale),
  });
  const { pool, db } = createCoreDb(need('WINGMAN_CORE_DB_URL'));
  try {
    await migrateCore(db);
    await seedDemoTenants(db);
  } finally {
    await pool.end();
  }
  console.log(JSON.stringify({ counts: r.counts, fingerprint: r.fingerprint }, null, 2));
  return 0;
}

/** wingman db check-role: 01 §10.3 against WINGMAN_DATA_DB_URL for the semantic layer's tables. */
export async function checkRole(opts: { json?: boolean }): Promise<number> {
  const layerPath = resolve(home(), process.env.WINGMAN_SQL_SEMANTIC_LAYER ?? 'deploy/dev/semantic/demo-ops.yaml');
  const broker = new Broker({
    url: need('WINGMAN_DATA_DB_URL'),
    sourceName: 'data',
    timeoutMs: 5000,
    clock: systemClock,
  });
  try {
    const layer = loadSemanticLayer(layerPath, await broker.catalog(layerSchemas(layerPath)));
    const tables = Object.values(layer.layer.entities).map((e) => ({
      schema: e.schema,
      table: e.table,
      tenantScoped: e.tenantColumn !== null,
    }));
    const r = await broker.checkRole(tables);
    if (opts.json) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(r.ok ? 'Reader role is safe.' : 'Reader role is UNSAFE:');
      for (const f of r.failures) console.log(`  ✗ [${f.code}] ${f.detail}`);
      for (const w of r.warnings) console.log(`  ! ${w}`);
    }
    return r.ok ? 0 : 1;
  } finally {
    await broker.close();
  }
}

/** wingman pack validate <dir…>: 01 §4.5 per pack, plus the set checks. */
export function packValidate(dirs: string[]): number {
  let failed = false;
  const manifests = [];
  for (const dir of dirs) {
    const r = validateManifest(resolve(dir));
    if (r.ok) {
      manifests.push(r.manifest);
      console.log(`✓ ${dir} (${r.manifest.id} ${r.manifest.version})`);
    } else {
      failed = true;
      console.log(`✗ ${dir}`);
      for (const e of r.errors) console.log(`  [${e.code}] ${e.path}: ${e.message}`);
    }
  }
  for (const e of validatePackSet(manifests)) {
    failed = true;
    console.log(`✗ pack set [${e.code}] ${e.path}: ${e.message}`);
  }
  return failed ? 1 : 0;
}

/** wingman audit verify: recompute the hash chain (01 §19). Exit 1 on the first broken entry. */
export async function auditVerify(): Promise<number> {
  const pool = new pg.Pool({ connectionString: need('WINGMAN_CORE_DB_URL') });
  try {
    const r = await verifyAudit(pool);
    if (r.ok) console.log(`Audit chain OK (${r.count} entries).`);
    else console.log(`Audit chain BROKEN at seq ${r.brokenSeq}: ${r.reason} (${r.count} entries verified before it).`);
    return r.ok ? 0 : 1;
  } finally {
    await pool.end();
  }
}
