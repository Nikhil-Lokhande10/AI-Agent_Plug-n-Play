import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadToolUseEvalSet, runToolUseEval } from '../src/eval/tool-use.js';

describe('T4.07 60-task assistant tool-use eval', () => {
  const setPath = resolve(import.meta.dirname, '../../../evals/tool-use.yaml');

  it('contains 60 tasks across calc, mail, calendar, meeting, and finish categories', () => {
    const file = loadToolUseEvalSet(setPath);
    expect(file.items).toHaveLength(60);
    expect(file.items.filter((i) => i.category === 'calc')).toHaveLength(15);
    expect(file.items.filter((i) => i.category === 'mail')).toHaveLength(15);
    expect(file.items.filter((i) => i.category === 'calendar')).toHaveLength(15);
    expect(file.items.filter((i) => i.category === 'meeting' || i.category === 'finish')).toHaveLength(15);
  });

  it('passes 60/60 with scripted provider (schema-valid args & exact confirmation classification)', async () => {
    const report = await runToolUseEval({
      setPath,
      provider: 'scripted',
      env: { WINGMAN_CORE_DB_URL: 'postgres://unused', WINGMAN_DATA_DB_URL: 'postgres://unused' },
    });
    expect(report.total).toBe(60);
    expect(report.passed).toBe(60);
    expect(report.schemaValidPct).toBe(100);
    expect(report.confirmationMatchPct).toBe(100);
  });
});
