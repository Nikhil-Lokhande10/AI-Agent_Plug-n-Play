import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { importEvalCsv } from '@wingman/onboarding';
import { describe, expect, test } from 'vitest';
import { loadGolden } from '../src/eval/sets.js';

describe('eval TODO & CLI onboarding help', () => {
  test('loadGolden accepts origin: real and TODO placeholders produced by importEvalCsv', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wg-todo-'));
    try {
      const csv = [
        'question,tenant_slug,asked_by_role,what_a_correct_answer_shows,priority,notes',
        'Total flights last month,krishi,ops,flight_count,must,example',
      ].join('\n');
      const imported = importEvalCsv(csv, {
        semanticLayer: 'deploy/dev/semantic/demo-ops.yaml',
        semanticLayerVersion: '2026-12-01.1',
        clock: '2026-11-15T09:00:00Z',
      });
      const yamlPath = join(dir, 'imported.yaml');
      writeFileSync(yamlPath, imported.yamlText, 'utf8');
      const set = loadGolden(yamlPath);
      expect(set.items).toHaveLength(1);
      expect(set.items[0]?.origin).toBe('real');
      expect(set.items[0]?.expected.request).toBe('TODO');
      expect(set.items[0]?.expected.sql).toBe('TODO');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CLI help exposes source, layer, fewshot, and eval template/import commands', () => {
    const cliDir = resolve(import.meta.dirname, '..');
    const out = execFileSync(process.execPath, ['dist/main.js', '--help'], {
      cwd: cliDir,
      encoding: 'utf8',
    });
    expect(out).toContain('source');
    expect(out).toContain('layer');
    expect(out).toContain('fewshot');
    expect(out).toContain('eval');
  });
});
