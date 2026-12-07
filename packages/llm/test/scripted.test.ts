import { sha256, WingmanError } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { type ChatRequest, parsePlannerTurn, ScriptedModel, ScriptMissingError, scriptKey } from '../src/index.js';
import { request } from './helpers.js';

const help = { kind: 'help', query: null, clarification: null, reason: null };
const prev = '{"metrics":["flight_count"],"dimensions":[]}';
const repairs = { kind: 'cannot_answer', query: null, clarification: null, reason: 'x' };
const fewShots: ChatRequest['messages'] = [
  { role: 'user', content: 'QUESTION: few-shot question' },
  { role: 'assistant', content: '{"kind":"help"}' },
];

describe('scriptKey and parsePlannerTurn', () => {
  it('hashes question and previous request', () => {
    expect(scriptKey('2', null)).toBe(sha256('2\n'));
    expect(scriptKey('2', prev)).toBe(sha256(`2\n${prev}`));
    expect(scriptKey('2', prev)).not.toBe(scriptKey('2', null));
  });

  it('parses both turn forms and rejects others', () => {
    expect(parsePlannerTurn('QUESTION: how many flights?')).toEqual({ question: 'how many flights?', previous: null });
    expect(parsePlannerTurn(`PREVIOUS REQUEST: ${prev}\nQUESTION: only repairs`)).toEqual({
      question: 'only repairs',
      previous: prev,
    });
    const cat = 'CATALOG\nMETRICS (x)\n- a\n\nDIMENSIONS (y)\n- b';
    expect(parsePlannerTurn(`${cat}\n\nQUESTION: how many?`)).toEqual({ question: 'how many?', previous: null });
    expect(parsePlannerTurn(`${cat}\n\nPREVIOUS REQUEST: ${prev}\nQUESTION: only repairs`)).toEqual({
      question: 'only repairs',
      previous: prev,
    });
    expect(parsePlannerTurn(cat)).toBeNull();
    expect(parsePlannerTurn('hello')).toBeNull();
    expect(parsePlannerTurn(`PREVIOUS REQUEST: ${prev}`)).toBeNull();
  });
});

describe('ScriptedModel', () => {
  const script = new Map<string, unknown>([
    [scriptKey('what can I ask?', null), help],
    [scriptKey('only repairs', prev), repairs],
  ]);

  it('looks up a single-turn question after few-shot pairs', async () => {
    const model = new ScriptedModel(script);
    const req = request({ messages: [...fewShots, { role: 'user', content: 'QUESTION: what can I ask?' }] });
    const res = await model.complete(req);
    expect(res).toEqual({
      text: JSON.stringify(help),
      json: help,
      usage: { inputTokens: 0, outputTokens: 0 },
      latencyMs: 0,
      provider: 'scripted',
      model: 'scripted',
    });
    expect(model.calls).toEqual([req]);
  });

  it('keys follow-ups by the previous request', async () => {
    const model = new ScriptedModel(script);
    const content = `PREVIOUS REQUEST: ${prev}\nQUESTION: only repairs`;
    const res = await model.complete(request({ messages: [{ role: 'user', content }] }));
    expect(res.json).toEqual(repairs);
    const other = `PREVIOUS REQUEST: {"metrics":["flight_hours"]}\nQUESTION: only repairs`;
    await expect(model.complete(request({ messages: [{ role: 'user', content: other }] }))).rejects.toBeInstanceOf(
      ScriptMissingError,
    );
  });

  it('answers a repair turn from the most recent question', async () => {
    const model = new ScriptedModel(script);
    const res = await model.complete(
      request({
        messages: [
          ...fewShots,
          { role: 'user', content: `PREVIOUS REQUEST: ${prev}\nQUESTION: only repairs` },
          { role: 'assistant', content: '{"kind":"bad"}' },
          {
            role: 'user',
            content: 'Your output had these problems: - kind is invalid. Return a corrected JSON object.',
          },
        ],
      }),
    );
    expect(res.json).toEqual(repairs);
  });

  it('accepts a function script', async () => {
    const model = new ScriptedModel((req) => ({ echoed: req.messages.length }));
    const res = await model.complete(request());
    expect(res.json).toEqual({ echoed: 1 });
    expect(res.text).toBe('{"echoed":1}');
  });

  it('throws SCRIPT_MISSING for an unknown question and still records the call', async () => {
    const model = new ScriptedModel(script);
    const err = await model
      .complete(request({ messages: [{ role: 'user', content: 'QUESTION: unknown' }] }))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ScriptMissingError);
    expect(err).toBeInstanceOf(WingmanError);
    expect(err.code).toBe('PLANNER_FAILED');
    expect(err.problem.detail).toBe('SCRIPT_MISSING');
    expect(model.calls).toHaveLength(1);
  });
});
