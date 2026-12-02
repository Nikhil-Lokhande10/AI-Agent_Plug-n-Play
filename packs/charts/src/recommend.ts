import type { Column, Dataset } from '@wingman/shared';

export const VEGA_LITE_SCHEMA = 'https://vega.github.io/schema/vega-lite/v6.json';
const MAX_SERIES = 6;
const MAX_BARS = 25;

type FieldType = 'nominal' | 'quantitative' | 'temporal';
interface FieldDef {
  field: string;
  type: FieldType;
  title: string;
  axis?: { format: string };
  sort?: '-x' | null;
}
export interface ChartLayer {
  mark: { type: 'line'; point: true } | { type: 'bar' };
  encoding: Record<string, FieldDef | { datum: string }>;
}
export type ChartSpec =
  | {
      $schema: string;
      data: { name: 'dataset' };
      width: 'container';
      mark: { type: 'line'; point: true } | { type: 'bar' };
      encoding: Record<string, FieldDef>;
    }
  | {
      $schema: string;
      data: { name: 'dataset' };
      width: 'container';
      layer: ChartLayer[];
    };

const TYPE_OF: Record<Column['kind'], FieldType> = {
  dimension: 'nominal',
  period: 'temporal',
  measure: 'quantitative',
};

function field(c: Column): FieldDef {
  const def: FieldDef = { field: c.key, type: TYPE_OF[c.kind], title: c.unit ? `${c.label} (${c.unit})` : c.label };
  if (c.unit === '%') def.axis = { format: '.1f' };
  return def;
}

function distinct(ds: Dataset, c: Column): number {
  const i = ds.columns.indexOf(c);
  return new Set(ds.rows.map((r) => r[i])).size;
}

const spec = (mark: ChartLayer['mark'], encoding: Record<string, FieldDef>): ChartSpec => ({
  $schema: VEGA_LITE_SCHEMA,
  data: { name: 'dataset' },
  width: 'container',
  mark,
  encoding,
});

/** 01 §15 + 11 §6.5: pick a chart from the dataset's shape, or null when a KPI or table is clearer. */
export function recommendChart(ds: Dataset): ChartSpec | null {
  const of = (k: Column['kind']) => ds.columns.filter((c) => c.kind === k);
  const [measures, dims, periods] = [of('measure'), of('dimension'), of('period')];
  const [m] = measures;
  const [d1, d2] = dims;
  const [p] = periods;

  if (
    d1 &&
    dims.length === 1 &&
    periods.length === 0 &&
    measures.length === 3 &&
    measures[1]!.key === `${m!.key}__previous` &&
    measures[2]!.key === `${m!.key}__change`
  ) {
    if (ds.rows.length === 0 || ds.rows.length > 12) return null;
    const prev = measures[1]!;
    return {
      $schema: VEGA_LITE_SCHEMA,
      data: { name: 'dataset' },
      width: 'container',
      layer: [
        {
          mark: { type: 'bar' },
          encoding: { x: field(d1), y: field(m!), xOffset: { datum: m!.label }, color: { datum: m!.label } },
        },
        {
          mark: { type: 'bar' },
          encoding: { x: field(d1), y: field(prev), xOffset: { datum: prev.label }, color: { datum: prev.label } },
        },
      ],
    };
  }

  if (!m || measures.length > 1 || ds.rows.length === 0) return null;

  if (p && periods.length === 1) {
    if (dims.length === 0)
      return ds.rows.length >= 2 ? spec({ type: 'line', point: true }, { x: field(p), y: field(m) }) : null;
    if (d1 && dims.length === 1 && distinct(ds, d1) <= MAX_SERIES)
      return spec({ type: 'line', point: true }, { x: field(p), y: field(m), color: field(d1) });
    return null;
  }
  if (periods.length > 0) return null;
  if (d1 && dims.length === 1) {
    if (ds.rows.length > MAX_BARS) return null;
    const o = ds.meta.orderBy;
    const sort = o && (o.direction === 'asc' || o.by === 'dimension') ? null : '-x';
    return spec({ type: 'bar' }, { y: { ...field(d1), sort }, x: field(m) });
  }
  if (d1 && d2 && dims.length === 2 && distinct(ds, d2) <= MAX_SERIES)
    return spec({ type: 'bar' }, { x: field(d1), y: field(m), color: field(d2), xOffset: field(d2) });
  return null;
}
