import { useCallback, useEffect, useMemo, useState } from 'react';
import { type AdminClient, ConsoleApiError, createAdminClient } from './api.js';
import type {
  AdminFeedbackItem,
  AdminPlanItem,
  AuditTraceEntry,
  EvalSummaryItem,
  HealthResponse,
  LayerReviewItem,
  PackAdminItem,
  PlanStatus,
} from './types.js';

export type ConsoleTab = 'review' | 'packs' | 'layers' | 'traces' | 'evals' | 'health';

export interface ConsoleAppProps {
  client?: AdminClient | undefined;
  initialPacks?: PackAdminItem[] | undefined;
  initialLayers?: LayerReviewItem[] | undefined;
  initialTraces?: AuditTraceEntry[] | undefined;
  initialEvals?: EvalSummaryItem[] | undefined;
}

const DEFAULT_PACKS: PackAdminItem[] = [
  {
    id: 'pdrl.sql',
    name: 'SQL Analytics',
    version: '0.1.0',
    enabled: true,
    sku: 'edition:data-assistant',
    permissions: { connections: ['postgres'], egress: [] },
    configSchema: {
      type: 'object',
      properties: {
        maxRows: { type: 'integer', description: 'Row cap per query', default: 1000 },
        statementTimeoutMs: { type: 'integer', description: 'Broker statement timeout (ms)', default: 10000 },
      },
    },
    config: { maxRows: 1000, statementTimeoutMs: 10000 },
  },
  {
    id: 'pdrl.charts',
    name: 'Charts',
    version: '0.1.0',
    enabled: true,
    sku: 'edition:data-assistant',
    permissions: { connections: [], egress: [] },
    configSchema: { type: 'object', properties: {} },
    config: {},
  },
  {
    id: 'pdrl.calc',
    name: 'Calculator & Pivots',
    version: '0.1.0',
    enabled: true,
    sku: 'edition:data-assistant',
    permissions: { connections: [], egress: [], executor: true },
    configSchema: {
      type: 'object',
      properties: {
        expressionTimeoutMs: { type: 'integer', description: 'Executor eval timeout (ms)', default: 1000 },
      },
    },
    config: { expressionTimeoutMs: 1000 },
  },
];

const DEFAULT_LAYERS: LayerReviewItem[] = [
  {
    sourceId: 'demo-ops',
    layerId: 'demo-ops',
    version: '2026-12-02.1',
    approved: true,
    approvedBy: 'admin-1',
    entities: 4,
    metrics: 9,
    dimensions: 14,
    sensitiveColumns: 2,
    needsDecisionCount: 0,
  },
  {
    sourceId: 'pagila',
    layerId: 'pagila',
    version: '2026-12-06.1',
    approved: true,
    approvedBy: 'admin-1',
    entities: 9,
    metrics: 11,
    dimensions: 15,
    sensitiveColumns: 4,
    needsDecisionCount: 0,
  },
];

const DEFAULT_TRACES: AuditTraceEntry[] = [
  {
    seq: 104,
    at: '2026-12-08T10:15:00Z',
    actor: 'user:user-1',
    action: 'run.finished',
    runId: '01938a6e-5000-7c00-9000-000000000011',
    policyDecision: 'allow',
    planCache: 'hit',
    tainted: false,
  },
  {
    seq: 103,
    at: '2026-12-08T10:14:20Z',
    actor: 'user:admin-1',
    action: 'plan.approved',
    runId: null,
    policyDecision: 'allow',
    planCache: null,
    tainted: false,
  },
];

const DEFAULT_EVALS: EvalSummaryItem[] = [
  {
    dataset: 'demo-ops v2',
    model: 'qwen2.5-coder:7b',
    accuracyPct: 90.4,
    coveragePct: 98.6,
    wrongRatePct: 9.5,
    refusalPrecisionPct: 86.7,
    followUpPct: 75.0,
  },
  {
    dataset: 'pagila',
    model: 'qwen2.5-coder:7b',
    accuracyPct: 68.5,
    coveragePct: 93.8,
    wrongRatePct: 26.6,
    refusalPrecisionPct: 100.0,
    followUpPct: 81.5,
  },
];

function formatTs(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
}

