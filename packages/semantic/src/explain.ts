import type { LoadedLayer, ValidatedRequest } from './types.js';

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** Deterministic plain-English reading of a validated request (01 §9.2 step 14); never from the LLM. */
export function explain(v: ValidatedRequest, loaded: LoadedLayer): string {
  const { layer } = loaded;
  const parts = [`Calculates ${list(v.metrics.map((m) => lowerFirst(layer.metrics[m]!.description)))}`];
  if (v.dimensions.length > 0)
    parts.push(`grouped by ${list(v.dimensions.map((d) => layer.dimensions[d]!.label.toLowerCase()))}`);
  if (v.timeGrain) parts.push(`per ${v.timeGrain}`);
  for (const f of v.filters) {
    const label = layer.dimensions[f.dimension]!.label.toLowerCase();
    if (f.op === 'not_in') parts.push(`excluding ${label} ${list(f.values)} (rows with no ${label} are excluded too)`);
    else parts.push(`where ${label} is ${f.values.length > 1 ? `one of ${list(f.values)}` : f.values[0]}`);
  }
  parts.push(v.time ? `for ${v.time.label}` : v.timeLabel === 'right now' ? 'as of now' : 'over all available dates');
  let s = `${parts.join(', ')}, in your organisation only.`;
  if (v.orderBy) {
    const name =
      v.orderBy.by === 'metric' ? layer.metrics[v.orderBy.name]!.label : layer.dimensions[v.orderBy.name]!.label;
    s += ` Sorted by ${name.toLowerCase()}, ${v.orderBy.direction === 'desc' ? 'highest' : 'lowest'} first`;
    s += v.limit !== null ? `; top ${v.limit}.` : '.';
  }
  return s;
}
