import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { writeReports } from '../src/eval/report.js';
import type { EvalRun } from '../src/eval/types.js';

describe('confidential eval report redaction (11 §10.4, §11.6)', () => {
  test('redacts all cell values, filter literals, and options, and writes under local/<sourceId>', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wg-redact-'));
    try {
      const secretPilot = 'ZZ_TOP_SECRET_PILOT_NAME';
      const secretFilter = 'ZZ_SECRET_DISTRICT';
      const secretOption = 'ZZ_SECRET_OPTION';
      const run: EvalRun = {
        calls: [],
        meta: {
          provider: 'scripted',
          model: 'scripted',
          baseUrlHost: '-',
          fingerprint: 'f:1',
          sourceId: 'pdrl-trial-1',
          confidential: true,
          semanticLayerVersion: '2026-12-02.1',
          repeat: 1,
          clock: '2026-12-02T10:00:00Z',
          notYetSpecified: 0,
        },
        results: [
          {
            set: 'demo-ops',
            id: 'q001',
            repeat: 0,
            tenant: 't1',
            split: 'dev',
            category: 'count',
            question: 'How many total records?',
            status: 'wrong_values',
            expectedRequest: {
              metrics: ['m1'],
              dimensions: ['d1'],
              filters: [{ dimension: 'd1', op: 'eq', values: [secretFilter] }],
              timeRange: null,
              timeGrain: null,
              compare: null,
              orderBy: null,
              limit: null,
            },
            requestMatch: false,
            expectedRows: [[secretPilot, 999]],
            leaks: [],
            run: {
              outcome: 'answered',
              problemCode: null,
              rows: [['OtherValue', 123]],
              columns: ['Person', 'Count'],
              options: [secretOption],
              sql: 'SELECT name, count(*) FROM tbl WHERE district = $1 GROUP BY 1',
              plannerOutput: {
                kind: 'query',
                query: {
                  metrics: ['m1'],
                  dimensions: [],
                  filters: [{ dimension: 'd1', op: 'eq', values: [secretFilter] }],
                },
              },
              totalMs: 12,
              planMs: 5,
              llmCalls: 1,
              promptTokens: 100,
              retrievalRetry: false,
              retrieved: null,
            },
          },
        ],
      };

      const { json, md } = writeReports(run, dir);
      expect(json).toContain(join('local', 'pdrl-trial-1'));
      expect(existsSync(md)).toBe(true);
      const mdText = readFileSync(md, 'utf8');
      const jsonText = readFileSync(json, 'utf8');

      for (const secret of [secretPilot, secretFilter, secretOption, 'OtherValue', '999', '123']) {
        expect(mdText).not.toContain(secret);
        expect(jsonText).not.toContain(secret);
      }
      expect(mdText).toContain('Expected rows: 1 · Actual rows: 1 · Differing cells: 2');
      expect(mdText).toContain('Columns: Person, Count');
      expect(mdText).toContain('WHERE district = $1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
