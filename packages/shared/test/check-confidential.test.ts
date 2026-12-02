import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { checkConfidential } from '../../../scripts/check-confidential.js';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');

describe('scripts/check-confidential.ts (11 §10.1)', () => {
  test('real repository has 0 violations', () => {
    expect(checkConfidential(ROOT)).toEqual([]);
  });

  test('detects oversized file, dump extension, confidential outside local, and confidential id reference', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wg-conf-'));
    try {
      mkdirSync(join(dir, 'deploy', 'dev', 'sources'), { recursive: true });
      mkdirSync(join(dir, 'deploy', 'dev', 'local', 'sources'), { recursive: true });
      mkdirSync(join(dir, 'docs', 'trials', 'pdrl-trial-1'), { recursive: true });
      mkdirSync(join(dir, 'evals'), { recursive: true });

      const bigFile = join(dir, 'big.bin');
      writeFileSync(bigFile, Buffer.alloc(5 * 1024 * 1024 + 10));

      const csvFile = join(dir, 'evals', 'export.csv');
      writeFileSync(csvFile, 'a,b\n1,2\n');

      const badSource = join(dir, 'deploy', 'dev', 'sources', 'bad.yaml');
      writeFileSync(badSource, 'id: bad\nconfidential: true\n');

      const localSource = join(dir, 'deploy', 'dev', 'local', 'sources', 'pdrl-trial-1.yaml');
      writeFileSync(localSource, 'id: pdrl-trial-1\nconfidential: true\n');

      const leakedDoc = join(dir, 'evals', 'pdrl-trial-1.yaml');
      writeFileSync(leakedDoc, 'version: 1\n');

      const allowedReport = join(dir, 'docs', 'trials', 'pdrl-trial-1', 'report.md');
      writeFileSync(allowedReport, '# Trial report\n');

      const v = checkConfidential(dir, {
        trackedFiles: [
          'big.bin',
          'evals/export.csv',
          'deploy/dev/sources/bad.yaml',
          'evals/pdrl-trial-1.yaml',
          'docs/trials/pdrl-trial-1/report.md',
        ],
      });
      const codes = v.map((x) => x.code);
      expect(codes).toContain('FILE_TOO_LARGE');
      expect(codes).toContain('DUMP_EXTENSION');
      expect(codes).toContain('CONFIDENTIAL_OUTSIDE_LOCAL');
      expect(codes).toContain('CONFIDENTIAL_SOURCE_REF');
      expect(v.some((x) => x.file === 'docs/trials/pdrl-trial-1/report.md')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
