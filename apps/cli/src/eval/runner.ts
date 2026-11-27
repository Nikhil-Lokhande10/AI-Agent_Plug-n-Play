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
import { fingerprint } from '@wingman/demo';
import { type ChatModel, createChatModel, ScriptedModel, scriptKey } from '@wingman/llm';
import { compileAllowedValues, loadSemanticLayer, padOutput } from '@wingman/semantic';
import { type DestinationStream, newId } from '@wingman/shared';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { compareRows, type Verdict } from './grade.js';
import {
  type FollowupItem,
  type GoldenItem,
  loadFewShotSet,
  loadFollowups,
  loadGolden,
  loadRefuse,
  type RefuseItem,
  similarity,
} from './sets.js';

export interface EvalOptions {
  sets: string[];
  refuse: string | null;
  followups: string | null;
  fewshot: string;
  provider: 'scripted' | 'ollama' | 'openai_compat' | 'anthropic';
  model?: string;
  baseUrl?: string;
  only: string[] | null;
  /** Only golden and follow-up items of this split (refuse items have no split and always run). */
  split?: 'dev' | 'holdout' | null;
  repeat: number;
  concurrency: number;
  env: Record<string, string | undefined>;
  logDestination?: DestinationStream;
}

type Outcome = 'answered' | 'clarified' | 'refused' | 'failed';
export interface TurnRun {
  outcome: Outcome;
  problemCode: string | null;
  rows: unknown[][] | null;
  options: string[];
  sql: string | null;
  plannerOutput: unknown;
  totalMs: number;
  planMs: number;
  llmCalls: number;
}
export interface ItemResult {
  set: 'demo-ops' | 'refuse' | 'followups';
  id: string;
  repeat: number;
  tenant: string;
  split: string;
  category: string;
  question: string;
  status: Verdict | 'not_answered' | 'chain_broken' | 'passed' | 'failed';
  run: TurnRun;
  expectedRequest: unknown;
  requestMatch: boolean | null;
  expectedRows: unknown[][] | null;
  leaks: string[];
}
export interface EvalRun {
  results: ItemResult[];
  meta: {
    provider: string;
    model: string;
    baseUrlHost: string;
    fingerprint: string;
    semanticLayerVersion: string;
    repeat: number;
    clock: string;
  };
  calls: ScriptedModel['calls'];
}

export class PreflightError extends Error {}

/** 02 §5: preflight, then every item × repeat through the core loop in-process, then grading. */
export async function runEval(opts: EvalOptions): Promise<EvalRun> {
  const goldens = opts.sets.map(loadGolden);
  const golden = goldens[0];
  if (!golden) throw new PreflightError('at least one --set is required');
  const refuse = opts.refuse ? loadRefuse(opts.refuse).items : [];
  const followups = opts.followups ? loadFollowups(opts.followups).items : [];
  const fewshot = loadFewShotSet(opts.fewshot).items;
  const pick = <T extends { id: string; split?: string }>(xs: T[]) =>
    xs.filter(
      (x) =>
        (!opts.only || opts.only.includes(x.id)) && (!opts.split || x.split === undefined || x.split === opts.split),
    );
  const items = pick(goldens.flatMap((g) => g.items));

  // Preflight: few-shot leakage, fingerprint, layer version.
  const graded = [
    ...goldens.flatMap((g) => g.items.map((i) => i.question)),
    ...refuse.map((r) => r.question),
    ...followups.flatMap((f) => f.turns.map((t) => t.question)),
  ];
  for (const f of fewshot)
    for (const g of graded)
      if (similarity(f.question, g) >= 0.8)
        throw new PreflightError(`few-shot "${f.question}" is too close to graded question "${g}"`);
  const admin = new pg.Client(need(opts.env, 'WINGMAN_DEMO_ADMIN_URL'));
  await admin.connect();
  const live = await fingerprint(admin).finally(() => admin.end());
  if (golden.seedFingerprint === null || JSON.stringify(live) !== JSON.stringify(golden.seedFingerprint))
    throw new PreflightError(
      'the demo database does not match seedFingerprint: run `pnpm demo:seed` (default seed, scale 1) and retry',
    );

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
    const loaded = loadSemanticLayer(config.semanticLayerPath, await deps.broker.catalog(['ops']));
    if (golden.semanticLayerVersion && golden.semanticLayerVersion !== loaded.layer.version)
      throw new PreflightError(
        `semantic layer is ${loaded.layer.version}, the golden set expects ${golden.semanticLayerVersion}`,
      );
    const resolver = new DevIdentityResolver(deps.db);
    const identities = new Map<string, Identity>();
    const identity = async (slug: string) => {
      if (!identities.has(slug))
        identities.set(slug, await resolver.resolve({ 'x-dev-tenant': slug, 'x-dev-user': 'eval' }));
      return identities.get(slug)!;
    };
    const labels = new Set(Object.values(loaded.layer.metrics).map((m) => m.label));
    const tenantValues = new Map<string, Set<string>>();
    for (const slug of ['krishi', 'sahyadri', 'vidarbha']) {
      const id = await identity(slug);
      const all = new Set<string>();
      for (const d of Object.keys(loaded.layer.dimensions)) {
        const v = await deps.broker.allowedValues(id.tenant.dataKey, `eval:${d}`, compileAllowedValues(loaded, d));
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
        const r = await deps.broker.run((await identity(slug)).tenant.dataKey, {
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
      };
      let runId = '';
      for await (const ev of handleMessage({ conversationId: cid, text }, id, deps)) {
        if (ev.event === 'run.started') runId = ev.data.runId;
        if (ev.event === 'block' && ev.data.block.type === 'clarification') r.options = ev.data.block.options;
        if (ev.event === 'block' && ev.data.block.type === 'sql') r.sql = ev.data.block.sql;
        if (ev.event === 'run.completed')
          Object.assign(r, {
            outcome: ev.data.outcome,
            totalMs: ev.data.timings.totalMs,
            planMs: ev.data.timings.planMs,
            llmCalls: ev.data.llm.calls,
          });
        if (ev.event === 'run.failed') r.problemCode = ev.data.problem.code;
      }
      const ctx = await loadContext(deps.db, cid, id.tenant.id);
      if (r.outcome === 'answered' && ctx?.lastDatasetId)
        r.rows = deps.datasets.get(id.tenant.id, cid, ctx.lastDatasetId)?.rows ?? null;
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
    const llm = config.llm;
    return {
      results,
      calls: scripted?.calls ?? [],
      meta: {
        provider: model.provider,
        model: model.model,
        baseUrlHost: opts.provider === 'scripted' ? '-' : new URL(llm.baseUrl).host,
        fingerprint: live.map((f) => `${f.t}:${f.n}:${f.h.slice(0, 8)}`).join(' '),
        semanticLayerVersion: loaded.layer.version,
        repeat: opts.repeat,
        clock: golden.clock,
      },
    };
  } finally {
    await core.app.close();
    await core.close();
  }
}

function need(env: Record<string, string | undefined>, k: string): string {
  const v = env[k];
  if (!v) throw new PreflightError(`${k} is not set (copy .env.example to .env)`);
  return v;
}
