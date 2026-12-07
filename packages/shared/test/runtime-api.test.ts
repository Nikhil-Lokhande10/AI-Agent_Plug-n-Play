import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConversationDetailSchema,
  CreateConversationResponseSchema,
  createAjv,
  ListConversationsQuerySchema,
  ListConversationsResponseSchema,
  MeResponseSchema,
  ProblemSchema,
  RuntimeEventSchema,
  SendMessageBodySchema,
  SessionResponseSchema,
  StartersResponseSchema,
  TurnSchema,
} from '../src/index.js';

// The fixtures Antigravity's chat-app mock replays (docs/contracts/runtime-api-v1.md §8).
const dir = join(import.meta.dirname, '../../../docs/contracts/runtime-v1');
const ajv = createAjv();
const read = (f: string): unknown => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const TERMINAL = new Set(['run.completed', 'run.failed', 'run.cancelled']);

const bySchema: Record<string, unknown> = {
  'me.json': MeResponseSchema,
  'starters.json': StartersResponseSchema,
  'conversations.list.json': ListConversationsResponseSchema,
  'conversation.created.json': CreateConversationResponseSchema,
  'conversation.detail.json': ConversationDetailSchema,
  'run.json': TurnSchema,
  'problem.not-found.json': ProblemSchema,
  'session.created.json': SessionResponseSchema,
};

describe('runtime API v1 contract', () => {
  it('every fixture file is checked', () => {
    for (const f of readdirSync(dir)) expect(f in bySchema || f.startsWith('stream.')).toBe(true);
  });

  it.each(Object.keys(bySchema))('%s matches its schema', (f) => {
    const v = ajv.compile(bySchema[f] as object);
    expect(v(read(f)), JSON.stringify(v.errors)).toBe(true);
  });

  it.each(readdirSync(dir).filter((f) => f.startsWith('stream.')))('%s is a valid event stream', (f) => {
    const v = ajv.compile(RuntimeEventSchema);
    const events = read(f) as { event: string; data: { runId: string } }[];
    for (const e of events) expect(v(e), `${f} ${e.event}: ${JSON.stringify(v.errors)}`).toBe(true);
    expect(events[0]?.event).toBe('run.started');
    expect(events.filter((e) => TERMINAL.has(e.event))).toHaveLength(1);
    expect(TERMINAL.has(events.at(-1)?.event ?? '')).toBe(true);
    expect(new Set(events.map((e) => e.data.runId)).size).toBe(1);
  });

  it('rejects malformed requests', () => {
    const send = ajv.compile(SendMessageBodySchema);
    expect(send({ text: 'hi' })).toBe(true);
    expect(send({ text: 'hi', replacesRunId: null })).toBe(true);
    expect(send({ text: '' })).toBe(false);
    expect(send({ text: 'x'.repeat(501) })).toBe(false);
    expect(send({ text: 'hi', replacesRunId: 'not-a-uuid' })).toBe(false);
    expect(send({ text: 'hi', tenant: 'other' })).toBe(false);
    const list = ajv.compile(ListConversationsQuerySchema);
    expect(list({ limit: 101 })).toBe(false);
    expect(list({ query: '' })).toBe(false);
    const ev = ajv.compile(RuntimeEventSchema);
    expect(ev({ event: 'run.cancelled', data: { runId: '01938a6e-5000-7c00-9000-000000000015', extra: 1 } })).toBe(
      false,
    );
    expect(ev({ event: 'unknown', data: {} })).toBe(false);
  });
});
