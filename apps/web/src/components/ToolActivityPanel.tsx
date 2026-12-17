import { Check, ChevronRight, LoaderCircle, X } from 'lucide-react';
import type { RunTimings, StepItem } from '../types.js';

export interface ToolActivityPanelProps {
  steps: readonly StepItem[];
  timings?: RunTimings | undefined;
  isRunning: boolean;
}

const words = (s: StepItem) => (s.kind === 'plan' ? 'Worked out the question' : `Ran ${s.name.replaceAll('_', ' ')}`);

/** What the assistant did, folded to one line; opens to every step with its time. */
export function ToolActivityPanel({ steps, timings, isRunning }: ToolActivityPanelProps) {
  if (isRunning)
    return (
      <p className="wm-thinking" role="status">
        <LoaderCircle size={16} className="wm-spin" aria-hidden="true" />
        {steps.some((s) => s.kind === 'tool') ? 'Getting the answer' : 'Thinking'}
      </p>
    );
  if (steps.length === 0 && !timings) return null;
  return (
    <details className="wm-steps">
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        {timings ? `Answered in ${(timings.totalMs / 1000).toFixed(1)} s` : 'Steps'}
      </summary>
      <ul>
        {steps.map((s) => (
          <li key={s.stepId}>
            {s.status === 'ok' ? (
              <Check size={14} aria-label="Done" />
            ) : (
              <X size={14} aria-label={s.status === 'error' ? 'Failed' : 'Stopped'} />
            )}
            <span>{words(s)}</span>
            {s.durationMs !== null && <span className="wm-muted">{s.durationMs} ms</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
