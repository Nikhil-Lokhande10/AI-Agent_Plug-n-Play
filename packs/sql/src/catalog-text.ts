import type { BrokerHandle } from '@wingman/pack-kit';
import { compileAllowedValues, type LoadedLayer, metricEntity, today } from '@wingman/semantic';
import type { Clock } from '@wingman/shared';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * 01 §12.1: compact, deterministic catalog for the planner prompt. Values are listed only for
 * non-sensitive dimensions with a small closed set, loaded for this tenant. Never row values.
 */
export async function catalogText(loaded: LoadedLayer, broker: BrokerHandle, clock: Clock): Promise<string> {
  const { layer } = loaded;
  const t = today(clock, layer.calendar.timezone);
  const lines = [
    `TODAY: ${DAYS[t.dayOfWeek - 1]} ${t.day} ${MONTHS[t.month - 1]} ${t.year} (timezone ${layer.calendar.timezone}). Weeks start Monday. Quarters are calendar quarters.`,
    '',
    'METRICS (name | meaning | also called | time-based | can be split by)',
  ];
  for (const [name, m] of Object.entries(layer.metrics)) {
    const reach = [...(loaded.reachable.get(metricEntity(layer, m) as string) ?? [])];
    lines.push(
      `- ${name} | ${m.description} | ${m.synonyms.join(', ')} | ${m.timeBased ? 'yes' : 'no'} | ${reach.join(', ') || '(nothing)'}`,
    );
  }
  lines.push('', 'DIMENSIONS (name | meaning | also called | values)');
  for (const [name, d] of Object.entries(layer.dimensions)) {
    let values = "(names not listed — copy the user's spelling)";
    if (d.valueLabels) {
      values = Object.keys(d.valueLabels)
        .sort()
        .map((k) => d.valueLabels![k]!)
        .join(', ');
    } else if (!d.sensitive) {
      const v = await broker.allowedValues(name, compileAllowedValues(loaded, name));
      values =
        !v.open && v.values.length <= d.maxValuesInPrompt
          ? v.values.join(', ')
          : "(too many to list — copy the user's spelling)";
    }
    lines.push(`- ${name} | ${d.description} | ${d.synonyms.join(', ')} | ${values}`);
  }
  return lines.join('\n');
}
