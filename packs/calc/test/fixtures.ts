import { DEFAULT_LIMITS, runQuery } from '@wingman/executor';
import type { ExecutorHandle } from '@wingman/pack-kit';
import type { Dataset } from '@wingman/shared';

/** The real executor engine in-process (no socket): the same locked DuckDB the container runs. */
export const executor: ExecutorHandle = {
  query: (q) => runQuery({ op: 'query', ...q }, DEFAULT_LIMITS),
};

const col = (
  key: string,
  label: string,
  kind: 'dimension' | 'period' | 'measure',
  dataType: 'string' | 'number' | 'date',
  unit: string | null = null,
  decimals: number | null = null,
) => ({
  key,
  label,
  kind,
  dataType,
  unit,
  decimals,
});

/** Revenue by store and month, ordered as the SQL pack would return it. */
export const sales: Dataset = {
  id: 'ds_sales',
  columns: [
    col('month', 'Month', 'period', 'date'),
    col('store', 'Store', 'dimension', 'string'),
    col('revenue', 'Revenue', 'measure', 'number', '$', 2),
    col('orders', 'Orders', 'measure', 'number', null, 0),
  ],
  rows: [
    ['2025-01-01', 'North', 1000, 10],
    ['2025-01-01', 'South', 500, 4],
    ['2025-07-01', 'North', 1200, 12],
    ['2025-07-01', 'South', 650, 5],
    ['2026-01-01', 'North', 1440, 15],
    ['2026-01-01', 'South', null, 0],
  ],
  rowCount: 6,
  truncated: false,
  meta: { grain: 'month', orderBy: null },
};

/** Store attributes, to join on `store`. */
export const stores: Dataset = {
  id: 'ds_stores',
  columns: [
    col('store', 'Store', 'dimension', 'string'),
    col('region', 'Region', 'dimension', 'string'),
    col('orders', 'Orders target', 'measure', 'number', null, 0),
  ],
  rows: [
    ['North', 'Upland', 40],
    ['South', 'Coast', 20],
    ['East', 'Coast', 5],
  ],
  rowCount: 3,
  truncated: false,
  meta: { grain: null, orderBy: null },
};
