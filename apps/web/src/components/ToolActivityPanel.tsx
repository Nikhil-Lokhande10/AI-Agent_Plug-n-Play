import type { RunTimings, StepItem } from '../types.js';

export interface ToolActivityPanelProps {
  steps: readonly StepItem[];
  timings?: RunTimings | undefined;
  isRunning: boolean;
}

export function ToolActivityPanel({ steps, timings, isRunning }: ToolActivityPanelProps) {
  if (steps.length === 0 && !timings) return null;

  const activeStep = steps.find((s) => s.status === 'started');
  const summaryLabel = activeStep
    ? `Working: ${activeStep.name}…`
    : timings
      ? `Activity (${steps.length} ${steps.length === 1 ? 'step' : 'steps'} · ${timings.totalMs} ms)`
      : `Activity (${steps.length} ${steps.length === 1 ? 'step' : 'steps'})`;

  return (
    <details className="wm-steps" open={isRunning}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{summaryLabel}</summary>
      <ul
        style={{
          listStyle: 'none',
          padding: 0,
          margin: '0.5rem 0 0',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.35rem',
        }}
      >
        {steps.map((s) => {
          const badgeClass =
            s.status === 'ok'
              ? 'wm-badge--success'
              : s.status === 'error'
                ? 'wm-badge--danger'
                : s.status === 'started'
                  ? 'wm-badge--general'
                  : '';
          return (
            <li
              key={s.stepId}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}
            >
              <span>
                <span className="wm-badge" style={{ marginRight: '0.4rem' }}>
                  {s.kind}
                </span>
                <code>{s.name}</code>
              </span>
              <span>
                <span className={`wm-badge ${badgeClass}`.trim()}>{s.status}</span>
                {s.durationMs !== null && (
                  <span style={{ marginLeft: '0.4rem', color: 'var(--text-muted)' }}>{s.durationMs} ms</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {timings && (
        <div style={{ marginTop: '0.45rem', color: 'var(--text-muted)', fontSize: '0.775rem' }}>
          Plan: {timings.planMs} ms · Query: {timings.queryMs} ms · Total: {timings.totalMs} ms
        </div>
      )}
    </details>
  );
}
