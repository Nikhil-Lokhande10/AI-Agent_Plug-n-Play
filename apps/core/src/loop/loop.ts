import { appendAudit } from '@wingman/audit';
import { type LicenceState, mayRun } from '@wingman/license';
import type { ChatModel } from '@wingman/llm';
import { type ExecutorHandle, invokeTool, type ToolContext } from '@wingman/pack-kit';
import {
  allowedMetricNames,
  type Decision,
  decideMetrics,
  decideTool,
  isPreapproved,
  type Policy,
} from '@wingman/policy';
import {
  assertModelAllowed,
  type Clock,
  createAjv,
  type Dataset,
  type Logger,
  monotonicMs,
  newId,
  type Outcome,
  type ResultBlock,
  type RuntimeEvent,
  sha256,
  type ToolResult,
  toProblem,
  WingmanError,
} from '@wingman/shared';
import { eq } from 'drizzle-orm';
import type pg from 'pg';
import type { DataSource } from '../boot.js';
import { connectorHandle } from '../connections/handle.js';
import type { OAuthDeps } from '../connections/oauth.js';
import { type DatasetCache, interpret, loadContext, saveContext } from '../context/index.js';
import { type CoreDb, schema } from '../db/index.js';
import type { Identity } from '../identity/index.js';
import { type RegisteredPack, type Registry, selectTools } from '../registry/index.js';
import { requestConfirmation } from './confirmations.js';
import { generalAnswer } from './general.js';
import { approvedPlan, cacheKey, proposePlan } from './plan-cache.js';
import { plan, planFromAnswer } from './planner.js';
import { DEGRADE_AT, MAX_STEPS, nextStep, STEP_TOOLS } from './steps.js';

/** The SSE events of docs/contracts/runtime-api-v1.md §3. */
export type SseEvent = RuntimeEvent;
type StepData = Extract<SseEvent, { event: 'step' }>['data'];

const NO_ACCESS = "You don't have access to this. Ask your administrator if you need it.";

const stepAjv = createAjv();

/** Thrown inside the loop when the user cancels the run (contract §2.10). */
class Cancelled extends Error {}
interface Timings {
  planMs: number;
  queryMs: number;
  totalMs: number;
}
interface LlmUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  promptTokens: number;
  retrievalRetry: boolean;
  provider: string;
  model: string;
}

export interface LoopDeps {
  db: CoreDb;
  corePool: pg.Pool;
  sources: Map<string, DataSource>;
  registry: Registry;
  modelFor: (hint: string | undefined) => ChatModel;
  clock: Clock;
  logger: Logger;
  datasets: DatasetCache<Dataset>;
  storeQuestionText: boolean;
  /** T3.05: who may use which pack, tool and metric. */
  policy: Policy;
  /** T3.01/T4.01: the executor, for packs with the executor permission. */
  executor?: ExecutorHandle;
  /** T4.04: OAuth connectors, when configured; packs get a ConnectorHandle for their own connectors. */
  oauth?: OAuthDeps;
  /** T4.01: tokens per turn; at 80% no further tool steps are planned. Default 24,000. */
  turnTokenBudget?: number;
  /** T6.05: the licence state; null in dev mode without a licence (no restriction). */
  licence?: LicenceState | null;
  runTimeoutMs?: number;
  llmConfig?: { baseUrl: string; localHosts: string[] };
}

