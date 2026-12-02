// Confidential source & dump guard (docs/build/11 §10.1, CLAUDE.md rule 12).
// Usage: tsx scripts/check-confidential.ts
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_TRACKED_BYTES = 5 * 1024 * 1024;
export const DUMP_EXTENSIONS = ['.dump', '.backup', '.bak', '.sql.gz', '.tar', '.gz', '.zip', '.csv'] as const;
export const DEFAULT_ALLOWED_FIXTURES = new Set<string>([]);

export interface ConfidentialViolation {
  code: 'FILE_TOO_LARGE' | 'DUMP_EXTENSION' | 'CONFIDENTIAL_OUTSIDE_LOCAL' | 'CONFIDENTIAL_SOURCE_REF';
  file: string;
  detail: string;
}

export interface CheckConfidentialOptions {
  trackedFiles?: string[];
  extraConfidentialIds?: string[];
  allowedFixtures?: ReadonlySet<string>;
}

const IGNORED_PATH_PARTS = new Set(['local', '.wingman']);
const ALLOWED_REF_PATHS = new Set(['docs/evals/models.md']);

function isIgnoredLocalPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  return norm.split('/').some((seg) => IGNORED_PATH_PARTS.has(seg));
}

function isAllowedConfidentialDoc(relPath: string, confidentialId: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  if (ALLOWED_REF_PATHS.has(norm)) return true;
  if (norm === `docs/trials/${confidentialId}/report.md`) return true;
  return false;
}

function collectConfidentialIds(root: string, trackedFiles: string[]): string[] {
  const ids = new Set<string>();
  const scanYaml = (absPath: string, fallbackName: string) => {
    try {
      const txt = readFileSync(absPath, 'utf8');
      if (!/^\s*confidential\s*:\s*true\b/m.test(txt)) return;
      const m = /^\s*id\s*:\s*([a-z0-9-]+)\b/m.exec(txt);
      ids.add(m?.[1] ?? fallbackName.replace(/\.ya?ml$/, ''));
    } catch {
      // unreadable file skipped
    }
  };

  // Scan deploy/*/local/sources/*.yaml on disk (even though git-ignored) + tracked deploy/*/sources/*.yaml
  const deployRoot = join(root, 'deploy');
  if (existsSync(deployRoot)) {
    for (const env of readdirSync(deployRoot)) {
      const localSources = join(deployRoot, env, 'local', 'sources');
      if (existsSync(localSources)) {
        for (const f of readdirSync(localSources)) {
          if (/\.ya?ml$/.test(f)) scanYaml(join(localSources, f), f);
        }
      }
    }
  }
  for (const rel of trackedFiles) {
    const norm = rel.replace(/\\/g, '/');
    if (/^deploy\/[^/]+\/sources\/[^/]+\.ya?ml$/.test(norm)) {
      scanYaml(join(root, norm), norm.split('/').at(-1)!);
    }
  }
  return [...ids];
}

export function gitTrackedFiles(root: string): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  return out
    .split('\0')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 11 §10.1: scan tracked files for oversized artefacts, dump-like extensions,
 * `confidential: true` source configs outside `local/`, or references to confidential ids.
 */
export function checkConfidential(root: string, opts: CheckConfidentialOptions = {}): ConfidentialViolation[] {
  const tracked = (opts.trackedFiles ?? gitTrackedFiles(root)).map((f) => f.replace(/\\/g, '/'));
  const allowed = opts.allowedFixtures ?? DEFAULT_ALLOWED_FIXTURES;
  const confidentialIds = [
    ...new Set([...collectConfidentialIds(root, tracked), ...(opts.extraConfidentialIds ?? [])]),
  ];
  const violations: ConfidentialViolation[] = [];

  for (const file of tracked) {
    const abs = join(root, file);
    if (!existsSync(abs)) continue;
    const st = statSync(abs);
    if (!st.isFile()) continue;

    // 1. > 5 MB tracked file
    if (st.size > MAX_TRACKED_BYTES) {
      violations.push({
        code: 'FILE_TOO_LARGE',
        file,
        detail: `tracked file is ${(st.size / (1024 * 1024)).toFixed(2)} MB (> 5 MB limit)`,
      });
    }

    // 2. Dump-like extensions
    const low = file.toLowerCase();
    const matchedExt = DUMP_EXTENSIONS.find((ext) => low.endsWith(ext));
    if (matchedExt && !allowed.has(file)) {
      violations.push({
        code: 'DUMP_EXTENSION',
        file,
        detail: `tracked file has forbidden dump/archive extension "${matchedExt}"`,
      });
    }

    // 3. deploy/*/sources/*.yaml with confidential: true outside local/
    if (/^deploy\/[^/]+\/sources\/[^/]+\.ya?ml$/.test(file)) {
      const txt = readFileSync(abs, 'utf8');
      if (/^\s*confidential\s*:\s*true\b/m.test(txt)) {
        violations.push({
          code: 'CONFIDENTIAL_OUTSIDE_LOCAL',
          file,
          detail: 'source with confidential: true must live under deploy/<env>/local/sources/',
        });
      }
    }

    // 4. Confidential source id referenced in a non-ignored tracked path
    if (!isIgnoredLocalPath(file)) {
      const segments = file.split('/');
      const base = segments.at(-1) ?? '';
      for (const cid of confidentialIds) {
        if (isAllowedConfidentialDoc(file, cid)) continue;
        const hitsPath = segments.some((s) => s === cid || s.startsWith(`${cid}.`));
        if (hitsPath) {
          violations.push({
            code: 'CONFIDENTIAL_SOURCE_REF',
            file,
            detail: `confidential source id "${cid}" appears in tracked path "${base}" outside ignored local/ folders`,
          });
        }
      }
    }
  }

  return violations;
}

if (process.argv[1]?.endsWith('check-confidential.ts')) {
  const root = join(import.meta.dirname, '..');
  const violations = checkConfidential(root);
  for (const v of violations) {
    console.error(`[${v.code}] ${v.file}: ${v.detail}`);
  }
  if (violations.length > 0) {
    console.error(`\ncheck-confidential failed with ${violations.length} violation(s).`);
    process.exit(1);
  }
  console.log('check-confidential OK (0 violations).');
}
