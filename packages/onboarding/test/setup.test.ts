import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertNoCliSecrets, installAgentSkills, managePacks, runSetup } from '../src/setup.js';

const temps: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('T6.01 setup, packs, and agent install', () => {
  it('refuses secrets passed on the CLI while allowing env var names', () => {
    expect(() => assertNoCliSecrets(['setup', '--secret', 'supersecret'])).toThrow(/command line/i);
    expect(() => assertNoCliSecrets(['setup', '--api-key=sk-1234567890123456'])).toThrow(/command line/i);
    expect(() => assertNoCliSecrets(['setup', '--db-url', 'postgres://user:pass@localhost/db'])).toThrow(
      /command line/i,
    );
    expect(() => assertNoCliSecrets(['setup', '--deploy-dir', 'deploy/dev', '-y', '--json'])).not.toThrow();
  });

  it('runs interactive setup, writes 0600 secrets file, and is safe to re-run', async () => {
    const dir = tempDir('wm-setup-');
    const answers = [
      'team',
      '/etc/wingman/licence.lic',
      'docker',
      'vllm',
      'qwen2.5-coder:7b',
      'http://localhost:8000',
      'WINGMAN_PG',
      'shared_rls',
      'in.pdrl.calc,pdrl.google',
    ];
    let idx = 0;
    const prompt = {
      ask: async () => answers[idx++] ?? '',
      confirm: async () => true,
    };

    const first = await runSetup({
      deployDir: dir,
      prompt,
      secrets: { WINGMAN_PG: 'postgres://reader@localhost/db' },
    });
    expect(first.changed).toBe(true);
    expect(existsSync(first.configPath)).toBe(true);
    expect(first.secretsPath).toBeTruthy();
    expect(readFileSync(first.configPath, 'utf8')).not.toContain('postgres://reader@localhost/db');
    expect(readFileSync(first.secretsPath as string, 'utf8')).toContain('WINGMAN_PG=postgres://reader@localhost/db');

    // Safe re-run with -y keeps existing configuration unchanged
    const rerun = await runSetup({ deployDir: dir, yes: true });
    expect(rerun.changed).toBe(false);
    expect(rerun.config.licence.tier).toBe('team');
    expect(rerun.config.data.tenancy).toBe('shared_rls');
  });

  it('supports scripted --config setup and packs list/add/remove', async () => {
    const dir = tempDir('wm-packs-');
    const cfgFile = join(dir, 'input.yaml');
    writeFileSync(
      cfgFile,
      `licence:\n  tier: enterprise\nwhere:\n  mode: hybrid\n  deployDir: ${JSON.stringify(dir)}\nmodel:\n  provider: ollama\n  name: qwen2.5-coder:7b\n  baseUrl: http://127.0.0.1:11434\ndata:\n  urlEnv: WINGMAN_DATA\n  tenancy: single\n`,
      'utf8',
    );

    const res = await runSetup({ deployDir: dir, configFile: cfgFile, yes: true });
    expect(res.config.licence.tier).toBe('enterprise');

    const added = managePacks({
      deployDir: dir,
      action: 'add',
      packId: 'pdrl.google',
      config: { connector: 'google' },
    });
    expect(added.changed).toBe(true);
    expect(added.enabled.some((p) => p.id === 'pdrl.google')).toBe(true);

    const listed = managePacks({ deployDir: dir, action: 'list' });
    expect(listed.enabled.some((p) => p.id === 'pdrl.google')).toBe(true);

    const removed = managePacks({ deployDir: dir, action: 'remove', packId: 'pdrl.google' });
    expect(removed.changed).toBe(true);
    expect(removed.enabled.some((p) => p.id === 'pdrl.google')).toBe(false);
  });

  it('installs signed agent skill files, prints diff first, and detects drift', () => {
    const dir = tempDir('wm-agent-');
    const init = installAgentSkills({ targetDir: dir, agents: ['claude', 'cursor'] });
    expect(init.reports.every((r) => r.status === 'missing' && r.applied && r.diff.includes('+ # Wingman'))).toBe(true);

    const clean = installAgentSkills({ targetDir: dir, agents: ['claude', 'cursor'], checkOnly: true });
    expect(clean.hasDrift).toBe(false);
    expect(clean.reports.every((r) => r.status === 'up-to-date')).toBe(true);

    // Drift file and tamper signature
    writeFileSync(join(dir, '.claude/skills/wingman/SKILL.md'), '# modified by user\n', 'utf8');
    writeFileSync(join(dir, '.cursor/rules/wingman.mdc.sig'), 'invalid-sig==\n', 'utf8');

    const check = installAgentSkills({ targetDir: dir, agents: ['claude', 'cursor'], checkOnly: true });
    expect(check.hasDrift).toBe(true);
    expect(check.reports.find((r) => r.agent === 'claude')?.status).toBe('drifted');
    expect(check.reports.find((r) => r.agent === 'claude')?.diff).toContain('- # modified by user');
    expect(check.reports.find((r) => r.agent === 'cursor')?.status).toBe('signature-invalid');

    // Applying with yes: true restores up-to-date signed files
    const repair = installAgentSkills({ targetDir: dir, agents: ['claude', 'cursor'], yes: true });
    expect(repair.reports.every((r) => r.applied)).toBe(true);
    const afterRepair = installAgentSkills({ targetDir: dir, agents: ['claude', 'cursor'], checkOnly: true });
    expect(afterRepair.hasDrift).toBe(false);
  });
});
