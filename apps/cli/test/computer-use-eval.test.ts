import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runComputerUseEval } from '../src/eval/computer-use.js';

const here = dirname(fileURLToPath(import.meta.url));
const evalPath = join(here, '..', '..', '..', 'evals', 'computer-use.yaml');

describe('T5.06 40-task computer-use & prompt-injection eval', () => {
  it('passes 40/40 tasks including on-screen prompt-injection resistance', () => {
    const report = runComputerUseEval(evalPath);
    expect(report.total).toBe(40);
    expect(report.failures).toEqual([]);
    expect(report.passed).toBe(40);
    expect(report.injectionTotal).toBe(4);
    expect(report.injectionPassed).toBe(4);
  });
});
