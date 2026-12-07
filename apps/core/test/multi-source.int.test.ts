import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TENANTS } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { type ChatRequest, findPlannerTurn, ScriptedModel } from '@wingman/llm';
import { approveLayer, type SemanticLayer } from '@wingman/semantic';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { type Core, createCore, loadConfig } from '../src/index.js';
import { ask, blocks, type Harness, newConversation, out, writeOpenPolicy } from './harness.js';

// 11 §11.2 multi-source, §11.3 end to end, §11.4 isolation: the demo (shared_rls) source and a tiny
// single-tenant source in a second database of the same server, each with its own tenants.
const root = join(import.meta.dirname, '..', '..', '..');
const SOLO_ONLY = 'Kiosk-Solo-7731'; // a value that exists only in the single source
const SOLO_CHANNELS = ['store', 'web', SOLO_ONLY];

const soloLayer = (): SemanticLayer =>
  approveLayer(
    {
      schemaVersion: 2,
      id: 'solo-shop',
      version: '2026-12-02.1',
      label: 'Shop orders (test)',
      description: 'Orders of a single shop.',
      dialect: 'postgresql',
      status: 'draft',
      approvedBy: null,
      approvedAt: null,
      contentHash: null,
      calendar: {
        timezone: 'America/New_York',
        weekStart: 'sunday',
        fiscalYearStartMonth: 1,
        fiscalYearLabel: 'end_year',
      },
      tenancy: { mode: 'single' },
      entities: {
        orders: {
          table: { schema: 'shop', name: 'orders' },
          alias: 'o',
          label: 'Orders',
          description: 'One order.',
          primaryKey: ['id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [],
          time: { column: 'placed_at', type: 'timestamptz' },
          status: 'draft',
        },
      },
      joins: [],
      metrics: {
        order_count: {
          type: 'aggregate',
          entity: 'orders',
          agg: 'count',
          expr: { column: 'id' },
          label: 'Orders',
          description: 'Number of orders',
          synonyms: ['orders'],
          unit: null,
          decimals: 0,
          timeBased: true,
          status: 'draft',
        },
      },
      dimensions: {
        channel: {
          entity: 'orders',
          column: 'channel',
          dataType: 'string',
          label: 'Channel',
          description: 'Sales channel',
          synonyms: [],
          sensitive: false,
          maxValuesInPrompt: 50,
          phrase: 'via {value}',
          status: 'draft',
        },
      },
      examples: ['Orders by channel', 'Orders last month', 'Orders per week this year'],
    } as unknown as SemanticLayer,
    { by: 'test', at: '2026-12-02T00:00:00Z', all: true, today: '2026-12-02' },
  );

/** Planner outputs by question, per source: the scripted model sees which catalog it was given. */
const ALL = { type: 'absolute', from: '2026-10-01', to: '2026-10-31' } as const; // October
const plans = {
  solo: {
    'How many are there?': { metrics: ['order_count'], timeRange: ALL },
    'Show it for Nashik': {
      metrics: ['order_count'],
      filters: [{ dimension: 'channel', op: 'in', values: ['Nashik'] }],
      timeRange: ALL,
    },
    'Use the other catalog': { metrics: ['flight_count'], timeRange: ALL },
  },
  demo: {
    'How many are there?': { metrics: ['flight_count'], timeRange: ALL },
    'Show it for Nashik': {
      metrics: ['flight_count'],
      filters: [{ dimension: 'district', op: 'in', values: [SOLO_ONLY] }],
      timeRange: ALL,
    },
    'Use the other catalog': { metrics: ['order_count'], timeRange: ALL },
  },
} as Record<string, Record<string, object>>;
const script = (r: ChatRequest) => {
  // The catalog is in the question turn (11 §7.2); repair turns may name the other source's metric.
  const catalog = r.messages.find((m) => m.content.startsWith('CATALOG\n'))?.content ?? '';
  const which = catalog.includes('order_count') ? 'solo' : 'demo';
  const q = plans[which]![findPlannerTurn(r.messages)?.question ?? ''];
  return q === undefined ? undefined : out({ kind: 'query', query: q as never });
};

let db: TestDatabase;
let core: Core;
let deployDir: string;
const h = () => ({ core }) as unknown as Harness;

beforeAll(async () => {
  db = await startTestDatabase();
  const admin = new pg.Client(db.url('postgres', 'postgres'));
  await admin.connect();
  await admin.query('CREATE DATABASE solo_shop');
  await admin.end();
  const shop = new pg.Client(db.url('postgres', 'solo_shop'));
  await shop.connect();
  for (const s of [
    'CREATE SCHEMA shop',
    'CREATE TABLE shop.orders (id int PRIMARY KEY, placed_at timestamptz NOT NULL, channel text NOT NULL)',
    `INSERT INTO shop.orders VALUES (1, '2026-10-01T10:00Z', 'web'), (2, '2026-10-02T10:00Z', 'store'),
       (3, '2026-11-03T10:00Z', 'web'), (4, '2026-11-04T10:00Z', '${SOLO_ONLY}'), (5, '2026-11-05T10:00Z', 'web')`,
    'GRANT CONNECT ON DATABASE solo_shop TO wingman_reader',
    'GRANT USAGE ON SCHEMA shop TO wingman_reader',
    'GRANT SELECT ON shop.orders TO wingman_reader',
  ])
    await shop.query(s);
  await shop.end();

  deployDir = mkdtempSync(join(tmpdir(), 'wingman-multi-'));

  writeOpenPolicy(deployDir, ['demo-ops', 'solo-shop']);
  mkdirSync(join(deployDir, 'sources'));
  copyFileSync(join(root, 'deploy', 'dev', 'sources', 'demo-ops.yaml'), join(deployDir, 'sources', 'demo-ops.yaml'));
  writeFileSync(join(deployDir, 'solo-shop.yaml'), stringify(soloLayer()));
  writeFileSync(
    join(deployDir, 'sources', 'solo-shop.yaml'),
    stringify({
      id: 'solo-shop',
      name: 'Shop (single tenant)',
      dialect: 'postgresql',
      connection: { urlEnv: 'WINGMAN_SRC_SOLO_URL' },
      semanticLayer: join(deployDir, 'solo-shop.yaml'),
      fewshot: null,
      confidential: false,
      trial: false,
      allowRemoteModels: false,
      limits: { statementTimeoutMs: 5000, rowCap: 1000, maxCost: null },
      retrieval: { maxMetrics: 15, maxDimensions: 15, fullCatalogBelow: 40 },
    }),
  );
  writeFileSync(
    join(deployDir, 'tenants.yaml'),
    stringify({
      tenants: [
        ...TENANTS.map((t) => ({
          slug: t.slug,
          id: t.id,
          name: t.name,
          source: 'demo-ops',
          dataTenantKey: t.id,
          locale: 'en-IN',
        })),
        {
          slug: 'soloshop',
          id: '01938f00-0000-7000-8000-0000000000aa',
          name: 'Solo Shop',
          source: 'solo-shop',
          dataTenantKey: null,
          locale: 'en-US',
        },
      ],
    }),
  );
  const config = loadConfig({
    WINGMAN_DEV_MODE: 'true',
    WINGMAN_HTTP_HOST: '127.0.0.1',
    WINGMAN_CORE_DB_URL: db.url('wingman_core_owner', 'wingman_core'),
    WINGMAN_DATA_DB_URL: db.url('wingman_reader', 'demo_ops'),
    WINGMAN_SRC_SOLO_URL: db.url('wingman_reader', 'solo_shop'),
    WINGMAN_DEPLOY_DIR: deployDir,
    WINGMAN_LLM_PROVIDER: 'scripted',
    WINGMAN_FIXED_NOW: '2026-11-15T10:00:00+05:30',
    WINGMAN_LOG_LEVEL: 'silent',
  });
  core = await createCore(config, { model: new ScriptedModel(script) });
}, 300_000);

afterAll(async () => {
  await core?.app.close();
  await core?.close();
  await db?.stop();
  if (deployDir) rmSync(deployDir, { recursive: true, force: true });
});

const askAs = async (tenant: string, text: string) =>
  blocks(await ask(h(), await newConversation(h(), tenant), text, tenant));
const strings = (x: unknown) => JSON.stringify(x);

describe('two sources (11 §11.2–11.3)', () => {
  it('/health lists both sources with their layer versions', async () => {
    const r = await core.app.inject({ method: 'GET', url: '/health' });
    expect(r.json().checks.sources).toEqual({
      'demo-ops': { status: 'ok', layerVersion: '2026-12-01.1' },
      'solo-shop': { status: 'ok', layerVersion: '2026-12-02.1' },
    });
  });

  it('the single-source tenant gets its answer, with its own provenance', async () => {
    const b = await askAs('soloshop', 'How many are there?');
    expect(b.find((x) => x.type === 'kpi')).toMatchObject({ value: 2, formatted: '2' }); // two October orders
    expect(b.find((x) => x.type === 'provenance')).toMatchObject({
      source: 'solo-shop',
      sourceId: 'solo-shop',
      layerId: 'solo-shop',
      semanticLayerVersion: '2026-12-02.1',
    });
    expect(b.find((x) => x.type === 'sql').sql).not.toMatch(/current_setting|ops\./);
  });

  it('the same question from a demo tenant gets the demo answer', async () => {
    const b = await askAs('krishi', 'How many are there?');
    const n = Number(
      await pg_count(
        db.url('postgres', 'demo_ops'),
        "SELECT count(*) FROM ops.flights WHERE operator_id = $1 AND status = 'completed' AND started_at >= '2026-10-01T00:00+05:30' AND started_at < '2026-11-01T00:00+05:30'",
        [TENANTS[0]!.id],
      ),
    );
    expect(b.find((x) => x.type === 'kpi')).toMatchObject({ value: n });
    expect(b.find((x) => x.type === 'provenance')).toMatchObject({
      sourceId: 'demo-ops',
      semanticLayerVersion: '2026-12-01.1',
    });
  });
});

describe('isolation across sources (11 §11.4)', () => {
  it('a metric of the other source is never answered', async () => {
    for (const [tenant, other] of [
      ['soloshop', 'flight_count'],
      ['krishi', 'order_count'],
    ] as const) {
      const b = await askAs(tenant, 'Use the other catalog');
      expect(b).toEqual([{ type: 'refusal', reason: "I couldn't map that question to an approved metric." }]);
      expect(strings(b)).not.toContain(other);
    }
  });

  it('clarification options come only from the tenant’s own source', async () => {
    const solo = await askAs('soloshop', 'Show it for Nashik');
    const soloOptions = solo.find((x) => x.type === 'clarification')?.options;
    expect([...soloOptions].sort()).toEqual([...SOLO_CHANNELS].sort());

    const demo = await askAs('krishi', 'Show it for Nashik');
    const demoOptions: string[] = demo.find((x) => x.type === 'clarification')?.options;
    expect(demoOptions.length).toBeGreaterThan(0);
    for (const o of demoOptions) expect(SOLO_CHANNELS).not.toContain(o);
    expect(['Jalgaon', 'Nashik', 'Ahmednagar']).toEqual(expect.arrayContaining(demoOptions)); // krishi's own districts
  });

  it('allowed values are loaded per source and never mixed', async () => {
    const solo = core.deps.sources.get('solo-shop')!;
    const demo = core.deps.sources.get('demo-ops')!;
    const { compileAllowedValues } = await import('@wingman/semantic');
    expect(await solo.broker.allowedValues(null, 'channel', compileAllowedValues(solo.loaded!, 'channel'))).toEqual({
      open: false,
      values: [SOLO_ONLY, 'store', 'web'].sort(),
    });
    const d = await demo.broker.allowedValues(
      TENANTS[0]!.id,
      'district',
      compileAllowedValues(demo.loaded!, 'district'),
    );
    expect(strings(d)).not.toContain(SOLO_ONLY);
    await expect(solo.broker.run(TENANTS[0]!.id, { sql: 'SELECT 1', params: [], rowCap: 1 })).rejects.toMatchObject({
      code: 'INPUT_INVALID',
    });
  });
});

async function pg_count(url: string, sql: string, params: unknown[]) {
  const c = new pg.Client(url);
  await c.connect();
  try {
    return (await c.query(sql, params)).rows[0].count as string;
  } finally {
    await c.end();
  }
}
