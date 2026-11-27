import { parsePlannerTurn } from '@wingman/llm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, blocks, type Harness, newConversation, out, startHarness } from './harness.js';

// Sensitive-dimension values (pilot names) must never reach the model (01 §6.1, §25; audit V1).
const LM = { type: 'relative', token: 'last_month' } as const;
const PILOTS_KRISHI = [
  'Aarav Deshmukh',
  'Sneha Patil',
  'Rohan Jadhav',
  'Pooja Shinde',
  'Vikram Pawar',
  'Kavita More',
  'Sagar Kulkarni',
  'Neha Joshi',
  'Amit Gaikwad',
  'Priya Chavan',
  'Rahul Sawant',
  'Anjali Bhosale',
  'ZZSENTINEL Pilot',
];

/** Behaves like a model: answers fixed questions, and for "and this year?" copies PREVIOUS REQUEST with a new time range. */
function script(req: { messages: { role: string; content: string }[] }): unknown {
  const turn = parsePlannerTurn(req.messages.at(-1)!.content);
  if (!turn) return undefined;
  if (turn.question === 'Flights flown by Ramesh Kulkarni last month')
    return out({
      kind: 'query',
      query: {
        metrics: ['flight_count'],
        filters: [{ dimension: 'pilot_name', op: 'eq', values: ['Ramesh Kulkarni'] }],
        timeRange: LM,
      },
    });
  if (turn.question === 'Flights by Sagar Kulkrni last month')
    return out({
      kind: 'query',
      query: {
        metrics: ['flight_count'],
        filters: [{ dimension: 'pilot_name', op: 'eq', values: ['Sagar Kulkrni'] }],
        timeRange: LM,
      },
    });
  if (turn.question === 'and this year?' && turn.previous) {
    const prev = JSON.parse(turn.previous);
    return out({ kind: 'query', query: { ...prev, timeRange: { type: 'relative', token: 'this_year' } } });
  }
  return undefined;
}

let h: Harness & { stop(): Promise<void> };
beforeAll(async () => {
  h = await startHarness(script);
});
afterAll(() => h?.stop());

const promptsSince = (n: number) => JSON.stringify(h.model.calls.slice(n));

describe('sensitive values never reach the model', () => {
  it('a value clarification on pilot_name is answered without a model call', async () => {
    const cid = await newConversation(h);
    const c = blocks(await ask(h, cid, 'Flights flown by Ramesh Kulkarni last month'));
    expect(c[0].type).toBe('clarification');
    expect(c[0].options.length).toBeGreaterThan(0);
    for (const o of c[0].options) expect(PILOTS_KRISHI).toContain(o); // the client may see its own tenant's names
    const before = h.model.calls.length;
    const r = await ask(h, cid, '1');
    expect(h.model.calls.length).toBe(before); // no model call for the answer
    expect(blocks(r).map((b) => b.type)).toEqual(['text', 'kpi', 'sql', 'provenance']);
    expect(r.at(-1)?.data).toMatchObject({ outcome: 'answered', llm: { calls: 0 } });
  });

  it('a fuzzy-matched pilot name is redacted from PREVIOUS REQUEST and restored afterwards', async () => {
    const cid = await newConversation(h);
    const first = blocks(await ask(h, cid, 'Flights by Sagar Kulkrni last month'));
    expect(first[0].text).toContain('flown by Sagar Kulkarni');
    const before = h.model.calls.length;
    const second = blocks(await ask(h, cid, 'and this year?'));
    const sent = promptsSince(before);
    expect(sent).toContain('[pilot_name #1]');
    for (const name of PILOTS_KRISHI) expect(sent).not.toContain(name);
    expect(second[0].text).toContain('flown by Sagar Kulkarni');

    const admin = new pg.Client(h.db.url('postgres', 'demo_ops'));
    await admin.connect();
    try {
      const truth = await admin.query(
        `SELECT count(*)::int AS n FROM ops.flights f JOIN ops.pilots p ON p.id = f.pilot_id
         WHERE f.operator_id = '0b7f1a2e-0001-4000-8000-000000000001' AND f.status = 'completed' AND p.name = 'Sagar Kulkarni'
           AND f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'`,
      );
      expect(second[1].value).toBe(truth.rows[0].n);
    } finally {
      await admin.end();
    }
  });

  it('no krishi pilot name appears in any prompt of this suite', () => {
    const all = JSON.stringify(h.model.calls);
    for (const name of PILOTS_KRISHI) expect(all).not.toContain(name);
  });
});
