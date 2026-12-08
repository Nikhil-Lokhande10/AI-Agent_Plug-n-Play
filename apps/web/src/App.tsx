import {
  type AppendMessage,
  AssistantRuntimeProvider,
  ComposerPrimitive,
  type ThreadMessageLike,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from '@assistant-ui/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiProblemError, createRuntimeClient, type RuntimeClient, uiMessageForProblem } from './api.js';
import { BlockRenderer } from './blocks/BlockRenderer.js';
import type { ChartDataset } from './blocks/ChartBlockView.js';
import { ConnectionsDialog } from './components/ConnectionsDialog.js';
import { FeedbackControls } from './components/FeedbackControls.js';
import { Sidebar } from './components/Sidebar.js';
import { ToolActivityPanel } from './components/ToolActivityPanel.js';
import type {
  ConversationSummary,
  DevTenantInfo,
  ExtendedBlock,
  Feedback,
  MeResponse,
  ResultBlock,
  RuntimeEvent,
  StepItem,
  UiTurn,
} from './types.js';

export interface ChatAppProps {
  client?: RuntimeClient | undefined;
  initialConversationId?: string | null | undefined;
  embedMode?: boolean | undefined;
  /** Trusted host origin when running inside <wingman-widget> iframe (T3.12). */
  allowedParentOrigin?: string | null | undefined;
  /** Trusted customer/offline MapLibre style URL from config (never from model output). */
  tileStyleUrl?: string | null | undefined;
  pollIntervalMs?: number | undefined;
}

function deriveTurnDatasetsAndSparkline(blocks: readonly ExtendedBlock[]): {
  datasets: Map<string, ChartDataset>;
  sparkline: number[] | undefined;
} {
  const datasets = new Map<string, ChartDataset>();
  let sparkline: number[] | undefined;
  for (const b of blocks) {
    if (b.type === 'table') {
      const tb = b as Extract<ResultBlock, { type: 'table' }>;
      datasets.set(tb.datasetId, { columns: tb.columns, rows: tb.rows });
      if (!sparkline && tb.rows.length >= 2) {
        const measureIdx = tb.columns.findIndex((c) => c.kind === 'measure' || c.dataType === 'number');
        if (measureIdx >= 0) {
          const series = tb.rows
            .map((r) => r[measureIdx])
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
          if (series.length >= 2) sparkline = series;
        }
      }
    }
  }
  return { datasets, sparkline };
}

function turnToAssistantUiMessages(turn: UiTurn): ThreadMessageLike[] {
  const out: ThreadMessageLike[] = [
    {
      id: `${turn.runId}:user`,
      role: 'user',
      content: [{ type: 'text', text: turn.question ?? '(question text not stored)' }],
    },
  ];
  const textSummary = turn.blocks
    .filter((b): b is Extract<ResultBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n');
  out.push({
    id: `${turn.runId}:assistant`,
    role: 'assistant',
    content: [{ type: 'text', text: textSummary || turn.status }],
  });
  return out;
}

export function ChatApp({
  client: providedClient,
  initialConversationId,
  embedMode = false,
  allowedParentOrigin,
  tileStyleUrl,
  pollIntervalMs,
}: ChatAppProps) {
  const [sessionExpired, setSessionExpired] = useState(false);

  const client = useMemo(
    () =>
      providedClient ??
      createRuntimeClient({
        initialAuth: { devTenant: '', devUser: 'user-1', devRoles: 'member' },
        onSessionExpired: () => setSessionExpired(true),
      }),
    [providedClient],
  );

  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [devTenants, setDevTenants] = useState<DevTenantInfo[]>([]);
  const [selectedDevTenant, setSelectedDevTenant] = useState<string>('');
  const [starters, setStarters] = useState<string[]>([]);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarLoading, setSidebarLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [activeConversationId, setActiveConversationId] = useState<string | null>(() => {
    if (initialConversationId !== undefined) return initialConversationId;
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('c');
    }
    return null;
  });

  const [turns, setTurns] = useState<UiTurn[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [editingTurnId, setEditingTurnId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [connectionsOpen, setConnectionsOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const initialConvRef = useRef<string | null>(activeConversationId);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // T3.12 widget postMessage session hand-over with strict origin checks.
  useEffect(() => {
    if (!embedMode || !allowedParentOrigin) return;
    function onMessage(event: MessageEvent) {
      if (event.origin !== allowedParentOrigin) return;
      const data = event.data as { type?: unknown; assertion?: unknown } | null;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'wingman:session-assertion' && typeof data.assertion === 'string') {
        void client
          .exchangeSession(data.assertion)
          .then(() => {
            setSessionExpired(false);
            window.parent.postMessage({ type: 'wingman:session-ready' }, allowedParentOrigin);
          })
          .catch(() => {
            setSessionExpired(true);
            window.parent.postMessage({ type: 'wingman:session-error' }, allowedParentOrigin);
          });
      }
    }
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ type: 'wingman:widget-ready' }, allowedParentOrigin);
    return () => window.removeEventListener('message', onMessage);
  }, [embedMode, allowedParentOrigin, client]);

  const loadConversations = useCallback(
    async (query: string, cursor?: string) => {
      setSidebarLoading(true);
      try {
        const res = await client.listConversations({
          ...(query.trim() ? { query: query.trim() } : {}),
          ...(cursor ? { cursor } : {}),
        });
        setConversations((prev) => (cursor ? [...prev, ...res.conversations] : res.conversations));
        setNextCursor(res.nextCursor);
      } catch (e) {
        if (e instanceof ApiProblemError && e.problem.status === 401) setSessionExpired(true);
      } finally {
        setSidebarLoading(false);
      }
    },
    [client],
  );

  const selectConversation = useCallback(
    async (id: string | null) => {
      setActiveConversationId(id);
      setInputError(null);
      setBannerError(null);
      setEditingTurnId(null);
      if (typeof window !== 'undefined' && !embedMode) {
        const url = new URL(window.location.href);
        if (id) url.searchParams.set('c', id);
        else url.searchParams.delete('c');
        window.history.replaceState(null, '', url.toString());
      }
      if (!id) {
        setTurns([]);
        return;
      }
      try {
        const detail = await client.getConversation(id);
        setTurns(detail.turns);
        // If a turn is still running in another tab, poll GET /runs/:runId (runtime-api-v1.md §2.5 & §2.9).
        const runningTurn = detail.turns.find((t) => t.status === 'running');
        if (runningTurn) {
          setIsRunning(true);
          setActiveRunId(runningTurn.runId);
        }
      } catch (e) {
        if (e instanceof ApiProblemError && e.problem.code === 'NOT_FOUND') {
          setConversations((prev) => prev.filter((c) => c.id !== id));
          setActiveConversationId(null);
          setTurns([]);
        } else if (e instanceof ApiProblemError) {
          setBannerError(uiMessageForProblem(e.problem));
        }
      }
    },
    [client, embedMode],
  );

  // Poll a turn that was already `running` on page reload (runtime-api-v1.md §2.5).
  useEffect(() => {
    if (!isRunning || !activeRunId || abortRef.current !== null) return;
    let cancelled = false;
    const interval = pollIntervalMs ?? 1500;
    const timer = setInterval(() => {
      void client
        .getRun(activeRunId)
        .then((updated) => {
          if (cancelled) return;
          setTurns((prev) => prev.map((t) => (t.runId === updated.runId ? updated : t)));
          if (updated.status !== 'running') {
            setIsRunning(false);
            setActiveRunId(null);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setIsRunning(false);
            setActiveRunId(null);
          }
        });
    }, interval);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isRunning, activeRunId, client, pollIntervalMs]);

  const bootstrap = useCallback(
    async (convToLoad?: string | null) => {
      setBannerError(null);
      try {
        const tenants = await client.getDevTenants();
        setDevTenants(tenants);
        const firstTenant = tenants[0];
        if (firstTenant && !client.getAuth().devTenant && !client.getAuth().sessionToken) {
          client.setAuth({ devTenant: firstTenant.slug });
          setSelectedDevTenant(firstTenant.slug);
        } else {
          setSelectedDevTenant(client.getAuth().devTenant);
        }

        const [meRes, startersRes] = await Promise.all([client.getMe(), client.getStarters()]);
        setMe(meRes);
        setStarters(startersRes.starters.map((s) => s.text));
        setSessionExpired(false);
        await loadConversations('');
        const targetId = convToLoad !== undefined ? convToLoad : initialConvRef.current;
        initialConvRef.current = null;
        if (targetId) {
          await selectConversation(targetId);
        }
      } catch (e) {
        if (e instanceof ApiProblemError) {
          if (e.problem.status === 401) setSessionExpired(true);
          else setBannerError(uiMessageForProblem(e.problem));
        }
      }
    },
    [client, loadConversations, selectConversation],
  );

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleSearchChange = useCallback(
    (q: string) => {
      setSearchQuery(q);
      void loadConversations(q);
    },
    [loadConversations],
  );

  const sendQuestion = useCallback(
    async (rawText: string, replacesRunId?: string | null) => {
      const text = rawText.trim();
      if (!text) return;
      if (text.length > 500) {
        setInputError('Questions must be 500 characters or fewer.');
        return;
      }
      setInputError(null);
      setBannerError(null);

      let convId = activeConversationId;
      if (!convId) {
        try {
          const created = await client.createConversation();
          convId = created.conversationId;
          setActiveConversationId(convId);
          if (typeof window !== 'undefined' && !embedMode) {
            const url = new URL(window.location.href);
            url.searchParams.set('c', convId);
            window.history.replaceState(null, '', url.toString());
          }
        } catch (e) {
          if (e instanceof ApiProblemError) setBannerError(uiMessageForProblem(e.problem));
          return;
        }
      }

      const tempRunId = `pending-${performance.now()}`;
      const optimisticTurn: UiTurn = {
        runId: tempRunId,
        question: text,
        createdAt: '',
        finishedAt: null,
        status: 'running',
        outcome: null,
        blocks: [],
        feedback: null,
        steps: [],
      };

      setTurns((prev) => {
        const base = replacesRunId ? prev.filter((t) => t.runId !== replacesRunId) : prev;
        return [...base, optimisticTurn];
      });

      const ac = new AbortController();
      abortRef.current = ac;
      setIsRunning(true);
      let currentId = tempRunId;

      const handleEvent = (evt: RuntimeEvent) => {
        if (evt.event === 'run.started') {
          const realId = evt.data.runId;
          currentId = realId;
          setActiveRunId(realId);
          setTurns((prev) => prev.map((t) => (t.runId === tempRunId ? { ...t, runId: realId } : t)));
          return;
        }

        setTurns((prev) =>
          prev.map((t) => {
            if (t.runId !== currentId) return t;
            if (evt.event === 'step') {
              const step: StepItem = evt.data;
              const existing = t.steps ?? [];
              const idx = existing.findIndex((s) => s.stepId === step.stepId);
              const nextSteps = idx >= 0 ? existing.map((s, i) => (i === idx ? step : s)) : [...existing, step];
              return { ...t, steps: nextSteps };
            }
            if (evt.event === 'block') {
              return { ...t, blocks: [...t.blocks, evt.data.block] };
            }
            if (evt.event === 'run.completed') {
              return {
                ...t,
                status: evt.data.outcome === 'failed' ? 'failed' : 'done',
                outcome: evt.data.outcome,
                timings: evt.data.timings,
              };
            }
            if (evt.event === 'run.failed') {
              const hasErrorBlock = t.blocks.some((b) => b.type === 'error');
              return {
                ...t,
                status: 'failed',
                outcome: 'failed',
                blocks: hasErrorBlock ? t.blocks : [...t.blocks, { type: 'error', problem: evt.data.problem }],
              };
            }
            if (evt.event === 'run.cancelled') {
              return { ...t, status: 'cancelled', outcome: null };
            }
            return t;
          }),
        );
      };

      try {
        await client.streamMessage({
          conversationId: convId,
          text,
          replacesRunId: replacesRunId ?? null,
          signal: ac.signal,
          ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
          onEvent: handleEvent,
          onRecoveredTurn: (recovered) => {
            setTurns((prev) => prev.map((t) => (t.runId === currentId ? { ...t, ...recovered } : t)));
          },
        });
        await loadConversations(searchQuery);
      } catch (e) {
        setTurns((prev) => prev.filter((t) => t.runId !== tempRunId));
        if (e instanceof ApiProblemError) {
          if (e.problem.code === 'INPUT_INVALID' || e.problem.code === 'QUERY_TOO_EXPENSIVE') {
            setInputError(uiMessageForProblem(e.problem));
          } else if (e.problem.code === 'NOT_FOUND') {
            setConversations((prev) => prev.filter((c) => c.id !== convId));
            setActiveConversationId(null);
            setTurns([]);
            setBannerError(uiMessageForProblem(e.problem));
          } else if (e.problem.code === 'LIMIT_EXCEEDED') {
            setBannerError(uiMessageForProblem(e.problem));
          } else {
            setBannerError(uiMessageForProblem(e.problem));
          }
        } else {
          setBannerError('Connection failed while sending your message.');
        }
      } finally {
        abortRef.current = null;
        setIsRunning(false);
        setActiveRunId(null);
      }
    },
    [activeConversationId, client, embedMode, loadConversations, pollIntervalMs, searchQuery],
  );

  const stopActiveRun = useCallback(async () => {
    const rid = activeRunId;
    if (rid) {
      try {
        await client.cancelRun(rid);
      } catch {
        // Ignore cancel errors if run already settled.
      }
    }
    abortRef.current?.abort();
    setTurns((prev) => prev.map((t) => (t.status === 'running' ? { ...t, status: 'cancelled', outcome: null } : t)));
    setIsRunning(false);
    setActiveRunId(null);
  }, [activeRunId, client]);

  const handleRenameConversation = useCallback(
    async (id: string, title: string) => {
      try {
        const updated = await client.renameConversation(id, title);
        setConversations((prev) => prev.map((c) => (c.id === id ? updated : c)));
      } catch (e) {
        if (e instanceof ApiProblemError) setBannerError(uiMessageForProblem(e.problem));
      }
    },
    [client],
  );

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      try {
        await client.deleteConversation(id);
        setConversations((prev) => prev.filter((c) => c.id !== id));
        if (activeConversationId === id) {
          await selectConversation(null);
        }
      } catch (e) {
        if (e instanceof ApiProblemError && e.problem.code === 'NOT_FOUND') {
          setConversations((prev) => prev.filter((c) => c.id !== id));
          if (activeConversationId === id) await selectConversation(null);
        } else if (e instanceof ApiProblemError) {
          setBannerError(uiMessageForProblem(e.problem));
        }
      }
    },
    [activeConversationId, client, selectConversation],
  );

  const handleSaveFeedback = useCallback(
    async (runId: string, feedback: Feedback) => {
      try {
        await client.putFeedback(runId, feedback);
        setTurns((prev) => prev.map((t) => (t.runId === runId ? { ...t, feedback } : t)));
      } catch (e) {
        if (e instanceof ApiProblemError) setBannerError(uiMessageForProblem(e.problem));
      }
    },
    [client],
  );

  const handleClearFeedback = useCallback(
    async (runId: string) => {
      try {
        await client.deleteFeedback(runId);
        setTurns((prev) => prev.map((t) => (t.runId === runId ? { ...t, feedback: null } : t)));
      } catch (e) {
        if (e instanceof ApiProblemError) setBannerError(uiMessageForProblem(e.problem));
      }
    },
    [client],
  );

  // Bridge Wingman turns into @assistant-ui/react's ExternalStoreRuntime.
  const auiMessages = useMemo(() => turns.flatMap(turnToAssistantUiMessages), [turns]);
  const auiSuggestions = useMemo(() => starters.map((text) => ({ prompt: text })), [starters]);

  const onNewFromAui = useCallback(
    async (msg: AppendMessage) => {
      const text = msg.content
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text)
        .join('\n');
      await sendQuestion(text);
    },
    [sendQuestion],
  );

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    isRunning,
    messages: auiMessages,
    suggestions: auiSuggestions,
    convertMessage: (m) => m,
    onNew: onNewFromAui,
    onCancel: stopActiveRun,
  });

  const latestFinishedRunId = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i];
      if (t && t.status !== 'running') return t.runId;
    }
    return null;
  }, [turns]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className={`wm-shell ${embedMode ? 'wm-shell--embed' : ''}`.trim()}>
        {!embedMode && (
          <Sidebar
            conversations={conversations}
            activeId={activeConversationId}
            searchQuery={searchQuery}
            hasMore={nextCursor !== null}
            isLoading={sidebarLoading}
            locale={me?.tenant.locale}
            collapsed={!sidebarOpen}
            onSearchChange={handleSearchChange}
            onNewChat={() => void selectConversation(null)}
            onSelectConversation={(id) => void selectConversation(id)}
            onRenameConversation={handleRenameConversation}
            onDeleteConversation={handleDeleteConversation}
            onLoadMore={() => {
              if (nextCursor) void loadConversations(searchQuery, nextCursor);
            }}
          />
        )}

        <div className="wm-main">
          <header className="wm-topbar">
            <div className="wm-topbar__group">
              {!embedMode && (
                <button
                  type="button"
                  className="wm-btn wm-btn--sm"
                  aria-label="Toggle conversation sidebar"
                  aria-expanded={sidebarOpen}
                  onClick={() => setSidebarOpen((v) => !v)}
                >
                  ☰
                </button>
              )}
              <h1 style={{ margin: 0, fontSize: '1.05rem' }}>Wingman</h1>
              {me && (
                <span className="wm-badge" title={`Signed in as ${me.user.ref}`}>
                  {me.tenant.name} · {me.user.ref}
                </span>
              )}
            </div>

            <div className="wm-topbar__group">
              {devTenants.length > 0 && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.825rem' }}>
                  <span>Workspace</span>
                  <select
                    className="wm-input"
                    aria-label="Switch workspace"
                    value={selectedDevTenant}
                    onChange={(e) => {
                      const slug = e.target.value;
                      setSelectedDevTenant(slug);
                      client.setAuth({ devTenant: slug });
                      void selectConversation(null).then(() => bootstrap(null));
                    }}
                  >
                    {devTenants.map((t) => (
                      <option key={t.slug} value={t.slug}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <button type="button" className="wm-btn wm-btn--sm" onClick={() => setConnectionsOpen(true)}>
                Connections
              </button>

              <button
                type="button"
                className="wm-btn wm-btn--sm"
                aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
                onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              >
                {theme === 'light' ? 'Dark theme' : 'Light theme'}
              </button>
            </div>
          </header>

          {sessionExpired && (
            <div className="wm-notice wm-notice--error" role="alert" style={{ margin: '0.75rem 1.25rem 0' }}>
              Your session has ended. Ask your host application to sign in again.
            </div>
          )}

          {bannerError && (
            <div className="wm-notice wm-notice--error" role="alert" style={{ margin: '0.75rem 1.25rem 0' }}>
              {bannerError}
            </div>
          )}

          <main aria-label="Chat" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <ThreadPrimitive.Root className="wm-thread-root">
              <ThreadPrimitive.Viewport className="wm-viewport">
                {turns.length === 0 ? (
                  <div className="wm-empty">
                    <h2 style={{ fontSize: '1.3rem', marginBottom: '0.35rem' }}>Ask a question about your data</h2>
                    <p style={{ color: 'var(--text-muted)', margin: 0 }}>
                      Every number comes from verified tools with full SQL and provenance.
                    </p>
                    {starters.length > 0 && (
                      <section className="wm-starters" aria-label="Starter questions">
                        {starters.map((s) => (
                          <button
                            key={s}
                            type="button"
                            className="wm-starter-chip"
                            disabled={isRunning}
                            onClick={() => void sendQuestion(s)}
                          >
                            {s}
                          </button>
                        ))}
                      </section>
                    )}
                  </div>
                ) : (
                  turns.map((turn) => {
                    const { datasets, sparkline } = deriveTurnDatasetsAndSparkline(turn.blocks);
                    const isLatestFinished = turn.runId === latestFinishedRunId && !isRunning;
                    const canGiveFeedback = turn.status === 'done' || turn.status === 'failed';

                    const keyedBlocks = turn.blocks.map((b, n) => ({
                      id: `${turn.runId}-${b.type}-${n}`,
                      block: b,
                    }));

                    return (
                      <article key={turn.runId} className="wm-turn" aria-label="Conversation turn">
                        {editingTurnId === turn.runId ? (
                          <form
                            className="wm-question-bubble"
                            style={{ width: '100%' }}
                            onSubmit={(e) => {
                              e.preventDefault();
                              const nextText = editingText;
                              setEditingTurnId(null);
                              void sendQuestion(nextText, turn.runId);
                            }}
                          >
                            <label htmlFor={`edit-${turn.runId}`} style={{ fontWeight: 600, fontSize: '0.825rem' }}>
                              Edit question
                            </label>
                            <textarea
                              id={`edit-${turn.runId}`}
                              className="wm-composer-input"
                              style={{ width: '100%', marginTop: '0.35rem' }}
                              maxLength={500}
                              value={editingText}
                              onChange={(e) => setEditingText(e.target.value)}
                            />
                            <div className="wm-topbar__group" style={{ marginTop: '0.4rem' }}>
                              <button type="submit" className="wm-btn wm-btn--sm wm-btn--primary">
                                Send edited question
                              </button>
                              <button
                                type="button"
                                className="wm-btn wm-btn--sm"
                                onClick={() => setEditingTurnId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        ) : (
                          <div className="wm-question-bubble">
                            <div>{turn.question ?? '(question text not stored)'}</div>
                          </div>
                        )}

                        <div className="wm-answer-card">
                          <ToolActivityPanel
                            steps={turn.steps ?? []}
                            timings={turn.timings}
                            isRunning={turn.status === 'running'}
                          />

                          {keyedBlocks.map((entry) => (
                            <BlockRenderer
                              key={entry.id}
                              block={entry.block}
                              datasets={datasets}
                              defaultSparkline={sparkline}
                              locale={me?.tenant.locale}
                              isRunning={isRunning}
                              onSelectOption={(opt) => void sendQuestion(opt)}
                              client={client}
                              tileStyleUrl={tileStyleUrl}
                            />
                          ))}

                          {turn.status === 'cancelled' && <div className="wm-badge">Stopped by user</div>}

                          <div className="wm-turn-footer">
                            {canGiveFeedback ? (
                              <FeedbackControls
                                runId={turn.runId}
                                feedback={turn.feedback}
                                onSaveFeedback={handleSaveFeedback}
                                onClearFeedback={handleClearFeedback}
                              />
                            ) : (
                              <span />
                            )}

                            {isLatestFinished && turn.question && (
                              <div className="wm-topbar__group">
                                <button
                                  type="button"
                                  className="wm-btn wm-btn--sm"
                                  onClick={() => {
                                    setEditingTurnId(turn.runId);
                                    setEditingText(turn.question ?? '');
                                  }}
                                >
                                  Edit & resend
                                </button>
                                <button
                                  type="button"
                                  className="wm-btn wm-btn--sm"
                                  onClick={() => void sendQuestion(turn.question ?? '', turn.runId)}
                                >
                                  Regenerate
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })
                )}
              </ThreadPrimitive.Viewport>

              <div className="wm-composer-bar">
                <ComposerPrimitive.Root className="wm-composer-form">
                  <ComposerPrimitive.Input
                    className="wm-composer-input"
                    aria-label="Ask a question"
                    placeholder="Ask a question…"
                    maxLength={500}
                    rows={1}
                  />
                  {isRunning ? (
                    <button
                      type="button"
                      className="wm-btn wm-btn--danger"
                      onClick={() => void stopActiveRun()}
                      aria-label="Stop current run"
                    >
                      Stop
                    </button>
                  ) : (
                    <ComposerPrimitive.Send className="wm-btn wm-btn--primary">Send</ComposerPrimitive.Send>
                  )}
                </ComposerPrimitive.Root>
                {inputError && (
                  <div
                    role="alert"
                    style={{
                      maxWidth: '56rem',
                      margin: '0.4rem auto 0',
                      color: 'var(--danger)',
                      fontSize: '0.85rem',
                    }}
                  >
                    {inputError}
                  </div>
                )}
              </div>
            </ThreadPrimitive.Root>
          </main>
        </div>

        <ConnectionsDialog open={connectionsOpen} client={client} onClose={() => setConnectionsOpen(false)} />
      </div>
    </AssistantRuntimeProvider>
  );
}
