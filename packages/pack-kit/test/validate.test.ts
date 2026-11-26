import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isValidRange,
  isValidVersion,
  jaccard,
  MANIFEST_ERROR_CODES,
  satisfies,
  validateManifest,
  validatePackSet,
} from '../src/index.js';

const fx = join(import.meta.dirname, 'fixtures');

function codesFor(dir: string): string[] {
  const r = validateManifest(dir);
  const codes = r.ok ? [] : r.errors.map((e) => e.code);
  if (r.ok) codes.push(...validatePackSet([r.manifest]).map((e) => e.code));
  return [...new Set(codes)];
}

describe('validateManifest', () => {
  it('accepts the minimal valid manifest', () => {
    expect(codesFor(join(fx, 'valid'))).toEqual([]);
  });

  it.each(MANIFEST_ERROR_CODES.map((c) => [c]))('fixture %s fails with exactly its own code', (code) => {
    expect(codesFor(join(fx, 'invalid', code))).toEqual([code]);
  });

  it('reports an unreadable manifest as MANIFEST_SCHEMA', () => {
    const r = validateManifest(join(fx, 'does-not-exist'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]?.code).toBe('MANIFEST_SCHEMA');
  });

  it('resolves $ref schemas inside the pack and rejects absolute refs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pk-'));
    const m = JSON.parse(
      JSON.stringify((validateManifest(join(fx, 'valid')) as { manifest: Record<string, unknown> }).manifest),
    ) as { tools: { inputSchema: unknown; outputSchema: unknown }[] };
    m.tools[0]!.inputSchema = { $ref: 'schemas/in.json' };
    m.tools[0]!.outputSchema = { $ref: '/etc/passwd' };
    mkdirSync(join(dir, 'in.pdrl.agent'), { recursive: true });
    mkdirSync(join(dir, 'schemas'));
    writeFileSync(join(dir, 'schemas', 'in.json'), JSON.stringify({ type: 'object' }));
    writeFileSync(join(dir, 'in.pdrl.agent', 'manifest.json'), JSON.stringify(m));
    expect(codesFor(dir)).toEqual(['PATH_ESCAPE']);
    m.tools[0]!.outputSchema = { $ref: 'schemas/in.json' };
    m.tools[0]!.inputSchema = { type: 'string' };
    writeFileSync(join(dir, 'in.pdrl.agent', 'manifest.json'), JSON.stringify(m));
    expect(codesFor(dir)).toEqual(['TOOL_SCHEMA_INVALID']);
  });
});

describe('validatePackSet', () => {
  it('flags the same pack.tool in two packs', () => {
    const r = validateManifest(join(fx, 'valid'));
    if (!r.ok) throw new Error('fixture invalid');
    expect(validatePackSet([r.manifest, r.manifest]).map((e) => e.code)).toContain('TOOL_NAME_DUPLICATE');
  });
  it('jaccard ignores case and stop words', () => {
    expect(jaccard('The Chart for a dataset', 'chart dataset')).toBe(1);
    expect(jaccard('', '')).toBe(0);
  });
});

describe('semver subset', () => {
  it('parses versions and ranges', () => {
    expect(isValidVersion('1.2.3')).toBe(true);
    expect(isValidVersion('1.2.3-rc.1')).toBe(true);
    expect(isValidVersion('1.2')).toBe(false);
    expect(isValidRange('>=0.1.0 <1.0.0')).toBe(true);
    expect(isValidRange('1.0.0 || >=2.0.0')).toBe(true);
    expect(isValidRange('^1.0.0')).toBe(false);
    expect(isValidRange('')).toBe(false);
  });
  it('checks satisfaction', () => {
    expect(satisfies('0.1.0', '>=0.1.0 <1.0.0')).toBe(true);
    expect(satisfies('1.0.0', '>=0.1.0 <1.0.0')).toBe(false);
    expect(satisfies('1.0.0-rc.1', '<1.0.0')).toBe(true);
    expect(satisfies('2.0.0', '1.0.0 || >2.0.0')).toBe(false);
    expect(satisfies('1.0.0', '=1.0.0')).toBe(true);
    expect(satisfies('1.0.0', '<=1.0.0')).toBe(true);
    expect(satisfies('1.0.1', '>1.0.0')).toBe(true);
    expect(satisfies('x', '>1.0.0')).toBe(false);
  });
});
