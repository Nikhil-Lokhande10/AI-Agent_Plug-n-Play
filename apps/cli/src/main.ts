#!/usr/bin/env node
import { applyWidgetInit, formatInitDiff, planWidgetInit } from '@wingman/onboarding';
import { toProblem, WingmanError } from '@wingman/shared';
import { Command } from 'commander';
import {
  auditVerify,
  checkRole,
  demoSeed,
  evalCommand,
  evalImportCommand,
  evalTemplateCommand,
  fewshotSynthCommand,
  layerApproveCommand,
  layerDiffCommand,
  layerDraftCommand,
  layerLintCommand,
  layerMigrateCommand,
  packValidate,
  sourceAddCommand,
  sourceCheckCommand,
  sourceIntrospectCommand,
  sourceProfileCommand,
  sourceRlsScriptCommand,
} from './commands.js';
import { opsCommands } from './ops-commands.js';
import { setupCommands } from './setup-commands.js';

const program = new Command('wingman').description('Wingman developer & onboarding CLI');
const run =
  <A extends unknown[]>(fn: (...a: A) => Promise<number> | number) =>
  async (...a: A) => {
    try {
      process.exitCode = await fn(...a);
    } catch (e) {
      const msg = e instanceof WingmanError ? `[${e.code}] ${toProblem(e).detail ?? ''}` : (e as Error).message;
      console.error(`wingman: ${msg}`);
      process.exitCode = 1;
    }
  };

const demo = program.command('demo').description('dev-only demo database');
demo
  .command('seed')
  .description('recreate demo_ops with deterministic data and print its fingerprint')
  .option('--seed <n>', 'PRNG seed', '20261115')
  .option('--scale <x>', 'daily rate multiplier (0.05..1)', '1')
  .action(run((opts: { seed: string; scale: string }) => demoSeed(opts)));

program
  .command('db')
  .description('database checks')
  .command('check-role')
  .description('refuse unsafe reader roles (01 §10.3)')
  .option('--json', 'machine-readable output')
  .option('--source <id>', 'only this source')
  .action(run((opts: { json?: boolean; source?: string }) => checkRole(opts)));

const source = program.command('source').description('database source onboarding (12 §2)');
source
  .command('add')
  .argument('<id>', 'source identifier')
  .requiredOption('--url-env <env>', 'environment variable holding the connection URL')
  .option('--dialect <name>', 'database dialect', 'postgresql')
  .option('--name <label>', 'display name')
  .option('--confidential', 'store under deploy/dev/local/')
  .option('--trial', 'mark as local trial database')
  .option('--tenancy <mode>', 'single | shared_rls')
  .description('add a source config YAML without storing the URL (12 §2.1)')
  .action(
    run(
      (
        id: string,
        opts: {
          dialect: 'postgresql';
          urlEnv: string;
          confidential?: boolean;
          trial?: boolean;
          tenancy?: 'single' | 'shared_rls';
          name?: string;
        },
      ) => sourceAddCommand(id, opts),
    ),
  );
source
  .command('introspect')
  .argument('<id>', 'source identifier')
  .option(
    '--include <glob>',
    'override default excludes (repeatable)',
    (v: string, acc: string[]) => [...acc, v],
    [] as string[],
  )
  .option(
    '--exclude <glob>',
    'exclude relation pattern (repeatable)',
    (v: string, acc: string[]) => [...acc, v],
    [] as string[],
  )
  .description('collect metadata-only catalog JSON (12 §2.2)')
  .action(run((id: string, opts: { include: string[]; exclude: string[] }) => sourceIntrospectCommand(id, opts)));
source
  .command('profile')
  .argument('<id>', 'source identifier')
  .option('--tenant <slug>', 'tenant slug (required in shared_rls mode)')
  .option('--sample <n>', 'sample row limit', '10000')
  .description('compute numeric-only column statistics (12 §2.3)')
  .action(run((id: string, opts: { tenant?: string; sample: string }) => sourceProfileCommand(id, opts)));
source
  .command('check')
  .argument('<id>', 'source identifier')
  .option('--json', 'machine-readable output')
  .description('verify connection, reader role, live layer lint, verifyUnique, and ANALYZE stats (12 §2.8)')
  .action(run((id: string, opts: { json?: boolean }) => sourceCheckCommand(id, opts)));
source
  .command('rls-script')
  .argument('<id>', 'source identifier')
  .requiredOption('--reader-role <name>', 'database reader role name')
  .option('--apply', 'apply script directly (trial sources with WINGMAN_TRIAL_APPLY_APPROVED=1 only)')
  .option('--reader-password-env <env>', 'env var with reader password for --apply')
  .option('--admin-url-env <env>', 'env var with admin connection URL for --apply')
  .description('emit least-privilege reader & RLS SQL script (12 §2.8)')
  .action(
    run((id: string, opts: { readerRole: string; apply?: boolean; readerPasswordEnv?: string; adminUrlEnv?: string }) =>
      sourceRlsScriptCommand(id, opts),
    ),
  );

const layer = program
  .command('layer')
  .description('semantic layer drafting, linting, diff, approval, and migration (12 §2.4–2.7)');
layer
  .command('draft')
  .argument('<id>', 'source identifier')
  .option('--label-with <provider>', 'optional metadata-only labelling provider (ollama | openai_compat | scripted)')
  .option('--model <name>', 'model name for --label-with')
  .option('--base-url <url>', 'base URL for --label-with')
  .option('--tenant-column <name>', 'tenant column name for shared_rls')
  .option('--out <file>', 'output file path')
  .description('draft a v2 semantic layer with evidence comments and NEEDS DECISION markers')
  .action(
    run(
      (
        id: string,
        opts: {
          labelWith?: 'ollama' | 'openai_compat' | 'anthropic' | 'scripted';
          model?: string;
          baseUrl?: string;
          tenantColumn?: string;
          out?: string;
        },
      ) => layerDraftCommand(id, opts),
    ),
  );
