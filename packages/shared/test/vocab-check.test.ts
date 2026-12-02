import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { vocabCheck } from '../../../scripts/vocab-check.js';

describe('vocab-check (11 §9)', () => {
  it('flags every deny-list class with exact file:line and ignores out-of-scope paths', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'wingman-vocab-'));
    try {
      const write = (rel: string, content: string) => {
        const p = join(tmp, rel);
        mkdirSync(join(p, '..'), { recursive: true });
        writeFileSync(p, content, 'utf8');
      };
      write('apps/a/src/f.ts', "const a = 'ok';\nconst b = 'flight';\nconst c = 'Asia/Kolkata';\n");
      write('packages/b/src/f.ts', "const tenant = 'krishi';\nconst locale = 'en-IN';\n");
      write('packs/c/src/f.ts', "const sym = '₹';\nconst tbl = 'ops.flights';\n");
      write('apps/core/public/dev/f.js', "const label = 'Nashik';\n");
      // Out of scope: packages/demo and test files.
      write('packages/demo/src/d.ts', "const x = 'flight drone pilot krishi en-IN ₹';\n");
      write('apps/a/src/f.test.ts', "const y = 'flight drone pilot krishi en-IN ₹';\n");

      expect(vocabCheck(tmp)).toEqual([
        { file: 'apps/a/src/f.ts', line: 2, term: 'flight' },
        { file: 'apps/a/src/f.ts', line: 3, term: 'Asia/Kolkata' },
        { file: 'packages/b/src/f.ts', line: 1, term: 'krishi' },
        { file: 'packages/b/src/f.ts', line: 2, term: 'en-IN' },
        { file: 'packs/c/src/f.ts', line: 1, term: '₹' },
        { file: 'packs/c/src/f.ts', line: 2, term: 'flights' },
        { file: 'packs/c/src/f.ts', line: 2, term: 'ops.flights' },
        { file: 'apps/core/public/dev/f.js', line: 1, term: 'Nashik' },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('real repository passes with zero hits', () => {
    const root = join(import.meta.dirname, '../../..');
    expect(vocabCheck(root)).toEqual([]);
  });
});
