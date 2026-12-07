import { join } from 'node:path';
import { Broker } from '@wingman/broker';
import { SENTINEL_NOTE, SENTINEL_PILOT, TENANTS } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { invokeTool, runConformance, type ToolContext, validateManifest } from '@wingman/pack-kit';
import { padOutput, padQuery, validateRequest } from '@wingman/semantic';
import { createLogger, fixedClock, type ToolResult } from '@wingman/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerSentence, formatValue, getLayer, sqlPack } from '../src/index.js';

const root = join(import.meta.dirname, '..', '..', '..');
const packDir = join(import.meta.dirname, '..');
const config = {
  semanticLayerPath: join(root, 'deploy', 'dev', 'semantic', 'demo-ops.yaml'),
  mode: 'strict',
  maxRows: 1000,
  fewShotPath: join(root, 'evals', 'fewshot.yaml'),
};
const clock = fixedClock('2026-11-15T10:00:00+05:30');
const [KRISHI] = TENANTS;

let db: TestDatabase;
let broker: Broker;
let ctx: Omit<ToolContext, 'runId'>;
const v = validateManifest(packDir);
if (!v.ok) throw new Error('sql manifest invalid');
const pack = { manifest: v.manifest, schemas: v.schemas, module: sqlPack };

beforeAll(async () => {
  db = await startTestDatabase();
  broker = new Broker({
    tenancy: { mode: 'shared_rls', setting: 'app.tenant', keyType: 'uuid' },
    url: db.url('wingman_reader', 'demo_ops'),
    sourceName: 'demo_ops',
    timeoutMs: 5000,
    clock,
  });
  ctx = {
    tenant: { id: 'krishi', dataKey: KRISHI!.id },
    user: { ref: 'dev1' },
    locale: 'en-IN',
    clock,
    logger: createLogger({ level: 'silent' }),
    config,
    broker: broker.handle(KRISHI!.id),
    signal: new AbortController().signal,
  };
});
afterAll(async () => {
  await broker?.close();
  await db?.stop();
});

const query = (q: Parameters<typeof padQuery>[0]) => padOutput({ kind: 'query', query: q });
const run = (input: unknown): Promise<ToolResult> => invokeTool(pack, 'query_metric', input, { ...ctx, runId: 'r1' });

describe('query_metric', () => {
  it('q001: a single value gives text, kpi, sql and provenance (no table)', async () => {
    const r = await run(query({ metrics: ['flight_count'], timeRange: { type: 'relative', token: 'last_month' } }));
    expect(r.status).toBe('ok');
    expect(r.blocks.map((b) => b.type)).toEqual(['text', 'kpi', 'sql', 'provenance']);
    const kpi = r.blocks[1] as { value: number; formatted: string };
    expect((r.blocks[0] as { text: string }).text).toBe(`Completed flights, 1–31 Oct 2026: ${kpi.formatted}.`);
    expect(r.blocks[3]).toMatchObject({
      asOf: '2026-11-15T10:00:00+05:30',
      source: 'demo_ops',
      semanticLayerVersion: '2026-12-01.1',
    });
    const sql = r.blocks[2] as { params: { value: string }[] };
    expect(sql.params.map((p) => p.value)).not.toContain(KRISHI!.id);
    expect(r.auditDetails).toMatchObject({ metrics: ['flight_count'], rowCount: 1 });
    expect(JSON.stringify(r.auditDetails)).not.toMatch(/completed|2026-10/);
  });

  it('q003: grouped gives text, table, sql, provenance and a dataset', async () => {
    const r = await run(
      query({
        metrics: ['flight_hours'],
        dimensions: ['district'],
        timeRange: { type: 'relative', token: 'last_month' },
      }),
    );
    expect(r.blocks.map((b) => b.type)).toEqual(['text', 'table', 'sql', 'provenance']);
    expect(r.dataset?.rows.length).toBe(3);
    expect((r.blocks[0] as { text: string }).text).toMatch(
      /^Flight hours by district, 1–31 Oct 2026\. 3 rows\. Highest: Nashik \([\d,.]+ h\)\.$/,
    );
  });

  it('q030: a current count', async () => {
    const r = await run(query({ metrics: ['active_drone_count'] }));
    expect((r.blocks[0] as { text: string }).text).toBe('Active drones, right now: 8.');
  });

  it('refuses, clarifies, and never returns another tenant’s options', async () => {
    const unreachable = await run(query({ metrics: ['maintenance_cost_inr'], dimensions: ['district'] }));
    expect(unreachable.status).toBe('refused');
    const pune = await run(
      query({ metrics: ['flight_count'], filters: [{ dimension: 'district', op: 'eq', values: ['Pune'] }] }),
    );
    expect(pune.status).toBe('clarify');
    expect((pune.blocks[0] as { options: string[] }).options.sort()).toEqual(['Ahmednagar', 'Jalgaon', 'Nashik']);
    expect((await run(padOutput({ kind: 'help' }))).status).toBe('refused');
  });

  it('pilot names reach the client rows (their own tenant) but notes never do', async () => {
    const r = await run(
      query({
        metrics: ['flight_hours'],
        dimensions: ['pilot_name'],
        timeRange: { type: 'relative', token: 'this_year' },
      }),
    );
    expect(JSON.stringify(r.blocks)).toContain(SENTINEL_PILOT);
    expect(JSON.stringify(r)).not.toContain(SENTINEL_NOTE.slice(0, 15));
  });
});

