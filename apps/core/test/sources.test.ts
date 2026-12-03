import { join } from 'node:path';
import type { SemanticLayer } from '@wingman/semantic';
import { describe, expect, it } from 'vitest';
import { loadDeployment, type TenantBinding, validateBindings } from '../src/index.js';

const root = join(import.meta.dirname, '..', '..', '..');
const shared = { layer: { tenancy: { mode: 'shared_rls', setting: 'app.tenant', keyType: 'uuid' } } as SemanticLayer };
const single = { layer: { tenancy: { mode: 'single' } } as SemanticLayer };
const sources = new Map([
  ['a', shared],
  ['solo', single],
]);
const t = (o: Partial<TenantBinding>): TenantBinding => ({
  slug: 'x',
  id: '01900000-0000-7000-8000-000000000001',
  name: 'X',
  source: 'a',
  dataTenantKey: '11111111-1111-4111-8111-111111111111',
  locale: 'en-GB',
  ...o,
});
const detail = (tenants: TenantBinding[]) => {
  try {
    validateBindings(sources, tenants);
    return 'ok';
  } catch (e) {
    return `${(e as { code: string }).code} ${(e as Error).message}`;
  }
};

describe('tenant bindings (11 §4.3)', () => {
  it('loads the dev deployment: two sources, four tenants', () => {
    const d = loadDeployment(join(root, 'deploy', 'dev'), root);
    expect([...d.sources.keys()]).toEqual(['demo-ops', 'pagila']);
    expect(d.tenants.map((x) => x.slug)).toEqual(['krishi', 'sahyadri', 'vidarbha', 'rentco']);
    expect(d.sources.get('demo-ops')!.layer.tenancy.mode).toBe('shared_rls');
    expect(d.sources.get('pagila')!.layer.tenancy.mode).toBe('single');
  });

  it('accepts a valid shared and a valid single binding', () => {
    expect(
      detail([
        t({}),
        t({ slug: 'y', id: '01900000-0000-7000-8000-000000000002', source: 'solo', dataTenantKey: null }),
      ]),
    ).toBe('ok');
  });

  it('refuses every broken binding with TENANCY_BINDING_INVALID', () => {
    const second = { slug: 'y', id: '01900000-0000-7000-8000-000000000002' };
    const cases: [TenantBinding[], RegExp][] = [
      [[t({}), t({ id: second.id })], /slug "x" is used twice/],
      [[t({}), t({ slug: 'y' })], /id .* is used twice/],
      [[t({ source: 'nope' })], /unknown source "nope"/],
      [[t({ dataTenantKey: null })], /needs a dataTenantKey of type uuid/],
      [[t({ dataTenantKey: 'not-a-uuid' })], /needs a dataTenantKey of type uuid/],
      [[t({ source: 'solo' })], /dataTenantKey must be null/],
      [
        [t({ source: 'solo', dataTenantKey: null }), t({ ...second, source: 'solo', dataTenantKey: null })],
        /more than one tenant/,
      ],
      [[t({ locale: 'zz-QQ-invalid!' })], /unsupported locale/],
    ];
    for (const [tenants, msg] of cases) {
      const d = detail(tenants);
      expect(d).toMatch(/^CONFIG_INVALID TENANCY_BINDING_INVALID: /);
      expect(d).toMatch(msg);
    }
  });
});
