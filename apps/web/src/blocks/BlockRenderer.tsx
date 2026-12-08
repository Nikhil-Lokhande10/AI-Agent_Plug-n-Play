import { useState } from 'react';
import { ApiProblemError, type RuntimeClient, uiMessageForProblem } from '../api.js';
import { formatInstant } from '../format.js';
import type { DisplayParam, ExtendedBlock, GeoJsonFeatureCollection, Problem, ResultBlock } from '../types.js';
import { ChartBlockView, type ChartDataset } from './ChartBlockView.js';
import { KpiBlockView, type KpiDelta } from './KpiBlockView.js';
import { MapBlockView } from './MapBlockView.js';
import { TableBlockView } from './TableBlockView.js';
import { TextBlockView } from './TextBlockView.js';

export interface BlockRendererProps {
  block: ExtendedBlock;
  datasets: ReadonlyMap<string, ChartDataset>;
  defaultSparkline?: readonly number[] | undefined;
  locale?: string | undefined;
  isRunning: boolean;
  onSelectOption: (option: string) => void;
  client: RuntimeClient;
  tileStyleUrl?: string | null | undefined;
}

function SqlBlockView({
  dialect,
  sql,
  params,
  explanation,
}: {
  dialect: string;
  sql: string;
  params: readonly DisplayParam[];
  explanation: string;
}) {
  return (
    <details className="wm-sql-box">
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>SQL ({dialect})</summary>
      <pre>
        <code>{sql}</code>
      </pre>
      {params.length > 0 && (
        <ul style={{ margin: '0.35rem 0', paddingLeft: '1.25rem', fontSize: '0.825rem' }}>
          {params.map((p) => (
            <li key={p.position}>
              <code>${p.position}</code> = <code>{p.value}</code>
              {p.note ? ` (${p.note})` : ''}
            </li>
          ))}
        </ul>
      )}
      {explanation && <p style={{ margin: '0.35rem 0 0', fontSize: '0.825rem' }}>{explanation}</p>}
    </details>
  );
}

function ProvenanceBlockView({
  asOf,
  source,
  semanticLayerVersion,
  metrics,
  notes,
  locale,
}: {
  asOf: string;
  source: string;
  semanticLayerVersion: string;
  metrics: readonly string[];
  notes: readonly string[];
  locale?: string | undefined;
}) {
  return (
    <div className="wm-provenance">
      <div>
        As of {formatInstant(asOf, locale)} · Source <code>{source}</code> · Layer <code>{semanticLayerVersion}</code>
        {metrics.length > 0 ? ` · Metrics: ${metrics.join(', ')}` : ''}
      </div>
      {notes.map((n) => (
        <div key={n}>{n}</div>
      ))}
    </div>
  );
}