export function ConsoleApp({
  client: providedClient,
  initialPacks = DEFAULT_PACKS,
  initialLayers = DEFAULT_LAYERS,
  initialTraces = DEFAULT_TRACES,
  initialEvals = DEFAULT_EVALS,
}: ConsoleAppProps) {
  const client = useMemo(() => providedClient ?? createAdminClient(), [providedClient]);

  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [tab, setTab] = useState<ConsoleTab>('review');
  const [planStatus, setPlanStatus] = useState<PlanStatus>('pending');
  const [plans, setPlans] = useState<AdminPlanItem[]>([]);
  const [feedback, setFeedback] = useState<AdminFeedbackItem[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [packs, setPacks] = useState<PackAdminItem[]>(initialPacks);
  const [layers, setLayers] = useState<LayerReviewItem[]>(initialLayers);
  const [traceFilter, setTraceFilter] = useState('');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setErrorText(null);
    try {
      const [planRows, feedbackRows, healthRes] = await Promise.all([
        client.listPlans(planStatus),
        client.listFeedback(),
        client.getHealth(),
      ]);
      setPlans(planRows);
      setFeedback(feedbackRows);
      setHealth(healthRes);
    } catch (e) {
      if (e instanceof ConsoleApiError) {
        setErrorText(
          e.problem.code === 'FORBIDDEN'
            ? 'Access denied (403 FORBIDDEN): admin role required.'
            : (e.problem.detail ?? e.problem.title),
        );
      } else {
        setErrorText('Failed to load admin data.');
      }
    } finally {
      setLoading(false);
    }
  }, [client, planStatus]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  async function decidePlan(id: string, decision: 'approve' | 'reject') {
    setErrorText(null);
    try {
      if (decision === 'approve') await client.approvePlan(id);
      else await client.rejectPlan(id);
      await loadAdminData();
    } catch (e) {
      if (e instanceof ConsoleApiError) setErrorText(e.problem.detail ?? e.problem.title);
    }
  }

  const filteredTraces = useMemo(() => {
    const q = traceFilter.trim().toLowerCase();
    if (!q) return initialTraces;
    return initialTraces.filter(
      (t) =>
        t.action.toLowerCase().includes(q) ||
        t.actor.toLowerCase().includes(q) ||
        (t.runId ?? '').toLowerCase().includes(q),
    );
  }, [initialTraces, traceFilter]);

  const tabs: Array<{ id: ConsoleTab; label: string }> = [
    { id: 'review', label: 'Review Queue & Feedback' },
    { id: 'packs', label: 'Packs' },
    { id: 'layers', label: 'Semantic Layers' },
    { id: 'traces', label: 'Traces & Audit' },
    { id: 'evals', label: 'Eval Reports' },
    { id: 'health', label: 'Health' },
  ];

  return (
    <div className="wm-console">
      <header className="wm-console__header">
        <div>
          <h1 style={{ margin: 0, fontSize: '1.35rem' }}>Wingman Admin Console</h1>
          <div style={{ fontSize: '0.825rem', color: 'var(--text-muted)' }}>
            Plan cache review, packs, semantic layers, audit traces, evals & health
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="wm-btn" onClick={() => void loadAdminData()} disabled={loading}>
            Refresh
          </button>
          <button type="button" className="wm-btn" onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}>
            {theme === 'light' ? 'Dark theme' : 'Light theme'}
          </button>
        </div>
      </header>

      <div className="wm-tabs" role="tablist" aria-label="Admin sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`wm-btn ${tab === t.id ? 'wm-btn--primary' : ''}`.trim()}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {errorText && (
        <div className="wm-card" role="alert" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
          {errorText}
        </div>
      )}

      <main>
        {tab === 'review' && (
          <section role="tabpanel" aria-label="Review Queue & Feedback">
            <div className="wm-card">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                }}
              >
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Plan Cache Review Queue</h2>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.875rem' }}>
                  <span>Status</span>
                  <select
                    className="wm-input"
                    aria-label="Filter plans by status"
                    value={planStatus}
                    onChange={(e) => setPlanStatus(e.target.value as PlanStatus)}
                  >
                    <option value="pending">Pending</option>
                    <option value="approved">Approved</option>
                    <option value="rejected">Rejected</option>
                  </select>
                </label>
              </div>

              {plans.length === 0 ? (
                <p style={{ color: 'var(--text-muted)' }}>No {planStatus} plans in the queue.</p>
              ) : (
                <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {plans.map((p) => (
                    <article key={p.id} className="wm-card" style={{ marginBottom: 0 }}>
                      <div
                        style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}
                      >
                        <strong>{p.question}</strong>
                        <span className="wm-badge">
                          {p.status} · {p.sourceId} · layer {p.layerVersion} · hits: {p.hits}
                        </span>
                      </div>
                      <pre className="wm-pre">{JSON.stringify(p.plannerOutput, null, 2)}</pre>
                      {p.status === 'pending' && (
                        <div style={{ display: 'flex', gap: '0.5rem' }}>
                          <button
                            type="button"
                            className="wm-btn wm-btn--primary"
                            onClick={() => void decidePlan(p.id, 'approve')}
                          >
                            Approve plan
                          </button>
                          <button
                            type="button"
                            className="wm-btn wm-btn--danger"
                            onClick={() => void decidePlan(p.id, 'reject')}
                          >
                            Reject plan
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>

            <div className="wm-card">
              <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>User Feedback & Golden Review</h2>
              {feedback.length === 0 ? (
                <p style={{ color: 'var(--text-muted)' }}>No user feedback recorded yet.</p>
              ) : (
                <table className="wm-table">
                  <thead>
                    <tr>
                      <th>Rating</th>
                      <th>Question</th>
                      <th>Outcome</th>
                      <th>Comment</th>
                      <th>Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {feedback.map((f) => (
                      <tr key={`${f.runId}-${f.at}`}>
                        <td>
                          <span className={`wm-badge ${f.rating === 'up' ? 'wm-badge--ok' : 'wm-badge--err'}`}>
                            {f.rating}
                          </span>
                        </td>
                        <td>{f.question ?? '(question not stored)'}</td>
                        <td>{f.outcome ?? '—'}</td>
                        <td>{f.comment ?? '—'}</td>
                        <td>{formatTs(f.at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {tab === 'packs' && (
          <section role="tabpanel" aria-label="Packs">
            {packs.map((pk) => (
              <div key={pk.id} className="wm-card">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <strong>{pk.name}</strong>{' '}
                    <code>
                      ({pk.id}@{pk.version})
                    </code>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      SKU: {pk.sku} · Connections: {pk.permissions.connections.join(', ') || 'none'} · Egress:{' '}
                      {pk.permissions.egress.join(', ') || 'none'}
                    </div>
                  </div>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                    <input
                      type="checkbox"
                      checked={pk.enabled}
                      aria-label={`Enable ${pk.name}`}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPacks((prev) => prev.map((x) => (x.id === pk.id ? { ...x, enabled: checked } : x)));
                      }}
                    />
                    <span>{pk.enabled ? 'Enabled' : 'Disabled'}</span>
                  </label>
                </div>

                {pk.configSchema.properties && Object.keys(pk.configSchema.properties).length > 0 && (
                  <div style={{ marginTop: '0.75rem', display: 'grid', gap: '0.5rem' }}>
                    {Object.entries(pk.configSchema.properties).map(([propKey, propSchema]) => {
                      const val = pk.config[propKey] ?? propSchema.default ?? '';
                      return (
                        <label
                          key={propKey}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '14rem 1fr',
                            gap: '0.5rem',
                            alignItems: 'center',
                          }}
                        >
                          <span>{propSchema.description ?? propKey}</span>
                          <input
                            className="wm-input"
                            type={propSchema.type === 'integer' || propSchema.type === 'number' ? 'number' : 'text'}
                            value={String(val)}
                            onChange={(e) => {
                              const nextVal =
                                propSchema.type === 'integer' || propSchema.type === 'number'
                                  ? Number(e.target.value)
                                  : e.target.value;
                              setPacks((prev) =>
                                prev.map((x) =>
                                  x.id === pk.id ? { ...x, config: { ...x.config, [propKey]: nextVal } } : x,
                                ),
                              );
                            }}
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </section>
        )}

        {tab === 'layers' && (
          <section role="tabpanel" aria-label="Semantic Layers">
            <div className="wm-card">
              <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Semantic Layer Review & Approval</h2>
              <table className="wm-table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Version</th>
                    <th>Coverage</th>
                    <th>Sensitive</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {layers.map((l) => (
                    <tr key={l.sourceId}>
                      <td>
                        <code>{l.sourceId}</code>
                      </td>
                      <td>
                        <code>{l.version}</code>
                      </td>
                      <td>
                        {l.entities} entities · {l.metrics} metrics · {l.dimensions} dims
                      </td>
                      <td>{l.sensitiveColumns} cols</td>
                      <td>
                        <span className={`wm-badge ${l.approved ? 'wm-badge--ok' : 'wm-badge--warn'}`}>
                          {l.approved ? 'Approved' : `${l.needsDecisionCount} needs decision`}
                        </span>
                      </td>
                      <td>
                        {!l.approved && (
                          <button
                            type="button"
                            className="wm-btn wm-btn--primary"
                            onClick={() =>
                              setLayers((prev) =>
                                prev.map((x) =>
                                  x.sourceId === l.sourceId ? { ...x, approved: true, approvedBy: 'admin-1' } : x,
                                ),
                              )
                            }
                          >
                            Mark approved
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'traces' && (
          <section role="tabpanel" aria-label="Traces & Audit">
            <div className="wm-card">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '0.75rem',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                }}
              >
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Traces & Hash-Chained Audit Log</h2>
                <input
                  type="search"
                  className="wm-input"
                  aria-label="Filter audit traces"
                  placeholder="Filter by action, actor, runId…"
                  value={traceFilter}
                  onChange={(e) => setTraceFilter(e.target.value)}
                />
              </div>
              <table className="wm-table">
                <thead>
                  <tr>
                    <th>Seq</th>
                    <th>Action</th>
                    <th>Actor</th>
                    <th>Policy</th>
                    <th>Plan Cache</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTraces.map((t) => (
                    <tr key={t.seq}>
                      <td>{t.seq}</td>
                      <td>
                        <code>{t.action}</code>
                      </td>
                      <td>{t.actor}</td>
                      <td>{t.policyDecision ?? '—'}</td>
                      <td>{t.planCache ?? '—'}</td>
                      <td>{formatTs(t.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'evals' && (
          <section role="tabpanel" aria-label="Eval Reports">
            <div className="wm-card">
              <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Evaluation Reports</h2>
              <table className="wm-table">
                <thead>
                  <tr>
                    <th>Dataset</th>
                    <th>Model</th>
                    <th>Accuracy</th>
                    <th>Coverage</th>
                    <th>Wrong-answer</th>
                    <th>Refusal precision</th>
                    <th>Follow-ups</th>
                  </tr>
                </thead>
                <tbody>
                  {initialEvals.map((ev) => (
                    <tr key={`${ev.dataset}-${ev.model}`}>
                      <td>{ev.dataset}</td>
                      <td>
                        <code>{ev.model}</code>
                      </td>
                      <td>{ev.accuracyPct.toFixed(1)}%</td>
                      <td>{ev.coveragePct.toFixed(1)}%</td>
                      <td>{ev.wrongRatePct.toFixed(1)}%</td>
                      <td>{ev.refusalPrecisionPct.toFixed(1)}%</td>
                      <td>{ev.followUpPct.toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'health' && (
          <section role="tabpanel" aria-label="Health">
            {health ? (
              <div className="wm-grid">
                <div className="wm-card">
                  <div>Overall Status</div>
                  <strong style={{ fontSize: '1.25rem' }}>{health.status.toUpperCase()}</strong>
                </div>
                <div className="wm-card">
                  <div>Core Database</div>
                  <strong style={{ fontSize: '1.25rem' }}>{health.checks.coreDb.toUpperCase()}</strong>
                </div>
                <div className="wm-card">
                  <div>LLM Probe</div>
                  <strong style={{ fontSize: '1.25rem' }}>{health.checks.llm}</strong>
                </div>
                {Object.entries(health.checks.sources).map(([sid, s]) => (
                  <div key={sid} className="wm-card">
                    <div>
                      Source: <code>{sid}</code>
                    </div>
                    <strong>{s.status}</strong>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      Layer: {s.layerVersion ?? 'none'}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="wm-card">Loading health status…</div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
