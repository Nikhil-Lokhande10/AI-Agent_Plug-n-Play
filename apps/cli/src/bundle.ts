import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { type Clock, WingmanError } from '@wingman/shared';
import canonicalize from 'canonicalize';

// T6.04 offline bundle: a directory the release pipeline fills (image tars from `docker save`, pack folders,
// model files) plus `bundle.json` listing every file with its SHA-256. `bundle verify` refuses a missing,
// changed or extra file before anything is installed. The signature (Ed25519 over the canonical manifest)
// is checked when a public key is given; the release key itself is the T6.03 human decision.
const MANIFEST = 'bundle.json';

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) throw new WingmanError('INPUT_INVALID', `links are not allowed in a bundle: ${e.name}`);
    return e.isDirectory() ? walk(p) : [p];
  });
}

export interface BundleManifest {
  kind: 'wingman-offline-bundle';
  version: string;
  createdAt: string;
  files: { path: string; sha256: string; bytes: number }[];
  signature?: string;
}

export const manifestBytes = (m: BundleManifest) => {
  const { signature: _s, ...rest } = m;
  return Buffer.from(canonicalize(rest) as string, 'utf8');
};

export async function createBundleManifest(dir: string, version: string, clock: Clock): Promise<BundleManifest> {
  const files = [];
  for (const p of walk(dir).sort()) {
    const rel = relative(dir, p).split(sep).join('/');
    if (rel === MANIFEST) continue;
    files.push({ path: rel, sha256: await sha256File(p), bytes: statSync(p).size });
  }
  const m: BundleManifest = { kind: 'wingman-offline-bundle', version, createdAt: clock.now().toString(), files };
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(m, null, 2)}\n`);
  return m;
}

export async function verifyBundle(
  dir: string,
  publicKeyPem: string | null,
): Promise<{ ok: boolean; problems: string[]; signed: boolean }> {
  const problems: string[] = [];
  let m: BundleManifest;
  try {
    m = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as BundleManifest;
  } catch {
    return { ok: false, problems: [`${MANIFEST} is missing or not JSON`], signed: false };
  }
  if (m.kind !== 'wingman-offline-bundle' || !Array.isArray(m.files))
    return { ok: false, problems: ['not a Wingman bundle'], signed: false };
  let signed = false;
  if (publicKeyPem) {
    try {
      signed =
        !!m.signature &&
        verify(null, manifestBytes(m), createPublicKey(publicKeyPem), Buffer.from(m.signature, 'base64'));
    } catch {
      signed = false;
    }
    if (!signed) problems.push('the bundle signature is missing or not valid');
  }
  const listed = new Map(m.files.map((f) => [f.path, f]));
  for (const p of walk(dir)) {
    const rel = relative(dir, p).split(sep).join('/');
    if (rel === MANIFEST) continue;
    const f = listed.get(rel);
    if (!f) problems.push(`unlisted file: ${rel}`);
    else if ((await sha256File(p)) !== f.sha256) problems.push(`changed file: ${rel}`);
    listed.delete(rel);
  }
  for (const rel of listed.keys()) problems.push(`missing file: ${rel}`);
  return { ok: problems.length === 0, problems, signed };
}
