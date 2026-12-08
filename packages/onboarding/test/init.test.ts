import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyWidgetInit, detectFramework, formatInitDiff, planWidgetInit } from '../src/init.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeProject(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'wm-init-'));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

describe('T3.12 widget init detector, diff preview, and generator', () => {
  it('detects react-vite, nextjs, and plain-html projects accurately', () => {
    const viteDir = makeProject({
      'package.json': JSON.stringify({ dependencies: { react: '19.3.1' }, devDependencies: { vite: '8.3.8' } }),
      'tsconfig.json': '{}',
      'src/main.tsx': '',
    });
    expect(detectFramework(viteDir)).toEqual({ framework: 'react-vite', typescript: true, srcDir: 'src' });

    const nextDir = makeProject({
      'package.json': JSON.stringify({ dependencies: { next: '15.0.0', react: '19.3.1' } }),
      'src/app.tsx': '',
    });
    expect(detectFramework(nextDir)).toEqual({ framework: 'nextjs', typescript: false, srcDir: 'src' });

    const htmlDir = makeProject({ 'index.html': '<!doctype html>' });
    expect(detectFramework(htmlDir)).toEqual({ framework: 'html', typescript: false, srcDir: '.' });
  });

  it('shows a diff before writing, refuses apply without yes, and writes widget + identity bridge on confirmation', () => {
    const dir = makeProject({
      'package.json': JSON.stringify({ dependencies: { react: '19.3.1' }, devDependencies: { vite: '8.3.8' } }),
      'tsconfig.json': '{}',
      'src/main.tsx': '',
    });

    const plan = planWidgetInit(dir, { coreOrigin: 'https://wingman.example.com' });
    const diff = formatInitDiff(plan);
    expect(diff).toContain('+++ b/src/WingmanAssistant.tsx');
    expect(diff).toContain('+++ b/src/wingman-bridge.ts');
    expect(diff).toContain('wingman-assertion+jwt');

    expect(() => applyWidgetInit(plan)).toThrow(/diff review/);
    expect(existsSync(join(dir, 'src/WingmanAssistant.tsx'))).toBe(false);

    const res = applyWidgetInit(plan, { yes: true });
    expect(res.written).toEqual(['src/WingmanAssistant.tsx', 'src/wingman-bridge.ts']);
    expect(readFileSync(join(dir, 'src/WingmanAssistant.tsx'), 'utf8')).toContain('https://wingman.example.com');
    expect(readFileSync(join(dir, 'src/wingman-bridge.ts'), 'utf8')).toContain('SignJWT');

    // Re-running skips already-present files cleanly
    const secondPlan = planWidgetInit(dir, { coreOrigin: 'https://wingman.example.com' });
    expect(secondPlan.changes.every((c) => c.action === 'skip')).toBe(true);
  });
});
