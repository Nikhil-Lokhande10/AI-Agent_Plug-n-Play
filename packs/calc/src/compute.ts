import { type Column, type Dataset, WingmanError } from '@wingman/shared';
import { type ColumnStatsInput, type Expr, type Fn, UNITS, type Unit } from './schemas.js';

// Deterministic arithmetic and statistics (FR-CALC-01): the model chooses what to compute, this code computes it.

const MAX_NODES = 64;
const MAX_DEPTH = 12;

/** A calculation that cannot give a meaningful number: shown to the user as a refusal. */
export class CalcRefusal extends WingmanError {
  constructor(detail: string) {
    super('REQUEST_INVALID', detail);
    this.name = 'CalcRefusal';
  }
}

const ARITY: Record<Fn, [min: number, max: number]> = {
  add: [2, 10],
  mul: [2, 10],
  min: [2, 10],
  max: [2, 10],
  sub: [2, 2],
  div: [2, 2],
  pow: [2, 2],
  percent_of: [2, 2],
  percent_change: [2, 2],
  round: [2, 2],
  cagr: [3, 3],
  neg: [1, 1],
  abs: [1, 1],
  sqrt: [1, 1],
};

export function unitGroup(u: Unit): keyof typeof UNITS {
  return (Object.keys(UNITS) as (keyof typeof UNITS)[]).find((g) => u in UNITS[g]) as keyof typeof UNITS;
}

export function convertValue(x: number, from: Unit, to: Unit): number {
  const g = unitGroup(from);
  if (g !== unitGroup(to)) throw new CalcRefusal(`I can't convert ${from} to ${to}: they measure different things.`);
  const table = UNITS[g] as Record<string, number>;
  return (x * (table[from] as number)) / (table[to] as number);
}

const finite = (x: number, what: string) => {
  if (!Number.isFinite(x)) throw new CalcRefusal(`The ${what} has no finite result.`);
  return x;
};

/** Evaluate an expression tree. Returns the value and the unit of a top-level conversion. */
export function evaluate(expr: Expr): { value: number; unit: Unit | null; functions: string[] } {
  let nodes = 0;
  const used = new Set<string>();
  const ev = (e: Expr, depth: number): number => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH)
      throw new CalcRefusal('That calculation is too long. Split it into steps.');
    if ('num' in e) return finite(e.num, 'number');
    if ('convert' in e) {
      used.add('convert');
      return convertValue(ev(e.convert, depth + 1), e.from, e.to);
    }
    const [lo, hi] = ARITY[e.fn];
    if (e.args.length < lo || e.args.length > hi)
      throw new CalcRefusal(`${e.fn} takes ${lo === hi ? lo : `${lo}–${hi}`} values, not ${e.args.length}.`);
    used.add(e.fn);
    if (e.fn === 'round') {
      const digits = e.args[1] as Expr;
      if (!('num' in digits) || !Number.isInteger(digits.num) || digits.num < 0 || digits.num > 10)
        throw new CalcRefusal('round needs a whole number of decimal places from 0 to 10.');
      const f = 10 ** digits.num;
      return Math.round(ev(e.args[0] as Expr, depth + 1) * f) / f;
    }
    const a = e.args.map((x) => ev(x, depth + 1));
    const [x, y, z] = a as [number, number, number];
    switch (e.fn) {
      case 'add':
        return finite(
          a.reduce((s, v) => s + v, 0),
          'sum',
        );
      case 'mul':
        return finite(
          a.reduce((s, v) => s * v, 1),
          'product',
        );
      case 'min':
        return Math.min(...a);
      case 'max':
        return Math.max(...a);
      case 'sub':
        return finite(x - y, 'difference');
      case 'div':
        if (y === 0) throw new CalcRefusal("I can't divide by zero.");
        return finite(x / y, 'division');
      case 'pow':
        return finite(x ** y, 'power');
      case 'percent_of':
        return finite((x * y) / 100, 'percentage');
      case 'percent_change':
        if (x === 0) throw new CalcRefusal('A change from zero has no percentage.');
        return finite(((y - x) / Math.abs(x)) * 100, 'percentage change');
      case 'cagr':
        if (x <= 0 || y <= 0 || z <= 0)
          throw new CalcRefusal('Growth rate needs positive start and end values and years.');
        return finite(((y / x) ** (1 / z) - 1) * 100, 'growth rate');
      case 'neg':
        return -x;
      case 'abs':
        return Math.abs(x);
      case 'sqrt':
        if (x < 0) throw new CalcRefusal('A negative number has no real square root.');
        return Math.sqrt(x);
    }
  };
  const value = ev(expr, 0);
  return { value, unit: 'convert' in expr ? expr.to : null, functions: [...used].sort() };
}

