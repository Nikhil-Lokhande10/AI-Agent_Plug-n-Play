import type { Dataset } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { CalcRefusal, columnStat, convertValue, evaluate } from '../src/compute.js';
import { aggregate, join, pivot } from '../src/datasets.js';
import { type Expr, format } from '../src/index.js';
import { executor, sales, stores } from './fixtures.js';

const n = (num: number): Expr => ({ num });
const fn = (f: string, ...args: Expr[]) => ({ fn: f, args }) as Expr;
const refusal = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(CalcRefusal);
    return (e as CalcRefusal).problem.detail;
  }
  throw new Error('expected a refusal');
};
const refusalAsync = async (p: Promise<unknown>) => {
  const e = await p.catch((x: unknown) => x);
  expect(e).toBeInstanceOf(CalcRefusal);
  return (e as CalcRefusal).problem.detail;
};

describe('calculate: the model writes the tree, the code computes (FR-CALC-01)', () => {
  it('arithmetic, percentages, growth and rounding', () => {
    expect(evaluate(fn('add', n(1), n(2), n(3.5))).value).toBe(6.5);
    expect(evaluate(fn('percent_of', n(18), n(240000))).value).toBe(43200);
    expect(evaluate(fn('percent_change', n(80), n(100))).value).toBe(25);
    expect(evaluate(fn('percent_change', n(-50), n(-25))).value).toBe(50);
    expect(evaluate(fn('round', fn('cagr', n(100), n(200), n(5)), n(2))).value).toBe(14.87);
    expect(evaluate(fn('div', fn('sub', n(10), n(4)), n(3))).value).toBe(2);
    expect(evaluate(fn('max', n(3), fn('neg', n(-7)), fn('abs', n(-2)))).value).toBe(7);
    expect(evaluate(fn('sqrt', fn('pow', n(3), n(2)))).value).toBe(3);
    expect(evaluate(fn('min', n(3), n(1))).functions).toEqual(['min']);
  });

  it('unit conversion within a kind, never across', () => {
    expect(evaluate({ convert: n(2.5), from: 'ha', to: 'acre' }).value).toBeCloseTo(6.1776, 4);
    expect(evaluate({ convert: n(2.5), from: 'ha', to: 'acre' }).unit).toBe('acre');
    expect(convertValue(90, 'min', 'h')).toBe(1.5);
    expect(convertValue(1, 'quintal', 'kg')).toBe(100);
    expect(refusal(() => convertValue(1, 'km', 'kg'))).toMatch(/different things/);
  });

  it('refuses what has no meaningful answer', () => {
    expect(refusal(() => evaluate(fn('div', n(1), n(0))))).toMatch(/divide by zero/);
    expect(refusal(() => evaluate(fn('percent_change', n(0), n(5))))).toMatch(/from zero/);
    expect(refusal(() => evaluate(fn('cagr', n(-1), n(5), n(2))))).toMatch(/positive/);
    expect(refusal(() => evaluate(fn('sqrt', n(-4))))).toMatch(/square root/);
    expect(refusal(() => evaluate(fn('pow', n(10), n(400))))).toMatch(/finite/);
    expect(refusal(() => evaluate(fn('sub', n(1))))).toMatch(/takes 2 values/);
    expect(refusal(() => evaluate(fn('round', n(1.234), n(1.5))))).toMatch(/whole number/);
    let deep: Expr = n(1);
    for (let i = 0; i < 20; i++) deep = fn('neg', deep);
    expect(refusal(() => evaluate(deep))).toMatch(/too long/);
  });

  it('formats in the tenant locale', () => {
    expect(format(123456.7, '₹', 'en-IN', 2)).toBe('₹1,23,456.70');
    expect(format(123456.7, '$', 'en-US', 2)).toBe('$123,456.70');
    expect(format(12.5, '%', 'en-US', 1)).toBe('12.5%');
    expect(format(6.17762, 'acre', 'en-GB')).toBe('6.1776 acre');
  });
});

