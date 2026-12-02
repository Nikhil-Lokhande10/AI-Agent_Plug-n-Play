import { appendAudit } from '@wingman/audit';
import type { ChatModel } from '@wingman/llm';
import { invokeTool, type ToolContext } from '@wingman/pack-kit';
import {
  assertModelAllowed,
  type Clock,
  type Dataset,
  type Logger,
  monotonicMs,
  newId,
  type Problem,
  type ResultBlock,
  sha256,
  type ToolResult,
  toProblem,
  WingmanError,
} from '@wingman/shared';
import { eq } from 'drizzle-orm';
import type pg from 'pg';
import type { DataSource } from '../boot.js';
import { type DatasetCache, interpret, loadContext, saveContext } from '../context/index.js';
import { type CoreDb, schema } from '../db/index.js';
import type { Identity } from '../identity/index.js';
import { type RegisteredPack, type Registry, selectTools } from '../registry/index.js';
import { plan, planFromAnswer } from './planner.js';

export type SseEvent =
  | { event: 'run.started'; data: { runId: string; conversationId: string } }
  | { event: 'block'; data: { runId: string; block: ResultBlock } }
  | { event: 'run.completed'; data: { runId: string; outcome: Outcome; timings: Timings; llm: LlmUsage } }
  | { event: 'run.failed'; data: { runId: string; problem: Problem } };
type Outcome = 'answered' | 'clarified' | 'refused' | 'failed';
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
  runTimeoutMs?: number;
  llmConfig?: { baseUrl: string; localHosts: string[] };
}

/** 01 §13: one message in, a stream of result blocks out. */
export async function* handleMessage(
  input: { conversationId: string; text: string },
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
  const model = deps.modelFor(tool?.modelHint);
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
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), deps.runTimeoutMs ?? 60_000);

  try {
    if (text.length < 1 || text.length > 500)
      throw new WingmanError('INPUT_INVALID', 'the question must be 1–500 characters');
    const nowIso = deps.clock.now().toString();
    await deps.db.insert(schema.runs).values({
      id: runId,
      conversationId: input.conversationId,
      tenantId: identity.tenant.id,
      userRef: identity.user.ref,
      questionDigest: audit.questionDigest as string,
      questionText: deps.storeQuestionText ? text : null,
      status: 'running',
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
    const ctxRec = await loadContext(deps.db, input.conversationId, identity.tenant.id);
    const turn = interpret(text, ctxRec, deps.clock);
    log.debug({ tools: selectTools(text, deps.registry).length }, 'tools.selected');
    const disabled = source.disabledJoins.get(identity.tenant.id);
    const sqlPackConfig =
      disabled && disabled.size > 0
        ? { ...(source.packConfig as Record<string, unknown>), disabledJoins: [...disabled] }
        : source.packConfig;
    const toolCtx = (pack: RegisteredPack): ToolContext => ({
      runId,
      tenant: { id: identity.tenant.id, dataKey: identity.tenant.dataKey },
      user: identity.user,
      locale: identity.tenant.locale,
      clock: deps.clock,
      logger: log,
      config: pack === dsPack ? sqlPackConfig : pack.config,
      broker: source.broker.handle(identity.tenant.dataKey),
      signal: abort.signal,
    });

    const contribution = await dsPack.module.plannerContribution!({
      ...toolCtx(dsPack),
      question: turn.question,
      previous: turn.previous,
    });
    if (contribution.retrieval) audit.retrieval = contribution.retrieval;
    const p =
      turn.answer !== undefined
        ? await planFromAnswer(contribution, turn.answer)
        : await plan({
            model,
            contribution,
            question: turn.question,
            previous: turn.previous,
            signal: abort.signal,
            deadline: started + (deps.runTimeoutMs ?? 60_000),
            logger: log,
          }).catch((e) => {
            if (abort.signal.aborted) throw new WingmanError('PLANNER_TIMEOUT', 'the run took too long');
            throw e;
          });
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

    if (p.outcome.kind === 'clarify') {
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
    } else if (p.outcome.kind === 'help') {
      result = await invokeTool(dsPack, 'list_metrics', {}, toolCtx(dsPack));
      for (const b of result.blocks)
        yield block(
          b.type === 'provenance' && contribution.retrieval ? { ...b, retrieval: contribution.retrieval } : b,
        );
      outcome = 'answered';
    } else {
      const input2 = { kind: 'query', query: p.outcome.request, clarification: null, reason: null };
      result = await invokeTool(dsPack, 'query_metric', input2, toolCtx(dsPack));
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
        if (viz && result.dataset.rowCount >= 2) {
          const chart = await invokeTool(viz, 'recommend_chart', result.dataset, toolCtx(viz));
          for (const b of chart.blocks) yield block(b);
        }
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
    await finish(outcome, p.output, p.outcome.kind === 'query' ? p.outcome.request : null);
    yield { event: 'run.completed', data: { runId, outcome, timings, llm } };
  } catch (e) {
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
  }

  function block(b: ResultBlock): SseEvent {
    return { event: 'block', data: { runId, block: b } };
  }

  async function finish(outcome: Outcome, plannerOutput: unknown, validated: unknown) {
    await deps.db
      .update(schema.runs)
      .set({
        status: outcome === 'failed' ? 'failed' : 'done',
        outcome,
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
          policy: 'allow',
        },
      },
      deps.clock,
    );
    log.info({ outcome, totalMs: timings.totalMs, llmCalls: llm.calls }, 'run.finished');
  }
}
