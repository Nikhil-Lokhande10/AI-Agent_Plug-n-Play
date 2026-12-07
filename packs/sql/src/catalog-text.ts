import type { BrokerHandle } from '@wingman/pack-kit';
import { compileAllowedValues, type LoadedLayer, metricEntity, monthName, today } from '@wingman/semantic';
import type { Clock } from '@wingman/shared';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** 11 §7.2 item 2: today's date, week start, fiscal year and the dataset. Stable for a tenant all day. */
export function contextText(loaded: LoadedLayer, clock: Clock): string {
  const { layer } = loaded;
  const t = today(clock, layer.calendar.timezone);
  return [
    `TODAY: ${DAYS[t.dayOfWeek - 1]} ${t.day} ${MONTHS[t.month - 1]} ${t.year} (timezone ${layer.calendar.timezone}). Weeks start ${cap(layer.calendar.weekStart)}. The fiscal year starts in ${monthName(layer.calendar.fiscalYearStartMonth)}.`,
    `DATASET: ${layer.label}${layer.description ? ` — ${layer.description}` : ''}`,
  ].join('\n');
}

/**
 * 01 §12.1 + 11 §7.2 item 4: compact, deterministic catalog for the planner prompt. Values are listed only for
 * non-sensitive dimensions with a small closed set, loaded for this tenant. Never row values.
 */
export async function catalogText(
  loaded: LoadedLayer,
  broker: BrokerHandle,
  subset?: { metrics: string[]; dimensions: string[] },
): Promise<string> {
  const { layer } = loaded;
  const lines = ['METRICS (name | meaning | also called | time-based | can be split by)'];
  const metricList = subset ? subset.metrics : Object.keys(layer.metrics);
  const dimList = subset ? subset.dimensions : Object.keys(layer.dimensions);
  const dimSet = subset ? new Set(dimList) : null;
  for (const name of metricList) {
    const m = layer.metrics[name];
    if (!m) continue;
    const reach = [...(loaded.reachable.get(metricEntity(layer, m) as string) ?? [])].filter(
      (d) => !dimSet || dimSet.has(d),
    );
    lines.push(
      `- ${name} | ${m.description} | ${m.synonyms.join(', ')} | ${m.timeBased ? 'yes' : 'no'} | ${reach.join(', ') || '(nothing)'}`,
    );
  }
  lines.push('', 'DIMENSIONS (name | meaning | also called | values)');
  for (const name of dimList) {
    const d = layer.dimensions[name];
    if (!d) continue;
    let values = "(sensitive: values are not shown; use the user's words)";
    if (d.valueLabels) {
      values = Object.keys(d.valueLabels)
        .sort()
        .map((k) => d.valueLabels![k]!)
        .join(', ');
    } else if (!d.sensitive) {
      const v = await broker.allowedValues(name, compileAllowedValues(loaded, name));
      values =
        !v.open && v.values.length <= d.maxValuesInPrompt ? v.values.join(', ') : "(many values; use the user's words)";
    }
    lines.push(`- ${name} | ${d.description} | ${d.synonyms.join(', ')} | ${values}`);
  }
  return lines.join('\n');
}
