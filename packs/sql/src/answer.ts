import type { LoadedLayer, RequestFilter, ValidatedRequest } from '@wingman/semantic';
import type { CellValue } from '@wingman/shared';

const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

const CURRENCY = /^\p{Sc}$/u;

/** A number in the tenant's locale with the metric's decimals and unit (11 §3.6): "1,284", "812.4 h", "92.3%", "$12.50". */
export function formatValue(value: number | null, decimals: number, unit: string | null, locale: string): string {
  if (value === null) return '—';
  const n = new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(
    value,
  );
  if (unit === null) return n;
  if (unit === '%') return `${n}%`;
  if (CURRENCY.test(unit)) return `${unit}${n}`; // any single currency symbol is a prefix
  return `${n} ${unit}`;
}

export function filterPhrase(filters: RequestFilter[], loaded: LoadedLayer): string {
  return filters
    .map((f) => {
      const d = loaded.layer.dimensions[f.dimension]!;
      if (f.op === 'is_null') return ` with no ${d.label.toLowerCase()}`;
      if (f.op === 'is_not_null') return ` with ${d.label.toLowerCase()}`;
      const vals = f.values.map((v) => d.valueLabels?.[v] ?? v);
      if (f.op === 'not_in') return ` excluding ${list(vals)}`;
      return ` ${d.phrase.replace('{value}', list(vals))}`;
    })
    .join('');
}

const num = (v: CellValue): number | null => (typeof v === 'number' ? v : v === null ? null : Number(v));

function comparePhrase(
  cur: number | null,
  prev: number | null,
  chg: number | null,
  isRatio: boolean,
  decimals: number,
  unit: string | null,
  prevLabel: string,
  locale: string,
): string {
  if (prev === null) return `no data for ${prevLabel}`;
  const prevFmt = formatValue(prev, decimals, unit, locale);
  if (prev === 0 && cur !== null && cur > 0) return `up from 0 in ${prevLabel}`;
  if (chg !== null && Math.abs(chg) <= 0.05) return `about the same as ${prevFmt} in ${prevLabel}`;
  if (chg !== null) {
    const dir = chg > 0 ? 'up' : 'down';
    const deltaFmt = formatValue(Math.abs(chg), 1, isRatio ? 'pp' : '%', locale);
    return `${dir} ${deltaFmt} from ${prevFmt} in ${prevLabel}`;
  }
  return `compared with ${prevFmt} in ${prevLabel}`;
}

/** The deterministic answer sentence (01 §12.5 + 11 §6.5). Never written by the LLM. */
export function answerSentence(v: ValidatedRequest, loaded: LoadedLayer, rows: CellValue[][], locale: string): string {
  const { layer } = loaded;
  const labels = list(v.metrics.map((m) => layer.metrics[m]!.label));
  const fp = filterPhrase(v.filters, loaded);
  const time = v.timeLabel;
  const groups = v.dimensions.length + (v.timeGrain ? 1 : 0);
  const firstValue = rows[0]?.[groups];
  const isCompare = v.compare !== null && v.compareTime !== null;
  if (
    rows.length === 0 ||
    (groups === 0 &&
      rows.length === 1 &&
      v.metrics.length === 1 &&
      num(firstValue ?? null) === null &&
      (!isCompare || num(rows[0]?.[1] ?? null) === null))
  )
    return `No data for ${labels}${fp}, ${time}.`;

  if (groups === 0) {
    if (isCompare && v.compareTime && v.metrics.length === 1) {
      const m = layer.metrics[v.metrics[0]!]!;
      const cur = num(rows[0]![0] ?? null);
      const prev = num(rows[0]![1] ?? null);
      const chg = num(rows[0]![2] ?? null);
      const curFmt = formatValue(cur, m.decimals, m.unit, locale);
      const delta = comparePhrase(cur, prev, chg, m.type === 'ratio', m.decimals, m.unit, v.compareTime.label, locale);
      return `${labels}${fp}, ${time}: ${curFmt}, ${delta}.`;
    }
    const stride = isCompare ? 3 : 1;
    const parts = v.metrics.map((m, i) => {
      const metric = layer.metrics[m]!;
      return `${v.metrics.length > 1 ? `${metric.label} ` : ''}${formatValue(num(rows[0]![i * stride] ?? null), metric.decimals, metric.unit, locale)}`;
    });
    return `${labels}${fp}, ${time}: ${parts.join('; ')}.`;
  }

  if (v.timeGrain) {
    const by = v.dimensions.length
      ? ` by ${list(v.dimensions.map((d) => layer.dimensions[d]!.label.toLowerCase()))}`
      : '';
    const periods = new Set(rows.map((r) => r[v.dimensions.length])).size;
    return `${labels} per ${v.timeGrain}${by}${fp}, ${time}. ${periods} ${v.timeGrain}${periods === 1 ? '' : 's'}.`;
  }

  const dims = list(v.dimensions.map((d) => layer.dimensions[d]!.label.toLowerCase()));
  const cmpNote = isCompare && v.compareTime ? ` (compared with ${v.compareTime.label})` : '';
  let s = `${labels} by ${dims}${fp}, ${time}${cmpNote}. ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}.`;
  if (v.orderBy?.by !== 'dimension') {
    const m = v.orderBy?.name ?? v.metrics[0]!;
    const stride = isCompare ? 3 : 1;
    const idx = groups + v.metrics.indexOf(m) * stride;
    const metric = layer.metrics[m]!;
    const top = rows[0]!;
    const word = v.orderBy?.direction === 'asc' ? 'Lowest' : 'Highest';
    const dimVals = top.slice(0, v.dimensions.length).map((val, di) => {
      const d = layer.dimensions[v.dimensions[di]!]!;
      return val === null ? (d.nullLabel ?? '(none)') : (d.valueLabels?.[String(val)] ?? String(val));
    });
    s += ` ${word}: ${dimVals.join(', ')} (${formatValue(num(top[idx] ?? null), metric.decimals, metric.unit, locale)}).`;
  }
  return s;
}
