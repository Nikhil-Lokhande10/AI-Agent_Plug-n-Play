/** NFKD, strip diacritics, lower-case, trim, collapse whitespace (01 §7.2 step 3). */
export const normalise = (s: string): string =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');

/** Optimal-string-alignment Damerau-Levenshtein distance. */
export function damerauLevenshtein(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const row = d[i] as number[];
      const prev = d[i - 1] as number[];
      row[j] = Math.min((prev[j] as number) + 1, (row[j - 1] as number) + 1, (prev[j - 1] as number) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j] as number, ((d[i - 2] as number[])[j - 2] as number) + 1);
    }
  return (d[a.length] as number[])[b.length] as number;
}

export type ValueMatch = { value: string; note: string | null } | { options: string[] };

/** Match one typed value against a tenant's allowed values. */
export function matchValue(input: string, allowed: string[]): ValueMatch {
  const n = normalise(input);
  const exact = allowed.find((v) => normalise(v) === n);
  if (exact !== undefined) return { value: exact, note: null };
  const scored = allowed
    .map((v) => ({ v, d: damerauLevenshtein(n, normalise(v)) }))
    .sort((x, y) => x.d - y.d || (x.v < y.v ? -1 : 1));
  const close = scored.filter((s) => s.d <= 2);
  if (n.length >= 5 && close.length === 1) {
    const v = (close[0] as { v: string }).v;
    return { value: v, note: `Interpreted '${input}' as '${v}'` };
  }
  return { options: scored.slice(0, 5).map((s) => s.v) };
}
