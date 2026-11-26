// Minimal semver: x.y.z versions (optional -prerelease) and ranges made of
// space-separated comparators (>=, >, <=, <, = or bare), optionally joined by `||`.
// shortcut: no caret/tilde/x-ranges; revisit if a manifest needs them.
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const COMPARATOR = /^(>=|<=|>|<|=)?(.+)$/;

type V = [number, number, number, string | undefined];

function parse(v: string): V | null {
  const m = VERSION.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4]] : null;
}

export const isValidVersion = (v: string): boolean => parse(v) !== null;

function cmp(a: V, b: V): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
  if (a[3] === b[3]) return 0;
  if (a[3] === undefined) return 1;
  if (b[3] === undefined) return -1;
  return a[3] < b[3] ? -1 : 1;
}

type Comparator = { op: string; v: V };

function parseRange(range: string): Comparator[][] | null {
  const sets = range.split('||').map((s) => s.trim());
  const out: Comparator[][] = [];
  for (const set of sets) {
    if (set === '') return null;
    const comps: Comparator[] = [];
    for (const part of set.split(/\s+/)) {
      const m = COMPARATOR.exec(part);
      const v = m ? parse(m[2] as string) : null;
      if (!m || !v) return null;
      comps.push({ op: m[1] ?? '=', v });
    }
    out.push(comps);
  }
  return out;
}

export const isValidRange = (range: string): boolean => parseRange(range) !== null;

export function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  const sets = parseRange(range);
  if (!v || !sets) return false;
  const ok = ({ op, v: r }: Comparator): boolean => {
    const c = cmp(v, r);
    return op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : op === '<' ? c < 0 : c === 0;
  };
  return sets.some((set) => set.every(ok));
}