function ConfirmationCardView({
  confirmationId,
  pack,
  tool,
  risk,
  title,
  args,
  expiresAt,
  locale,
  client,
  datasets,
  onSelectOption,
  tileStyleUrl,
}: {
  confirmationId: string;
  pack: string;
  tool: string;
  risk: 'write' | 'destructive';
  title: string;
  args: Record<string, unknown>;
  expiresAt: string;
  locale?: string | undefined;
  client: RuntimeClient;
  datasets: ReadonlyMap<string, ChartDataset>;
  onSelectOption: (option: string) => void;
  tileStyleUrl?: string | null | undefined;
}) {
  const [status, setStatus] = useState<'pending' | 'busy' | 'approved' | 'denied' | 'error'>('pending');
  const [resultBlocks, setResultBlocks] = useState<ResultBlock[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);

  const keyedResults = resultBlocks.map((rb, n) => ({
    id: `${confirmationId}-res-${rb.type}-${n}`,
    block: rb,
  }));

  async function decide(decision: 'approve' | 'deny') {
    setStatus('busy');
    setErrorText(null);
    try {
      const res = await client.decideConfirmation(confirmationId, decision);
      setResultBlocks(res.blocks);
      setStatus(decision === 'approve' ? 'approved' : 'denied');
    } catch (e) {
      setStatus('error');
      setErrorText(e instanceof ApiProblemError ? uiMessageForProblem(e.problem) : 'Confirmation request failed.');
    }
  }

  return (
    <section className="wm-notice" aria-label={`Confirmation required: ${title}`}>
      <div className="wm-topbar__group" style={{ justifyContent: 'space-between', marginBottom: '0.5rem' }}>
        <strong>{title}</strong>
        <span className={`wm-badge ${risk === 'destructive' ? 'wm-badge--danger' : 'wm-badge--general'}`}>
          {risk} · {pack}/{tool}
        </span>
      </div>
      <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
        Expires {formatInstant(expiresAt, locale)}. Review every argument below before approving:
      </div>
      <dl className="wm-confirm-args">
        {Object.entries(args).map(([key, val]) => (
          <div key={key} style={{ display: 'grid', gridTemplateColumns: '9rem 1fr', gap: '0.5rem' }}>
            <dt style={{ fontWeight: 600 }}>{key}</dt>
            <dd style={{ margin: 0, wordBreak: 'break-word' }}>
              <code>{typeof val === 'string' ? val : JSON.stringify(val)}</code>
            </dd>
          </div>
        ))}
      </dl>
      {status === 'pending' || status === 'busy' ? (
        <div className="wm-topbar__group">
          <button
            type="button"
            className="wm-btn wm-btn--primary"
            disabled={status === 'busy'}
            onClick={() => void decide('approve')}
          >
            Approve
          </button>
          <button
            type="button"
            className="wm-btn wm-btn--danger"
            disabled={status === 'busy'}
            onClick={() => void decide('deny')}
          >
            Deny
          </button>
        </div>
      ) : status === 'approved' ? (
        <div className="wm-badge wm-badge--success">Approved</div>
      ) : status === 'denied' ? (
        <div className="wm-badge">Denied — nothing was sent</div>
      ) : null}
      {errorText && (
        <div className="wm-notice wm-notice--error" role="alert" style={{ marginTop: '0.5rem' }}>
          {errorText}
        </div>
      )}
      {keyedResults.length > 0 && (
        <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {keyedResults.map((entry) => (
            <BlockRenderer
              key={entry.id}
              block={entry.block}
              datasets={datasets}
              locale={locale}
              isRunning={false}
              onSelectOption={onSelectOption}
              client={client}
              tileStyleUrl={tileStyleUrl}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function BlockRenderer({
  block,
  datasets,
  defaultSparkline,
  locale,
  isRunning,
  onSelectOption,
  client,
  tileStyleUrl,
}: BlockRendererProps) {
  switch (block.type) {
    case 'text': {
      const b = block as { type: 'text'; text: string; origin?: 'general' };
      return <TextBlockView text={b.text} origin={b.origin} />;
    }
    case 'kpi': {
      const b = block as {
        type: 'kpi';
        label: string;
        value: number | null;
        unit: string | null;
        formatted: string;
        delta?: KpiDelta;
        sparkline?: readonly number[];
      };
      return (
        <KpiBlockView
          label={b.label}
          value={b.value}
          unit={b.unit}
          formatted={b.formatted}
          delta={b.delta}
          sparkline={b.sparkline ?? defaultSparkline}
          locale={locale}
        />
      );
    }
    case 'table': {
      const b = block as Extract<ResultBlock, { type: 'table' }>;
      return (
        <TableBlockView
          datasetId={b.datasetId}
          columns={b.columns}
          rows={b.rows}
          rowCount={b.rowCount}
          truncated={b.truncated}
          locale={locale}
        />
      );
    }
    case 'chart': {
      const b = block as Extract<ResultBlock, { type: 'chart' }>;
      return (
        <ChartBlockView
          datasetId={b.datasetId}
          spec={b.spec as Record<string, unknown>}
          dataset={datasets.get(b.datasetId)}
        />
      );
    }
    case 'map': {
      const b = block as {
        type: 'map';
        title?: string;
        geojson: GeoJsonFeatureCollection;
        bounds?: [number, number, number, number];
      };
      return <MapBlockView title={b.title} geojson={b.geojson} bounds={b.bounds} tileStyleUrl={tileStyleUrl} />;
    }
    case 'sql': {
      const b = block as Extract<ResultBlock, { type: 'sql' }>;
      return <SqlBlockView dialect={b.dialect} sql={b.sql} params={b.params} explanation={b.explanation} />;
    }
    case 'provenance': {
      const b = block as Extract<ResultBlock, { type: 'provenance' }>;
      return (
        <ProvenanceBlockView
          asOf={b.asOf}
          source={b.source}
          semanticLayerVersion={b.semanticLayerVersion}
          metrics={b.metrics}
          notes={b.notes}
          locale={locale}
        />
      );
    }
    case 'clarification': {
      const b = block as Extract<ResultBlock, { type: 'clarification' }>;
      return (
        <section className="wm-notice" aria-label="Clarification needed">
          <div style={{ fontWeight: 600, marginBottom: '0.5rem' }}>{b.question}</div>
          <div className="wm-topbar__group">
            {b.options.map((opt) => (
              <button
                key={opt}
                type="button"
                className="wm-btn"
                disabled={isRunning}
                onClick={() => onSelectOption(opt)}
              >
                {opt}
              </button>
            ))}
          </div>
        </section>
      );
    }
    case 'confirmation': {
      const b = block as {
        type: 'confirmation';
        confirmationId: string;
        pack: string;
        tool: string;
        risk: 'write' | 'destructive';
        title: string;
        args: Record<string, unknown>;
        expiresAt: string;
      };
      return (
        <ConfirmationCardView
          confirmationId={b.confirmationId}
          pack={b.pack}
          tool={b.tool}
          risk={b.risk}
          title={b.title}
          args={b.args}
          expiresAt={b.expiresAt}
          locale={locale}
          client={client}
          datasets={datasets}
          onSelectOption={onSelectOption}
          tileStyleUrl={tileStyleUrl}
        />
      );
    }
    case 'refusal': {
      const b = block as Extract<ResultBlock, { type: 'refusal' }>;
      return (
        <div className="wm-notice wm-notice--refusal" role="status">
          {b.reason}
        </div>
      );
    }
    case 'error': {
      const b = block as { type: 'error'; problem: Problem };
      return (
        <div className="wm-notice wm-notice--error" role="alert">
          <strong>{uiMessageForProblem(b.problem)}</strong>{' '}
          <span className="wm-badge wm-badge--danger">{b.problem.code}</span>
        </div>
      );
    }
    default:
      return (
        <div className="wm-notice" role="note">
          Unsupported content type: <code>{block.type}</code>
        </div>
      );
  }
}
