import { type ChatRequest, findPlannerTurn } from '@wingman/llm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GENERAL_SYSTEM } from '../src/loop/general.js';
import { ask, blocks, type Harness, newConversation, out, startHarness } from './harness.js';

// T3.09 assistant mode: general questions get a labelled model answer; data questions go to the tools.
const LM = { type: 'relative', token: 'last_month' } as const;
const DATA = [
  'How many flights did we complete last month?',
  'Flights last month please',
  'Count of flights last month',
];
const GENERAL = [
  'What does CAGR mean?',
  'How do I read a stacked bar chart?',
  'Hello!',
  'What is the difference between median and mean?',
  'Explain a percentage point',
];
const generalCalls: ChatRequest[] = [];
const script = (r: ChatRequest) => {
  if (r.system === GENERAL_SYSTEM) {
    generalCalls.push(r);
    return { answer: `General answer to: ${r.messages[0]?.content.slice('GENERAL QUESTION: '.length)}` };
  }
  const q = findPlannerTurn(r.messages)?.question ?? '';
  if (DATA.includes(q)) return out({ kind: 'query', query: { metrics: ['flight_count'], timeRange: LM } });
  if (GENERAL.includes(q)) return out({ kind: 'general' });
  return undefined;
};

let h: Harness & { stop(): Promise<void> };
beforeAll(async () => {
  h = await startHarness(script);
});
afterAll(async () => h?.stop());

describe('assistant mode (T3.09)', () => {
  it.each(DATA)('data: "%s" is answered by the tools, with no general text', async (q) => {
    const b = blocks(await ask(h, await newConversation(h), q));
    expect(b.map((x) => x.type)).toEqual(['text', 'kpi', 'sql', 'provenance']);
    expect(b.some((x) => x.origin === 'general')).toBe(false);
  });

  it.each(GENERAL)('general: "%s" gets a labelled model answer and no data blocks', async (q) => {
    const before = generalCalls.length;
    const f = await ask(h, await newConversation(h), q);
    expect(blocks(f)).toEqual([{ type: 'text', text: `General answer to: ${q}`, origin: 'general' }]);
    expect(f.at(-1)?.data).toMatchObject({ outcome: 'answered', llm: { calls: 2 } });
    // The general call sees the question only: no catalog, no previous request, no values.
    const call = generalCalls[before] as ChatRequest;
    expect(call.messages).toEqual([{ role: 'user', content: `GENERAL QUESTION: ${q}` }]);
    expect(JSON.stringify(call)).not.toMatch(/METRICS|DIMENSIONS|PREVIOUS REQUEST|Nashik|flight_count/);
  });

  it('a general turn keeps the data context for the next follow-up', async () => {
    const cid = await newConversation(h);
    await ask(h, cid, 'How many flights did we complete last month?');
    await ask(h, cid, 'What does CAGR mean?');
    const ctx = await h.core.deps.db.query.contextRecords.findFirst({
      where: (c, { eq }) => eq(c.conversationId, cid),
    });
    expect(ctx?.lastRequest).toMatchObject({ metrics: ['flight_count'] });
  });
});