describe('column statistics', () => {
  const stat = (column: string, s: Parameters<typeof columnStat>[0]['stat'], p: number | null = null) =>
    columnStat({ dataset: sales, column, stat: s, p });

  it('computes over non-null numbers only', () => {
    expect(stat('revenue', 'count')).toEqual({ value: 5, unit: null, n: 5 });
    expect(stat('revenue', 'sum').value).toBe(4790);
    expect(stat('revenue', 'mean').value).toBe(958);
    expect(stat('revenue', 'median').value).toBe(1000);
    expect(stat('revenue', 'percentile', 90).value).toBeCloseTo(1344, 6);
    expect(stat('revenue', 'min').value).toBe(500);
    expect(stat('revenue', 'max')).toEqual({ value: 1440, unit: '$', n: 5 });
    expect(stat('orders', 'stddev').value).toBeCloseTo(5.6095, 4); // sample standard deviation
  });

  it('growth and CAGR go from the earliest to the latest period, one value per period', () => {
    // Two stores per month: comparing the first and last rows would mix stores, so it is refused.
    expect(refusal(() => stat('orders', 'growth'))).toMatch(/several values per period/);
    const north = { ...sales, rows: sales.rows.filter((r) => r[1] === 'North') };
    const g = columnStat({ dataset: north, column: 'revenue', stat: 'growth', p: null });
    expect(g).toEqual({ value: 44, unit: '%', n: 3 });
    const c = columnStat({ dataset: north, column: 'revenue', stat: 'cagr', p: null });
    expect(c.value).toBeCloseTo(((1440 / 1000) ** (365.25 / 365) - 1) * 100, 6);
  });

  it('refuses cut-off data, wrong columns and impossible statistics', () => {
    expect(
      refusal(() => columnStat({ dataset: { ...sales, truncated: true }, column: 'revenue', stat: 'sum', p: null })),
    ).toMatch(/cut off/);
    expect(refusal(() => stat('profit', 'sum'))).toMatch(/no column "profit".*month, store, revenue, orders/);
    expect(refusal(() => stat('store', 'sum'))).toMatch(/not a number column/);
    expect(refusal(() => stat('revenue', 'percentile'))).toMatch(/Which percentile/);
    const noTime = {
      ...sales,
      columns: sales.columns.map((c) => (c.kind === 'period' ? { ...c, kind: 'dimension' as const } : c)),
    };
    expect(refusal(() => columnStat({ dataset: noTime, column: 'revenue', stat: 'growth', p: null }))).toMatch(
      /over time/,
    );
    const empty = { ...sales, rows: [] };
    expect(refusal(() => columnStat({ dataset: empty, column: 'revenue', stat: 'sum', p: null }))).toMatch(/no values/);
  });
});

