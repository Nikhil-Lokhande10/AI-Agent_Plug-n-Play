import { describe, expect, it } from 'vitest';
import {
  allowedMetricNames,
  appTier,
  decideMetrics,
  decideTool,
  type Policy,
  parsePolicy,
  policyProblems,
} from '../src/index.js';

const policy: Policy = parsePolicy({
  policyVersion: '2026-12-07.1',
  roles: {
    analyst: {
      tools: ['pdrl.sql/*', 'pdrl.charts/recommend_chart'],
      metrics: { 'shop-a': '*', 'shop-b': ['revenue'] },
    },
    viewer: { tools: ['pdrl.sql/query_metric'], metrics: { 'shop-a': ['order_count'] } },
    nothing: { tools: [], metrics: {} },
  },
});

describe('policy (T3.05): default deny per pack, tool and metric', () => {
  it('a tool is allowed only when some role grants it, by name or by pack/*', () => {
    expect(decideTool(policy, ['analyst'], 'pdrl.sql', 'list_metrics')).toEqual({
      allow: true,
      subject: 'tool pdrl.sql/list_metrics',
      role: 'analyst',
      reason: 'role "analyst" grants pdrl.sql/*',
    });
    expect(decideTool(policy, ['viewer'], 'pdrl.sql', 'query_metric').allow).toBe(true);
    expect(decideTool(policy, ['viewer'], 'pdrl.sql', 'list_metrics')).toMatchObject({
      allow: false,
      role: null,
      reason: 'no role of the user ("viewer") grants pdrl.sql/list_metrics',
    });
    expect(decideTool(policy, ['viewer', 'analyst'], 'pdrl.charts', 'recommend_chart').role).toBe('analyst');
    expect(decideTool(policy, [], 'pdrl.sql', 'query_metric').reason).toBe(
      'no role of the user (none) grants pdrl.sql/query_metric',
    );
    expect(decideTool(policy, ['unknown-role'], 'pdrl.sql', 'query_metric').allow).toBe(false);
    expect(decideTool(policy, ['nothing'], 'pdrl.sql', 'query_metric').allow).toBe(false);
    // An inherited property name is not a role.
    expect(decideTool(policy, ['constructor', 'toString'], 'pdrl.sql', 'query_metric').allow).toBe(false);
  });

  it('metrics need a grant on the asking tenant’s source; roles combine', () => {
    expect(decideMetrics(policy, ['analyst'], 'shop-a', ['revenue', 'order_count'])).toMatchObject({
      allow: true,
      role: 'analyst',
    });
    expect(decideMetrics(policy, ['analyst'], 'shop-b', ['revenue', 'order_count'])).toEqual({
      allow: false,
      subject: 'metrics on shop-b',
      role: null,
      reason: 'no role of the user ("analyst") grants order_count on shop-b',
      denied: ['order_count'],
    });
    expect(decideMetrics(policy, ['viewer'], 'shop-b', ['order_count']).allow).toBe(false);
    expect(decideMetrics(policy, ['viewer', 'analyst'], 'shop-b', ['revenue']).reason).toBe(
      'granted by "analyst" on shop-b',
    );
    expect(decideMetrics(policy, ['viewer'], 'shop-a', []).allow).toBe(true);
    expect(decideMetrics(policy, ['viewer'], 'shop-a', ['constructor']).allow).toBe(false);
  });

  it('rejects malformed policies and names that do not exist', () => {
    const bad = (raw: unknown) => () => parsePolicy(raw);
    expect(bad({ roles: {} })).toThrow(/policyVersion/);
    expect(bad({ policyVersion: '2026-12-07.1', roles: { Admin: { tools: [], metrics: {} } } })).toThrow(
      /policy is invalid/,
    );
    expect(bad({ policyVersion: '2026-12-07.1', roles: { a: { tools: ['sql'], metrics: {} } } })).toThrow();
    expect(bad({ policyVersion: '2026-12-07.1', roles: { a: { tools: [], metrics: { s1: 'all' } } } })).toThrow();
    expect(bad({ policyVersion: '2026-12-07.1', roles: { a: { tools: [], metrics: {}, admin: true } } })).toThrow();
    expect(
      policyProblems(policy, {
        tools: new Set(['pdrl.sql/query_metric', 'pdrl.sql/list_metrics']),
        packs: new Set(['pdrl.sql']),
        sources: new Set(['shop-a', 'shop-b']),
        metrics: new Map([
          ['shop-a', new Set(['order_count'])],
          ['shop-b', new Set(['order_count'])],
        ]),
      }),
    ).toEqual([
      'role "analyst": unknown tool pdrl.charts/recommend_chart',
      'role "analyst": unknown metric revenue on shop-b',
    ]);
    expect(
      policyProblems(policy, { tools: new Set(), packs: new Set(), sources: new Set(), metrics: new Map() }),
    ).toContain('role "viewer": unknown source shop-a');
  });

  it('allowedMetricNames unions roles; any "*" means all', () => {
    expect(allowedMetricNames(policy, ['viewer'], 'shop-a')).toEqual(['order_count']);
    expect(allowedMetricNames(policy, ['viewer', 'analyst'], 'shop-a')).toBe('*');
    expect(allowedMetricNames(policy, ['viewer', 'analyst'], 'shop-b')).toEqual(['revenue']);
    expect(allowedMetricNames(policy, ['nothing', 'constructor'], 'shop-a')).toEqual([]);
  });
});

describe('appTier', () => {
  const p = parsePolicy({
    policyVersion: '2026-12-08.1',
    roles: {
      a: { tools: [], metrics: {}, apps: { Notepad: 'view', Browser: 'click' } },
      b: { tools: [], metrics: {}, apps: { Notepad: 'full' } },
    },
  });
  it('takes the highest tier across roles and denies unlisted apps', () => {
    expect(appTier(p, ['a', 'b'], 'Notepad')).toBe('full');
    expect(appTier(p, ['a'], 'Browser')).toBe('click');
    expect(appTier(p, ['a', 'b'], 'Terminal')).toBe('none');
    expect(appTier(p, ['a'], 'constructor')).toBe('none');
    expect(appTier(p, ['ghost'], 'Notepad')).toBe('none');
    expect(appTier(p, ['b'], null)).toBe('none');
  });
  it('refuses unknown tiers', () => {
    expect(() =>
      parsePolicy({ policyVersion: '1', roles: { a: { tools: [], metrics: {}, apps: { X: 'admin' } } } }),
    ).toThrow();
  });
});