/** 01 §13: one message in, a stream of result blocks out. `cancel` stops the run (contract §2.10). */
export async function* handleMessage(
  input: { conversationId: string; text: string; cancel?: AbortSignal; model?: ChatModel },
  identity: Identity,
  deps: LoopDeps,
): AsyncGenerator<SseEvent> {
  const runId = newId();
  const started = monotonicMs();
  const log = deps.logger.child({ runId, tenant: identity.tenant.slug });
  const text = input.text.trim();
  const timings: Timings = { planMs: 0, queryMs: 0, totalMs: 0 };
  const dsPack = deps.registry.dataSource;
  const tool = dsPack.manifest.tools.find((t) => t.name === 'query_metric');
  const model = input.model ?? deps.modelFor(tool?.modelHint);
  const llm: LlmUsage = {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    promptTokens: 0,
    retrievalRetry: false,
    provider: model.provider,
    model: model.model,
  };
  const audit: Record<string, unknown> = { questionDigest: sha256(text), plannerKind: null, llmCalls: 0 };
  let runCreated = false;
  /** T4.02 taint: set once a tool returned untrusted content; pre-approvals no longer apply this turn. */
  let tainted = false;
  const decisions: Decision[] = [];
  /** Record a policy decision for the audit entry (T3.05) and say whether it allows. */
  const permit = (d: Decision): boolean => {
    decisions.push(d);
    log.info({ subject: d.subject, allow: d.allow, role: d.role }, 'policy.decision');
    return d.allow;
  };
  const sent: ResultBlock[] = [];
  const open = new Map<string, { data: StepData; t0: number }>();
  let stepCount = 0;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort('timeout'), deps.runTimeoutMs ?? 60_000);
  const onCancel = () => abort.abort('cancel');
  if (input.cancel?.aborted) onCancel();
  else input.cancel?.addEventListener('abort', onCancel, { once: true });
  const isCancelled = () => abort.signal.aborted && abort.signal.reason === 'cancel';
  // Whatever the loop is waiting for, a cancel ends the wait at once; the model call and the
  // query see the same signal and stop on their own.
  const stopped = new Promise<never>((_, reject) => {
    const fire = () => {
      if (isCancelled()) reject(new Cancelled());
    };
    if (abort.signal.aborted) fire();
    else abort.signal.addEventListener('abort', fire, { once: true });
  });
  stopped.catch(() => {});
  const guard = <T>(p: Promise<T>): Promise<T> => Promise.race([p, stopped]);

  try {
    if (text.length < 1 || text.length > 500)
      throw new WingmanError('INPUT_INVALID', 'the question must be 1–500 characters');
    if (deps.licence && !mayRun(deps.licence))
      throw new WingmanError(
        'LICENCE_REQUIRED',
        'This installation needs a valid licence. Ask your administrator to renew it.',
      );
    const nowIso = deps.clock.now().toString();
    const ctxRec = await loadContext(deps.db, input.conversationId, identity.tenant.id);
    await deps.db.insert(schema.runs).values({
      id: runId,
      conversationId: input.conversationId,
      tenantId: identity.tenant.id,
      userRef: identity.user.ref,
      questionDigest: audit.questionDigest as string,
      questionText: deps.storeQuestionText ? text : null,
      status: 'running',
      contextBefore: ctxRec,
      createdAt: nowIso,
    });
    runCreated = true;
    log.info({ questionDigest: audit.questionDigest }, 'run.started');
    yield { event: 'run.started', data: { runId, conversationId: input.conversationId } };

    const source = deps.sources.get(identity.tenant.sourceId);
    if (!source?.loaded || source.status === 'down')
      throw new WingmanError('SOURCE_UNAVAILABLE', 'the data source for this organisation is unavailable');
    if (deps.llmConfig) {
      assertModelAllowed({
        provider: model.provider,
        baseUrl: deps.llmConfig.baseUrl,
        allowRemoteModels: source.config.allowRemoteModels,
        confidential: source.config.confidential,
        extraAllowedHosts: deps.llmConfig.localHosts,
        context: `source "${source.config.id}" at runtime`,
      });
    }
    Object.assign(audit, {
      sourceId: source.config.id,
      layerId: source.loaded.layer.id,
      layerVersion: source.loaded.layer.version,
    });
    const turn = interpret(text, ctxRec, deps.clock);
    log.debug({ tools: selectTools(text, deps.registry).length }, 'tools.selected');
    const disabled = source.disabledJoins.get(identity.tenant.id);
    const allowedMetrics = allowedMetricNames(deps.policy, identity.roles, source.config.id);
    const sqlPackConfig = {
      ...(source.packConfig as Record<string, unknown>),
      ...(disabled && disabled.size > 0 ? { disabledJoins: [...disabled] } : {}),
      ...(allowedMetrics === '*' ? {} : { allowedMetrics }),
    };
    const toolCtx = (pack: RegisteredPack): ToolContext => ({
      runId,
      tenant: { id: identity.tenant.id, dataKey: identity.tenant.dataKey },
      user: identity.user,
      locale: identity.tenant.locale,
      clock: deps.clock,
      logger: log,
      config: pack === dsPack ? sqlPackConfig : pack.config,
      broker: source.broker.handle(identity.tenant.dataKey),
      ...(deps.executor ? { executor: deps.executor } : {}),
      ...(deps.oauth
        ? {
            connector: connectorHandle(deps.oauth, pack.manifest, {
              tenantId: identity.tenant.id,
              userRef: identity.user.ref,
            }),
          }
        : {}),
      signal: abort.signal,
    });

    // T3.05, default deny: without the data pack's query tool nothing about this data is planned.
    if (!permit(decideTool(deps.policy, identity.roles, dsPack.manifest.id, 'query_metric'))) {
      yield block({ type: 'refusal', reason: NO_ACCESS });
      timings.totalMs = Math.round(monotonicMs() - started);
      await finish('refused', null, null);
      yield { event: 'run.completed', data: { runId, outcome: 'refused', timings, llm } };
      return;
    }
    const contribution = await guard(
      dsPack.module.plannerContribution!({ ...toolCtx(dsPack), question: turn.question, previous: turn.previous }),
    );
    if (contribution.retrieval) audit.retrieval = contribution.retrieval;
    let p: Awaited<ReturnType<typeof plan>>;
    const scope = {
      tenantId: identity.tenant.id,
      sourceId: source.config.id,
      layerVersion: source.loaded.layer.version,
      policyVersion: deps.policy.policyVersion,
    };
    const key = cacheKey(scope, turn.question, turn.previous);
    const cached = turn.answer === undefined ? await approvedPlan(deps.db, identity.tenant.id, key) : null;
    if (turn.answer !== undefined) p = await planFromAnswer(contribution, turn.answer);
    else if (cached !== null) {
      // T3.11: an admin-approved plan for this exact intent; still validated and policy-checked below.
      const id = startStep('plan', 'plan_cache');
      yield { event: 'step', data: open.get(id)!.data };
      p = await planFromAnswer(contribution, cached);
      audit.planCache = 'hit';
      yield endStep(id, 'ok');
    } else {
      audit.planCache = 'miss';
      const id = startStep('plan', 'planner');
      yield { event: 'step', data: open.get(id)!.data };
      p = await guard(
        plan({
          model,
          contribution,
          question: turn.question,
          previous: turn.previous,
          signal: abort.signal,
          deadline: started + (deps.runTimeoutMs ?? 60_000),
          logger: log,
        }).catch((e) => {
          if (abort.signal.aborted && !isCancelled())
            throw new WingmanError('PLANNER_TIMEOUT', 'the run took too long');
          throw e;
        }),
      );
      yield endStep(id, 'ok');
    }
    Object.assign(llm, {
      calls: p.calls,
      inputTokens: p.inputTokens,
      outputTokens: p.outputTokens,
      promptTokens: p.inputTokens,
      retrievalRetry: p.retrievalRetry,
    });
    Object.assign(audit, { plannerKind: p.outcome.kind, llmCalls: p.calls, retrievalRetry: p.retrievalRetry });
    timings.planMs = p.planMs;

    let outcome: Outcome;
    let result: ToolResult | null = null;
    const keep = {
      lastRequest: ctxRec?.lastRequest ?? null,
      lastDatasetId: ctxRec?.lastDatasetId ?? null,
      pending: null,
    };
    const pending = (c: { question: string; options: string[] }, answers?: Record<string, unknown>) => ({
      ...keep,
      pending: {
        question: turn.question,
        options: c.options,
        previous: turn.previous,
        ...(answers ? { answers } : {}),
      },
    });

    let denied: string | null = null;
    if (
      p.outcome.kind === 'help' &&
      !permit(decideTool(deps.policy, identity.roles, dsPack.manifest.id, 'list_metrics'))
    )
      denied = NO_ACCESS;
    if (p.outcome.kind === 'query') {
      const metrics = (p.outcome.request as { metrics: string[] }).metrics;
      const d = decideMetrics(deps.policy, identity.roles, source.config.id, metrics);
      if (!permit(d))
        denied = `You don't have access to ${(d.denied ?? metrics).join(', ')}. Ask your administrator if you need it.`;
    }

    if (denied !== null) {
      yield block({ type: 'refusal', reason: denied });
      await saveContext(deps.db, input.conversationId, identity.tenant.id, keep, deps.clock);
      outcome = 'refused';
    } else if (p.outcome.kind === 'clarify') {
      yield block({ type: 'clarification', ...p.outcome.clarification });
      await saveContext(
        deps.db,
        input.conversationId,
        identity.tenant.id,
        pending(p.outcome.clarification, p.outcome.answers),
        deps.clock,
      );
      outcome = 'clarified';
    } else if (p.outcome.kind === 'cannot_answer' || p.outcome.kind === 'refused') {
      yield block({
        type: 'refusal',
        reason: p.outcome.reason,
      });
      await saveContext(deps.db, input.conversationId, identity.tenant.id, keep, deps.clock);
      outcome = 'refused';
    } else if (p.outcome.kind === 'general' && (yield* toolSteps(null, turn.question, toolCtx))) {
      // T4.01: a calculation on numbers from the question answered it.
      await saveContext(deps.db, input.conversationId, identity.tenant.id, keep, deps.clock);
      outcome = 'answered';
    } else if (p.outcome.kind === 'general') {
      // T3.09: answered by the model from the question alone, and labelled as not from the user's data.
      const id = startStep('plan', 'general_answer');
      yield { event: 'step', data: open.get(id)!.data };
      const g = await guard(
        generalAnswer(model, turn.question, {
          signal: abort.signal,
          timeoutMs: Math.max(1, Math.min(60_000, Math.floor(started + (deps.runTimeoutMs ?? 60_000) - monotonicMs()))),
        }),
      );
      yield endStep(id, 'ok');
      Object.assign(llm, {
        calls: llm.calls + 1,
        inputTokens: llm.inputTokens + g.inputTokens,
        outputTokens: llm.outputTokens + g.outputTokens,
      });
      yield block({ type: 'text', text: g.text, origin: 'general' });
      await saveContext(deps.db, input.conversationId, identity.tenant.id, keep, deps.clock);
      outcome = 'answered';
    } else if (p.outcome.kind === 'help') {
      const id = startStep('tool', 'list_metrics');
      yield { event: 'step', data: open.get(id)!.data };
      result = await guard(invokeTool(dsPack, 'list_metrics', {}, toolCtx(dsPack)));
      yield endStep(id, 'ok');
      for (const b of result.blocks)
        yield block(
          b.type === 'provenance' && contribution.retrieval ? { ...b, retrieval: contribution.retrieval } : b,
        );
      outcome = 'answered';
    } else {
      const input2 = { kind: 'query', query: p.outcome.request, clarification: null, reason: null };
      const id = startStep('tool', 'query_metric');
      yield { event: 'step', data: open.get(id)!.data };
      result = await guard(invokeTool(dsPack, 'query_metric', input2, toolCtx(dsPack)));
      yield endStep(id, 'ok');
      const details = result.auditDetails as Record<string, unknown>;
      timings.queryMs = Number(details.queryMs ?? 0);
      Object.assign(audit, details);
      log.info({ sqlDigest: details.sqlDigest, rowCount: details.rowCount, ms: timings.queryMs }, 'query.executed');
      for (const b of result.blocks)
        yield block(
          b.type === 'provenance' && contribution.retrieval ? { ...b, retrieval: contribution.retrieval } : b,
        );
      if (result.status === 'ok' && result.dataset) {
        deps.datasets.set(identity.tenant.id, input.conversationId, result.dataset.id, result.dataset);
        const viz = deps.registry.visualizer;
        if (
          viz &&
          result.dataset.rowCount >= 2 &&
          permit(decideTool(deps.policy, identity.roles, viz.manifest.id, 'recommend_chart'))
        ) {
          const cid = startStep('tool', 'recommend_chart');
          yield { event: 'step', data: open.get(cid)!.data };
          const chart = await guard(invokeTool(viz, 'recommend_chart', result.dataset, toolCtx(viz)));
          yield endStep(cid, 'ok');
          for (const b of chart.blocks) yield block(b);
        }
        yield* toolSteps(result.dataset, turn.question, toolCtx);
        await saveContext(
          deps.db,
          input.conversationId,
          identity.tenant.id,
          { lastRequest: p.outcome.request, lastDatasetId: result.dataset.id, pending: null },
          deps.clock,
        );
        outcome = 'answered';
      } else if (result.status === 'clarify') {
        const c = result.blocks.find((b) => b.type === 'clarification') as { question: string; options: string[] };
        await saveContext(deps.db, input.conversationId, identity.tenant.id, pending(c), deps.clock);
        outcome = 'clarified';
      } else {
        await saveContext(deps.db, input.conversationId, identity.tenant.id, keep, deps.clock);
        outcome = 'refused';
      }
    }

    timings.totalMs = Math.round(monotonicMs() - started);
    if (audit.planCache === 'miss' && outcome === 'answered' && p.outcome.kind === 'query' && p.calls > 0)
      await proposePlan(deps.db, deps.clock, scope, {
        key,
        question: deps.storeQuestionText ? turn.question : null,
        plannerOutput: p.output,
        runId,
      });
    await finish(outcome, p.output, p.outcome.kind === 'query' ? p.outcome.request : null);
    yield { event: 'run.completed', data: { runId, outcome, timings, llm } };
  } catch (e) {
    if (isCancelled()) {
      for (const id of [...open.keys()]) yield endStep(id, 'cancelled');
      timings.totalMs = Math.round(monotonicMs() - started);
      if (runCreated)
        await finish('cancelled', null, null).catch((ae) => log.error({ code: toProblem(ae).code }, 'audit.failed'));
      yield { event: 'run.cancelled', data: { runId } };
      return;
    }
    for (const id of [...open.keys()]) yield endStep(id, 'error');
    const errCost = (e as { explainCost?: number }).explainCost;
    if (typeof errCost === 'number') audit.explainCost = errCost;
    const problem = toProblem(e);
    log.error({ code: problem.code, ...(log.isLevelEnabled('debug') ? { stack: (e as Error).stack } : {}) }, 'error');
    timings.totalMs = Math.round(monotonicMs() - started);
    if (runCreated)
      await finish('failed', null, null).catch((ae) => log.error({ code: toProblem(ae).code }, 'audit.failed'));
    yield block({ type: 'error', problem });
    yield { event: 'run.failed', data: { runId, problem } };
  } finally {
    clearTimeout(timer);
    input.cancel?.removeEventListener('abort', onCancel);
  }

  function block(b: ResultBlock): SseEvent {
    sent.push(b);
    return { event: 'block', data: { runId, block: b } };
  }

  /**
   * T4.01: let the model chain up to MAX_STEPS calculation tools, one at a time, on the latest dataset (or on
   * numbers from the question when there is none). Each tool is policy-checked and schema-validated; a step
   * planning call is skipped once the turn has used DEGRADE_AT of its token budget. Returns whether a tool ran.
   */
  async function* toolSteps(
    start: Dataset | null,
    question: string,
    ctxFor: (pack: RegisteredPack) => ToolContext,
  ): AsyncGenerator<SseEvent, boolean> {
    // Calculation tools (executor packs), and every tool of connector packs (T4.04).
    const offered = deps.registry.packs.flatMap((pk) =>
      pk.manifest.permissions.executor === true
        ? STEP_TOOLS.filter((t) => pk.manifest.tools.some((x) => x.name === t) && (start || t === 'calculate')).map(
            (name) => ({ pack: pk, name }),
          )
        : (pk.manifest.permissions.oauth?.length ?? 0) > 0
          ? pk.manifest.tools.map((x) => ({ pack: pk, name: x.name }))
          : [],
    );
    if (offered.length === 0) return false;
    const budget = deps.turnTokenBudget ?? 24_000;
    const used = () => llm.inputTokens + llm.outputTokens;
    const steps: string[] = [];
    let ds = start;
    for (let i = 0; i < MAX_STEPS; i++) {
      if (used() >= DEGRADE_AT * budget) {
        audit.budget = 'degraded';
        break;
      }
      const sid = startStep('plan', 'step_planner');
      yield { event: 'step', data: open.get(sid)!.data };
      const c = await guard(
        nextStep(model, {
          question,
          columns: ds ? ds.columns.map((col) => ({ key: col.key, label: col.label, kind: col.kind })) : null,
          tools: offered,
          signal: abort.signal,
          timeoutMs: Math.max(1, Math.min(60_000, Math.floor(started + (deps.runTimeoutMs ?? 60_000) - monotonicMs()))),
        }),
      );
      yield endStep(sid, 'ok');
      Object.assign(llm, {
        calls: llm.calls + 1,
        inputTokens: llm.inputTokens + c.inputTokens,
        outputTokens: llm.outputTokens + c.outputTokens,
      });
      if (c.action === 'finish') break;
      const t = offered.find((o) => o.name === c.tool);
      if (!t || !permit(decideTool(deps.policy, identity.roles, t.pack.manifest.id, t.name))) {
        audit.stepError = t ? 'denied' : 'unknown_tool';
        break;
      }
      const stepInput = { ...c.input } as Record<string, unknown>;
      if (stepInput.dataset === '$dataset') {
        if (!ds) break;
        stepInput.dataset = ds;
      }
      const entry = t.pack.manifest.tools.find((x) => x.name === t.name);
      // Malformed arguments stop here, before any confirmation card is shown (T4.02 review).
      const inputSchema = t.pack.schemas[t.name]?.input;
      if (!inputSchema || !stepAjv.validate(inputSchema, stepInput)) {
        audit.stepError = 'invalid_input';
        break;
      }
      if (entry && entry.risk !== 'read') {
        const pre = isPreapproved(deps.policy, identity.roles, t.pack.manifest.id, t.name);
        if (!pre || tainted) {
          // T4.02: show the exact arguments and stop; the user's approval runs it (POST /confirmations/:id).
          yield block(
            await requestConfirmation(deps.db, deps.clock, {
              tenantId: identity.tenant.id,
              userRef: identity.user.ref,
              conversationId: input.conversationId,
              runId,
              pack: t.pack.manifest.id,
              tool: t.name,
              risk: entry.risk === 'destructive' ? 'destructive' : 'write',
              title: entry.description,
              args: stepInput,
              tainted,
            }),
          );
          audit.confirmation = tainted && pre ? 'required_tainted' : 'required';
          audit.steps = steps;
          return true;
        }
        audit.confirmation = 'preapproved';
      }
      const tid = startStep('tool', t.name);
      yield { event: 'step', data: open.get(tid)!.data };
      let r: ToolResult;
      try {
        r = await guard(invokeTool(t.pack, t.name, stepInput, ctxFor(t.pack)));
      } catch (e) {
        if (!(e instanceof WingmanError) || e.code !== 'REQUEST_INVALID') throw e;
        yield endStep(tid, 'error');
        audit.stepError = 'invalid_input';
        break;
      }
      yield endStep(tid, 'ok');
      for (const b of r.blocks) yield block(b);
      steps.push(t.name);
      if (entry?.untrustedOutput) tainted = true;
      if (r.dataset) {
        ds = r.dataset;
        deps.datasets.set(identity.tenant.id, input.conversationId, ds.id, ds);
      }
      if (r.status !== 'ok') break;
      if (used() >= budget) {
        audit.budget = 'exhausted';
        break;
      }
    }
    audit.steps = steps;
    return steps.length > 0;
  }

  function startStep(kind: StepData['kind'], name: string): string {
    const stepId = `s${++stepCount}`;
    open.set(stepId, { data: { runId, stepId, kind, name, status: 'started', durationMs: null }, t0: monotonicMs() });
    return stepId;
  }

  function endStep(stepId: string, status: 'ok' | 'error' | 'cancelled'): SseEvent {
    const s = open.get(stepId)!;
    open.delete(stepId);
    return { event: 'step', data: { ...s.data, status, durationMs: Math.round(monotonicMs() - s.t0) } };
  }

  async function finish(outcome: Outcome | 'cancelled', plannerOutput: unknown, validated: unknown) {
    await deps.db
      .update(schema.runs)
      .set({
        status: outcome === 'failed' ? 'failed' : outcome === 'cancelled' ? 'cancelled' : 'done',
        outcome: outcome === 'cancelled' ? null : outcome,
        blocks: sent,
        plannerOutput: plannerOutput as object | null,
        validatedRequest: validated as object | null,
        sqlDigest: (audit.sqlDigest as string | undefined) ?? null,
        rowCount: (audit.rowCount as number | undefined) ?? null,
        explainCost: (audit.explainCost as number | undefined | null) ?? null,
        timings,
        llm,
        finishedAt: deps.clock.now().toString(),
      })
      .where(eq(schema.runs.id, runId));
    await appendAudit(
      deps.corePool,
      {
        tenantId: identity.tenant.id,
        actor: `user:${identity.user.ref}`,
        action: 'run.finished',
        runId,
        payload: {
          outcome,
          questionDigest: audit.questionDigest,
          plannerKind: audit.plannerKind,
          metrics: audit.metrics ?? [],
          dimensions: audit.dimensions ?? [],
          filterDimensions: audit.filterDimensions ?? [],
          timeLabel: audit.timeLabel ?? null,
          sqlDigest: audit.sqlDigest ?? null,
          paramsDigest: audit.paramsDigest ?? null,
          rowCount: audit.rowCount ?? null,
          truncated: audit.truncated ?? null,
          sourceId: audit.sourceId ?? null,
          layerId: audit.layerId ?? null,
          layerVersion: audit.layerVersion ?? null,
          model: llm.model,
          provider: llm.provider,
          llmCalls: llm.calls,
          assertionId: identity.assertionId,
          planCache: audit.planCache ?? null,
          steps: audit.steps ?? [],
          budget: audit.budget ?? null,
          stepError: audit.stepError ?? null,
          confirmation: audit.confirmation ?? null,
          tainted,
          policy: {
            version: deps.policy.policyVersion,
            decision: decisions.every((d) => d.allow) ? 'allow' : 'deny',
            decisions,
          },
        },
      },
      deps.clock,
    );
    log.info({ outcome, totalMs: timings.totalMs, llmCalls: llm.calls }, 'run.finished');
  }
}
