import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runReadOnly } from '../src/index.js';
import { type Env, KRISHI, startEnv, stopEnv } from './setup.js';

let env: Env;
beforeAll(async () => {
  env = await startEnv();
});
afterAll(() => stopEnv(env));

describe('cost guard (11 §10.3, §11.2)', () => {
  it('throws QUERY_TOO_EXPENSIVE with explainCost when plan cost exceeds maxCost, runs with null or high maxCost', async () => {
    await expect(
      runReadOnly(env.broker.pool, {
        tenant: { setting: 'app.tenant', key: KRISHI },
        sql: 'SELECT district, count(*)::int AS n FROM ops.flights WHERE status = $1 GROUP BY 1',
        params: ['completed'],
        rowCap: 100,
        timeoutMs: 5000,
        maxCost: 1,
      }),
    ).rejects.toMatchObject({ code: 'QUERY_TOO_EXPENSIVE' });

    const unlimited = await runReadOnly(env.broker.pool, {
      tenant: { setting: 'app.tenant', key: KRISHI },
      sql: 'SELECT district, count(*)::int AS n FROM ops.flights WHERE status = $1 GROUP BY 1',
      params: ['completed'],
      rowCap: 100,
      timeoutMs: 5000,
      maxCost: null,
    });
    expect(unlimited.rowCount).toBeGreaterThan(0);
    expect(unlimited.explainCost).toBeNull();

    const guarded = await runReadOnly(env.broker.pool, {
      tenant: { setting: 'app.tenant', key: KRISHI },
      sql: 'SELECT district, count(*)::int AS n FROM ops.flights WHERE status = $1 GROUP BY 1',
      params: ['completed'],
      rowCap: 100,
      timeoutMs: 5000,
      maxCost: 1_000_000,
    });
    expect(guarded.rowCount).toBeGreaterThan(0);
    expect(typeof guarded.explainCost).toBe('number');
    expect(guarded.explainCost!).toBeGreaterThan(0);
  });
});
