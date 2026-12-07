import { join } from 'node:path';
import { createLogger, fixedClock, type ToolResult } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import {
  type BrokerHandle,
  invokeTool,
  type PackModule,
  packContext,
  runConformance,
  type ToolContext,
  validateManifest,
} from '../src/index.js';

const dir = join(import.meta.dirname, 'fixtures', 'valid');
const v = validateManifest(dir);
if (!v.ok) throw new Error('valid fixture must validate');
const manifest = v.manifest;

const ok: ToolResult = { status: 'ok', blocks: [{ type: 'text', text: 'hi' }], auditDetails: {} };
const fakeBroker = { sourceName: 'x' } as unknown as BrokerHandle;
const ctx: Omit<ToolContext, 'runId'> = {
  tenant: { id: 't', dataKey: 'k' },
  user: { ref: 'u' },
  locale: 'en-IN',
  clock: fixedClock('2026-11-15T10:00:00+05:30'),
  logger: createLogger({ level: 'silent' }),
  config: {},
  broker: fakeBroker,
  signal: new AbortController().signal,
};
const mod = (handler: PackModule['tools'][string], selfOk = true): PackModule => ({
  manifest,
  tools: { do_thing: handler },
  selfTest: async () => ({ ok: selfOk, checks: [{ name: 'c', ok: selfOk }] }),
});

describe('invokeTool', () => {
  const pack = (h: PackModule['tools'][string]) => ({ manifest, schemas: v.schemas, module: mod(h) });

  it('runs a valid tool and withholds the broker from packs without a connection', async () => {
    let seen: unknown = 'unset';
    const out = await invokeTool(
      pack(async (_i, c) => {
        seen = c.broker;
        return ok;
      }),
      'do_thing',
      {},
      { ...ctx, runId: 'r' },
    );
    expect(out).toEqual(ok);
    expect(seen).toBeUndefined();
  });

  it('rejects input that fails the input schema', async () => {
    await expect(
      invokeTool(
        pack(async () => ok),
        'do_thing',
        { x: 1 },
        { ...ctx, runId: 'r' },
      ),
    ).rejects.toMatchObject({
      code: 'REQUEST_INVALID',
    });
  });

  it('rejects unknown tools and blocks outside resultBlocks', async () => {
    await expect(
      invokeTool(
        pack(async () => ok),
        'nope',
        {},
        { ...ctx, runId: 'r' },
      ),
    ).rejects.toMatchObject({
      code: 'PACK_INVALID',
    });
    const bad = { ...ok, blocks: [{ type: 'refusal', reason: 'x' }] } as ToolResult;
    await expect(
      invokeTool(
        pack(async () => bad),
        'do_thing',
        {},
        { ...ctx, runId: 'r' },
      ),
    ).rejects.toMatchObject({
      code: 'TOOL_OUTPUT_INVALID',
    });
  });

  it('packContext keeps the broker when a connection is declared', () => {
    const withConn = {
      ...manifest,
      permissions: { connections: [{ types: ['postgres' as const], access: 'read-only' as const }], egress: [] },
    };
    expect(packContext(withConn, ctx).broker).toBe(fakeBroker);
    expect(packContext(manifest, ctx).broker).toBeUndefined();
  });

  it('packContext keeps the executor only with the executor permission (T3.02)', () => {
    const executor = { query: async () => ({ columns: [], rows: [], truncated: false, ms: 0 }) };
    const withExec = { ...manifest, permissions: { ...manifest.permissions, executor: true } };
    expect(packContext(withExec, { ...ctx, executor }).executor).toBe(executor);
    expect(packContext(withExec, { ...ctx, executor }).broker).toBeUndefined();
    expect(packContext(manifest, { ...ctx, executor }).executor).toBeUndefined();
    expect(
      packContext({ ...manifest, permissions: { ...manifest.permissions, executor: false } }, { ...ctx, executor })
        .executor,
    ).toBeUndefined();
  });
});

describe('runConformance', () => {
  it('passes a well-behaved pack', async () => {
    const r = await runConformance(dir, {
      module: mod(async () => ok),
      fixtures: [{ tool: 'do_thing', input: {} }],
      ctx,
    });
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('fails on a key mismatch, a bad fixture, a leaked broker check and a failing selfTest', async () => {
    const leaky: PackModule = { ...mod(async () => ok, false), tools: { other: async () => ok } };
    const r = await runConformance(dir, { module: leaky, fixtures: [{ tool: 'do_thing', input: {} }], ctx });
    const failed = r.checks.filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toEqual([
      'tool keys equal manifest tool names',
      'fixture 0 (do_thing) output is valid',
      'selfTest ok',
    ]);
  });

  it('stops early when the manifest is invalid', async () => {
    const r = await runConformance(join(dir, '..', 'invalid', 'MANIFEST_SCHEMA'), {
      module: mod(async () => ok),
      fixtures: [],
      ctx,
    });
    expect(r).toMatchObject({ ok: false, checks: [{ name: 'manifest validates', ok: false }] });
  });
});
