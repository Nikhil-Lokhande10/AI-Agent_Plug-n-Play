import type { Catalog } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import {
  approveLayer,
  type LoadedLayer,
  parseSemanticLayer,
  retrieveCatalog,
  type SemanticLayer,
} from '../src/index.js';
import { q } from './helpers.js';

function bigLayer(): LoadedLayer {
  const domains = [
    'sales',
    'orders',
    'inventory',
    'shipping',
    'support',
    'billing',
    'marketing',
    'procurement',
  ] as const;
  const entities: SemanticLayer['entities'] = {};
  const columns: Catalog['columns'] = [];
  const tables: Catalog['tables'] = [];
  const joins: SemanticLayer['joins'] = [];
  const metrics: SemanticLayer['metrics'] = {};
  const dimensions: SemanticLayer['dimensions'] = {};

  domains.forEach((dom, di) => {
    const tName = `${dom}_records`;
    entities[dom] = {
      table: { schema: 'biz', name: tName },
      alias: `e${di}`,
      label: dom.charAt(0).toUpperCase() + dom.slice(1),
      description: `${dom} facts`,
      primaryKey: ['id'],
      tenantScope: null,
      tenantColumn: null,
      baseFilters: [],
      time: { column: 'event_date', type: 'date' },
      status: 'draft',
    };
    tables.push({ schema: 'biz', table: tName, kind: 'r', rlsEnabled: false, rlsForced: false, uniqueKeys: [['id']] });
    columns.push(
      { schema: 'biz', table: tName, column: 'id', dataType: 'bigint' },
      { schema: 'biz', table: tName, column: 'event_date', dataType: 'date' },
      { schema: 'biz', table: tName, column: 'val', dataType: 'numeric' },
      { schema: 'biz', table: tName, column: 'qty', dataType: 'numeric' },
    );

    // 10 metrics per domain = 80 metrics total
    const words = [
      ['revenue', 'income', 'sales'],
      ['cost', 'spend', 'expense'],
      ['count', 'volume', 'number'],
      ['margin', 'profit', 'markup'],
      ['refund', 'chargeback', 'return'],
      ['discount', 'rebate', 'promo'],
      ['tax', 'duty', 'levy'],
      ['duration', 'latency', 'elapsed'],
      ['score', 'rating', 'satisfaction'],
      ['ratio_base', 'portion', 'share'],
    ] as const;
    words.forEach(([w, syn1, syn2], wi) => {
      const mName = `${dom}_${w}`;
      if (wi === 9) {
        metrics[mName] = {
          type: 'ratio',
          numerator: `${dom}_revenue`,
          denominator: `${dom}_cost`,
          multiplyBy: 100,
          label: `${dom} efficiency`,
          description: `${dom} ratio of ${w}`,
          synonyms: [`${dom} ${syn1}`, `${dom} ${syn2}`],
          unit: '%',
          decimals: 1,
          timeBased: true,
          status: 'draft',
        };
      } else {
        metrics[mName] = {
          type: 'aggregate',
          entity: dom,
          agg: wi === 2 ? 'count' : 'sum',
          expr: wi === 2 ? null : { column: wi % 2 === 0 ? 'val' : 'qty' },
          label: `${dom.charAt(0).toUpperCase() + dom.slice(1)} ${w}`,
          description: `Total ${dom} ${w} including ${syn1}`,
          synonyms: [`${dom} ${syn1}`, `${dom} ${syn2}`],
          unit: null,
          decimals: 2,
          timeBased: true,
          status: 'draft',
        };
      }
    });

    // 7 or 8 dimensions per domain -> 60 dimensions total (8*7 + 4 = 60)
    const dimCount = di < 4 ? 8 : 7;
    const dimWords = ['region', 'channel', 'tier', 'status', 'category', 'owner', 'priority', 'date_dim'] as const;
    for (let k = 0; k < dimCount; k++) {
      const dw = dimWords[k]!;
      const colName = dw === 'date_dim' ? 'event_date' : `col_${k}`;
      if (dw !== 'date_dim') columns.push({ schema: 'biz', table: tName, column: colName, dataType: 'text' });
      const dName = `${dom}_${dw}`;
      dimensions[dName] = {
        entity: dom,
        column: colName,
        dataType: dw === 'date_dim' ? 'date' : 'string',
        label: `${dom} ${dw}`,
        description: `${dom} ${dw} attribute`,
        synonyms: [`${dom} ${dw} name`],
        sensitive: dw === 'owner',
        maxValuesInPrompt: dw === 'owner' ? 0 : 20,
        phrase: `for {value}`,
        status: 'draft',
      };
    }
  });

  const layer = approveLayer(
    {
      schemaVersion: 2,
      id: 'big-biz',
      version: '2026-12-02.1',
      label: 'Big Business',
      description: '80 metrics and 60 dimensions test layer.',
      dialect: 'postgresql',
      status: 'draft',
      approvedBy: null,
      approvedAt: null,
      contentHash: null,
      calendar: { timezone: 'UTC', weekStart: 'monday', fiscalYearStartMonth: 1, fiscalYearLabel: 'start_end' },
      tenancy: { mode: 'single' },
      entities,
      joins,
      metrics,
      dimensions,
      examples: ['Sales revenue last month', 'Orders count by channel', 'Inventory cost by region'],
    } as unknown as SemanticLayer,
    { by: 'test', at: '2026-12-02T00:00:00Z', all: true, today: '2026-12-02' },
  );
  return parseSemanticLayer(JSON.stringify(layer), { columns, tables });
}

