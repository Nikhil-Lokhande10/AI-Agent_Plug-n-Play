import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TENANTS } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { ScriptedModel, scriptKey } from '@wingman/llm';
import { padOutput } from '@wingman/semantic';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { createCore, loadConfig, schema } from '../src/index.js';
import { ask, blocks, type Harness, newConversation, writeOpenPolicy } from './harness.js';

const root = join(import.meta.dirname, '..', '..', '..');

describe('Step 4 real-data safety (11 §10.2–10.3, §11.2)', () => {
  let db: TestDatabase;
  let core: Awaited<ReturnType<typeof createCore>>;
  let tempDeploy: string;

  beforeAll(async () => {
    db = await startTestDatabase({ scale: 0.2 });

    tempDeploy = mkdtempSync(join(tmpdir(), 'wg-step4-'));

    writeOpenPolicy(tempDeploy, ['demo-ops']);
    mkdirSync(join(tempDeploy, 'sources'), { recursive: true });
    const tenantsRaw = parse(readFileSync(join(root, 'deploy/dev/tenants.yaml'), 'utf8')) as {
      tenants: Array<{ source: string }>;
    };
    writeFileSync(
      join(tempDeploy, 'tenants.yaml'),
      stringify({ tenants: tenantsRaw.tenants.filter((t) => t.source === 'demo-ops') }),
    );
    const demoYaml = readFileSync(join(root, 'deploy/dev/sources/demo-ops.yaml'), 'utf8');
    writeFileSync(join(tempDeploy, 'sources/demo-ops.yaml'), demoYaml.replace('maxCost: null', 'maxCost: 1'));
  }, 180_000);

  afterAll(async () => {
    await core?.app.close();
    await core?.close();
    await db?.stop();
    if (tempDeploy) rmSync(tempDeploy, { recursive: true, force: true });
  });

  it('refuses remote model URL at boot when allowRemoteModels: false (REMOTE_MODEL_FORBIDDEN)', async () => {
    const cfg = loadConfig({
      WINGMAN_DEV_MODE: 'true',
      WINGMAN_CORE_DB_URL: db.url('wingman_core_owner', 'wingman_core'),
      WINGMAN_DATA_DB_URL: db.url('wingman_reader', 'demo_ops'),
      WINGMAN_LLM_PROVIDER: 'openai_compat',
      WINGMAN_LLM_MODEL: 'gpt-4o-mini',
      WINGMAN_LLM_BASE_URL: 'https://api.openai.com/v1',
      WINGMAN_DEPLOY_DIR: tempDeploy,
      WINGMAN_FIXED_NOW: '2026-11-15T09:00:00+05:30',
      WINGMAN_LOG_LEVEL: 'silent',
    });
    await expect(createCore(cfg)).rejects.toMatchObject({ code: 'REMOTE_MODEL_FORBIDDEN' });
  });

  it('returns QUERY_TOO_EXPENSIVE (422) and stores explainCost in wingman.runs when maxCost is exceeded', async () => {
    const krishi = TENANTS.find((t) => t.slug === 'krishi')!;
    const req = padOutput({
      kind: 'query',
      query: { metrics: ['flight_count'], timeRange: { type: 'relative', token: 'last_month' } },
    });
    const script = new Map([[scriptKey('How many flights last month?', null), req]]);
    const model = new ScriptedModel(script);
    const cfg = loadConfig({
      WINGMAN_DEV_MODE: 'true',
      WINGMAN_CORE_DB_URL: db.url('wingman_core_owner', 'wingman_core'),
      WINGMAN_DATA_DB_URL: db.url('wingman_reader', 'demo_ops'),
      WINGMAN_LLM_PROVIDER: 'scripted',
      WINGMAN_DEPLOY_DIR: tempDeploy,
      WINGMAN_FIXED_NOW: '2026-11-15T09:00:00+05:30',
      WINGMAN_LOG_LEVEL: 'silent',
    });
    core = await createCore(cfg, { model });
    const h: Harness = { db, core, model, logs: () => '', script };

    const cid = await newConversation(h, krishi.slug);
    const evs = await ask(h, cid, 'How many flights last month?', krishi.slug);
    const failed = evs.find((e) => e.event === 'run.failed');
    expect(failed).toBeDefined();
    expect(failed!.data.problem.code).toBe('QUERY_TOO_EXPENSIVE');
    expect(failed!.data.problem.status).toBe(422);
    expect(blocks(evs).some((b) => b.type === 'error' && b.problem.code === 'QUERY_TOO_EXPENSIVE')).toBe(true);

    const runRows = await core.deps.db
      .select({ explainCost: schema.runs.explainCost, outcome: schema.runs.outcome })
      .from(schema.runs)
      .where(eq(schema.runs.conversationId, cid));
    expect(runRows[0]?.outcome).toBe('failed');
    expect(typeof runRows[0]?.explainCost).toBe('number');
    expect(runRows[0]!.explainCost!).toBeGreaterThan(1);
  });
});
