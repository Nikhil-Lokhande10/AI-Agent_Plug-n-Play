import { formatNumber } from '../format.js';

export interface KpiDelta {
  previous: number | null;
  change: number | null;
  changeKind: 'percent' | 'points';
  previousLabel: string;
}

export interface KpiBlockViewProps {
  label: string;
  value: number | null;
  unit: string | null;
  formatted: string;
  delta?: KpiDelta | undefined;
  sparkline?: readonly number[] | undefined;
  locale?: string | undefined;
}

function SparklineSvg({ points, label }: { points: readonly number[]; label: string }) {
  if (points.length < 2) return null;
  const width = 140;
  const height = 40;
  const pad = 4;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min === 0 ? 1 : max - min;

  const coords = points.map((val, idx) => {
    const x = pad + (idx / (points.length - 1)) * (width - pad * 2);
    const y = height - pad - ((val - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const last = coords[coords.length - 1]?.split(',') ?? ['0', '0'];

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Trend sparkline for ${label} (${points.length} points)`}
      className="wm-kpi__sparkline"
    >
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords.join(' ')}
      />
      <circle cx={last[0]} cy={last[1]} r="3" fill="currentColor" />
    </svg>
  );
}

export function KpiBlockView({ label, formatted, delta, sparkline, locale }: KpiBlockViewProps) {
  let deltaText: string | null = null;
  let deltaTone = '';
  if (delta) {
    if (delta.change === null) {
      deltaText = `n/a vs ${delta.previousLabel}`;
    } else {
      const sign = delta.change > 0 ? '+' : '';
      const suffix = delta.changeKind === 'points' ? ' pts' : '%';
      deltaText = `${sign}${formatNumber(delta.change, locale, 1)}${suffix} vs ${delta.previousLabel}`;
      deltaTone = delta.change > 0 ? 'wm-badge--success' : delta.change < 0 ? 'wm-badge--danger' : '';
    }
  }

  return (
    <section className="wm-kpi" aria-label={`KPI: ${label}`}>
      <div>
        <div className="wm-kpi__label">{label}</div>
        <div className="wm-kpi__value">{formatted}</div>
        {deltaText && (
          <div className="wm-kpi__delta">
            <span className={`wm-badge ${deltaTone}`.trim()}>{deltaText}</span>
          </div>
        )}
      </div>
      {sparkline && sparkline.length >= 2 && <SparklineSvg points={sparkline} label={label} />}
    </section>
  );
}
