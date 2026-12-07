import type { ExecutorHandle, ExecutorTable } from '@wingman/pack-kit';
import { type CellValue, type Column, type Dataset, sha256, WingmanError } from '@wingman/shared';
import { CalcRefusal, columnOf, wholeDataset } from './compute.js';
import type { Agg, AggregateInput, JoinInput, PivotInput } from './schemas.js';

// Dataset operations in the executor (FR-CALC-02). The SQL is built here from a fixed template; its only
// names are positional ones made here (c0, c1, …), so no dataset key or label ever enters SQL text.

const MAX_ROWS = 10_000;
const MAX_PIVOT_COLUMNS = 20;
const SQL_TYPE = { string: 'VARCHAR', number: 'DOUBLE', date: 'DATE' } as const;
const AGG_SQL: Record<Agg, (x: string) => string> = {
  sum: (x) => `sum(${x})`,
  avg: (x) => `avg(${x})`,
  min: (x) => `min(${x})`,
  max: (x) => `max(${x})`,
  count: (x) => `count(${x})`,
};
const AGG_LABEL: Record<Agg, string> = {
  sum: 'Total',
  avg: 'Average',
  min: 'Lowest',
  max: 'Highest',
  count: 'Count of',
};

function table(name: string, ds: Dataset): ExecutorTable {
  wholeDataset(ds);
  return {
    name,
    columns: ds.columns.map((c, i) => ({ name: `c${i}`, type: SQL_TYPE[c.dataType] })),
    rows: ds.rows,
  };
}

/** A dataset id that depends only on the operation and its inputs, so the tools are pure. */
const derivedId = (op: string, input: unknown) => `ds_calc_${sha256(`${op}\n${JSON.stringify(input)}`).slice(0, 24)}`;

function need(executor: ExecutorHandle | undefined): ExecutorHandle {
  if (!executor) throw new WingmanError('PACK_INVALID', 'the calc pack needs the executor permission');
  return executor;
}

function dataset(id: string, columns: Column[], rows: CellValue[][], truncated: boolean): Dataset {
  return { id, columns, rows, rowCount: rows.length, truncated, meta: { grain: null, orderBy: null } };
}

function measureColumn(src: Column, agg: Agg, key: string): Column {
  return {
    key,
    label: `${AGG_LABEL[agg]} ${src.label.charAt(0).toLowerCase()}${src.label.slice(1)}`,
    kind: 'measure',
    dataType: 'number',
    unit: agg === 'count' ? null : src.unit,
    decimals: agg === 'count' ? 0 : agg === 'avg' ? Math.max(src.decimals ?? 0, 1) : src.decimals,
  };
}

/** Group a dataset by up to three columns and aggregate up to five measures. */
export async function aggregate(input: AggregateInput, executor?: ExecutorHandle): Promise<Dataset> {
  const ds = input.dataset;
  const groups = input.groupBy.map((k) => columnOf(ds, k));
  const measures = input.measures.map((m) => ({
    ...m,
    ...columnOf(ds, m.column, m.agg === 'count' ? undefined : 'measure'),
  }));
  const select = [...groups.map((g) => `c${g.i}`), ...measures.map((m) => AGG_SQL[m.agg](`c${m.i}`))];
  const order = groups.map((_, j) => String(j + 1)).join(', ');
  const sql = `SELECT ${select.join(', ')} FROM t${groups.length ? ` GROUP BY ${order} ORDER BY ${order}` : ''}`;
  const r = await need(executor).query({ tables: [table('t', ds)], sql, maxRows: MAX_ROWS });
  const columns = [
    ...groups.map((g) => g.col),
    ...measures.map((m) => measureColumn(m.col, m.agg, `${m.col.key}__${m.agg}`)),
  ];
  return dataset(derivedId('aggregate', input), columns, r.rows, r.truncated);
}

/** One row per value of `rows`, one column per value of `columns` (at most 20), cells aggregated from `values`. */
export async function pivot(input: PivotInput, executor?: ExecutorHandle): Promise<Dataset> {
  const ds = input.dataset;
  const r = columnOf(ds, input.rows);
  const c = columnOf(ds, input.columns);
  const v = columnOf(ds, input.values, input.agg === 'count' ? undefined : 'measure');
  if (c.col.kind === 'measure') throw new CalcRefusal(`"${c.col.label}" holds numbers; pivot on a category instead.`);
  const sql = `SELECT c${r.i}, c${c.i}, ${AGG_SQL[input.agg](`c${v.i}`)} FROM t GROUP BY 1, 2 ORDER BY 1, 2`;
  const res = await need(executor).query({ tables: [table('t', ds)], sql, maxRows: MAX_ROWS });
  const across = [...new Set(res.rows.map((row) => row[1] as CellValue))].sort((a, b) =>
    String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0,
  );
  if (across.length > MAX_PIVOT_COLUMNS)
    throw new CalcRefusal(
      `"${c.col.label}" has ${across.length} values; a pivot can show at most ${MAX_PIVOT_COLUMNS}.`,
    );
  const byRow = new Map<string, CellValue[]>();
  for (const [rv, cv, val] of res.rows) {
    const k = JSON.stringify(rv);
    if (!byRow.has(k)) byRow.set(k, [rv as CellValue, ...across.map(() => null)]);
    (byRow.get(k) as CellValue[])[1 + across.indexOf(cv as CellValue)] = val as CellValue;
  }
  const label = (x: CellValue) => (x === null ? '(none)' : (c.col.valueLabels?.[String(x)] ?? String(x)));
  const columns: Column[] = [
    r.col,
    ...across.map((x, j) => ({ ...measureColumn(v.col, input.agg, `p${j}`), label: label(x) })),
  ];
  return dataset(derivedId('pivot', input), columns, [...byRow.values()], res.truncated);
}

/** Join two datasets on columns they share (same key and type). Right-hand columns that clash get "_2". */
export async function join(input: JoinInput, executor?: ExecutorHandle): Promise<Dataset> {
  const { left, right } = input;
  const keys = input.on.map((k) => {
    const l = columnOf(left, k);
    const r = columnOf(right, k);
    if (l.col.dataType !== r.col.dataType) throw new CalcRefusal(`"${k}" has different types in the two tables.`);
    return { l: l.i, r: r.i };
  });
  const keyRight = new Set(keys.map((k) => k.r));
  const rightCols = right.columns.map((col, i) => ({ col, i })).filter((x) => !keyRight.has(x.i));
  const leftKeys = new Set(left.columns.map((c) => c.key));
  const select = [...left.columns.map((_, i) => `l.c${i}`), ...rightCols.map((x) => `r.c${x.i}`)];
  const on = keys.map((k) => `l.c${k.l} = r.c${k.r}`).join(' AND ');
  const order = left.columns.map((_, i) => String(i + 1)).join(', ');
  const sql = `SELECT ${select.join(', ')} FROM l ${input.how === 'left' ? 'LEFT JOIN' : 'JOIN'} r ON ${on} ORDER BY ${order}`;
  const res = await need(executor).query({ tables: [table('l', left), table('r', right)], sql, maxRows: MAX_ROWS });
  const columns = [
    ...left.columns,
    ...rightCols.map(({ col }) => (leftKeys.has(col.key) ? { ...col, key: `${col.key}_2` } : col)),
  ];
  return dataset(derivedId('join', input), columns, res.rows, res.truncated);
}