/** The column by key, or a refusal naming what the dataset does have. */
export function columnOf(ds: Dataset, key: string, need?: Column['kind']): { col: Column; i: number } {
  const i = ds.columns.findIndex((c) => c.key === key);
  const col = ds.columns[i];
  if (!col)
    throw new CalcRefusal(`The data has no column "${key}". It has: ${ds.columns.map((c) => c.key).join(', ')}.`);
  if (need === 'measure' && (col.kind !== 'measure' || col.dataType !== 'number'))
    throw new CalcRefusal(`"${col.label}" is not a number column.`);
  return { col, i };
}

/** A wrong number is worse than no number (CLAUDE.md rule 16): never compute over a cut-off dataset. */
export function wholeDataset(ds: Dataset) {
  if (ds.truncated)
    throw new CalcRefusal(
      `The data was cut off at ${ds.rowCount} rows, so this would be wrong. Narrow the question first.`,
    );
}

function quantile(sorted: number[], p: number): number {
  const pos = (sorted.length - 1) * (p / 100);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return (sorted[lo] as number) + ((sorted[hi] as number) - (sorted[lo] as number)) * (pos - lo);
}

const DAY_MS = 86_400_000;
const epochDay = (d: string) =>
  Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / DAY_MS;

/** One statistic of a number column. Growth and CAGR go from the earliest to the latest period. */
export function columnStat(input: ColumnStatsInput): { value: number; unit: string | null; n: number } {
  const ds = input.dataset;
  wholeDataset(ds);
  const { col, i } = columnOf(ds, input.column, 'measure');
  const pairs = ds.rows.map((r) => r[i]).filter((v): v is number => typeof v === 'number');
  if (pairs.length === 0) throw new CalcRefusal(`"${col.label}" has no values to work with.`);
  const n = pairs.length;
  const sorted = [...pairs].sort((a, b) => a - b);
  const sum = pairs.reduce((s, v) => s + v, 0);
  const unit = col.unit;
  switch (input.stat) {
    case 'count':
      return { value: n, unit: null, n };
    case 'sum':
      return { value: sum, unit, n };
    case 'mean':
      return { value: sum / n, unit, n };
    case 'median':
      return { value: quantile(sorted, 50), unit, n };
    case 'percentile':
      if (input.p === null) throw new CalcRefusal('Which percentile? Give a number from 0 to 100.');
      return { value: quantile(sorted, input.p), unit, n };
    case 'min':
      return { value: sorted[0] as number, unit, n };
    case 'max':
      return { value: sorted[n - 1] as number, unit, n };
    case 'stddev': {
      if (n < 2) throw new CalcRefusal('A spread needs at least two values.');
      const mean = sum / n;
      return { value: Math.sqrt(pairs.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)), unit, n };
    }
    case 'growth':
    case 'cagr': {
      const p = ds.columns.findIndex((c) => c.kind === 'period');
      if (p < 0) throw new CalcRefusal('Growth needs data over time: ask for it by month, quarter or year first.');
      const series = ds.rows
        .filter((r) => typeof r[i] === 'number' && typeof r[p] === 'string')
        .map((r) => ({ at: r[p] as string, v: r[i] as number }))
        .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      if (new Set(series.map((s) => s.at)).size !== series.length)
        throw new CalcRefusal('There are several values per period here. Ask for one total per period first.');
      const first = series[0];
      const last = series.at(-1);
      if (!first || !last || series.length < 2) throw new CalcRefusal('Growth needs at least two periods with values.');
      if (input.stat === 'growth') {
        if (first.v === 0) throw new CalcRefusal('A change from zero has no percentage.');
        return { value: ((last.v - first.v) / Math.abs(first.v)) * 100, unit: '%', n: series.length };
      }
      const years = (epochDay(last.at) - epochDay(first.at)) / 365.25;
      if (first.v <= 0 || last.v <= 0 || years <= 0)
        throw new CalcRefusal('Growth rate needs positive values at the first and last period.');
      return { value: ((last.v / first.v) ** (1 / years) - 1) * 100, unit: '%', n: series.length };
    }
  }
}
