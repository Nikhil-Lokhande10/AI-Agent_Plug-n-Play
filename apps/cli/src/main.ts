#!/usr/bin/env node
import { toProblem, WingmanError } from '@wingman/shared';
import { Command } from 'commander';
import { auditVerify, checkRole, demoSeed, packValidate } from './commands.js';

const program = new Command('wingman').description('Wingman developer CLI (Milestone 1)');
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
  .option('--scale <x>', 'daily flight rate multiplier (0.05..1)', '1')
  .action(run((opts: { seed: string; scale: string }) => demoSeed(opts)));

program
  .command('db')
  .description('database checks')
  .command('check-role')
  .description('refuse unsafe reader roles (01 §10.3)')
  .option('--json', 'machine-readable output')
  .action(run((opts: { json?: boolean }) => checkRole(opts)));

program
  .command('pack')
  .description('pack tools')
  .command('validate')
  .argument('<dirs...>', 'pack directories')
  .description('validate pack manifests and the pack set (01 §4.5)')
  .action(run((dirs: string[]) => packValidate(dirs)));

program
  .command('audit')
  .description('audit log tools')
  .command('verify')
  .description('verify the hash-chained audit log (01 §19)')
  .action(run(() => auditVerify()));

await program.parseAsync();
