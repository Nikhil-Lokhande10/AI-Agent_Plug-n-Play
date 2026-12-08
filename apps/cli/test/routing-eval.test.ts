import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRoutingEvalSet, runRoutingEval } from '../src/eval/routing.js';

function loadRootEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  const dotEnv = resolve(import.meta.dirname, '../../../.env');
  if (existsSync(dotEnv)) {
    for (const line of readFileSync(dotEnv, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m?.[1] && !(m[1] in env)) env[m[1]] = m[2]?.replace(/^['"]|['"]$/g, '');
    }
  }
  return env;
}

describe('T3.09 30-item general vs data routing eval', () => {
  const setPath = resolve(import.meta.dirname, '../../../evals/assistant-routing.yaml');
  const env = loadRootEnv();

  it('contains 30 balanced items (15 general, 15 data)', () => {
    const file = loadRoutingEvalSet(setPath);
    expect(file.items).toHaveLength(30);
    expect(file.items.filter((i) => i.expectedRoute === 'general')).toHaveLength(15);
    expect(file.items.filter((i) => i.expectedRoute === 'data')).toHaveLength(15);
  });

  it.skipIf(!env.WINGMAN_CORE_DB_URL)('passes 30/30 with scripted provider (0 false-general leaks)', async () => {
    const report = await runRoutingEval({
      setPath,
      provider: 'scripted',
      env,
    });
    expect(report.total).toBe(30);
    expect(report.passed).toBe(30);
    expect(report.falseGeneralCount).toBe(0);
  });
});
