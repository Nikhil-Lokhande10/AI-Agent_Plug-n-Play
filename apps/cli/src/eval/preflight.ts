import { fingerprint } from '@wingman/demo';
import pg from 'pg';
import { loadFewShotSet, loadFollowups, loadGolden, loadRefuse, similarity } from './sets.js';
import type { EvalOptions } from './types.js';

export class PreflightError extends Error {}

/** 02 §5.1: load and validate the sets, check few-shot leakage and the live seed fingerprint. */
export async function preflight(opts: EvalOptions) {
  const goldens = opts.sets.map(loadGolden);
  const golden = goldens[0];
  if (!golden) throw new PreflightError('at least one --set is required');
  const refuse = opts.refuse ? loadRefuse(opts.refuse).items : [];
  const followups = opts.followups ? loadFollowups(opts.followups).items : [];
  const fewshot = opts.fewshot ? loadFewShotSet(opts.fewshot).items : [];
  const pick = <T extends { id: string; split?: string }>(xs: T[]) =>
    xs.filter(
      (x) =>
        (!opts.only || opts.only.includes(x.id)) && (!opts.split || x.split === undefined || x.split === opts.split),
    );
  const selected = pick(goldens.flatMap((g) => g.items));
  const items = selected.filter((i) => i.expected.request !== 'TODO' && i.expected.sql.trim() !== 'TODO');
  const notYetSpecified = selected.length - items.length;

  const graded = [
    ...goldens.flatMap((g) => g.items.map((i) => i.question)),
    ...refuse.map((r) => r.question),
    ...followups.flatMap((f) => f.turns.map((t) => t.question)),
  ];
  for (const f of fewshot)
    for (const g of graded)
      if (similarity(f.question, g) >= 0.8)
        throw new PreflightError(`few-shot "${f.question}" is too close to graded question "${g}"`);
  let live: Awaited<ReturnType<typeof fingerprint>> | null = null;
  if (golden.seedFingerprint !== null) {
    const admin = new pg.Client(need(opts.env, 'WINGMAN_DEMO_ADMIN_URL'));
    await admin.connect();
    live = await fingerprint(admin).finally(() => admin.end());
    if (JSON.stringify(live) !== JSON.stringify(golden.seedFingerprint))
      throw new PreflightError(
        'the demo database does not match seedFingerprint: run `pnpm demo:seed` (default seed, scale 1) and retry',
      );
  }

  return { golden, items, notYetSpecified, refuse, followups, fewshot, live, pick };
}

function need(env: Record<string, string | undefined>, k: string): string {
  const v = env[k];
  if (!v) throw new PreflightError(`${k} is not set (copy .env.example to .env)`);
  return v;
}