describe('planner contribution', () => {
  it('lists tenant values for non-sensitive dimensions only, never pilot names or notes', async () => {
    const c = await sqlPack.plannerContribution!(ctx);
    expect(c.toolName).toBe('query_metric');
    expect(c.contextText).toContain('TODAY: Sunday 15 Nov 2026 (timezone Asia/Kolkata).');
    expect(c.contextText).not.toContain('METRICS');
    expect(c.catalogText.startsWith('METRICS')).toBe(true);
    expect(c.catalogText).toContain(
      '- district | District where the flight took place | area, location, region | Ahmednagar, Jalgaon, Nashik',
    );
    expect(c.catalogText).toContain("(sensitive: values are not shown; use the user's words)");
    for (const leak of [SENTINEL_PILOT, 'Sagar Kulkarni', 'ZZSENTINEL', 'Pune', 'Satara', 'Nagpur'])
      expect(c.catalogText).not.toContain(leak);
    expect(c.fewShots.length).toBeGreaterThanOrEqual(6);
    expect(JSON.parse(c.fewShots[0]!.assistant)).toMatchObject({ kind: 'query', reason: null });
  });

  it('validate() repairs, refuses, clarifies and canonicalises', async () => {
    const c = await sqlPack.plannerContribution!(ctx);
    expect(await c.validate({ ...query({ metrics: ['flight_count'] }), reason: 'x' })).toHaveProperty('repair');
    expect(await c.validate(query({ metrics: ['nope'] }))).toHaveProperty('repair');
    expect(await c.validate(padOutput({ kind: 'help' }))).toEqual({ ok: true, request: null, notes: [] });
    const ok = await c.validate(
      query({ metrics: ['flight_count'], filters: [{ dimension: 'district', op: 'eq', values: ['Nasik'] }] }),
    );
    expect(ok).toMatchObject({ ok: true, request: { filters: [{ values: ['Nashik'] }] } });
  });
});

describe('answer templates', () => {
  it('format en-IN numbers with units', () => {
    expect(formatValue(123456.7, 1, null, 'en-IN')).toBe('1,23,456.7');
    expect(formatValue(812.43, 1, 'h', 'en-IN')).toBe('812.4 h');
    expect(formatValue(12.345, 1, '%', 'en-IN')).toBe('12.3%');
    expect(formatValue(123456, 0, '₹', 'en-IN')).toBe('₹1,23,456');
    expect(formatValue(null, 0, null, 'en-IN')).toBe('—');
  });

  it('cover series, ascending, not_in and zero rows', async () => {
    const loaded = await getLayer(config as never, ctx.broker!);
    const val = async (q: Parameters<typeof padQuery>[0]) => {
      const r = await validateRequest(padQuery(q), loaded, async () => ({ open: true }), clock);
      if (!('ok' in r)) throw new Error('invalid');
      return r.ok;
    };
    const series = await val({
      metrics: ['litres_used'],
      timeGrain: 'month',
      timeRange: { type: 'relative', token: 'this_year' },
    });
    expect(
      answerSentence(
        series,
        loaded,
        [
          ['2026-01-01', 1],
          ['2026-02-01', 2],
        ],
        'en-IN',
      ),
    ).toBe('Chemical used per month, 1 Jan–15 Nov 2026. 2 months.');
    const asc = await val({
      metrics: ['flight_count'],
      dimensions: ['district'],
      orderBy: { by: 'metric', name: 'flight_count', direction: 'asc' },
    });
    expect(answerSentence(asc, loaded, [['Jalgaon', 5]], 'en-IN')).toBe(
      'Completed flights by district, all time. 1 row. Lowest: Jalgaon (5).',
    );
    const excl = await val({
      metrics: ['flight_count'],
      filters: [{ dimension: 'mission_type', op: 'not_in', values: ['training'] }],
    });
    expect(answerSentence(excl, loaded, [[42]], 'en-IN')).toBe('Completed flights excluding training, all time: 42.');
    expect(answerSentence(excl, loaded, [], 'en-IN')).toBe(
      'No data for Completed flights excluding training, all time.',
    );
    const inF = await val({
      metrics: ['flight_count'],
      filters: [{ dimension: 'district', op: 'in', values: ['Nashik', 'Jalgaon'] }],
    });
    expect(answerSentence(inF, loaded, [[1284]], 'en-IN')).toBe(
      'Completed flights in Nashik and Jalgaon, all time: 1,284.',
    );
  });
});

describe('conformance (02 §7.7)', () => {
  it('passes for packs/sql with q001, q003, q030 and a help call', async () => {
    const r = await runConformance(packDir, {
      module: sqlPack,
      ctx,
      fixtures: [
        {
          tool: 'query_metric',
          input: query({ metrics: ['flight_count'], timeRange: { type: 'relative', token: 'last_month' } }),
        },
        {
          tool: 'query_metric',
          input: query({
            metrics: ['flight_hours'],
            dimensions: ['district'],
            timeRange: { type: 'relative', token: 'last_month' },
          }),
        },
        { tool: 'query_metric', input: query({ metrics: ['active_drone_count'] }) },
        { tool: 'list_metrics', input: {} },
      ],
    });
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
  });
});
