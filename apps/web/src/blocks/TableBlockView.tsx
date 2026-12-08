import { useMemo, useState } from 'react';
import { formatCellValue, tableToCsv } from '../format.js';
import type { CellValue, Column } from '../types.js';

export interface TableBlockViewProps {
  datasetId: string;
  columns: readonly Column[];
  rows: readonly (readonly CellValue[])[];
  rowCount: number;
  truncated: boolean;
  locale?: string | undefined;
}

type SortDirection = 'asc' | 'desc';

function compareCells(a: CellValue | undefined, b: CellValue | undefined, col: Column, dir: SortDirection): number {
  const aEmpty = a === null || a === undefined;
  const bEmpty = b === null || b === undefined;
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1; // Nulls sort last regardless of direction
  if (bEmpty) return -1;

  let cmp = 0;
  if (typeof a === 'number' && typeof b === 'number') {
    cmp = a - b;
  } else if (col.dataType === 'date') {
    const ta = Date.parse(String(a));
    const tb = Date.parse(String(b));
    cmp = !Number.isNaN(ta) && !Number.isNaN(tb) ? ta - tb : String(a).localeCompare(String(b));
  } else {
    const la =
      col.valueLabels && Object.hasOwn(col.valueLabels, String(a))
        ? (col.valueLabels[String(a)] ?? String(a))
        : String(a);
    const lb =
      col.valueLabels && Object.hasOwn(col.valueLabels, String(b))
        ? (col.valueLabels[String(b)] ?? String(b))
        : String(b);
    cmp = la.localeCompare(lb, undefined, { numeric: true, sensitivity: 'base' });
  }
  return dir === 'asc' ? cmp : -cmp;
}

export function TableBlockView({ datasetId, columns, rows, rowCount, truncated, locale }: TableBlockViewProps) {
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [pageSize, setPageSize] = useState<number>(10);
  const [page, setPage] = useState<number>(0);

  const sortedRows = useMemo(() => {
    if (sortCol === null) return rows;
    const col = columns[sortCol];
    if (!col) return rows;
    return [...rows].sort((ra, rb) => compareCells(ra[sortCol], rb[sortCol], col, sortDir));
  }, [rows, columns, sortCol, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const currentPage = Math.min(page, totalPages - 1);
  const keyedRows = useMemo(() => {
    const slice = sortedRows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
    return slice.map((row, offset) => ({
      rowKey: `${currentPage}-${String(row[0] ?? 'null')}-${String(row[1] ?? '')}-${currentPage * pageSize + offset}`,
      row,
    }));
  }, [sortedRows, currentPage, pageSize]);

  function toggleSort(idx: number) {
    if (sortCol === idx) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(idx);
      setSortDir('asc');
    }
    setPage(0);
  }

  function downloadCsv() {
    const csv = tableToCsv(columns, sortedRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${datasetId || 'dataset'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="wm-table-card" aria-label={`Data table (${rows.length} rows)`}>
      <div className="wm-table-toolbar">
        <div>
          <span>
            {truncated
              ? `Showing ${rows.length} of ${rowCount} rows (more rows exist than were returned).`
              : `${rowCount} ${rowCount === 1 ? 'row' : 'rows'}`}
          </span>
        </div>
        <div className="wm-topbar__group">
          {sortedRows.length > 10 && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <span>Rows per page</span>
              <select
                className="wm-input"
                aria-label="Rows per page"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(0);
                }}
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
            </label>
          )}
          <button type="button" className="wm-btn wm-btn--sm" onClick={downloadCsv}>
            Download CSV
          </button>
        </div>
      </div>

      <div className="wm-table-scroll">
        <table className="wm-table">
          <thead>
            <tr>
              {columns.map((col, idx) => {
                const isSorted = sortCol === idx;
                const ariaSort = isSorted ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
                const heading = col.unit !== null ? `${col.label} (${col.unit})` : col.label;
                return (
                  <th key={col.key} aria-sort={ariaSort} className={col.dataType === 'number' ? 'wm-num' : undefined}>
                    <button
                      type="button"
                      className="wm-sort-btn"
                      onClick={() => toggleSort(idx)}
                      aria-label={`Sort by ${heading}`}
                    >
                      <span>{heading}</span>
                      <span aria-hidden="true">{isSorted ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {keyedRows.length === 0 ? (
              <tr>
                <td colSpan={Math.max(1, columns.length)}>No rows returned.</td>
              </tr>
            ) : (
              keyedRows.map(({ rowKey, row }) => (
                <tr key={rowKey}>
                  {columns.map((col, cIdx) => {
                    const raw = row[cIdx];
                    const hasLabel =
                      col.valueLabels !== undefined &&
                      raw !== null &&
                      raw !== undefined &&
                      Object.hasOwn(col.valueLabels, String(raw));
                    const isNum = !hasLabel && (typeof raw === 'number' || col.dataType === 'number');
                    return (
                      <td key={col.key} className={isNum ? 'wm-num' : undefined}>
                        {formatCellValue(col, raw, locale)}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="wm-table-toolbar" style={{ borderTop: '1px solid var(--border-color)', borderBottom: 'none' }}>
          <span>
            Page {currentPage + 1} of {totalPages}
          </span>
          <div className="wm-topbar__group">
            <button
              type="button"
              className="wm-btn wm-btn--sm"
              disabled={currentPage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              aria-label="Previous table page"
            >
              Previous
            </button>
            <button
              type="button"
              className="wm-btn wm-btn--sm"
              disabled={currentPage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              aria-label="Next table page"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
