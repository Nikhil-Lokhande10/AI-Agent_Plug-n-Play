import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixedClock } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { type BundleManifest, createBundleManifest, manifestBytes, verifyBundle } from '../src/bundle.js';

// T6.04: an offline bundle installs only if every file matches the manifest (and the signature, with a key).
const clock = fixedClock('2026-12-08T10:00:00Z');
const make = () => {
  const dir = mkdtempSync(join(tmpdir(), 'wingman-bundle-'));
  mkdirSync(join(dir, 'images'));
  mkdirSync(join(dir, 'models'));
  writeFileSync(join(dir, 'images', 'core.tar'), 'image bytes');
  writeFileSync(join(dir, 'models', 'model.gguf'), 'model bytes');
  return dir;
};

describe('offline bundle (T6.04)', () => {
  it('lists every file with its hash and verifies an untouched bundle', async () => {
    const dir = make();
    const m = await createBundleManifest(dir, '1.0.0', clock);
    expect(m.files.map((f) => f.path)).toEqual(['images/core.tar', 'models/model.gguf']);
    expect(await verifyBundle(dir, null)).toEqual({ ok: true, problems: [], signed: false });
  });

  it('refuses changed, missing and extra files', async () => {
    const dir = make();
    await createBundleManifest(dir, '1.0.0', clock);
    writeFileSync(join(dir, 'models', 'model.gguf'), 'tampered');
    writeFileSync(join(dir, 'images', 'extra.tar'), 'x');
    const r = await verifyBundle(dir, null);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(['unlisted file: images/extra.tar', 'changed file: models/model.gguf']);
    const gone = make();
    await createBundleManifest(gone, '1.0.0', clock);
    writeFileSync(
      join(gone, 'bundle.json'),
      readFileSync(join(gone, 'bundle.json'), 'utf8').replace(
        '"files": [',
        '"files": [{"path":"x.bin","sha256":"00","bytes":1},',
      ),
    );
    expect((await verifyBundle(gone, null)).problems).toContain('missing file: x.bin');
    expect((await verifyBundle(mkdtempSync(join(tmpdir(), 'empty-')), null)).problems).toEqual([
      'bundle.json is missing or not JSON',
    ]);
  });

  it('with a release key, the manifest signature must be valid', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const dir = make();
    const m = await createBundleManifest(dir, '1.0.0', clock);
    expect((await verifyBundle(dir, pub)).problems).toEqual(['the bundle signature is missing or not valid']);
    const signed: BundleManifest = { ...m, signature: sign(null, manifestBytes(m), privateKey).toString('base64') };
    writeFileSync(join(dir, 'bundle.json'), JSON.stringify(signed));
    expect(await verifyBundle(dir, pub)).toEqual({ ok: true, problems: [], signed: true });
    writeFileSync(join(dir, 'bundle.json'), JSON.stringify({ ...signed, version: '9.9.9' }));
    expect((await verifyBundle(dir, pub)).ok).toBe(false);
  });
});
