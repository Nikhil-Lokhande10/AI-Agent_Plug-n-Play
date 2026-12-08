import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { findHome } from '@wingman/core';
import {
  type AgentTarget,
  assertNoCliSecrets,
  installAgentSkills,
  managePacks,
  runSetup,
  type SetupPromptAdapter,
} from '@wingman/onboarding';
import type { Command } from 'commander';
import { parse } from 'yaml';

type Run = <A extends unknown[]>(fn: (...a: A) => Promise<number> | number) => (...a: A) => Promise<void>;

function createReadlinePrompt(): SetupPromptAdapter {
  return {
    async ask(question: string, defaultValue = ''): Promise<string> {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const suffix = defaultValue ? ` [${defaultValue}]` : '';
        const answer = (await rl.question(`${question}${suffix}: `)).trim();
        return answer || defaultValue;
      } finally {
        rl.close();
      }
    },
    async confirm(question: string, defaultValue = false): Promise<boolean> {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const hint = defaultValue ? 'Y/n' : 'y/N';
        const answer = (await rl.question(`${question} [${hint}]: `)).trim().toLowerCase();
        if (!answer) return defaultValue;
        return answer === 'y' || answer === 'yes';
      } finally {
        rl.close();
      }
    },
  };
}

function defaultDeployDir(explicit?: string): string {
  if (explicit) return resolve(explicit);
  const home = process.env.WINGMAN_HOME ?? findHome();
  return resolve(home, process.env.WINGMAN_DEPLOY_DIR ?? 'deploy/dev');
}

function parseKeyValueFile(filePath: string): Record<string, string> {
  const abs = resolve(filePath);
  if (!existsSync(abs)) throw new Error(`secrets file not found: ${abs}`);
  const raw = readFileSync(abs, 'utf8');
  if (abs.endsWith('.yaml') || abs.endsWith('.yml')) {
    const parsed = parse(raw) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed ?? {}).map(([k, v]) => [k, String(v)]));
  }
  if (abs.endsWith('.json')) {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed ?? {}).map(([k, v]) => [k, String(v)]));
  }
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) out[t.slice(0, eq).trim()] = t.slice(eq + 1);
  }
  return out;
}

