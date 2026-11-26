import type { CellValue } from '@wingman/shared';

type Cell = string | number | null;

/** 02 §5.4: null stays null; numbers and numeric strings become numbers; dates become YYYY-MM-DD; strings trimmed. */
export function normaliseCell(v: CellValue | unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (/^\d{4}-\d{2}-\d{2}([ T]|$)/.test(s)) return s.slice(0, 10);
  return s;
}

const cellEq = (a: Cell, b: Cell) =>
  typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= Math.max(0.01, 0.005 * Math.abs(b)) : a === b;

const sortKey = (row: Cell[]) =>
  JSON.stringify([
    row.filter((c) => typeof c !== 'number'),
    row.filter((c) => typeof c === 'number').map((n) => Math.round((n as number) * 100) / 100),
  ]);

export type Verdict = 'correct' | 'wrong_shape' | 'wrong_values';

/** Compare actual rows with expected rows: shape first, then cells, in order or after a stable sort. */
export function compareRows(actual: unknown[][], expected: unknown[][], ordered: boolean): Verdict {
  const a = actual.map((r) => r.map(normaliseCell));
  const e = expected.map((r) => r.map(normaliseCell));
  if (a.length !== e.length || (a[0]?.length ?? 0) !== (e[0]?.length ?? 0)) return 'wrong_shape';
  if (!ordered) {
    a.sort((x, y) => (sortKey(x) < sortKey(y) ? -1 : sortKey(x) > sortKey(y) ? 1 : 0));
    e.sort((x, y) => (sortKey(x) < sortKey(y) ? -1 : sortKey(x) > sortKey(y) ? 1 : 0));
  }
  return a.every((row, i) => row.every((c, j) => cellEq(c, e[i]![j] ?? null))) ? 'correct' : 'wrong_values';
}

export function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] as number;
}
