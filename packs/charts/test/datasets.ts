import type { CellValue, Column, Dataset, OrderBy } from '@wingman/shared';

const dim = (key: string, label: string): Column => ({
  key,
  label,
  kind: 'dimension',
  dataType: 'string',
  unit: null,
  decimals: null,
});
export const district = dim('district', 'District');
export const crop = dim('crop', 'Crop');
export const period: Column = {
  key: 'period',
  label: 'Month',
  kind: 'period',
  dataType: 'date',
  unit: null,
  decimals: null,
};
export const hours: Column = {
  key: 'flight_hours',
  label: 'Flight hours',
  kind: 'measure',
  dataType: 'number',
  unit: 'h',
  decimals: 1,
};
export const area: Column = { ...hours, key: 'area_sprayed', label: 'Area sprayed', unit: 'ha' };
export const utilisation: Column = { ...hours, key: 'utilisation', label: 'Utilisation', unit: '%' };

export function ds(columns: Column[], rows: CellValue[][], orderBy: OrderBy | null = null): Dataset {
  return { id: 'ds_test', columns, rows, rowCount: rows.length, truncated: false, meta: { grain: null, orderBy } };
}

const months = ['2026-08-01', '2026-09-01', '2026-10-01'];
export const names = (n: number) => Array.from({ length: n }, (_, i) => `D${i + 1}`);

/** One dataset per row of the 01 §15 rule table. */
export const RULE_ROWS = {
  kpi: ds([hours], [[123.4]]),
  line: ds(
    [period, hours],
    months.map((m, i) => [m, 10 + i]),
  ),
  multiLine: ds(
    [period, district, hours],
    months.flatMap((m) => names(3).map((d, i) => [m, d, i])),
  ),
  multiLineTooMany: ds(
    [period, district, hours],
    names(7).map((d, i) => [months[0]!, d, i]),
  ),
  bar: ds(
    [district, hours],
    names(5).map((d, i) => [d, 50 - i]),
  ),
  barTooMany: ds(
    [district, hours],
    names(26).map((d, i) => [d, i]),
  ),
  grouped: ds(
    [district, crop, hours],
    names(4).flatMap((d) => ['Wheat', 'Rice'].map((c, i) => [d, c, i])),
  ),
  twoMeasures: ds(
    [district, hours, area],
    names(3).map((d, i) => [d, i, i * 2]),
  ),
} satisfies Record<string, Dataset>;
