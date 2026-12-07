import type { PackManifest, PackModule, ToolContext, ToolHandler } from '@wingman/pack-kit';
import type { Dataset, ResultBlock, ToolResult } from '@wingman/shared';
import manifestJson from '../in.pdrl.agent/manifest.json' with { type: 'json' };
import { CalcRefusal, columnOf, columnStat, evaluate } from './compute.js';
import { aggregate, join, pivot } from './datasets.js';
import type { AggregateInput, ColumnStatsInput, Expr, JoinInput, PivotInput } from './schemas.js';

export { CalcRefusal, convertValue, evaluate } from './compute.js';
export * from './schemas.js';

// The JSON import widens literals; the loader validates the file itself (validateManifest).
export const manifest = manifestJson as unknown as PackManifest;

// A currency symbol (Unicode class Sc) goes before the number; any other unit after it (11 §3.6).
const CURRENCY = /^\p{Sc}$/u;
export function format(value: number, unit: string | null, locale: string, decimals?: number | null): string {
  const n = new Intl.NumberFormat(locale, {
    maximumFractionDigits: decimals ?? 4,
    ...(decimals != null ? { minimumFractionDigits: decimals } : {}),
  }).format(value);
  if (!unit) return n;
  if (CURRENCY.test(unit)) return `${unit}${n}`;
  return unit === '%' ? `${n}%` : `${n} ${unit}`;
}

/** A refusal from the calculation itself (divide by zero, wrong column, cut-off data) is an answer, not an error. */
const refusing =
  (op: string, f: (input: unknown, ctx: ToolContext) => Promise<ToolResult>): ToolHandler =>
  async (input, ctx) => {
    try {
      return await f(input, ctx);
    } catch (e) {
      if (!(e instanceof CalcRefusal)) throw e;
      return {
        status: 'refused',
        blocks: [{ type: 'refusal', reason: e.problem.detail ?? '' }],
        auditDetails: { op, refused: true },
      };
    }
  };

const kpi = (label: string, value: number, unit: string | null, formatted: string): ResultBlock => ({
  type: 'kpi',
  label,
  value,
  unit,
  formatted,
});

const STAT_LABEL: Record<ColumnStatsInput['stat'], string> = {
  count: 'Number of values',
  sum: 'Total',
  mean: 'Average',
  median: 'Median',
  min: 'Lowest',
  max: 'Highest',
  stddev: 'Spread (standard deviation)',
  percentile: 'Percentile',
  growth: 'Growth from first to last period',
  cagr: 'Compound annual growth rate',
};

const tableResult = (op: string, ds: Dataset, text: string): ToolResult => ({
  status: 'ok',
  blocks: [
    { type: 'text', text },
    {
      type: 'table',
      datasetId: ds.id,
      columns: ds.columns,
      rows: ds.rows,
      rowCount: ds.rowCount,
      truncated: ds.truncated,
    },
  ],
  dataset: ds,
  auditDetails: { op, columns: ds.columns.length, rowCount: ds.rowCount, truncated: ds.truncated },
});

export const tools: PackModule['tools'] = {
  calculate: refusing('calculate', async (input, ctx) => {
    const r = evaluate((input as { expression: Expr }).expression);
    const formatted = format(r.value, r.unit, ctx.locale);
    return {
      status: 'ok',
      blocks: [{ type: 'text', text: `Result: ${formatted}.` }, kpi('Result', r.value, r.unit, formatted)],
      auditDetails: { op: 'calculate', functions: r.functions },
    };
  }),

  column_stats: refusing('column_stats', async (input, ctx) => {
    const i = input as ColumnStatsInput;
    const r = columnStat(i);
    const { col } = columnOf(i.dataset, i.column);
    const decimals = r.unit === '%' ? 1 : i.stat === 'count' ? 0 : col.decimals;
    const formatted = format(r.value, r.unit, ctx.locale, decimals);
    const name = i.stat === 'percentile' ? `${i.p}th percentile` : STAT_LABEL[i.stat];
    return {
      status: 'ok',
      blocks: [
        { type: 'text', text: `${name} of ${col.label.toLowerCase()}: ${formatted} (from ${r.n} values).` },
        kpi(`${name} of ${col.label.toLowerCase()}`, r.value, r.unit, formatted),
      ],
      auditDetails: { op: 'column_stats', stat: i.stat, column: i.column, n: r.n },
    };
  }),

  aggregate: refusing('aggregate', async (input, ctx) => {
    const ds = await aggregate(input as AggregateInput, ctx.executor);
    return tableResult('aggregate', ds, `Grouped into ${ds.rowCount} rows.`);
  }),

  pivot: refusing('pivot', async (input, ctx) => {
    const ds = await pivot(input as PivotInput, ctx.executor);
    return tableResult('pivot', ds, `Pivoted into ${ds.rowCount} rows and ${ds.columns.length - 1} columns.`);
  }),

  join: refusing('join', async (input, ctx) => {
    const ds = await join(input as JoinInput, ctx.executor);
    return tableResult('join', ds, `Joined into ${ds.rowCount} rows.`);
  }),
};

export const selfTest: PackModule['selfTest'] = async (ctx) => {
  const growth = evaluate({ fn: 'percent_change', args: [{ num: 80 }, { num: 100 }] }).value;
  const km = evaluate({ convert: { num: 1 }, from: 'mi', to: 'km' }).value;
  let refused = false;
  try {
    evaluate({ fn: 'div', args: [{ num: 1 }, { num: 0 }] });
  } catch (e) {
    refused = e instanceof CalcRefusal;
  }
  const checks = [
    { name: 'percent change from 80 to 100 is 25', ok: growth === 25 },
    { name: '1 mile is 1.609344 km', ok: Math.abs(km - 1.609344) < 1e-12 },
    { name: 'division by zero is refused', ok: refused },
    { name: 'the executor is reachable when permitted', ok: ctx.executor !== undefined },
  ];
  return { ok: checks.every((c) => c.ok), checks };
};

export const calcPack: PackModule = { manifest, tools, selfTest };