describe('dataset operations in the executor (FR-CALC-02)', () => {
  it('aggregate groups and totals', async () => {
    const ds = await aggregate(
      {
        dataset: sales,
        groupBy: ['store'],
        measures: [
          { column: 'revenue', agg: 'sum' },
          { column: 'orders', agg: 'count' },
        ],
      },
      executor,
    );
    expect(ds.columns.map((c) => [c.key, c.label, c.unit])).toEqual([
      ['store', 'Store', null],
      ['revenue__sum', 'Total revenue', '$'],
      ['orders__count', 'Count of orders', null],
    ]);
    expect(ds.rows).toEqual([
      ['North', 3640, 3],
      ['South', 1150, 3],
    ]);
    const all = await aggregate(
      { dataset: sales, groupBy: [], measures: [{ column: 'revenue', agg: 'avg' }] },
      executor,
    );
    expect(all.rows).toEqual([[958]]);
    expect(ds.id).toMatch(/^ds_calc_/);
  });

  it('pivot turns values into columns', async () => {
    const ds = await pivot(
      { dataset: sales, rows: 'month', columns: 'store', values: 'revenue', agg: 'sum' },
      executor,
    );
    expect(ds.columns.map((c) => c.label)).toEqual(['Month', 'North', 'South']);
    expect(ds.rows).toEqual([
      ['2025-01-01', 1000, 500],
      ['2025-07-01', 1200, 650],
      ['2026-01-01', 1440, null],
    ]);
    expect(
      await refusalAsync(
        pivot({ dataset: sales, rows: 'month', columns: 'revenue', values: 'orders', agg: 'sum' }, executor),
      ),
    ).toMatch(/holds numbers/);
    const wide = { ...sales, rows: Array.from({ length: 21 }, (_, i) => ['2025-01-01', `S${i}`, i, i]) };
    expect(
      await refusalAsync(
        pivot({ dataset: wide, rows: 'month', columns: 'store', values: 'revenue', agg: 'sum' }, executor),
      ),
    ).toMatch(/at most 20/);
  });

  it('join matches on shared columns and renames clashes', async () => {
    const north = { ...sales, rows: sales.rows.filter((r) => r[0] === '2025-01-01') };
    const inner = await join({ left: north, right: stores, on: ['store'], how: 'inner' }, executor);
    expect(inner.columns.map((c) => c.key)).toEqual(['month', 'store', 'revenue', 'orders', 'region', 'orders_2']);
    expect(inner.rows).toEqual([
      ['2025-01-01', 'North', 1000, 10, 'Upland', 40],
      ['2025-01-01', 'South', 500, 4, 'Coast', 20],
    ]);
    const left = await join({ left: stores, right: north, on: ['store'], how: 'left' }, executor);
    expect(left.rows.find((r) => r[0] === 'East')).toEqual(['East', 'Coast', 5, null, null, null]);
    const wrongType = {
      ...stores,
      columns: stores.columns.map((c) => (c.key === 'store' ? { ...c, dataType: 'number' as const } : c)),
    };
    expect(await refusalAsync(join({ left: sales, right: wrongType, on: ['store'], how: 'inner' }, executor))).toMatch(
      /different types/,
    );
  });

  it('keys, labels and values never reach SQL text', async () => {
    const seen: string[] = [];
    const spy = {
      query: (q: Parameters<typeof executor.query>[0]) => {
        seen.push(q.sql);
        return executor.query(q);
      },
    };
    const hostile = {
      ...sales,
      columns: sales.columns.map((c) => ({ ...c, key: `${c.key}"; DROP`, label: `${c.label}') --` })),
      rows: sales.rows.map((r) => [r[0], `${r[1]}'; SELECT 1 --`, r[2], r[3]]) as Dataset['rows'],
    };
    await aggregate(
      { dataset: hostile, groupBy: ['store"; DROP'], measures: [{ column: 'revenue"; DROP', agg: 'sum' }] },
      spy,
    );
    await pivot(
      { dataset: hostile, rows: 'month"; DROP', columns: 'store"; DROP', values: 'revenue"; DROP', agg: 'max' },
      spy,
    );
    expect(seen).toHaveLength(2);
    for (const sql of seen) {
      expect(sql).toMatch(/^SELECT [c0-9, ()a-z.]+ FROM t( GROUP BY [0-9, ]+ ORDER BY [0-9, ]+)?$/);
      expect(sql).not.toMatch(/DROP|'|--/);
    }
  });

  it('refuses cut-off data and runs nothing without the executor', async () => {
    expect(
      await refusalAsync(
        aggregate(
          { dataset: { ...sales, truncated: true }, groupBy: [], measures: [{ column: 'revenue', agg: 'sum' }] },
          executor,
        ),
      ),
    ).toMatch(/cut off/);
    await expect(
      aggregate({ dataset: sales, groupBy: [], measures: [{ column: 'revenue', agg: 'sum' }] }),
    ).rejects.toMatchObject({
      code: 'PACK_INVALID',
    });
  });
});
