import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mulberry32, TENANTS } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import {
  approveLayer,
  compile,
  type LoadedLayer,
  type PlannerQuery,
  parseSemanticLayer,
  postgresCaseDialect,
  postgresDialect,
  type SemanticLayer,
  type TimeColumnType,
  validateRequest,
  weekOffset,
} from '@wingman/semantic';
import { fixedClock, Temporal } from '@wingman/shared';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataPool } from '../src/pool.js';

const root = join(import.meta.dirname, '..', '..', '..');
const DEMO_LAYER_TEXT = readFileSync(join(root, 'deploy', 'dev', 'semantic', 'demo-ops.yaml'), 'utf8');
const CLOCK = fixedClock('2026-11-15T10:00:00+05:30');
const q = (p: Partial<PlannerQuery> & { metrics: string[] }): PlannerQuery => ({
  dimensions: [],
  filters: [],
  timeRange: null,
  timeGrain: null,
  compare: null,
  orderBy: null,
  limit: null,
  ...p,
});

let db: TestDatabase;
let pool: pg.Pool;
let demoReader: pg.Pool;

beforeAll(async () => {
  db = await startTestDatabase();
  pool = createDataPool(db.url('postgres', 'postgres'));
  demoReader = createDataPool(db.url('wingman_reader', 'demo_ops'));

  // Create 6-column time-types fixture table with 200 identical instants across both 2026 US DST transitions.
  await pool.query(`
    CREATE TABLE events (
      id int PRIMARY KEY,
      ts_tz timestamptz NOT NULL,
      ts_local_ny timestamp NOT NULL,
      ts_local_ist timestamp NOT NULL,
      ts_local_utc timestamp NOT NULL,
      ts_utc timestamp NOT NULL,
      dt date NOT NULL,
      ep_s bigint NOT NULL,
      ep_ms bigint NOT NULL
    );
  `);

  const rand = mulberry32(2026);
  const w1Start = Temporal.PlainDate.from('2026-02-20');
  const w2Start = Temporal.PlainDate.from('2026-10-20');
  for (let i = 0; i < 200; i++) {
    const base = i < 100 ? w1Start : w2Start;
    const day = base.add({ days: Math.floor(rand() * 29) });
    // 06:00..17:59 UTC has the exact same calendar date in America/New_York, UTC, and Asia/Kolkata.
    const hour = 6 + Math.floor(rand() * 12);
    const minute = Math.floor(rand() * 60);
    const inst = Temporal.PlainDateTime.from({
      year: day.year,
      month: day.month,
      day: day.day,
      hour,
      minute,
      second: 0,
    })
      .toZonedDateTime('UTC')
      .toInstant();
    const wall = (tz: string) =>
      inst.toZonedDateTimeISO(tz).toPlainDateTime().toString({ smallestUnit: 'second' }).replace('T', ' ');
    await pool.query(
      'INSERT INTO events (id, ts_tz, ts_local_ny, ts_local_ist, ts_local_utc, ts_utc, dt, ep_s, ep_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [
        i + 1,
        inst.toString(),
        wall('America/New_York'),
        wall('Asia/Kolkata'),
        wall('UTC'),
        wall('UTC'),
        day.toString(),
        Math.floor(inst.epochMilliseconds / 1000),
        inst.epochMilliseconds,
      ],
    );
  }
}, 240_000);

afterAll(async () => {
  await demoReader?.end();
  await pool?.end();
  await db?.stop();
});

function truncateTs(
  d: Temporal.PlainDate,
  grain: 'day' | 'week' | 'month' | 'fiscal_quarter' | 'fiscal_year',
  weekStart: SemanticLayer['calendar']['weekStart'],
  fiscalStart: number,
): string {
  if (grain === 'day') return d.toString();
  if (grain === 'month') return `${d.year}-${String(d.month).padStart(2, '0')}-01`;
  if (grain === 'week') {
    const o = weekOffset(weekStart);
    const back = (d.dayOfWeek - 1 + o) % 7;
    return d.subtract({ days: back }).toString();
  }
  const k = fiscalStart - 1;
  const shifted = d.subtract({ months: k });
  if (grain === 'fiscal_quarter') {
    const qMonth = Math.floor((shifted.month - 1) / 3) * 3 + 1;
    return Temporal.PlainDate.from({ year: shifted.year, month: qMonth, day: 1 }).add({ months: k }).toString();
  }
  return Temporal.PlainDate.from({ year: shifted.year, month: 1, day: 1 }).add({ months: k }).toString();
}

