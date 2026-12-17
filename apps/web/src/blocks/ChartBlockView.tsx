import { useEffect, useMemo, useRef, useState } from 'react';
import embed, { type Config, type VisualizationSpec } from 'vega-embed';
import { expressionInterpreter } from 'vega-interpreter';
import type { CellValue, Column } from '../types.js';

export interface ChartDataset {
  columns: readonly Column[];
  rows: readonly (readonly CellValue[])[];
}

export interface ChartBlockViewProps {
  datasetId: string;
  spec: Record<string, unknown>;
  dataset?: ChartDataset | undefined;
}

/** Chart colours and type from the app's theme, so charts follow light and dark. */
function themeConfig(): Config {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const text = { labelColor: v('--text-muted'), titleColor: v('--text-secondary'), titleFontWeight: 'normal' as const };
  return {
    background: 'transparent',
    font: 'Geist Variable, Segoe UI, sans-serif',
    view: { stroke: 'transparent' },
    mark: { color: v('--accent') },
    range: { category: [v('--accent'), '#c98a1b', '#4f7cac', '#a65a7c', '#6d8f3c', '#7a6bb0'] },
    axis: { ...text, gridColor: v('--border-color'), domainColor: v('--border-strong'), ticks: false, labelPadding: 6 },
    legend: text,
  };
}

export function ChartBlockView({ datasetId, spec, dataset }: ChartBlockViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [theme, setTheme] = useState(() => document.documentElement.getAttribute('data-theme'));

  useEffect(() => {
    const root = document.documentElement;
    const watch = new MutationObserver(() => setTheme(root.getAttribute('data-theme')));
    watch.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => watch.disconnect();
  }, []);

  const values = useMemo(() => {
    if (!dataset) return null;
    return dataset.rows.map((row) =>
      Object.fromEntries(dataset.columns.map((col, idx) => [col.key, row[idx] ?? null])),
    );
  }, [dataset]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a theme change redraws with the new colours
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !values) return;
    let cancelled = false;
    let finalize: (() => void) | undefined;
    setErrorMsg(null);

    const boundSpec: Record<string, unknown> = {
      ...structuredClone(spec),
      data: { values },
    };

    embed(el, boundSpec as VisualizationSpec, {
      actions: false,
      config: themeConfig(),
      renderer: 'svg',
      ast: true,
      expr: expressionInterpreter,
    })
      .then((res) => {
        if (cancelled) {
          res.finalize();
          return;
        }
        finalize = () => res.finalize();
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Chart could not be rendered');
        }
      });

    return () => {
      cancelled = true;
      finalize?.();
    };
  }, [spec, values, theme]);

  if (!dataset) {
    return (
      <div className="wm-notice">
        Chart unavailable: dataset <code>{datasetId}</code> was not included in this turn.
      </div>
    );
  }

  return (
    <section className="wm-chart-box" aria-label={`Chart for dataset ${datasetId}`}>
      {errorMsg ? (
        <div className="wm-notice wm-notice--error" role="alert">
          Chart failed to render: {errorMsg}
        </div>
      ) : (
        <div ref={containerRef} data-testid={`chart-${datasetId}`} />
      )}
    </section>
  );
}
