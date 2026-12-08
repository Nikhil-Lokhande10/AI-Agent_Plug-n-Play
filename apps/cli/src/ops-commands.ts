import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { loadConfig } from '@wingman/core';
import { systemClock } from '@wingman/shared';
import type { Command } from 'commander';
import pg from 'pg';
import { createBundleManifest, verifyBundle } from './bundle.js';
import {
  auditExport,
  backupCore,
  doctor,
  isoOrNull,
  purgeRetention,
  restoreCore,
  supportBundle,
  upgradeCore,
} from './ops.js';

type Run = <A extends unknown[]>(fn: (...a: A) => Promise<number> | number) => (...a: A) => Promise<void>;

/** T6.02 commands: doctor, backup, restore, upgrade, audit export, retention purge, support-bundle. */
export function opsCommands(program: Command, audit: Command, run: Run) {
  const config = () => loadConfig(process.env);
  const print = (x: unknown) => {
    console.log(JSON.stringify(x));
    return 0;
  };
  const withCore = async <T>(f: (pool: pg.Pool, c: ReturnType<typeof config>) => Promise<T>) => {
    const c = config();
    const pool = new pg.Pool({ connectionString: c.coreDbUrl, max: 2 });
    try {
      return await f(pool, c);
    } finally {
      await pool.end();
    }
  };

  program
    .command('doctor')
    .description('check this installation; each problem comes with a fix (T6.02)')
    .option('--json', 'machine-readable output')
    .action(
      run(async (o: { json?: boolean }) => {
        const checks = await doctor(config(), process.env);
        if (o.json) console.log(JSON.stringify({ checks }, null, 2));
        else
          for (const c of checks)
            console.log(
              `${c.status === 'ok' ? 'ok  ' : c.status === 'warn' ? 'WARN' : 'FAIL'}  ${c.name}: ${c.detail}${c.fix ? `\n      fix: ${c.fix}` : ''}`,
            );
        return checks.some((c) => c.status === 'fail') ? 1 : 0;
      }),
    );

  program
    .command('backup <file>')
    .description('consistent backup of the core database (not the customer data sources); file mode 0600')
    .action(run((file: string) => withCore(async (p, c) => print(await backupCore(p, file, c.clock)))));

  program
    .command('restore <file>')
    .description('restore a core backup into a migrated, empty core database; verifies the audit chain')
    .action(run((file: string) => withCore(async (p) => print(await restoreCore(p, file)))));

  program
    .command('upgrade')
    .description('back up, then apply pending core migrations in one transaction')
    .requiredOption('--backup <file>', 'where to write the pre-upgrade backup')
    .action(run((o: { backup: string }) => withCore(async (p, c) => print(await upgradeCore(p, o.backup, c.clock)))));

  audit
    .command('export')
    .description('export the verified audit log for a SIEM')
    .option('--since <instant>', 'ISO instant, e.g. 2026-12-01T00:00:00Z')
    .option('--format <format>', 'jsonl | syslog', 'jsonl')
    .option('--out <file>', 'write to a file instead of stdout')
    .action(
      run((o: { since?: string; format: string; out?: string }) =>
        withCore(async (p) => {
          if (o.format !== 'jsonl' && o.format !== 'syslog') throw new Error('--format must be jsonl or syslog');
          const lines = await auditExport(p, { since: isoOrNull(o.since), format: o.format, host: hostname() });
          if (o.out) writeFileSync(o.out, `${lines.join('\n')}\n`, { mode: 0o600 });
          else for (const l of lines) console.log(l);
          return 0;
        }),
      ),
    );

  program
    .command('retention')
    .description('data retention (minimum 180 days; never the audit log)')
    .command('purge')
    .requiredOption('--days <n>', 'remove conversations deleted more than n days ago')
    .option('--yes', 'apply (default is a dry run)')
    .action(
      run((o: { days: string; yes?: boolean }) =>
        withCore(async (p, c) => print(await purgeRetention(p, c.clock, Number(o.days), !!o.yes))),
      ),
    );

  program
    .command('support-bundle <file>')
    .description('doctor results and settings for support; secrets and URLs are withheld')
    .action(
      run(async (file: string) => {
        const c = config();
        writeFileSync(
          file,
          JSON.stringify(supportBundle(await doctor(c, process.env), process.env, c.clock), null, 2),
          { mode: 0o600 },
        );
        return 0;
      }),
    );

  const bundle = program.command('bundle').description('offline bundle: hash manifest and verification (T6.04)');
  bundle
    .command('manifest <dir>')
    .description('write bundle.json with the SHA-256 of every file in <dir>')
    .requiredOption('--release <version>', 'release version')
    .action(
      run(async (dir: string, o: { release: string }) => {
        // Release pipelines have no core configuration: the system clock stamps the manifest.
        const m = await createBundleManifest(dir, o.release, systemClock);
        console.log(`${m.files.length} files listed in ${dir}/bundle.json`);
        return 0;
      }),
    );
  bundle
    .command('verify <dir>')
    .description('refuse a missing, changed or extra file (and check the signature with --public-key)')
    .option('--public-key <pem-file>', 'release public key')
    .action(
      run(async (dir: string, o: { publicKey?: string }) => {
        const r = await verifyBundle(dir, o.publicKey ? readFileSync(o.publicKey, 'utf8') : null);
        console.log(JSON.stringify(r, null, 2));
        return r.ok ? 0 : 1;
      }),
    );

  program
    .command('keyring')
    .description('token vault keyring (T4.03)')
    .command('init <file>')
    .description(
      'write a new keyring with one random 32-byte key (file mode 0600); keep it outside the database and backups',
    )
    .action(
      run(async (file: string) => {
        if (existsSync(file)) throw new Error(`${file} exists; refusing to overwrite a keyring`);
        writeFileSync(
          file,
          `${JSON.stringify({ current: 'k1', keys: { k1: randomBytes(32).toString('base64') } })}
`,
          { mode: 0o600 },
        );
        console.log(`keyring written to ${file}`);
        return 0;
      }),
    );
}
