import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { compile, padOutput, synthesizeFewShots, validateCuratedFewShots, validateRequest } from '../src/index.js';
import { CLOCK, demoLayer, KRISHI_VALUES, krishiValues, mutatedLayer } from './helpers.js';

const root = join(import.meta.dirname, '..', '..', '..');

function similarity(a: string, b: string): number {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const x = norm(a);
  const y = norm(b);
  if (x.length === 0 && y.length === 0) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++)
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[y.length]! / Math.max(x.length, y.length);
}

describe('few-shot synthesis (11 §7.4, §11.1, §11.6)', () => {
  it('synthesizes up to 8 deterministic examples, all valid & compilable, with zero cross-tenant leak', async () => {
    const L = demoLayer();
    const fs1 = synthesizeFewShots({ loaded: L, allowedValues: KRISHI_VALUES });
    const fs2 = synthesizeFewShots({ loaded: L, allowedValues: KRISHI_VALUES });
    expect(fs1).toEqual(fs2);
    expect(fs1).toHaveLength(8);

    // Every query passes validation and compiles cleanly
    for (const ex of fs1) {
      if (ex.output.kind === 'query' && ex.output.query) {
        const vr = await validateRequest(ex.output.query, L, krishiValues, CLOCK);
        if (!('ok' in vr)) throw new Error(`${ex.question}: ${JSON.stringify(vr)}`);
        const c = compile(vr.ok, L, { maxRows: 100 });
        expect(c.sql.length).toBeGreaterThan(10);
      }
    }

    // 11 §11.6 leak test: krishi few-shots never contain sahyadri/vidarbha-only values or sensitive pilot names
    const dump = JSON.stringify(fs1);
    for (const forbidden of ['Satara', 'Pune', 'Nagpur', 'Wardha', 'Aarav Deshmukh', 'ZZSENTINEL']) {
      expect(dump).not.toContain(forbidden);
    }

    // No synthesized question has similarity >= 0.8 with any graded question of demo-ops
    const golden = parse(readFileSync(join(root, 'evals', 'demo-ops.yaml'), 'utf8')) as {
      items: { question: string }[];
    };
    const refuse = parse(readFileSync(join(root, 'evals', 'refuse.yaml'), 'utf8')) as {
      items: { question: string }[];
    };
    const followups = parse(readFileSync(join(root, 'evals', 'followups.yaml'), 'utf8')) as {
      items: { turns: { question: string }[] }[];
    };
    const graded = [
      ...golden.items.map((i) => i.question),
      ...refuse.items.map((r) => r.question),
      ...followups.items.flatMap((f) => f.turns.map((t) => t.question)),
    ];
    for (const ex of fs1) {
      for (const g of graded) {
        expect(similarity(ex.question, g), `"${ex.question}" vs "${g}"`).toBeLessThan(0.8);
      }
    }
  });

  it('skips S5 when no non-sensitive dimension has allowed values', () => {
    const L = mutatedLayer((y) => {
      for (const d of Object.values(y.dimensions as Record<string, { maxValuesInPrompt: number }>)) {
        d.maxValuesInPrompt = 0;
      }
    });
    const fs = synthesizeFewShots({ loaded: L, allowedValues: {} });
    // S1, S4, S6, S7, S8 remain; S2, S3, S5 skipped
    expect(fs.some((e) => e.question.includes('last quarter'))).toBe(false);
    expect(fs.some((e) => e.question.includes('compared with last month'))).toBe(true);
  });

  it('validateCuratedFewShots rejects tenant-private values and accepts fictional/shared values', () => {
    const tenantValues = new Map<string, Set<string>>([
      ['krishi', new Set(['Nashik', 'Jalgaon', 'spray'])],
      ['sahyadri', new Set(['Pune', 'Satara', 'spray'])],
      ['vidarbha', new Set(['Nagpur', 'Wardha', 'spray'])],
    ]);
    const bad = [
      {
        question: 'Flights in Pune last month',
        output: padOutput({
          kind: 'query',
          query: { metrics: ['flight_count'], filters: [{ dimension: 'district', op: 'eq', values: ['Pune'] }] },
        }),
      },
    ];
    expect(validateCuratedFewShots(bad, tenantValues)).toHaveLength(1);

    const ok = [
      {
        question: 'Flights in Kolhapur for spray last month',
        output: padOutput({
          kind: 'query',
          query: {
            metrics: ['flight_count'],
            filters: [
              { dimension: 'district', op: 'eq', values: ['Kolhapur'] },
              { dimension: 'mission_type', op: 'eq', values: ['spray'] },
            ],
          },
        }),
      },
    ];
    expect(validateCuratedFewShots(ok, tenantValues)).toEqual([]);
  });
});
