import { describe, expect, it } from 'vitest';
import { padOutput, redactSensitive } from '../src/index.js';
import { demoLayer, q } from './helpers.js';

const L = demoLayer();

describe('redactSensitive (sensitive values never reach the model)', () => {
  it('replaces sensitive filter values with placeholders and restores them', () => {
    const req = q({
      metrics: ['flight_count'],
      filters: [
        { dimension: 'pilot_name', op: 'in', values: ['Sagar Kulkarni', 'Neha Joshi'] },
        { dimension: 'district', op: 'eq', values: ['Nashik'] },
      ],
    });
    const r = redactSensitive(req, L);
    expect(JSON.stringify(r.request)).not.toMatch(/Sagar|Neha/);
    expect(JSON.stringify(r.request)).toContain('Nashik');
    const echoed = padOutput({ kind: 'query', query: { ...(r.request as object), timeGrain: 'month' } as never });
    const restored = r.restore(echoed) as typeof echoed;
    expect(restored.query?.filters[0]?.values).toEqual(['Sagar Kulkarni', 'Neha Joshi']);
    expect(restored.query?.timeGrain).toBe('month');
  });

  it('leaves requests without sensitive values unchanged, and tolerates anything', () => {
    const req = q({ metrics: ['flight_count'], dimensions: ['pilot_name'] });
    expect(redactSensitive(req, L).request).toEqual(req);
    expect(redactSensitive(null, L).request).toBeNull();
    expect(redactSensitive(req, L).restore('not an object')).toBe('not an object');
  });
});
