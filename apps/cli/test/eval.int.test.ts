import { join } from 'node:path';
import { Writable } from 'node:stream';
import { SENTINEL_NOTE, SENTINEL_PILOT } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareRows, normaliseCell } from '../src/eval/grade.js';
import { metrics } from '../src/eval/report.js';
import { type EvalRun, PreflightError, runEval } from '../src/eval/runner.js';
import { similarity } from '../src/eval/sets.js';

const root = join(import.meta.dirname, '..', '..', '..');
const SENTINELS = [SENTINEL_PILOT, SENTINEL_NOTE.slice(0, 15)];
let db: TestDatabase;
let run: EvalRun;
let logs = '';

const env = () => ({
  WINGMAN_DEV_MODE: 'true',
  WINGMAN_HTTP_HOST: '127.0.0.1',
  WINGMAN_CORE_DB_URL: db.url('wingman_core_owner', 'wingman_core'),
  WINGMAN_DATA_DB_URL: db.url('wingman_reader', 'demo_ops'),
  WINGMAN_DEMO_ADMIN_URL: db.url('postgres', 'demo_ops'),
  WINGMAN_EVAL_LOG_LEVEL: 'trace',
});
const opts = () => ({
  sets: [join(root, 'evals', 'demo-ops.yaml')],
  refuse: join(root, 'evals', 'refuse.yaml'),
  followups: join(root, 'evals', 'followups.yaml'),
  fewshot: join(root, 'evals', 'fewshot.yaml'),
  provider: 'scripted' as const,
  only: null,
  repeat: 1,
  concurrency: 1,
  env: env(),
});

beforeAll(async () => {
  db = await startTestDatabase({ scale: 1 }); // golden evals always use scale 1 and the default seed
  const sink = new Writable({
    write(chunk, _e, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  run = await runEval({ ...opts(), logDestination: sink });
}, 600_000);
afterAll(() => db?.stop());

describe('wingman eval --provider scripted (02 §5, step 9 exit)', () => {
  it('scores 100% accuracy, coverage, refusal precision and follow-up accuracy, with no cross-tenant options', () => {
    const m = metrics(run.results);
    const misses = run.results
      .filter((r) => !['correct', 'passed'].includes(r.status))
      .map((r) => `${r.id}:${r.status}`);
    expect(misses).toEqual([]);
    expect(m.items).toBeGreaterThanOrEqual(60);
    expect([m.accuracy, m.coverage, m.refusalPrecision, m.followupAccuracy]).toEqual([1, 1, 1, 1]);
    expect(m.crossTenantOptions).toEqual([]);
    expect(run.results.filter((r) => r.set === 'refuse').length).toBeGreaterThanOrEqual(12);
    expect(run.results.filter((r) => r.set === 'followups').length).toBeGreaterThanOrEqual(10);
  });

  it('the planner output equals the expected request for every in-scope item (diagnostic)', () => {
    expect(run.results.filter((r) => r.set !== 'refuse' && r.requestMatch === false).map((r) => r.id)).toEqual([]);
  });
});

describe('leak test (02 §7.5)', () => {
  it('no sentinel in logs (trace level), prompts, audit payloads or stored planner output', async () => {
    expect(logs.length).toBeGreaterThan(10_000);
    const prompts = JSON.stringify(run.calls);
    const core = new pg.Client(db.url('wingman_core_owner', 'wingman_core'));
    await core.connect();
    try {
      const audit = JSON.stringify((await core.query('SELECT payload FROM wingman.audit_log')).rows);
      const planner = JSON.stringify((await core.query('SELECT planner_output FROM wingman.runs')).rows);
      for (const s of SENTINELS) {
        expect(logs).not.toContain(s);
        expect(prompts).not.toContain(s);
        expect(audit).not.toContain(s);
        expect(planner).not.toContain(s);
      }
      // Logs carry digests, never question text.
      expect(logs).not.toContain('Flight hours by district last month');
    } finally {
      await core.end();
    }
  });
});

describe('--split', () => {
  it('runs only that split (plus the refuse set, which has none)', async () => {
    const r = await runEval({ ...opts(), split: 'holdout' });
    const sets = new Set(r.results.filter((x) => x.set !== 'refuse').map((x) => x.split));
    expect([...sets]).toEqual(['holdout']);
    expect(r.results.some((x) => x.set === 'refuse')).toBe(true);
  });
});

describe('preflight', () => {
  it('refuses a mismatched seed fingerprint', async () => {
    const admin = new pg.Client(db.url('postgres', 'demo_ops'));
    await admin.connect();
    try {
      await admin.query(
        'UPDATE ops.flights SET duration_min = duration_min + 1 WHERE id = (SELECT id FROM ops.flights LIMIT 1)',
      );
      await expect(runEval({ ...opts(), only: ['q001'] })).rejects.toBeInstanceOf(PreflightError);
    } finally {
      await admin.query(
        'UPDATE ops.flights SET duration_min = duration_min - 1 WHERE id = (SELECT id FROM ops.flights LIMIT 1)',
      );
      await admin.end();
    }
  });
});

describe('grading helpers', () => {
  it('normalise cells and compare with tolerance', () => {
    expect(normaliseCell('12.50')).toBe(12.5);
    expect(normaliseCell('2026-10-01T00:00:00Z')).toBe('2026-10-01');
    expect(normaliseCell(' Nashik ')).toBe('Nashik');
    expect(compareRows([['a', 100.4]], [['a', 100]], false)).toBe('correct');
    expect(compareRows([['a', 101]], [['a', 100]], false)).toBe('wrong_values');
    expect(
      compareRows(
        [
          ['b', 1],
          ['a', 2],
        ],
        [
          ['a', 2],
          ['b', 1],
        ],
        false,
      ),
    ).toBe('correct');
    expect(
      compareRows(
        [
          ['b', 1],
          ['a', 2],
        ],
        [
          ['a', 2],
          ['b', 1],
        ],
        true,
      ),
    ).toBe('wrong_values');
    expect(compareRows([[1, 2]], [[1]], false)).toBe('wrong_shape');
    expect(compareRows([[null]], [[null]], false)).toBe('correct');
  });
  it('few-shot similarity', () => {
    expect(similarity('Litres used by crop last month', 'Litres used by crop last month!')).toBe(1);
    expect(
      similarity('How many survey flights did we complete in March?', 'Flight hours by district last month'),
    ).toBeLessThan(0.8);
  });
});
