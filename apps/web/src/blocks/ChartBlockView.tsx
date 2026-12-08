import { useEffect, useMemo, useRef, useState } from 'react';
import embed, { type VisualizationSpec } from 'vega-embed';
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

export function ChartBlockView({ datasetId, spec, dataset }: ChartBlockViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const values = useMemo(() => {
    if (!dataset) return null;
    return dataset.rows.map((row) =>
      Object.fromEntries(dataset.columns.map((col, idx) => [col.key, row[idx] ?? null])),
    );
  }, [dataset]);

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
  }, [spec, values]);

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
