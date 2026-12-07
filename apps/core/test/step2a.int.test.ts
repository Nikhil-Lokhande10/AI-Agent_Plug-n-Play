import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { TENANTS } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { type ChatRequest, findPlannerTurn, ScriptedModel } from '@wingman/llm';
import { approveLayer, type SemanticLayer } from '@wingman/semantic';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { type Core, createCore, loadConfig } from '../src/index.js';
import { ask, blocks, type Harness, newConversation, out, writeOpenPolicy } from './harness.js';

const root = join(import.meta.dirname, '..', '..', '..');

const shopLayerWithVerifyUnique = (): SemanticLayer =>
  approveLayer(
    {
      schemaVersion: 2,
      id: 'vu-shop',
      version: '2026-12-02.1',
      label: 'Shop with verified-unique join',
      description: 'Test source for verifyUnique and compare-to.',
      dialect: 'postgresql',
      status: 'draft',
      approvedBy: null,
      approvedAt: null,
      contentHash: null,
      calendar: { timezone: 'UTC', weekStart: 'monday', fiscalYearStartMonth: 1, fiscalYearLabel: 'end_year' },
      tenancy: { mode: 'single' },
      entities: {
        orders: {
          table: { schema: 'shop', name: 'orders' },
          alias: 'o',
          label: 'Orders',
          description: 'Customer orders',
          primaryKey: ['id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [],
          time: { column: 'placed_at', type: 'timestamptz' },
          status: 'draft',
        },
        customer_tags: {
          table: { schema: 'shop', name: 'customer_tags' },
          alias: 'ct',
          label: 'Customer tags',
          description: 'One tier tag per customer',
          primaryKey: ['customer_id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [],
          time: null,
          status: 'draft',
        },
      },
      joins: [
        {
          name: 'orders_tags',
          from: 'orders',
          to: 'customer_tags',
          on: [{ fromColumn: 'customer_id', toColumn: 'customer_id' }],
          kind: 'many_to_one',
          nullable: false,
          verifyUnique: true,
          status: 'draft',
        },
      ],
      metrics: {
        revenue: {
          type: 'aggregate',
          entity: 'orders',
          agg: 'sum',
          expr: { column: 'amount' },
          label: 'Revenue',
          description: 'Total revenue',
          synonyms: [],
          unit: '$',
          decimals: 2,
          timeBased: true,
          status: 'draft',
        },
      },
      dimensions: {
        tier: {
          entity: 'customer_tags',
          column: 'tier',
          dataType: 'string',
          label: 'Customer tier',
          description: 'Customer tier',
          synonyms: [],
          sensitive: false,
          maxValuesInPrompt: 50,
          phrase: 'in tier {value}',
          status: 'draft',
        },
      },
      examples: ['Revenue last month', 'Revenue by customer tier', 'Revenue this month compared with last month'],
    } as unknown as SemanticLayer,
    { by: 'test', at: '2026-12-02T00:00:00Z', all: true, today: '2026-12-02' },
  );

let db: TestDatabase;
let shopUrl: string;
let dir: string;
let core: Core;

function makeModel() {
  const map: Record<string, unknown> = {
    'Revenue by tier': out({
      kind: 'query',
      query: {
        metrics: ['revenue'],
        dimensions: ['tier'],
        timeRange: { type: 'absolute', from: '2026-10-01', to: '2026-10-31' },
      },
    }),
    'Revenue this month compared with last month': out({
      kind: 'query',
      query: {
        metrics: ['revenue'],
        timeRange: { type: 'relative', token: 'this_month' },
        compare: { type: 'previous_period' },
      },
    }),
    'Revenue by tier compared with last month': out({
      kind: 'query',
      query: {
        metrics: ['revenue'],
        dimensions: ['tier'],
        timeRange: { type: 'relative', token: 'this_month' },
        compare: { type: 'previous_period' },
      },
    }),
  };
  return new ScriptedModel((req: ChatRequest) => {
    const q = findPlannerTurn(req.messages)?.question ?? '';
    return map[q] ?? out({ kind: 'cannot_answer', reason: 'unmapped' });
  });
}

function buildConfig(logLevel = 'silent') {
  return loadConfig({
    WINGMAN_CORE_DB_URL: db.url('wingman_core_owner', 'wingman_core'),
    WINGMAN_DATA_DB_URL: db.url('wingman_reader', 'demo_ops'),
    WINGMAN_SRC_SHOP_URL: shopUrl,
    WINGMAN_DEPLOY_DIR: dir,
    WINGMAN_FIXED_NOW: '2026-11-15T10:00:00Z',
    WINGMAN_DEV_MODE: 'true',
    WINGMAN_LLM_PROVIDER: 'scripted',
    WINGMAN_LOG_LEVEL: logLevel,
  });
}

beforeAll(async () => {
  db = await startTestDatabase();
  const admin = new pg.Client(db.url('postgres', 'postgres'));
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE vu_shop');
  } finally {
    await admin.end();
  }
  const shopAdmin = new pg.Client(db.url('postgres', 'vu_shop'));
  await shopAdmin.connect();
  try {
    await shopAdmin.query(`
      CREATE ROLE vu_reader LOGIN PASSWORD 'devpass';
      CREATE SCHEMA shop;
      CREATE TABLE shop.orders (id int PRIMARY KEY, customer_id int NOT NULL, placed_at timestamptz NOT NULL, amount numeric NOT NULL);
      CREATE TABLE shop.customer_tags (customer_id int NOT NULL, tier text NOT NULL);
      INSERT INTO shop.customer_tags VALUES (1, 'Gold'), (2, 'Silver');
      INSERT INTO shop.orders VALUES
        (1, 1, '2026-11-05T12:00:00Z', 150),
        (2, 2, '2026-11-10T12:00:00Z', 50),
        (3, 1, '2026-10-05T12:00:00Z', 100),
        (4, 2, '2026-10-10T12:00:00Z', 50);
      GRANT USAGE ON SCHEMA shop TO vu_reader;
      GRANT SELECT ON shop.orders, shop.customer_tags TO vu_reader;
    `);
  } finally {
    await shopAdmin.end();
  }
  shopUrl = db.url('postgres', 'vu_shop').replace('postgres://postgres:', 'postgres://vu_reader:');

  dir = mkdtempSync(join(tmpdir(), 'wingman-step2a-'));

  writeOpenPolicy(dir, ['demo-ops', 'vu-shop']);
  mkdirSync(join(dir, 'sources'), { recursive: true });
  mkdirSync(join(dir, 'semantic'), { recursive: true });
  copyFileSync(join(root, 'deploy', 'dev', 'sources', 'demo-ops.yaml'), join(dir, 'sources', 'demo-ops.yaml'));
  writeFileSync(join(dir, 'semantic', 'vu-shop.yaml'), stringify(shopLayerWithVerifyUnique()));
  writeFileSync(
    join(dir, 'sources', 'vu-shop.yaml'),
    stringify({
      id: 'vu-shop',
      name: 'Shop (verified-unique)',
      dialect: 'postgresql',
      connection: { urlEnv: 'WINGMAN_SRC_SHOP_URL' },
      semanticLayer: join(dir, 'semantic', 'vu-shop.yaml'),
      fewshot: null,
      confidential: false,
      trial: false,
      allowRemoteModels: false,
      limits: { statementTimeoutMs: 5000, rowCap: 1000, maxCost: null },
      retrieval: { maxMetrics: 15, maxDimensions: 15, fullCatalogBelow: 40 },
    }),
  );
  writeFileSync(
    join(dir, 'tenants.yaml'),
    stringify({
      tenants: [
        {
          slug: 'krishi',
          id: TENANTS[0]!.id,
          name: 'Krishi',
          source: 'demo-ops',
          dataTenantKey: TENANTS[0]!.id,
          locale: 'en-IN',
        },
        {
          slug: 'vushop',
          id: '01950000-0000-7000-8000-000000000002',
          name: 'VU Shop',
          source: 'vu-shop',
          dataTenantKey: null,
          locale: 'en-US',
        },
      ],
    }),
  );

  core = await createCore(buildConfig(), { model: makeModel() });
});

afterAll(async () => {
  await core?.close();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('Step 2A e2e: compare through SSE and verified-unique joins (11 §11.2, §11.3)', () => {
  it('compare through SSE: KPI with delta (no dims) and grouped bar chart (1 dim)', async () => {
    const h: Harness = { db, core, model: makeModel(), logs: () => '', script: new Map() };
    const cid = await newConversation(h, 'vushop');

    // No-dim compare: Nov 2026 ($200) vs Oct 1-15 2026 ($150) -> +33.3%
    const kpiRun = blocks(await ask(h, cid, 'Revenue this month compared with last month', 'vushop'));
    expect(kpiRun.map((b) => b.type)).toEqual(['text', 'kpi', 'sql', 'provenance']);
    expect((kpiRun[0] as { text: string }).text).toContain('up 33.3%');
    expect(kpiRun[1]).toMatchObject({
      type: 'kpi',
      value: 200,
      formatted: '$200.00',
      delta: {
        previous: 150,
        changeKind: 'percent',
        previousLabel: 'Oct 1–15, 2026',
      },
    });

    // 1-dim compare: grouped bar chart
    const chartRun = blocks(await ask(h, cid, 'Revenue by tier compared with last month', 'vushop'));
    expect(chartRun.map((b) => b.type)).toEqual(['text', 'table', 'sql', 'provenance', 'chart']);
    const chart = chartRun[4] as { spec: { layer?: unknown[] } };
    expect(chart.spec.layer?.length).toBe(2);
  });

  it('verified-unique join: works when unique; disabled and degraded on duplicate, refusing questions needing it', async () => {
    const h: Harness = { db, core, model: makeModel(), logs: () => '', script: new Map() };
    expect((await core.app.inject({ method: 'GET', url: '/health' })).json().checks.sources['vu-shop'].status).toBe(
      'ok',
    );
    const okRun = blocks(await ask(h, await newConversation(h, 'vushop'), 'Revenue by tier', 'vushop'));
    expect(okRun.map((b) => b.type)).toContain('table');

    // Insert duplicate row in customer_tags and reboot core
    const shopAdmin = new pg.Client(db.url('postgres', 'vu_shop'));
    await shopAdmin.connect();
    try {
      await shopAdmin.query("INSERT INTO shop.customer_tags VALUES (1, 'Platinum')");
    } finally {
      await shopAdmin.end();
    }

    await core.close();
    const logs: string[] = [];
    const sink = new Writable({
      write(chunk, _e, cb) {
        logs.push(chunk.toString());
        cb();
      },
    });
    core = await createCore(buildConfig('warn'), {
      model: makeModel(),
      logDestination: sink,
    });
    const health = (await core.app.inject({ method: 'GET', url: '/health' })).json();
    expect(health.status).toBe('degraded');
    expect(health.checks.sources['vu-shop'].status).toBe('degraded');
    expect(logs.some((l) => l.includes('JOIN_UNIQUENESS_VIOLATED') && l.includes('orders_tags'))).toBe(true);
    // Log must carry join name only, never row values like Platinum or Gold
    expect(logs.join('\n')).not.toMatch(/Platinum|Gold|Silver/);

    const h2: Harness = { db, core, model: makeModel(), logs: () => logs.join('\n'), script: new Map() };
    const refused = blocks(await ask(h2, await newConversation(h2, 'vushop'), 'Revenue by tier', 'vushop'));
    expect(refused).toEqual([{ type: 'refusal', reason: 'This needs customer tier, which is unavailable right now.' }]);
  });
});