/** T6.01 commands: `wingman setup`, `wingman packs`, `wingman agent install`. */
export function setupCommands(program: Command, run: Run) {
  program
    .command('setup')
    .description('interactive or scripted Wingman setup (FR-INST-02, 03)')
    .option('--deploy-dir <dir>', 'target deployment directory')
    .option('--config <file>', 'YAML or JSON setup config file (scripted mode)')
    .option('--secrets-file <file>', 'read secrets from an existing file into 0600 secrets.env')
    .option('-y, --yes', 'accept existing/default values without prompting')
    .option('--json', 'machine-readable JSON output')
    .allowUnknownOption(true)
    .action(
      run(
        async (o: {
          deployDir?: string;
          config?: string;
          secretsFile?: string;
          yes?: boolean;
          json?: boolean;
        }) => {
          assertNoCliSecrets(process.argv.slice(2));
          const secrets = o.secretsFile ? parseKeyValueFile(o.secretsFile) : undefined;
          const prompt = !o.yes && !o.config && process.stdin.isTTY ? createReadlinePrompt() : undefined;
          const result = await runSetup({
            deployDir: defaultDeployDir(o.deployDir),
            ...(o.config !== undefined ? { configFile: o.config } : {}),
            ...(o.yes !== undefined ? { yes: o.yes } : {}),
            ...(prompt !== undefined ? { prompt } : {}),
            ...(secrets !== undefined ? { secrets } : {}),
            rawArgv: process.argv.slice(2),
          });
          if (o.json) {
            console.log(JSON.stringify(result, null, 2));
          } else {
            console.log(`setup ${result.changed ? 'updated' : 'unchanged'}: ${result.configPath}`);
            if (result.secretsPath) console.log(`secrets written (0600): ${result.secretsPath}`);
          }
          return 0;
        },
      ),
    );

  const packs = program.command('packs').description('manage configured Wingman packs (FR-PACK-02, 03)');
  packs
    .command('list')
    .option('--deploy-dir <dir>', 'target deployment directory')
    .option('--json', 'machine-readable JSON output')
    .action(
      run((o: { deployDir?: string; json?: boolean }) => {
        const res = managePacks({ deployDir: defaultDeployDir(o.deployDir), action: 'list' });
        if (o.json) console.log(JSON.stringify(res, null, 2));
        else {
          console.log('Enabled packs:', res.enabled.map((p) => p.id).join(', ') || '(none)');
          for (const item of res.available) console.log(`  - ${item.id}: ${item.description}`);
        }
        return 0;
      }),
    );

  packs
    .command('add <id>')
    .option('--deploy-dir <dir>', 'target deployment directory')
    .option('--config <json>', 'JSON object of non-secret pack config')
    .option('--json', 'machine-readable JSON output')
    .allowUnknownOption(true)
    .action(
      run((id: string, o: { deployDir?: string; config?: string; json?: boolean }) => {
        assertNoCliSecrets(process.argv.slice(2));
        const cfg = o.config ? (JSON.parse(o.config) as Record<string, unknown>) : undefined;
        const res = managePacks({
          deployDir: defaultDeployDir(o.deployDir),
          action: 'add',
          packId: id,
          ...(cfg !== undefined ? { config: cfg } : {}),
        });
        if (o.json) console.log(JSON.stringify(res, null, 2));
        else console.log(`pack ${id} enabled (${res.enabled.length} total)`);
        return 0;
      }),
    );

  packs
    .command('remove <id>')
    .option('--deploy-dir <dir>', 'target deployment directory')
    .option('--json', 'machine-readable JSON output')
    .action(
      run((id: string, o: { deployDir?: string; json?: boolean }) => {
        const res = managePacks({
          deployDir: defaultDeployDir(o.deployDir),
          action: 'remove',
          packId: id,
        });
        if (o.json) console.log(JSON.stringify(res, null, 2));
        else console.log(`pack ${id} removed (${res.enabled.length} remaining)`);
        return 0;
      }),
    );

  const agent = program.command('agent').description('coding-agent skill integration');
  agent
    .command('install')
    .description('install or verify Ed25519-signed Wingman skill files (diff-first + drift status)')
    .option('--dir <path>', 'target project directory', '.')
    .option(
      '--agent <name>',
      'agent target (claude|codex|cursor|antigravity)',
      (v: string, acc: AgentTarget[]) => [...acc, v as AgentTarget],
      [] as AgentTarget[],
    )
    .option('--status', 'check drift status and print diff without writing')
    .option('--check', 'alias for --status; exits 1 if drift detected')
    .option('-y, --yes', 'overwrite drifted skill files without confirmation')
    .option('--json', 'machine-readable JSON output')
    .action(
      run(
        async (o: {
          dir: string;
          agent: AgentTarget[];
          status?: boolean;
          check?: boolean;
          yes?: boolean;
          json?: boolean;
        }) => {
          const checkOnly = Boolean(o.status || o.check);
          const pre = installAgentSkills({
            targetDir: o.dir,
            ...(o.agent.length ? { agents: o.agent } : {}),
            checkOnly: true,
          });
          if (!o.json) {
            for (const r of pre.reports) {
              console.log(`[${r.status}] ${r.agent}: ${r.filePath}`);
              if (r.diff) console.log(r.diff);
            }
          }
          if (checkOnly) {
            if (o.json) console.log(JSON.stringify(pre, null, 2));
            return pre.hasDrift ? 1 : 0;
          }
          let approveOverwrite = Boolean(o.yes);
          if (!approveOverwrite && pre.reports.some((r) => r.status === 'drifted') && process.stdin.isTTY) {
            approveOverwrite = await createReadlinePrompt().confirm('Overwrite drifted skill files?', false);
          }
          const finalRes = installAgentSkills({
            targetDir: o.dir,
            ...(o.agent.length ? { agents: o.agent } : {}),
            checkOnly: false,
            yes: approveOverwrite,
          });
          if (o.json) console.log(JSON.stringify(finalRes, null, 2));
          return 0;
        },
      ),
    );
}
