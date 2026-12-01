// Domain-free core check (docs/build/11 §9, CLAUDE.md rule 11).
// Usage: tsx scripts/vocab-check.ts [--report]   (exit 1 on any hit unless --report)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export const DENY_WORDS = [
  'flight',
  'flights',
  'drone',
  'drones',
  'pilot',
  'pilots',
  'spray',
  'sprayed',
  'spraying',
  'hectare',
  'hectares',
  'crop',
  'crops',
  'agri',
  'agriculture',
  'sortie',
  'uav',
  'mission',
  'idms',
  'aerogcs',
  'bhumeet',
  'krishi',
  'sahyadri',
  'vidarbha',
  'nashik',
  'pune',
  'satara',
  'nagpur',
  'wardha',
  'jalgaon',
  'ahmednagar',
  'maharashtra',
];
/** Hard-coded defaults: time zone, locale and units must come from layer and tenant config. */
export const DENY_LITERALS = ['ops.flights', 'Asia/Kolkata', 'en-IN', 'INR', '₹', 'lakh'];

const wordRe = new RegExp(`\\b(${DENY_WORDS.join('|')})\\b`, 'gi');
const literalRes = DENY_LITERALS.map((l) => ({
  l,
  re: new RegExp(
    /^\w/.test(l) ? `\\b${l.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}\\b` : l.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&'),
    'gi',
  ),
}));

export interface Hit {
  file: string;
  line: number;
  term: string;
}

function walk(dir: string, out: string[]) {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const e of entries) {
    if (e === 'node_modules' || e === 'dist' || e === 'coverage') continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
}

/** The files in scope: product source only (no tests, fixtures, evals, deploy, infrastructure or docs). */
export function scopeFiles(root: string): string[] {
  const files: string[] = [];
  const top = (d: string) => readdirSync(join(root, d)).map((x) => join(root, d, x));
  for (const app of top('apps')) walk(join(app, 'src'), files);
  for (const pkg of top('packages')) if (!pkg.endsWith('demo')) walk(join(pkg, 'src'), files);
  for (const pack of top('packs')) {
    walk(join(pack, 'src'), files);
    walk(join(pack, 'in.pdrl.agent'), files);
  }
  walk(join(root, 'apps', 'core', 'public', 'dev'), files);
  return files.filter((f) => /\.(ts|js|json|html|md)$/.test(f) && !/\.(test|spec)\.ts$/.test(f));
}

export function vocabCheck(root: string, files = scopeFiles(root)): Hit[] {
  const hits: Hit[] = [];
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((text, i) => {
      for (const m of text.matchAll(wordRe))
        hits.push({ file: relative(root, file).replace(/\\/g, '/'), line: i + 1, term: m[0] });
      for (const { l, re } of literalRes)
        for (const _ of text.matchAll(re))
          hits.push({ file: relative(root, file).replace(/\\/g, '/'), line: i + 1, term: l });
    });
  }
  return hits;
}

if (process.argv[1]?.endsWith('vocab-check.ts')) {
  const root = join(import.meta.dirname, '..');
  const hits = vocabCheck(root);
  for (const h of hits) console.log(`${h.file}:${h.line}  ${h.term}`);
  const perFile = new Map<string, number>();
  for (const h of hits) perFile.set(h.file, (perFile.get(h.file) ?? 0) + 1);
  console.log(`\n${hits.length} hit(s) in ${perFile.size} file(s)`);
  for (const [f, n] of [...perFile].sort((a, b) => b[1] - a[1])) console.log(`  ${n}\t${f}`);
  if (!process.argv.includes('--report') && hits.length > 0) process.exit(1);
}
