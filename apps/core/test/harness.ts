import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import { type ChatRequest, ScriptedModel, scriptKey } from '@wingman/llm';
import { padOutput } from '@wingman/semantic';
import type { Clock } from '@wingman/shared';
import { type Core, createCore, loadConfig, previousJson } from '../src/index.js';

export type Script = Map<string, unknown>;
export const out = (o: Parameters<typeof padOutput>[0]) => padOutput(o);
export const key = (question: string, previous: unknown | null = null) =>
  scriptKey(question, previous === null ? null : previousJson(previous));

export interface Harness {
  db: TestDatabase;
  core: Core;
  model: ScriptedModel;
  logs: () => string;
  script: Script;
}

/** A core on a Testcontainers database with the scripted planner and captured logs (trace level). */
export async function startHarness(
  script: Script | ((r: ChatRequest) => unknown) = new Map(),
  opts: { env?: Record<string, string>; clock?: Clock } = {},
): Promise<Harness & { stop(): Promise<void> }> {
  const db = await startTestDatabase();
  let captured = '';
  const sink = new Writable({
    write(chunk, _e, cb) {
      captured += chunk.toString();
      cb();
    },
  });
  const config = loadConfig({
    WINGMAN_DEV_MODE: 'true',
    WINGMAN_HTTP_HOST: '127.0.0.1',
    WINGMAN_CORE_DB_URL: db.url('wingman_core_owner', 'wingman_core'),
    WINGMAN_DATA_DB_URL: db.url('wingman_reader', 'demo_ops'),
    WINGMAN_LLM_PROVIDER: 'scripted',
    WINGMAN_FIXED_NOW: '2026-11-15T10:00:00+05:30',
    WINGMAN_LOG_LEVEL: 'trace',
    ...opts.env,
  });
  if (opts.clock) config.clock = opts.clock;
  const model = new ScriptedModel(script);
  const core = await createCore(config, { model, logDestination: sink });
  return {
    db,
    core,
    model,
    script: script instanceof Map ? script : new Map(),
    logs: () => captured,
    stop: async () => {
      await core.app.close();
      await core.close();
      await db.stop();
    },
  };
}

export const H = (tenant = 'krishi') => ({
  'x-dev-tenant': tenant,
  'x-dev-user': 'dev1',
  'content-type': 'application/json',
});

export async function newConversation(h: Harness, tenant = 'krishi'): Promise<string> {
  const r = await h.core.app.inject({
    method: 'POST',
    url: '/runtime/v1/conversations',
    headers: H(tenant),
    payload: {},
  });
  return (r.json() as { conversationId: string }).conversationId;
}

export interface SseFrame {
  id: number;
  event: string;
  data: Record<string, any>;
}

export async function ask(h: Harness, cid: string, text: string, tenant = 'krishi'): Promise<SseFrame[]> {
  const r = await h.core.app.inject({
    method: 'POST',
    url: `/runtime/v1/conversations/${cid}/messages`,
    headers: { ...H(tenant), accept: 'text/event-stream' },
    payload: { text },
  });
  return parseSse(r.body);
}

export function parseSse(body: string): SseFrame[] {
  return body
    .split('\n\n')
    .filter((f) => f.startsWith('id:'))
    .map((f) => {
      const lines = Object.fromEntries(
        f.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]),
      );
      return { id: Number(lines.id), event: lines.event as string, data: JSON.parse(lines.data as string) };
    });
}

export const blocks = (frames: SseFrame[]) => frames.filter((f) => f.event === 'block').map((f) => f.data.block);

/** A deploy-dir policy (T3.05) giving the dev role every tool of both packs and every metric of these sources. */
export function writeOpenPolicy(deployDir: string, sources: string[]) {
  const metrics = Object.fromEntries(sources.map((s) => [s, '*']));
  writeFileSync(
    join(deployDir, 'policy.yaml'),
    JSON.stringify({
      policyVersion: '2026-12-07.1',
      roles: { member: { tools: ['pdrl.sql/*', 'pdrl.charts/*'], metrics } },
    }),
  );
}
