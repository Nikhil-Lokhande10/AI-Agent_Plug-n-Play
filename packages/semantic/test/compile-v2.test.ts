import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mulberry32 } from '@wingman/demo';
import { type Catalog, createAjv, fixedClock } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import {
  approveLayer,
  type CompareType,
  compile,
  compileVerifyUnique,
  consistencyProblems,
  type LoadedLayer,
  type PlannerQuery,
  padOutput,
  parseSemanticLayer,
  postgresCaseDialect,
  postgresDialect,
  type SemanticLayer,
  type TimeColumnType,
  validateRequest,
  withoutDisabledJoins,
} from '../src/index.js';
import { CLOCK, demoLayer, krishiValues, mutatedLayer, q, rel } from './helpers.js';

const root = join(import.meta.dirname, '..', '..', '..');
const plannerSchema = JSON.parse(
  readFileSync(join(root, 'packs', 'sql', 'schemas', 'planner-output.json'), 'utf8'),
) as Record<string, unknown>;

function v2Fixture(
  opts: {
    timeType?: TimeColumnType;
    timezone?: string;
    weekStart?: SemanticLayer['calendar']['weekStart'];
    fiscalStart?: number;
    fiscalLabel?: 'start_end' | 'end_year';
  } = {},
): LoadedLayer {
  const timeType = opts.timeType ?? 'timestamptz';
  const sqlTimeType =
    timeType === 'timestamptz'
      ? 'timestamp with time zone'
      : timeType === 'timestamp_local' || timeType === 'timestamp_utc'
        ? 'timestamp without time zone'
        : timeType === 'date'
          ? 'date'
          : 'bigint';
  const catalog: Catalog = {
    columns: [
      { schema: 'shop', table: 'orders', column: 'id', dataType: 'bigint' },
      { schema: 'shop', table: 'orders', column: 'org_id', dataType: 'bigint' },
      { schema: 'shop', table: 'orders', column: 'product_id', dataType: 'bigint' },
      { schema: 'shop', table: 'orders', column: 'customer_id', dataType: 'bigint' },
      { schema: 'shop', table: 'orders', column: 'store_id', dataType: 'bigint' },
      { schema: 'shop', table: 'orders', column: 'occurred', dataType: sqlTimeType },
      { schema: 'shop', table: 'orders', column: 'amount', dataType: 'numeric' },
      { schema: 'shop', table: 'orders', column: 'discount', dataType: 'numeric' },
      { schema: 'shop', table: 'orders', column: 'status_code', dataType: 'integer' },
      { schema: 'shop', table: 'orders', column: 'notes', dataType: 'text' },
      { schema: 'shop', table: 'customers', column: 'id', dataType: 'bigint' },
      { schema: 'shop', table: 'customers', column: 'address_id', dataType: 'bigint' },
      { schema: 'shop', table: 'customers', column: 'deleted_at', dataType: 'timestamp with time zone' },
      { schema: 'shop', table: 'stores', column: 'id', dataType: 'bigint' },
      { schema: 'shop', table: 'stores', column: 'address_id', dataType: 'bigint' },
      { schema: 'shop', table: 'address', column: 'id', dataType: 'bigint' },
      { schema: 'shop', table: 'address', column: 'city', dataType: 'text' },
      { schema: 'shop', table: 'products', column: 'org_id', dataType: 'bigint' },
      { schema: 'shop', table: 'products', column: 'product_id', dataType: 'bigint' },
      { schema: 'shop', table: 'products', column: 'sku', dataType: 'text' },
      { schema: 'shop', table: 'customer_tags', column: 'customer_id', dataType: 'bigint' },
      { schema: 'shop', table: 'customer_tags', column: 'tier', dataType: 'text' },
    ],
    tables: [
      { schema: 'shop', table: 'orders', kind: 'r', rlsEnabled: false, rlsForced: false, uniqueKeys: [['id']] },
      { schema: 'shop', table: 'customers', kind: 'r', rlsEnabled: false, rlsForced: false, uniqueKeys: [['id']] },
      { schema: 'shop', table: 'stores', kind: 'r', rlsEnabled: false, rlsForced: false, uniqueKeys: [['id']] },
      { schema: 'shop', table: 'address', kind: 'r', rlsEnabled: false, rlsForced: false, uniqueKeys: [['id']] },
      {
        schema: 'shop',
        table: 'products',
        kind: 'r',
        rlsEnabled: false,
        rlsForced: false,
        uniqueKeys: [['org_id', 'product_id']],
      },
      {
        schema: 'shop',
        table: 'customer_tags',
        kind: 'r',
        rlsEnabled: false,
        rlsForced: false,
        uniqueKeys: [],
      },
    ],
  };
  const layer = approveLayer(
    {
      schemaVersion: 2,
      id: 'shop-v2',
      version: '2026-12-02.1',
      label: 'Shop v2',
      description: 'Fixture layer covering v2 compiler features.',
      dialect: 'postgresql',
      status: 'draft',
      approvedBy: null,
      approvedAt: null,
      contentHash: null,
      calendar: {
        timezone: opts.timezone ?? 'America/New_York',
        weekStart: opts.weekStart ?? 'sunday',
        fiscalYearStartMonth: opts.fiscalStart ?? 4,
        fiscalYearLabel: opts.fiscalLabel ?? 'start_end',
      },
      tenancy: { mode: 'single' },
      entities: {
        orders: {
          table: { schema: 'shop', name: 'orders' },
          alias: 'o',
          label: 'Orders',
          description: 'Customer orders.',
          primaryKey: ['id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [],
          time: { column: 'occurred', type: timeType },
          status: 'draft',
        },
        customers: {
          table: { schema: 'shop', name: 'customers' },
          alias: 'c',
          label: 'Customers',
          description: 'Customer records.',
          primaryKey: ['id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [{ column: 'deleted_at', op: 'is_null' }],
          time: null,
          status: 'draft',
        },
        stores: {
          table: { schema: 'shop', name: 'stores' },
          alias: 's',
          label: 'Stores',
          description: 'Store records.',
          primaryKey: ['id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [],
          time: null,
          status: 'draft',
        },
        customer_address: {
          table: { schema: 'shop', name: 'address' },
          alias: 'ca',
          label: 'Customer address',
          description: 'Customer address role.',
          primaryKey: ['id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [],
          time: null,
          status: 'draft',
        },
        store_address: {
          table: { schema: 'shop', name: 'address' },
          alias: 'sa',
          label: 'Store address',
          description: 'Store address role.',
          primaryKey: ['id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [],
          time: null,
          status: 'draft',
        },
        products: {
          table: { schema: 'shop', name: 'products' },
          alias: 'pr',
          label: 'Products',
          description: 'Product catalog with composite PK.',
          primaryKey: ['org_id', 'product_id'],
          tenantScope: null,
          tenantColumn: null,
          baseFilters: [],
          time: null,
          status: 'draft',
        },
        customer_tags: {
          table: { schema: 'shop', name: 'customer_tags' },
          alias: 'ct',
          label: 'Customer tags',
          description: 'Verified-unique tier tag per customer.',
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
          name: 'orders_customers',
          from: 'orders',
          to: 'customers',
          on: [{ fromColumn: 'customer_id', toColumn: 'id' }],
          kind: 'many_to_one',
          nullable: false,
          verifyUnique: false,
          status: 'draft',
        },
        {
          name: 'orders_stores',
          from: 'orders',
          to: 'stores',
          on: [{ fromColumn: 'store_id', toColumn: 'id' }],
          kind: 'many_to_one',
          nullable: false,
          verifyUnique: false,
          status: 'draft',
        },
        {
          name: 'customers_address',
          from: 'customers',
          to: 'customer_address',
          on: [{ fromColumn: 'address_id', toColumn: 'id' }],
          kind: 'many_to_one',
          nullable: false,
          verifyUnique: false,
          status: 'draft',
        },
        {
          name: 'stores_address',
          from: 'stores',
          to: 'store_address',
          on: [{ fromColumn: 'address_id', toColumn: 'id' }],
          kind: 'many_to_one',
          nullable: false,
          verifyUnique: false,
          status: 'draft',
        },
        {
          name: 'orders_products',
          from: 'orders',
          to: 'products',
          on: [
            { fromColumn: 'org_id', toColumn: 'org_id' },
            { fromColumn: 'product_id', toColumn: 'product_id' },
          ],
          kind: 'many_to_one',
          nullable: false,
          verifyUnique: false,
          status: 'draft',
        },
        {
          name: 'customers_tags',
          from: 'customers',
          to: 'customer_tags',
          on: [{ fromColumn: 'id', toColumn: 'customer_id' }],
          kind: 'one_to_one',
          nullable: true,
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
          description: 'Total order revenue',
          synonyms: ['sales'],
          unit: '$',
          decimals: 2,
          timeBased: true,
          status: 'draft',
        },
        discount_total: {
          type: 'aggregate',
          entity: 'orders',
          agg: 'sum',
          expr: { column: 'discount' },
          label: 'Discounts',
          description: 'Total order discount',
          synonyms: [],
          unit: '$',
          decimals: 2,
          timeBased: true,
          status: 'draft',
        },
        discount_pct: {
          type: 'ratio',
          numerator: 'discount_total',
          denominator: 'revenue',
          multiplyBy: 100,
          label: 'Discount rate',
          description: 'Discount as percentage of revenue',
          synonyms: [],
          unit: '%',
          decimals: 1,
          timeBased: true,
          status: 'draft',
        },
        order_count: {
          type: 'aggregate',
          entity: 'orders',
          agg: 'count',
          expr: null,
          label: 'Order count',
          description: 'Count of orders',
          synonyms: [],
          unit: null,
          decimals: 0,
          timeBased: true,
          status: 'draft',
        },
      },
      dimensions: {
        customer_city: {
          entity: 'customer_address',
          column: 'city',
          dataType: 'string',
          label: 'Customer city',
          description: 'City of the customer',
          synonyms: [],
          sensitive: false,
          maxValuesInPrompt: 50,
          phrase: 'in {value}',
          status: 'draft',
        },
        store_city: {
          entity: 'store_address',
          column: 'city',
          dataType: 'string',
          label: 'Store city',
          description: 'City of the store',
          synonyms: [],
          sensitive: false,
          maxValuesInPrompt: 50,
          phrase: 'at store {value}',
          status: 'draft',
        },
        sku: {
          entity: 'products',
          column: 'sku',
          dataType: 'string',
          label: 'SKU',
          description: 'Product SKU',
          synonyms: [],
          sensitive: false,
          maxValuesInPrompt: 50,
          phrase: 'for SKU {value}',
          status: 'draft',
        },
        tier: {
          entity: 'customer_tags',
          column: 'tier',
          dataType: 'string',
          label: 'Tier',
          description: 'Customer tier',
          synonyms: [],
          sensitive: false,
          maxValuesInPrompt: 50,
          phrase: 'in tier {value}',
          status: 'draft',
        },
        status_code: {
          entity: 'orders',
          column: 'status_code',
          dataType: 'integer',
          label: 'Status',
          description: 'Order status code',
          synonyms: [],
          sensitive: false,
          maxValuesInPrompt: 50,
          phrase: 'with status {value}',
          valueLabels: { '1': 'Active', '0': 'Inactive' },
          status: 'draft',
        },
        notes: {
          entity: 'orders',
          column: 'notes',
          dataType: 'string',
          label: 'Notes',
          description: 'Order notes',
          synonyms: [],
          sensitive: false,
          maxValuesInPrompt: 50,
          phrase: 'with notes {value}',
          status: 'draft',
        },
      },
      examples: ['Revenue by customer city', 'Discount rate this year', 'Order count last month'],
    } as unknown as SemanticLayer,
    { by: 'test', at: '2026-12-02T00:00:00Z', all: true, today: '2026-12-02' },
  );
  return parseSemanticLayer(stringify(layer), catalog);
}

const NY_CLOCK = fixedClock('2026-11-15T10:00:00-05:00');
async function compileCase(layer: LoadedLayer, query: PlannerQuery, dialect = postgresDialect) {
  const r = await validateRequest(query, layer, async () => ({ open: true }), NY_CLOCK, 'mdy');
  if (!('ok' in r)) throw new Error(JSON.stringify(r));
  return compile(r.ok, layer, { maxRows: 1000, dialect });
}

describe('compiler v2 snapshots (11 §6.6)', () => {
  const timeTypes: TimeColumnType[] = [
    'timestamptz',
    'timestamp_local',
    'timestamp_utc',
    'date',
    'epoch_s',
    'epoch_ms',
  ];
  it.each(timeTypes)('01-06 timeType %s with month grain in America/New_York', async (tt) => {
    const c = await compileCase(
      v2Fixture({ timeType: tt }),
      q({ metrics: ['order_count'], timeGrain: 'month', timeRange: rel('this_year') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('07 week grain with Sunday start', async () => {
    const c = await compileCase(
      v2Fixture({ weekStart: 'sunday' }),
      q({ metrics: ['revenue'], timeGrain: 'week', timeRange: rel('this_month') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('08 week grain with Saturday start', async () => {
    const c = await compileCase(
      v2Fixture({ weekStart: 'saturday' }),
      q({ metrics: ['revenue'], timeGrain: 'week', timeRange: rel('this_month') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('09 fiscal_quarter with s = 4', async () => {
    const c = await compileCase(
      v2Fixture({ fiscalStart: 4 }),
      q({ metrics: ['revenue'], timeGrain: 'fiscal_quarter', timeRange: rel('this_fiscal_year') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('10 fiscal_year with s = 4', async () => {
    const c = await compileCase(
      v2Fixture({ fiscalStart: 4 }),
      q({ metrics: ['revenue'], timeGrain: 'fiscal_year', timeRange: rel('last_fiscal_year') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('11 role-entity path (customer_city over public/shop address)', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({ metrics: ['revenue'], dimensions: ['customer_city'], timeRange: rel('last_month') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('12 composite-key join', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({ metrics: ['revenue'], dimensions: ['sku'], timeRange: rel('last_month') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('13 verified-unique join', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({ metrics: ['revenue'], dimensions: ['tier'], timeRange: rel('last_month') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('14 base filter on a joined entity', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({ metrics: ['revenue'], dimensions: ['customer_city'], timeRange: rel('this_year') }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('15 is_null filter', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({
        metrics: ['order_count'],
        filters: [{ dimension: 'notes', op: 'is_null', values: [] }],
        timeRange: rel('last_month'),
      }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('16 value-label filter (label in, raw key bound)', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({
        metrics: ['order_count'],
        dimensions: ['status_code'],
        filters: [{ dimension: 'status_code', op: 'eq', values: ['Active'] }],
        timeRange: rel('last_month'),
      }),
    );
    expect(c.params).toContain('1');
    expect(c.columns[0]?.valueLabels).toEqual({ '1': 'Active', '0': 'Inactive' });
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('17 compare previous_period, no dimensions', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({ metrics: ['revenue'], timeRange: rel('this_month'), compare: { type: 'previous_period' } }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('18 compare previous_period with dimension and top-N', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({
        metrics: ['revenue'],
        dimensions: ['sku'],
        timeRange: rel('last_month'),
        compare: { type: 'previous_period' },
        orderBy: { by: 'metric', name: 'revenue', direction: 'desc' },
        limit: 5,
      }),
    );
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('19 compare same_period_last_year on a ratio metric', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({
        metrics: ['discount_pct'],
        dimensions: ['sku'],
        timeRange: rel('last_month'),
        compare: { type: 'same_period_last_year' },
      }),
    );
    expect(c.columns.find((col) => col.key === 'discount_pct__change')?.changeKind).toBe('points');
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });

  it('20 CASE path of #18 (aggregateFilter: false)', async () => {
    const c = await compileCase(
      v2Fixture(),
      q({
        metrics: ['revenue'],
        dimensions: ['sku'],
        timeRange: rel('last_month'),
        compare: { type: 'previous_period' },
        orderBy: { by: 'metric', name: 'revenue', direction: 'desc' },
        limit: 5,
      }),
      postgresCaseDialect,
    );
    expect(c.sql).not.toContain('FILTER');
    expect(c.sql).toContain('CASE WHEN');
    expect({ sql: c.sql, params: c.params }).toMatchSnapshot();
  });
});

describe('compiler v2 property test, safety, and planner schema v2 (11 §6.6, §11.1, §11.5)', () => {
  it('500 random v2 requests (compare, fiscal, all 6 time types): safe SQL, placeholders = params, layer identifiers only', async () => {
    const rand = mulberry32(4242);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const timeTypes: TimeColumnType[] = [
      'timestamptz',
      'timestamp_local',
      'timestamp_utc',
      'date',
      'epoch_s',
      'epoch_ms',
    ];
    const layers = timeTypes.map((tt) => v2Fixture({ timeType: tt }));
    const tokens = [
      'today',
      'yesterday',
      'this_week',
      'last_week',
      'this_month',
      'last_month',
      'this_fiscal_quarter',
      'last_fiscal_quarter',
      'this_fiscal_year',
      'last_fiscal_year',
    ];
    const grains = ['day', 'week', 'month', 'quarter', 'year', 'fiscal_quarter', 'fiscal_year', null] as const;
    const compares: ({ type: CompareType } | null)[] = [
      null,
      { type: 'previous_period' },
      { type: 'same_period_last_year' },
    ];
    const allowedIdents = new Set([
      'shop',
      'orders',
      'customers',
      'stores',
      'address',
      'products',
      'customer_tags',
      'id',
      'org_id',
      'product_id',
      'customer_id',
      'store_id',
      'occurred',
      'amount',
      'discount',
      'status_code',
      'notes',
      'address_id',
      'deleted_at',
      'city',
      'sku',
      'tier',
      'customer_city',
      'store_city',
      'revenue',
      'revenue__previous',
      'revenue__change',
      'discount_total',
      'discount_total__previous',
      'discount_total__change',
      'discount_pct',
      'discount_pct__previous',
      'discount_pct__change',
      'order_count',
      'order_count__previous',
      'order_count__change',
      'period',
    ]);

    let compiledCount = 0;
    for (let i = 0; i < 500; i++) {
      const layer = pick(layers);
      const metrics = [pick(['revenue', 'discount_pct', 'order_count'])];
      const dims = rand() < 0.6 ? [pick(['customer_city', 'store_city', 'sku', 'tier', 'status_code'])] : [];
      const cmp = pick(compares);
      const timeGrain = cmp ? null : pick(grains);
      const filters: PlannerQuery['filters'] =
        rand() < 0.4
          ? [
              rand() < 0.5
                ? { dimension: 'notes', op: pick(['is_null', 'is_not_null'] as const), values: [] }
                : { dimension: 'customer_city', op: 'in', values: ["x'; DROP TABLE orders--"] },
            ]
          : [];
      const query = q({
        metrics,
        dimensions: dims,
        filters,
        timeRange: rel(pick(tokens)),
        timeGrain,
        compare: cmp,
        limit: dims.length > 0 && rand() < 0.5 ? 5 : null,
      });
      const r = await validateRequest(query, layer, async () => ({ open: true }), NY_CLOCK, 'mdy');
      if (!('ok' in r)) continue;
      const c = compile(r.ok, layer, { maxRows: 1000, dialect: rand() < 0.5 ? postgresDialect : postgresCaseDialect });
      compiledCount++;
      expect(c.sql).not.toMatch(/;|--|\/\*/);
      const stripped = c.sql
        .replace(/'UTC'/g, '')
        .replace(/'(day|week|month|quarter|year)'/g, '')
        .replace(/interval '[0-9]+ (days|months)'/g, '');
      expect(stripped).not.toContain("'");
      const placeholders = new Set([...c.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
      expect(placeholders.size).toBe(c.params.length);
      expect(Math.max(0, ...placeholders)).toBe(c.params.length);
      for (const m of c.sql.matchAll(/"([A-Za-z0-9_]+)"/g)) expect(allowedIdents.has(m[1]!)).toBe(true);
    }
    expect(compiledCount).toBeGreaterThan(350);
  });

  it('SQL safety (11 §11.5): hostile value label bound as param; is_null with values repaired; bad compare rejected', async () => {
    const L = demoLayer();
    // Hostile value label containing ' and --
    const hostileLayer = mutatedLayer((y) => {
      y.dimensions.flight_status.valueLabels = { completed: "Done'; DROP TABLE ops.flights--" };
    });
    const vr = await validateRequest(
      q({
        metrics: ['flight_count'],
        filters: [{ dimension: 'flight_status', op: 'eq', values: ["Done'; DROP TABLE ops.flights--"] }],
      }),
      hostileLayer,
      krishiValues,
      CLOCK,
    );
    if (!('ok' in vr)) throw new Error(JSON.stringify(vr));
    const compiled = compile(vr.ok, hostileLayer, { maxRows: 100 });
    expect(compiled.sql).not.toContain('DROP TABLE');
    expect(compiled.params).toContain('completed');

    // is_null with non-empty values -> consistencyProblems & validateRequest repair
    const badNull = padOutput({
      kind: 'query',
      query: { metrics: ['flight_count'], filters: [{ dimension: 'district', op: 'is_null', values: ['x'] }] },
    });
    expect(consistencyProblems(badNull).length).toBeGreaterThan(0);
    expect(await validateRequest(badNull.query!, L, krishiValues, CLOCK)).toHaveProperty('repair');

    // compare with injected type string -> schema rejection
    const check = createAjv().compile(plannerSchema);
    const badCompare = padOutput({
      kind: 'query',
      query: { metrics: ['flight_count'], compare: { type: 'previous_period; DROP TABLE' as never } },
    });
    expect(check(badCompare)).toBe(false);
  });

  it('planner schema v2 (11 §11.1): accepts every padded golden request and passes OpenAI strict-mode rules', () => {
    const check = createAjv().compile(plannerSchema);
    const golden = parse(readFileSync(join(root, 'evals', 'demo-ops.yaml'), 'utf8')) as {
      items: { id: string; expected: { request: Parameters<typeof padOutput>[0]['query'] } }[];
    };
    for (const item of golden.items) {
      const padded = padOutput({ kind: 'query', query: item.expected.request as never });
      expect(check(padded), `${item.id}: ${JSON.stringify(check.errors)}`).toBe(true);
    }

    // Every object node in planner-output.json has additionalProperties: false and all properties required
    function checkStrict(node: unknown, path: string) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) checkStrict(node[i], `${path}[${i}]`);
        return;
      }
      const obj = node as Record<string, unknown>;
      if (obj.type === 'object' && obj.properties && typeof obj.properties === 'object') {
        expect(obj.additionalProperties, `${path}.additionalProperties`).toBe(false);
        const props = Object.keys(obj.properties);
        const req = (obj.required as string[] | undefined) ?? [];
        for (const p of props) expect(req, `${path}.required missing ${p}`).toContain(p);
      }
      for (const [k, v] of Object.entries(obj)) checkStrict(v, `${path}.${k}`);
    }
    checkStrict(plannerSchema, '$');
  });

  it('withoutDisabledJoins removes the join and marks previously reachable dimensions unavailable', async () => {
    const L = v2Fixture();
    const checkSql = compileVerifyUnique(L, 'customers_tags');
    expect(checkSql.sql).toContain('GROUP BY ct."customer_id"');
    expect(checkSql.sql).toContain('HAVING COUNT(*) > 1');
    const restricted = withoutDisabledJoins(L, new Set(['customers_tags']));
    expect(restricted.reachable.get('orders')?.has('tier')).toBe(false);
    const res = await validateRequest(
      q({ metrics: ['revenue'], dimensions: ['tier'] }),
      restricted,
      async () => ({ open: true }),
      NY_CLOCK,
    );
    expect(res).toEqual({
      refuse: { reason: 'This needs tier, which is unavailable right now.', code: 'DIMENSION_UNREACHABLE' },
    });
  });

  it('compare validity: missing timeRange or non-null timeGrain repairs; non-time metric refuses', async () => {
    const L = demoLayer();
    expect(
      await validateRequest(
        q({ metrics: ['flight_count'], compare: { type: 'previous_period' } }),
        L,
        krishiValues,
        CLOCK,
      ),
    ).toHaveProperty('repair');
    expect(
      await validateRequest(
        q({
          metrics: ['flight_count'],
          timeRange: rel('last_month'),
          timeGrain: 'day',
          compare: { type: 'previous_period' },
        }),
        L,
        krishiValues,
        CLOCK,
      ),
    ).toHaveProperty('repair');
    expect(
      await validateRequest(
        q({
          metrics: ['active_drone_count'],
          timeRange: rel('last_month'),
          compare: { type: 'previous_period' },
        }),
        L,
        krishiValues,
        CLOCK,
      ),
    ).toHaveProperty('refuse');
  });

  it('compiles compare with KRISHI_VALUES on demoLayer cleanly', async () => {
    const L = demoLayer();
    const vr = await validateRequest(
      q({ metrics: ['flight_hours'], timeRange: rel('last_month'), compare: { type: 'previous_period' } }),
      L,
      krishiValues,
      CLOCK,
    );
    if (!('ok' in vr)) throw new Error(JSON.stringify(vr));
    const c = compile(vr.ok, L, { maxRows: 100 });
    expect(c.columns.map((x) => x.key)).toEqual(['flight_hours', 'flight_hours__previous', 'flight_hours__change']);
    expect(c.explanation).toContain('compared with 1–30 Sep 2026');
  });
});
