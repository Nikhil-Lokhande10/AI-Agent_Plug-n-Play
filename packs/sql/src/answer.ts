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
      if (f.op === 'not_in') return ` excluding ${list(f.values)}`;
      return ` ${d.phrase.replace('{value}', list(f.values))}`;
    })
    .join('');
}

const num = (v: CellValue): number | null => (typeof v === 'number' ? v : v === null ? null : Number(v));

/** The deterministic answer sentence (01 §12.5). Never written by the LLM. */
export function answerSentence(v: ValidatedRequest, loaded: LoadedLayer, rows: CellValue[][], locale: string): string {
  const { layer } = loaded;
  const labels = list(v.metrics.map((m) => layer.metrics[m]!.label));
  const fp = filterPhrase(v.filters, loaded);
  const time = v.timeLabel;
  const groups = v.dimensions.length + (v.timeGrain ? 1 : 0);
  const firstValue = rows[0]?.[groups];
  if (
    rows.length === 0 ||
    (groups === 0 && rows.length === 1 && v.metrics.length === 1 && num(firstValue ?? null) === null)
  )
    return `No data for ${labels}${fp}, ${time}.`;

  if (groups === 0) {
    const parts = v.metrics.map((m, i) => {
      const metric = layer.metrics[m]!;
      return `${v.metrics.length > 1 ? `${metric.label} ` : ''}${formatValue(num(rows[0]![i] ?? null), metric.decimals, metric.unit, locale)}`;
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
  let s = `${labels} by ${dims}${fp}, ${time}. ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}.`;
  if (v.orderBy?.by !== 'dimension') {
    const m = v.orderBy?.name ?? v.metrics[0]!;
    const idx = groups + v.metrics.indexOf(m);
    const metric = layer.metrics[m]!;
    const top = rows[0]!;
    const word = v.orderBy?.direction === 'asc' ? 'Lowest' : 'Highest';
    s += ` ${word}: ${top.slice(0, v.dimensions.length).join(', ')} (${formatValue(num(top[idx] ?? null), metric.decimals, metric.unit, locale)}).`;
  }
  return s;
}