const L = bigLayer();
const CONFIG = { maxMetrics: 10, maxDimensions: 10, fullCatalogBelow: 40 };
const ALLOWED: Record<string, string[]> = {
  sales_region: ['Northland', 'Southbay', 'Sugarcane'],
  sales_owner: ['Alice Wonder', 'Bob Builder'],
  orders_channel: ['Retail', 'Wholesale', 'Marketplace'],
  inventory_tier: ['Gold', 'Platinum'],
};

describe('catalog retrieval (11 §8, §11.1)', () => {
  it('has 80 metrics and 60 dimensions, and returns everything when <= fullCatalogBelow', () => {
    expect(Object.keys(L.layer.metrics)).toHaveLength(80);
    expect(Object.keys(L.layer.dimensions)).toHaveLength(60);
    const full = retrieveCatalog({
      loaded: L,
      question: 'Sales revenue',
      previous: null,
      config: { maxMetrics: 5, maxDimensions: 5, fullCatalogBelow: 150 },
      allowedValues: ALLOWED,
    });
    expect(full.truncated).toBe(false);
    expect(full.metrics).toHaveLength(80);
    expect(full.dimensions).toHaveLength(60);
  });

  it('achieves >= 98% recall@K across 30 domain questions', () => {
    const cases: { q: string; m: string[]; d: string[] }[] = [
      { q: 'Sales revenue by sales region', m: ['sales_revenue'], d: ['sales_region'] },
      { q: 'Orders count by orders channel', m: ['orders_count'], d: ['orders_channel'] },
      { q: 'Inventory cost by inventory tier', m: ['inventory_cost'], d: ['inventory_tier'] },
      { q: 'Shipping duration by shipping status', m: ['shipping_duration'], d: ['shipping_status'] },
      { q: 'Support score by support priority', m: ['support_score'], d: ['support_priority'] },
      { q: 'Billing refund by billing category', m: ['billing_refund'], d: ['billing_category'] },
      { q: 'Marketing discount by marketing channel', m: ['marketing_discount'], d: ['marketing_channel'] },
      { q: 'Procurement tax by procurement status', m: ['procurement_tax'], d: ['procurement_status'] },
      { q: 'Sales margin by sales tier', m: ['sales_margin'], d: ['sales_tier'] },
      { q: 'Orders revenue by orders region', m: ['orders_revenue'], d: ['orders_region'] },
      { q: 'Inventory count by inventory category', m: ['inventory_count'], d: ['inventory_category'] },
      { q: 'Shipping cost by shipping region', m: ['shipping_cost'], d: ['shipping_region'] },
      { q: 'Support duration by support channel', m: ['support_duration'], d: ['support_channel'] },
      { q: 'Billing revenue by billing tier', m: ['billing_revenue'], d: ['billing_tier'] },
      { q: 'Marketing cost by marketing region', m: ['marketing_cost'], d: ['marketing_region'] },
      { q: 'Procurement spend by procurement tier', m: ['procurement_cost'], d: ['procurement_tier'] },
      { q: 'Sales income by sales channel', m: ['sales_revenue'], d: ['sales_channel'] },
      { q: 'Orders chargeback by orders status', m: ['orders_refund'], d: ['orders_status'] },
      { q: 'Inventory markup by inventory status', m: ['inventory_margin'], d: ['inventory_status'] },
      { q: 'Shipping latency by shipping channel', m: ['shipping_duration'], d: ['shipping_channel'] },
      { q: 'Support rating by support category', m: ['support_score'], d: ['support_category'] },
      { q: 'Billing rebate by billing status', m: ['billing_discount'], d: ['billing_status'] },
      { q: 'Marketing volume by marketing tier', m: ['marketing_count'], d: ['marketing_tier'] },
      { q: 'Procurement duty by procurement category', m: ['procurement_tax'], d: ['procurement_category'] },
      { q: 'Sales efficiency', m: ['sales_ratio_base', 'sales_revenue', 'sales_cost'], d: ['sales_date_dim'] },
      { q: 'Orders efficiency', m: ['orders_ratio_base', 'orders_revenue', 'orders_cost'], d: ['orders_date_dim'] },
      { q: 'Revenue in Northland', m: ['sales_revenue'], d: ['sales_region'] },
      { q: 'Sales revenue for Alice Wonder', m: ['sales_revenue'], d: ['sales_owner'] },
      { q: 'Orders count for Wholesale', m: ['orders_count'], d: ['orders_channel'] },
      { q: 'Inventory cost in Platinum', m: ['inventory_cost'], d: ['inventory_tier'] },
    ];
    let hits = 0;
    for (const c of cases) {
      const res = retrieveCatalog({
        loaded: L,
        question: c.q,
        previous: null,
        config: CONFIG,
        allowedValues: ALLOWED,
      });
      const ok = c.m.every((x) => res.metrics.includes(x)) && c.d.every((x) => res.dimensions.includes(x));
      if (ok) hits++;
    }
    expect(hits / cases.length).toBeGreaterThanOrEqual(0.98);
  });

  it('typo matching (trigram Jaccard >= 0.5) and value-hit boost (including sensitive & typos like sugercane)', () => {
    const typoMetric = retrieveCatalog({
      loaded: L,
      question: 'What is our procuerment revenu?',
      previous: null,
      config: { maxMetrics: 5, maxDimensions: 5, fullCatalogBelow: 40 },
      allowedValues: ALLOWED,
    });
    expect(typoMetric.metrics).toContain('procurement_revenue');

    // Typo in allowed value ('sugercane' -> 'Sugarcane') boosts sales_region
    const typoVal = retrieveCatalog({
      loaded: L,
      question: 'Total count for sugercane',
      previous: null,
      config: { maxMetrics: 5, maxDimensions: 5, fullCatalogBelow: 40 },
      allowedValues: ALLOWED,
    });
    expect(typoVal.dimensions).toContain('sales_region');

    // Sensitive dimension value hit boosts sales_owner without leaking it
    const sensitiveVal = retrieveCatalog({
      loaded: L,
      question: 'Orders for Alice Wonder',
      previous: null,
      config: { maxMetrics: 5, maxDimensions: 3, fullCatalogBelow: 40 },
      allowedValues: ALLOWED,
    });
    expect(sensitiveVal.dimensions).toContain('sales_owner');
  });

  it('always-included rules and determinism', () => {
    const prev = q({
      metrics: ['procurement_tax'],
      dimensions: ['procurement_category'],
      filters: [{ dimension: 'marketing_tier', op: 'eq', values: ['A'] }],
    });
    const r1 = retrieveCatalog({
      loaded: L,
      question: 'Sales efficiency',
      previous: prev,
      config: { maxMetrics: 2, maxDimensions: 2, fullCatalogBelow: 40 },
      allowedValues: ALLOWED,
    });
    const r2 = retrieveCatalog({
      loaded: L,
      question: 'Sales efficiency',
      previous: prev,
      config: { maxMetrics: 2, maxDimensions: 2, fullCatalogBelow: 40 },
      allowedValues: ALLOWED,
    });
    expect(r1).toEqual(r2);
    expect(r1.truncated).toBe(true);
    // Previous request items
    expect(r1.metrics).toContain('procurement_tax');
    expect(r1.dimensions).toContain('procurement_category');
    expect(r1.dimensions).toContain('marketing_tier');
    // Ratio numerator/denominator + first time dim of sales
    expect(r1.metrics).toContain('sales_ratio_base');
    expect(r1.metrics).toContain('sales_revenue');
    expect(r1.metrics).toContain('sales_cost');
    expect(r1.dimensions).toContain('sales_date_dim');
  });
});
