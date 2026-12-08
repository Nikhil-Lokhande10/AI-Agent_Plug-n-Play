import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Licence, licenceState, signedBytes } from '@wingman/license';
import { fixedClock } from '@wingman/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCore, loadConfig } from '../src/index.js';
import { ask, blocks, type Harness, key, newConversation, out, startHarness } from './harness.js';

// T6.05: licence checked at boot (packs) and per run (restricted mode).
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const dir = mkdtempSync(join(tmpdir(), 'wingman-lic-'));
const PUB = join(dir, 'pub.pem');
writeFileSync(PUB, publicKey.export({ type: 'spki', format: 'pem' }).toString());
const lic = (l: Partial<Licence>) => {
  const licence: Licence = {
    id: 'LIC-2001',
    customer: 'Example Ltd',
    edition: 'data-assistant',
    packs: ['sql', 'charts'],
    contract: 'enterprise',
    notBefore: '2026-01-01',
    notAfter: '2026-12-31',
    installId: 'install-0001',
    ...l,
  };
  return { licence, signature: sign(null, signedBytes(licence), privateKey).toString('base64') };
};
const Q = 'How many flights did we complete last month?';
let h: Harness & { stop(): Promise<void> };
beforeAll(async () => {
  h = await startHarness(
    new Map([
      [
        key(Q),
        out({
          kind: 'query',
          query: { metrics: ['flight_count'], timeRange: { type: 'relative', token: 'last_month' } },
        }),
      ],
    ]),
  );
});
afterAll(async () => h?.stop());

const restrictAs = (l: Partial<Licence>, today: string) => {
  (h.core.deps as { licence?: unknown }).licence = licenceState(
    lic(l),
    publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    fixedClock(`${today}T00:00:00Z`),
    'install-0001',
  );
};

describe('licensing in the core (T6.05)', () => {
  it('valid and grace answer; an expired enterprise licence stops new runs; sovereign keeps answering', async () => {
    restrictAs({}, '2026-11-15');
    expect(blocks(await ask(h, await newConversation(h), Q)).map((b) => b.type)).toContain('kpi');
    restrictAs({}, '2027-01-20');
    expect(blocks(await ask(h, await newConversation(h), Q)).map((b) => b.type)).toContain('kpi');
    restrictAs({}, '2027-03-01');
    const f = await ask(h, await newConversation(h), Q);
    expect(f.at(-1)).toMatchObject({ event: 'run.failed', data: { problem: { code: 'LICENCE_REQUIRED' } } });
    restrictAs({ contract: 'sovereign' }, '2027-03-01');
    expect(blocks(await ask(h, await newConversation(h), Q)).map((b) => b.type)).toContain('kpi');
    (h.core.deps as { licence?: unknown }).licence = null;
  });

  it('boot refuses packs the licence does not cover, and a non-dev install without a licence', async () => {
    const file = join(dir, 'lic.json');
    writeFileSync(file, JSON.stringify(lic({ packs: ['sql'] })));
    const env = {
      WINGMAN_DEV_MODE: 'true',
      WINGMAN_CORE_DB_URL: h.db.url('wingman_core_owner', 'wingman_core'),
      WINGMAN_DATA_DB_URL: h.db.url('wingman_reader', 'demo_ops'),
      WINGMAN_LLM_PROVIDER: 'scripted',
      WINGMAN_FIXED_NOW: '2026-11-15T10:00:00+05:30',
      WINGMAN_LICENCE_FILE: file,
      WINGMAN_LICENCE_PUBLIC_KEY_FILE: PUB,
      WINGMAN_INSTALL_ID: 'install-0001',
    };
    await expect(createCore(loadConfig(env))).rejects.toThrow(/packs not in the licence: charts/);
    expect(() =>
      loadConfig({
        WINGMAN_CORE_DB_URL: env.WINGMAN_CORE_DB_URL,
        WINGMAN_LLM_PROVIDER: 'scripted',
        WINGMAN_ID_ISSUER: 'x',
      }),
    ).toThrow();
    expect(() => loadConfig({ ...env, WINGMAN_INSTALL_ID: undefined })).toThrow(/set together/);
  });
});

describe('sovereign build (T6.04)', () => {
  it('refuses a model outside the local network, whatever the sources allow', async () => {
    const env = {
      WINGMAN_DEV_MODE: 'true',
      WINGMAN_CORE_DB_URL: h.db.url('wingman_core_owner', 'wingman_core'),
      WINGMAN_DATA_DB_URL: h.db.url('wingman_reader', 'demo_ops'),
      WINGMAN_LLM_PROVIDER: 'openai_compat',
      WINGMAN_LLM_MODEL: 'm',
      WINGMAN_LLM_BASE_URL: 'https://api.example.com/v1',
      WINGMAN_SOVEREIGN: 'true',
    };
    await expect(createCore(loadConfig(env))).rejects.toMatchObject({ code: 'REMOTE_MODEL_FORBIDDEN' });
  });
});
