import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  createAjv,
  createLogger,
  fixedClock,
  newId,
  problem,
  ResultBlockSchema,
  sha256,
  toProblem,
  WingmanError,
} from '../src/index.js';

describe('shared', () => {
  it('newId returns a UUIDv7', () => {
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('fixedClock is fixed', () => {
    const c = fixedClock('2026-11-15T10:00:00+05:30');
    expect(c.now().toString()).toBe('2026-11-15T04:30:00Z');
  });

  it('problems are RFC 9457 shaped and unknown errors stay opaque', () => {
    expect(problem('TENANT_UNKNOWN')).toEqual({
      type: 'https://errors.wingman.local/TENANT_UNKNOWN',
      title: 'Unknown tenant',
      status: 401,
      code: 'TENANT_UNKNOWN',
    });
    expect(toProblem(new WingmanError('QUERY_FAILED', 'x')).code).toBe('QUERY_FAILED');
    expect(toProblem(new Error('secret db text'))).toEqual(problem('INTERNAL'));
  });

  it('block schema accepts valid blocks and rejects extras', () => {
    const v = createAjv().compile(ResultBlockSchema);
    expect(v({ type: 'text', text: 'hi' })).toBe(true);
    expect(v({ type: 'kpi', label: 'x', value: 1, unit: null, formatted: '1' })).toBe(true);
    expect(v({ type: 'text', text: 'hi', extra: 1 })).toBe(false);
    expect(v({ type: 'nope' })).toBe(false);
    const map = (coordinates: unknown) => ({
      type: 'map',
      title: 'Area',
      geojson: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates } }] },
      bounds: [73, 18, 74, 19],
    });
    expect(v(map([73.8, 18.5]))).toBe(true);
    expect(v(map([73.8, 95]))).toBe(false); // latitude out of range
    expect(v(map('POINT(1 2)'))).toBe(false);
  });

  it('logger redacts params, rows and question', () => {
    let out = '';
    const sink = new Writable({
      write(chunk, _e, cb) {
        out += chunk.toString();
        cb();
      },
    });
    const log = createLogger({ level: 'trace', destination: sink });
    log.info({ params: ['secret1'], ctx: { rows: [['secret2']], question: 'secret3' } }, 'evt');
    expect(out).not.toMatch(/secret[123]/);
    expect(sha256('a')).toHaveLength(64);
  });
});
