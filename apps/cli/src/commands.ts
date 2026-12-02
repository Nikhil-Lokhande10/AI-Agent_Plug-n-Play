import { resolve } from 'node:path';
import { verifyAudit } from '@wingman/audit';
import { Broker } from '@wingman/broker';
import { createCoreDb, findHome, loadDeployment, migrateCore, upsertTenants } from '@wingman/core';
import { seedDemoDatabase } from '@wingman/demo';
import { validateManifest, validatePackSet } from '@wingman/pack-kit';
import { layerSchemas, layerTables, loadSemanticLayer } from '@wingman/semantic';
import { systemClock } from '@wingman/shared';
import pg from 'pg';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return v;
};
const home = () => process.env.WINGMAN_HOME ?? findHome();
const deployDir = () => resolve(home(), process.env.WINGMAN_DEPLOY_DIR ?? 'deploy/dev');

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
    await upsertTenants(db, loadDeployment(deployDir(), home()).tenants);
  } finally {
    await pool.end();
  }
  console.log(JSON.stringify({ counts: r.counts, fingerprint: r.fingerprint }, null, 2));
  return 0;
}

/** wingman db check-role [--source id]: 01 §10.3 / 11 §4.4 for every configured source (or one), using its own tenancy. */
export async function checkRole(opts: { json?: boolean; source?: string }): Promise<number> {
  const { sources } = loadDeployment(deployDir(), home());
  let failed = false;
  for (const sc of sources.values()) {
    if (opts.source && sc.id !== opts.source) continue;
    const broker = new Broker({
      url: need(sc.connection.urlEnv),
      sourceName: sc.id,
      tenancy: sc.layer.tenancy,
      timeoutMs: sc.limits.statementTimeoutMs,
      clock: systemClock,
    });
    try {
      const layer = loadSemanticLayer(sc.layerPath, await broker.catalog(layerSchemas(sc.layerPath)));
      const r = await broker.checkRole(layerTables(layer.layer));
      failed ||= !r.ok;
      if (opts.json) console.log(JSON.stringify({ source: sc.id, ...r }, null, 2));
      else {
        console.log(`${sc.id}: ${r.ok ? 'reader role is safe.' : 'reader role is UNSAFE:'}`);
        for (const f of r.failures) console.log(`  ✗ [${f.code}] ${f.detail}`);
        for (const w of r.warnings) console.log(`  ! ${w}`);
      }
    } finally {
      await broker.close();
    }
  }
  return failed ? 1 : 0;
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

/** wingman eval: 02 §5–6. Scripted runs must be perfect; real-model runs are calibration only (exit 0). */
export async function evalCommand(opts: {
  set: string[];
  refuse: string;
  followups: string;
  provider: 'scripted' | 'ollama' | 'openai_compat' | 'anthropic';
  model?: string;
  baseUrl?: string;
  only?: string;
  split?: 'dev' | 'holdout';
  repeat: string;
  out: string;
  concurrency: string;
}): Promise<number> {
  const h = home();
  const { runEval, PreflightError } = await import('./eval/runner.js');
  const { writeReports } = await import('./eval/report.js');
  let run: Awaited<ReturnType<typeof runEval>>;
  try {
    run = await runEval({
      sets: opts.set.map((s) => resolve(h, s)),
      refuse: opts.refuse ? resolve(h, opts.refuse) : null,
      followups: opts.followups ? resolve(h, opts.followups) : null,
      fewshot: resolve(h, 'evals/fewshot.yaml'),
      provider: opts.provider,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
      only: opts.only ? opts.only.split(',').map((s) => s.trim()) : null,
      split: opts.split ?? null,
      repeat: Number(opts.repeat),
      concurrency: Number(opts.concurrency),
      env: process.env,
    });
  } catch (e) {
    if (e instanceof PreflightError) {
      console.error(`wingman eval preflight failed: ${e.message}`);
      return 2;
    }
    throw e;
  }
  const { json, md, m } = writeReports(run, resolve(h, opts.out));
  const p = (x: number | null) => (x === null ? '—' : `${(x * 100).toFixed(1)}%`);
  console.log(
    `accuracy ${p(m.accuracy)} (${m.correct}/${m.correct + m.wrong}) · coverage ${p(m.coverage)} · refusal precision ${p(m.refusalPrecision)} · follow-ups ${p(m.followupAccuracy)} · p50/p95 ${m.p50TotalMs}/${m.p95TotalMs} ms · cross-tenant options ${m.crossTenantOptions.length}`,
  );
  console.log(`reports: ${md}\n         ${json}`);
  if (opts.provider !== 'scripted') return 0;
  const perfect =
    m.accuracy === 1 && m.coverage === 1 && (m.refusalPrecision ?? 1) === 1 && (m.followupAccuracy ?? 1) === 1;
  return perfect && m.crossTenantOptions.length === 0 ? 0 : 1;
}