layer
  .command('lint')
  .argument('<file>', 'semantic layer YAML file')
  .option('--source <id>', 'also check against live catalog and profile')
  .option('--json', 'machine-readable output')
  .description('validate semantic layer rules (12 §2.7)')
  .action(run((file: string, opts: { source?: string; json?: boolean }) => layerLintCommand(file, opts)));
layer
  .command('diff')
  .argument('<a>', 'old semantic layer YAML')
  .argument('<b>', 'new semantic layer YAML')
  .option('--evals <dir>', 'eval directory to check for impacted golden items')
  .description('semantic diff between two layers (12 §2.7)')
  .action(run((a: string, b: string, opts: { evals?: string }) => layerDiffCommand(a, b, opts)));
layer
  .command('approve')
  .argument('<file>', 'semantic layer YAML file')
  .requiredOption('--by <name>', 'approver identity')
  .option('--all', 'approve every item in the layer')
  .description('stamp semantic layer approved and compute contentHash (12 §2.7)')
  .action(run((file: string, opts: { by: string; all?: boolean }) => layerApproveCommand(file, opts)));
layer
  .command('migrate')
  .argument('<in>', 'v1 semantic layer YAML')
  .argument('<out>', 'v2 semantic layer YAML')
  .option('--fiscal-start <n>', 'fiscal year start month (1..12)', '1')
  .option('--id <id>', 'layer identifier')
  .description('migrate a v1 semantic layer to v2 (11 §2.6)')
  .action(
    run((inFile: string, outFile: string, opts: { fiscalStart?: string; id?: string }) =>
      layerMigrateCommand(inFile, outFile, opts),
    ),
  );

program
  .command('fewshot')
  .description('few-shot example synthesis (12 §2.10)')
  .command('synth')
  .argument('<source>', 'source identifier')
  .requiredOption('--tenant <slug>', 'tenant slug')
  .description('print synthesized per-tenant few-shot examples')
  .action(run((sourceId: string, opts: { tenant: string }) => fewshotSynthCommand(sourceId, opts)));

program
  .command('pack')
  .description('pack tools')
  .command('validate')
  .argument('<dirs...>', 'pack directories')
  .description('validate pack manifests and the pack set (01 §4.5)')
  .action(run((dirs: string[]) => packValidate(dirs)));

const audit = program.command('audit').description('audit log tools');
audit
  .command('verify')
  .description('verify the hash-chained audit log (01 §19)')
  .action(run(() => auditVerify()));
opsCommands(program, audit, run);

const evalCmd = program
  .command('eval')
  .description('run the golden sets through the core loop in-process (02 §5)')
  .option('--set <path>', 'golden set (repeatable)', (v: string, acc: string[]) => [...acc, v], [] as string[])
  .option('--refuse <path>', 'should-refuse set', 'evals/refuse.yaml')
  .option('--followups <path>', 'follow-up set', 'evals/followups.yaml')
  .option('--fewshot <path>', 'few-shot file (pass "none" for none)')
  .option('--provider <name>', 'scripted | ollama | openai_compat | anthropic', 'scripted')
  .option('--model <name>', 'model name for real providers')
  .option('--base-url <url>', 'LLM base URL')
  .option('--only <ids>', 'comma-separated item ids, e.g. q001,q007')
  .option('--split <name>', 'dev or holdout: only that split (prompt changes are measured on dev)')
  .option('--repeat <n>', 'repeat every item n times', '1')
  .option('--out <dir>', 'report directory', 'reports')
  .option('--concurrency <n>', 'parallel items (1 for local models)', '1')
  .action(
    run((o: Parameters<typeof evalCommand>[0]) =>
      evalCommand({ ...o, set: o.set.length > 0 ? o.set : ['evals/demo-ops.yaml'] }),
    ),
  );

evalCmd
  .command('template')
  .argument('<source>', 'source identifier')
  .option('--tenant <slug>', 'tenant slug for example rows')
  .option('--out <file>', 'output CSV path')
  .description('write questions.csv template from layer.examples (12 §2.11)')
  .action(run((sourceId: string, opts: { tenant?: string; out?: string }) => evalTemplateCommand(sourceId, opts)));

evalCmd
  .command('import')
  .argument('<source>', 'source identifier')
  .argument('<csv>', 'questions CSV file')
  .option('--out <file>', 'output YAML path')
  .description('import questions.csv into golden YAML items with TODO placeholders (12 §2.11)')
  .action(
    run((sourceId: string, csvFile: string, opts: { out?: string }) => evalImportCommand(sourceId, csvFile, opts)),
  );

setupCommands(program, run);

program
  .command('init')
  .argument('[dir]', 'the host web project', '.')
  .requiredOption('--core-origin <url>', 'the Wingman core origin, e.g. https://wingman.example.com')
  .option('--yes', 'write the files shown in the diff')
  .description('add <wingman-widget> to a host web project; shows the diff, writes only with --yes (T3.12)')
  .action(
    run((dir: string, opts: { coreOrigin: string; yes?: boolean }) => {
      const plan = planWidgetInit(dir, { coreOrigin: opts.coreOrigin });
      console.log(formatInitDiff(plan));
      if (!opts.yes) {
        console.log('Nothing written. Re-run with --yes to write these files.');
        return 0;
      }
      const r = applyWidgetInit(plan, { yes: true });
      console.log(`Written: ${r.written.join(', ') || 'none'}; skipped: ${r.skipped.join(', ') || 'none'}`);
      return 0;
    }),
  );

await program.parseAsync();
