import type { LoadedLayer, PlannerQuery } from './types.js';

/**
 * Sensitive-dimension values (e.g. personal names) must never reach the model (01 §6.1, §25).
 * Before a stored request is shown to the planner as PREVIOUS REQUEST, each sensitive filter
 * value becomes a placeholder; `restore` puts the real values back into the planner's output.
 */
export function redactSensitive(
  request: unknown,
  loaded: LoadedLayer,
): { request: unknown; restore: (output: unknown) => unknown } {
  const map = new Map<string, string>();
  const q = request as PlannerQuery | null;
  if (!q || !Array.isArray(q.filters)) return { request, restore: (o) => o };
  const filters = q.filters.map((f) => {
    const dim = Object.hasOwn(loaded.layer.dimensions, f.dimension) ? loaded.layer.dimensions[f.dimension] : undefined;
    if (!dim?.sensitive) return f;
    return {
      ...f,
      values: f.values.map((v) => {
        const token = `[${f.dimension} #${map.size + 1}]`;
        map.set(token, v);
        return token;
      }),
    };
  });
  if (map.size === 0) return { request, restore: (o) => o };
  const restore = (output: unknown): unknown => {
    const out = output as { query?: PlannerQuery | null } | null;
    if (!out || typeof out !== 'object' || !out.query || !Array.isArray(out.query.filters)) return output;
    return {
      ...out,
      query: {
        ...out.query,
        filters: out.query.filters.map((f) => ({ ...f, values: f.values.map((v) => map.get(v) ?? v) })),
      },
    };
  };
  return { request: { ...q, filters }, restore };
}