describe('compiler v2 Postgres integration (11 §11.2)', () => {
  it('six time-column types give identical counts across America/New_York, Asia/Kolkata, UTC and match Temporal', async () => {
    const zones = ['America/New_York', 'Asia/Kolkata', 'UTC'] as const;
    const grains = ['day', 'week', 'month'] as const;
    const colFor = (tt: TimeColumnType, tz: string) =>
      tt === 'timestamptz'
        ? 'ts_tz'
        : tt === 'timestamp_local'
          ? tz === 'America/New_York'
            ? 'ts_local_ny'
            : tz === 'Asia/Kolkata'
              ? 'ts_local_ist'
              : 'ts_local_utc'
          : tt === 'timestamp_utc'
            ? 'ts_utc'
            : tt === 'date'
              ? 'dt'
              : tt === 'epoch_s'
                ? 'ep_s'
                : 'ep_ms';
    const types: TimeColumnType[] = ['timestamptz', 'timestamp_local', 'timestamp_utc', 'date', 'epoch_s', 'epoch_ms'];
    const rawRes = await pool.query<{ ts_tz: string }>('SELECT ts_tz FROM events ORDER BY id');
    const rawInstants = rawRes.rows.map((r) => Temporal.Instant.from(r.ts_tz));

    for (const tz of zones) {
      const clock = fixedClock('2026-11-30T12:00:00Z');
      for (const grain of grains) {
        const expectedMap = new Map<string, number>();
        for (const inst of rawInstants) {
          const pd = inst.toZonedDateTimeISO(tz).toPlainDate();
          const key = truncateTs(pd, grain, 'sunday', 1);
          expectedMap.set(key, (expectedMap.get(key) ?? 0) + 1);
        }
        const expected = [...expectedMap.entries()].sort(([a], [b]) => a.localeCompare(b));

        for (const tt of types) {
          const col = colFor(tt, tz);
          const layerObj = approveLayer(
            {
              schemaVersion: 2,
              id: 'tt-test',
              version: '2026-12-02.1',
              label: 'Time types',
              description: 'Test',
              dialect: 'postgresql',
              status: 'draft',
              approvedBy: null,
              approvedAt: null,
              contentHash: null,
              calendar: { timezone: tz, weekStart: 'sunday', fiscalYearStartMonth: 1, fiscalYearLabel: 'end_year' },
              tenancy: { mode: 'single' },
              entities: {
                events: {
                  table: { schema: 'public', name: 'events' },
                  alias: 'e',
                  label: 'Events',
                  description: 'Events',
                  primaryKey: ['id'],
                  tenantScope: null,
                  tenantColumn: null,
                  baseFilters: [],
                  time: { column: col, type: tt },
                  status: 'draft',
                },
              },
              joins: [],
              metrics: {
                event_count: {
                  type: 'aggregate',
                  entity: 'events',
                  agg: 'count',
                  expr: null,
                  label: 'Events',
                  description: 'Events',
                  synonyms: [],
                  unit: null,
                  decimals: 0,
                  timeBased: true,
                  status: 'draft',
                },
              },
              dimensions: {},
              examples: ['Events per month', 'Events per week', 'Events last month'],
            } as unknown as SemanticLayer,
            { by: 'test', at: '2026-12-02T00:00:00Z', all: true, today: '2026-12-02' },
          );
          const sqlType =
            tt === 'timestamptz'
              ? 'timestamp with time zone'
              : tt === 'timestamp_local' || tt === 'timestamp_utc'
                ? 'timestamp without time zone'
                : tt === 'date'
                  ? 'date'
                  : 'bigint';
          const catalog = {
            columns: [
              { schema: 'public', table: 'events', column: 'id', dataType: 'integer' },
              {
                schema: 'public',
                table: 'events',
                column: col,
                dataType: sqlType,
              },
            ],
            tables: [
              {
                schema: 'public',
                table: 'events',
                kind: 'r' as const,
                rlsEnabled: false,
                rlsForced: false,
                uniqueKeys: [['id']],
              },
            ],
          };
          const loaded = parseSemanticLayer(JSON.stringify(layerObj), catalog);
          const vr = await validateRequest(
            q({
              metrics: ['event_count'],
              timeGrain: grain,
              timeRange: { type: 'absolute', token: null, n: null, from: '2026-01-01', to: '2026-12-31' },
            }),
            loaded,
            async () => ({ open: true }),
            clock,
          );
          if (!('ok' in vr)) throw new Error(JSON.stringify(vr));
          const compiled = compile(vr.ok, loaded, { maxRows: 500 });
          const res = await pool.query<[string, number]>({
            text: compiled.sql,
            values: compiled.params,
            rowMode: 'array',
          });
          const actual = res.rows.map(([d, n]) => [String(d).slice(0, 10), Number(n)]);
          expect(actual, `${tz} ${grain} ${tt}`).toEqual(expected);
        }
      }
    }
  });

  it('CASE vs FILTER equivalence: 300 random demo requests produce identical rows', async () => {
    const colRes = await demoReader.query<{ schema: string; table: string; column: string; dataType: string }>(
      postgresDialect.catalogQueries.columns,
      [['ops']],
    );
    const tblRes = await demoReader.query<{
      schema: string;
      table: string;
      kind: 'r' | 'p' | 'v' | 'm' | 'f';
      rlsEnabled: boolean;
      rlsForced: boolean;
      uniqueKeys: string[][];
    }>(postgresDialect.catalogQueries.tables, [['ops']]);
    const L: LoadedLayer = parseSemanticLayer(DEMO_LAYER_TEXT, { columns: colRes.rows, tables: tblRes.rows });

    const rand = mulberry32(9001);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const metricNames = Object.keys(L.layer.metrics);
    const tokens = ['this_month', 'last_month', 'this_quarter', 'this_year', 'last_year'] as const;
    const krishiId = TENANTS[0]!.id;

    let checked = 0;
    for (let i = 0; i < 300; i++) {
      const m1 = pick(metricNames);
      const base = L.layer.metrics[m1]!.type === 'aggregate' ? L.layer.metrics[m1]!.entity : 'flights';
      const sameEntityMetrics = metricNames.filter((m) => {
        const x = L.layer.metrics[m]!;
        return x.timeBased && (x.type === 'aggregate' ? x.entity === base : m1 === m);
      });
      if (sameEntityMetrics.length === 0) continue;
      const metrics = sameEntityMetrics.slice(0, rand() < 0.5 ? 2 : 1);
      const reach = [...(L.reachable.get(base) ?? [])];
      const dims = reach.length && rand() < 0.6 ? [pick(reach)] : [];
      const cmp = rand() < 0.4 ? ({ type: 'previous_period' } as const) : null;
      const query = q({
        metrics,
        dimensions: dims,
        timeRange: { type: 'relative', token: pick(tokens), n: null, from: null, to: null },
        timeGrain: cmp ? null : rand() < 0.3 ? 'month' : null,
        compare: cmp,
      });
      const vr = await validateRequest(query, L, async () => ({ open: true }), CLOCK);
      if (!('ok' in vr)) continue;

      const cFilter = compile(vr.ok, L, { maxRows: 500, dialect: postgresDialect });
      const cCase = compile(vr.ok, L, { maxRows: 500, dialect: postgresCaseDialect });
      const runOne = async (sql: string, params: unknown[]) => {
        const client = await demoReader.connect();
        try {
          await client.query('BEGIN READ ONLY');
          await client.query("SELECT set_config('app.tenant', $1, true)", [krishiId]);
          const r = await client.query({ text: sql, values: params, rowMode: 'array' });
          await client.query('COMMIT');
          return r.rows;
        } finally {
          client.release();
        }
      };
      const [r1, r2] = await Promise.all([runOne(cFilter.sql, cFilter.params), runOne(cCase.sql, cCase.params)]);
      expect(r2).toEqual(r1);
      checked++;
    }
    expect(checked).toBeGreaterThan(200);
  });

  it('week and fiscal truncation in SQL matches TypeScript for every day of 2024–2026', async () => {
    const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
    const dates: Temporal.PlainDate[] = [];
    for (
      let d = Temporal.PlainDate.from('2024-01-01');
      Temporal.PlainDate.compare(d, Temporal.PlainDate.from('2026-12-31')) <= 0;
      d = d.add({ days: 1 })
    ) {
      dates.push(d);
    }

    for (const weekStart of weekdays) {
      const expr = postgresDialect.truncate('week', 'd::timestamp', {
        timezone: 'UTC',
        weekStart,
        fiscalYearStartMonth: 1,
        fiscalYearLabel: 'start_end',
      });
      const res = await pool.query<[string, string]>({
        text: `SELECT d::date::text, (${expr})::text FROM generate_series('2024-01-01'::date, '2026-12-31'::date, '1 day') AS g(d) ORDER BY 1`,
        rowMode: 'array',
      });
      expect(res.rows.length).toBe(dates.length);
      for (let i = 0; i < dates.length; i++) {
        expect(res.rows[i]![1]).toBe(truncateTs(dates[i]!, 'week', weekStart, 1));
      }
    }

    for (let s = 1; s <= 12; s++) {
      for (const grain of ['fiscal_quarter', 'fiscal_year'] as const) {
        const expr = postgresDialect.truncate(grain, 'd::timestamp', {
          timezone: 'UTC',
          weekStart: 'monday',
          fiscalYearStartMonth: s,
          fiscalYearLabel: 'start_end',
        });
        const res = await pool.query<[string, string]>({
          text: `SELECT d::date::text, (${expr})::text FROM generate_series('2024-01-01'::date, '2026-12-31'::date, '1 day') AS g(d) ORDER BY 1`,
          rowMode: 'array',
        });
        for (let i = 0; i < dates.length; i++) {
          expect(res.rows[i]![1], `s=${s} ${grain} ${dates[i]}`).toBe(truncateTs(dates[i]!, grain, 'monday', s));
        }
      }
    }
  });
});
