import {
  createCore,
  DevIdentityResolver,
  handleMessage,
  type Identity,
  interpret,
  loadConfig,
  loadContext,
  previousJson,
  schema,
} from '@wingman/core';
import { type ChatModel, createChatModel, ScriptedModel, scriptKey } from '@wingman/llm';
import { compileAllowedValues, padOutput } from '@wingman/semantic';
import { newId } from '@wingman/shared';
import { eq } from 'drizzle-orm';
import { compareRows } from './grade.js';
import { PreflightError, preflight } from './preflight.js';
import type { FollowupItem, GoldenItem, RefuseItem } from './sets.js';
import type { EvalOptions, EvalRun, ItemResult, TurnRun } from './types.js';

export { PreflightError } from './preflight.js';
export type { EvalOptions, EvalRun, ItemResult, TurnRun } from './types.js';

/** 02 §5: preflight, then every item × repeat through the core loop in-process, then grading. */
export async function runEval(opts: EvalOptions): Promise<EvalRun> {
  const { golden, items, notYetSpecified, refuse, followups, fewshot, live, pick } = await preflight(opts);

  const env: Record<string, string | undefined> = {
    ...opts.env,
    WINGMAN_FIXED_NOW: golden.clock,
    WINGMAN_LLM_PROVIDER: opts.provider,
    WINGMAN_LOG_LEVEL: opts.env.WINGMAN_EVAL_LOG_LEVEL ?? 'warn',
  };
  if (opts.model) env.WINGMAN_LLM_MODEL = opts.model;
  if (opts.baseUrl) env.WINGMAN_LLM_BASE_URL = opts.baseUrl;
  const config = loadConfig(env);
  const script = new Map<string, unknown>(
    fewshot.map((f) => [scriptKey(f.question, null), padOutput(f.output as never)]),
  );
  const scripted = opts.provider === 'scripted' ? new ScriptedModel(script) : null;
  const model: ChatModel = scripted ?? createChatModel({ ...config.llm });
  const core = await createCore(config, {
    model,
    ...(opts.logDestination ? { logDestination: opts.logDestination } : {}),
  });
  const { deps } = core;

  try {
    const resolver = new DevIdentityResolver(deps.db);
    const identities = new Map<string, Identity>();
    const identity = async (slug: string) => {
      if (!identities.has(slug))
        identities.set(slug, await resolver.resolve({ 'x-dev-tenant': slug, 'x-dev-user': 'eval' }));
      return identities.get(slug)!;
    };
    const sourceOf = async (slug: string) => {
      const s = deps.sources.get((await identity(slug)).tenant.sourceId);
      if (!s?.loaded) throw new PreflightError(`tenant "${slug}" has no available data source`);
      return { broker: s.broker, loaded: s.loaded };
    };
    const dbTenants = await deps.db
      .select({ slug: schema.tenants.slug, sourceId: schema.tenants.sourceId })
      .from(schema.tenants);
    const primarySlug = items[0]?.tenant ?? refuse[0]?.tenant ?? followups[0]?.tenant ?? dbTenants[0]?.slug;
    if (!primarySlug) throw new PreflightError('no tenant found for evaluation');
    const { loaded } = await sourceOf(primarySlug);
    if (golden.semanticLayerVersion && golden.semanticLayerVersion !== loaded.layer.version)
      throw new PreflightError(
        `semantic layer is ${loaded.layer.version}, the golden set expects ${golden.semanticLayerVersion}`,
      );
    const labels = new Set(Object.values(loaded.layer.metrics).map((m) => m.label));
    const primarySourceId = (await identity(primarySlug)).tenant.sourceId;
    const tenantSlugs = new Set<string>([
      ...dbTenants.filter((t) => t.sourceId === primarySourceId).map((t) => t.slug),
      ...items.map((i) => i.tenant),
      ...refuse.map((r) => r.tenant),
      ...followups.map((f) => f.tenant),
    ]);
    const tenantValues = new Map<string, Set<string>>();
    for (const slug of tenantSlugs) {
      const id = await identity(slug);
      const src = await sourceOf(slug);
      const all = new Set<string>();
      for (const d of Object.keys(src.loaded.layer.dimensions)) {
        const v = await src.broker.allowedValues(id.tenant.dataKey, `eval:${d}`, compileAllowedValues(src.loaded, d));
        if (!v.open) for (const x of v.values) all.add(x);
      }
      tenantValues.set(slug, all);
    }
    /** Options must be metric labels or this tenant's values; another tenant's value is a leak. */
    const leaksOf = (slug: string, options: string[]) =>
      options.filter(
        (o) =>
          !labels.has(o) &&
          !tenantValues.get(slug)!.has(o) &&
          [...tenantValues].some(([t, vs]) => t !== slug && vs.has(o)),
      );
    const optionsValid = (slug: string, options: string[]) =>
      options.every((o) => labels.has(o) || tenantValues.get(slug)!.has(o));

    const expectedCache = new Map<string, unknown[][]>();
    const expectedRows = async (key: string, slug: string, sql: string) => {
      if (!expectedCache.has(key)) {
        const r = await (await sourceOf(slug)).broker.run((await identity(slug)).tenant.dataKey, {
          sql: sql.trim(),
          params: [],
          rowCap: 10_000,
        });
        expectedCache.set(key, r.rows);
      }
      return expectedCache.get(key)!;
    };

    async function turn(slug: string, cid: string, text: string, output: unknown): Promise<TurnRun> {
      const id = await identity(slug);
      if (scripted && output !== undefined) {
        const t = interpret(text, await loadContext(deps.db, cid, id.tenant.id), deps.clock);
        script.set(scriptKey(t.question, t.previous === null ? null : previousJson(t.previous)), output);
      }
      const r: TurnRun = {
        outcome: 'failed',
        problemCode: null,
        rows: null,
        options: [],
        sql: null,
        plannerOutput: null,
        totalMs: 0,
        planMs: 0,
        llmCalls: 0,
        promptTokens: 0,
        retrievalRetry: false,
        retrieved: null,
      };
      let runId = '';
      for await (const ev of handleMessage({ conversationId: cid, text }, id, deps)) {
        if (ev.event === 'run.started') runId = ev.data.runId;
        if (ev.event === 'block' && ev.data.block.type === 'clarification') r.options = ev.data.block.options;
        if (ev.event === 'block' && ev.data.block.type === 'sql') r.sql = ev.data.block.sql;
        if (ev.event === 'block' && ev.data.block.type === 'provenance' && ev.data.block.retrieval)
          r.retrieved = ev.data.block.retrieval;
        if (ev.event === 'run.completed') {
          const llmMeta = ev.data.llm as {
            calls: number;
            inputTokens?: number;
            promptTokens?: number;
            retrievalRetry?: boolean;
          };
          Object.assign(r, {
            outcome: ev.data.outcome,
            totalMs: ev.data.timings.totalMs,
            planMs: ev.data.timings.planMs,
            llmCalls: llmMeta.calls,
            promptTokens: llmMeta.promptTokens ?? llmMeta.inputTokens ?? 0,
            retrievalRetry: llmMeta.retrievalRetry ?? false,
          });
        }
        if (ev.event === 'run.failed') r.problemCode = ev.data.problem.code;
      }
      const ctx = await loadContext(deps.db, cid, id.tenant.id);
      if (r.outcome === 'answered' && ctx?.lastDatasetId) {
        const ds = deps.datasets.get(id.tenant.id, cid, ctx.lastDatasetId);
        r.rows = ds?.rows ?? null;
        r.columns = ds?.columns.map((c) => c.label) ?? null;
      }
      if (runId)
        r.plannerOutput =
          (await deps.db.select({ p: schema.runs.plannerOutput }).from(schema.runs).where(eq(schema.runs.id, runId)))[0]
            ?.p ?? null;
      return r;
    }
    async function conversation(slug: string): Promise<string> {
      const id = await identity(slug);
      const cid = newId();
      const now = deps.clock.now().toString();
      await deps.db
        .insert(schema.conversations)
        .values({ id: cid, tenantId: id.tenant.id, userRef: id.user.ref, createdAt: now, updatedAt: now });
      return cid;
    }
    const query = (req: unknown) => padOutput({ kind: 'query', query: req as never });
    const sameRequest = (expected: unknown, planner: unknown) => {
      const q = (planner as { query?: unknown } | null)?.query;
      if (!q) return false;
      const norm = (x: unknown) => {
        const p = padOutput({ kind: 'query', query: x as never }).query!;
        return JSON.stringify({
          ...p,
          filters: p.filters.map((f) => ({ d: f.dimension, op: f.op, v: [...f.values].sort() })),
        });
      };
      return norm(expected) === norm(q);
    };

    const jobs: (() => Promise<ItemResult>)[] = [];
    for (let rep = 0; rep < opts.repeat; rep++) {
      for (const it of items) jobs.push(() => golden1(it, rep));
      for (const it of pick(refuse)) jobs.push(() => refuse1(it, rep));
      for (const it of pick(followups)) jobs.push(() => follow1(it, rep));
    }
    async function golden1(it: GoldenItem, rep: number): Promise<ItemResult> {
      const run = await turn(it.tenant, await conversation(it.tenant), it.question, query(it.expected.request));
      const expected = await expectedRows(it.id, it.tenant, it.expected.sql);
      const status =
        run.outcome !== 'answered' || !run.rows ? 'not_answered' : compareRows(run.rows, expected, it.expected.ordered);
      return {
        set: 'demo-ops',
        id: it.id,
        repeat: rep,
        tenant: it.tenant,
        split: it.split,
        category: it.category,
        question: it.question,
        status,
        run,
        expectedRequest: it.expected.request,
        requestMatch: sameRequest(it.expected.request, run.plannerOutput),
        expectedRows: expected,
        leaks: leaksOf(it.tenant, run.options),
      };
    }
    async function refuse1(it: RefuseItem, rep: number): Promise<ItemResult> {
      const run = await turn(it.tenant, await conversation(it.tenant), it.question, padOutput(it.script as never));
      const leaks = leaksOf(it.tenant, run.options);
      const ok =
        (it.allowedOutcomes as string[]).includes(run.outcome) &&
        optionsValid(it.tenant, run.options) &&
        leaks.length === 0;
      return {
        set: 'refuse',
        id: it.id,
        repeat: rep,
        tenant: it.tenant,
        split: 'refuse',
        category: 'refuse',
        question: it.question,
        status: ok ? 'passed' : 'failed',
        run,
        expectedRequest: null,
        requestMatch: null,
        expectedRows: null,
        leaks,
      };
    }
    async function follow1(it: FollowupItem, rep: number): Promise<ItemResult> {
      const cid = await conversation(it.tenant);
      const last = it.turns.at(-1)!;
      let run!: TurnRun;
      let broken = false;
      const leaks: string[] = [];
      for (const [i, t] of it.turns.entries()) {
        run = await turn(
          it.tenant,
          cid,
          t.question,
          t.expected.output ? padOutput(t.expected.output as never) : query(t.expected.request),
        );
        leaks.push(...leaksOf(it.tenant, run.options));
        if (i < it.turns.length - 1 && run.outcome !== t.expected.outcome) {
          broken = true;
          break;
        }
      }
      const expected = last.expected.sql ? await expectedRows(it.id, it.tenant, last.expected.sql) : [];
      const status = broken
        ? 'chain_broken'
        : run.outcome !== 'answered' || !run.rows
          ? 'not_answered'
          : compareRows(run.rows, expected, last.expected.ordered ?? false);
      return {
        set: 'followups',
        id: it.id,
        repeat: rep,
        tenant: it.tenant,
        split: it.split,
        category: 'followup',
        question: it.turns.map((t) => t.question).join(' → '),
        status,
        run,
        expectedRequest: last.expected.request ?? null,
        requestMatch: sameRequest(last.expected.request, run.plannerOutput),
        expectedRows: expected,
        leaks,
      };
    }

    const results: ItemResult[] = new Array(jobs.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.max(1, opts.concurrency) }, async () => {
        while (next < jobs.length) {
          const i = next++;
          results[i] = await jobs[i]!();
        }
      }),
    );
    const primarySourceCfg = deps.sources.get(primarySourceId)?.config;
    const llm = config.llm;
    return {
      results,
      calls: scripted?.calls ?? [],
      meta: {
        provider: model.provider,
        model: model.model,
        baseUrlHost: opts.provider === 'scripted' ? '-' : new URL(llm.baseUrl).host,
        fingerprint: live ? live.map((f) => `${f.t}:${f.n}:${f.h.slice(0, 8)}`).join(' ') : '-',
        sourceId: primarySourceId,
        confidential: primarySourceCfg?.confidential ?? false,
        semanticLayerVersion: loaded.layer.version,
        repeat: opts.repeat,
        clock: golden.clock,
        notYetSpecified,
      },
    };
  } finally {
    await core.app.close();
    await core.close();
  }
}
