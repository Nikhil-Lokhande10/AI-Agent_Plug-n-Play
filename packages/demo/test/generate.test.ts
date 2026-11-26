import { describe, expect, it } from 'vitest';
import { generateDemoData, mulberry32, Rng, SENTINEL_NOTE, SENTINEL_PILOT, TENANTS } from '../src/index.js';

describe('demo data generator', () => {
  it('mulberry32 is deterministic and in [0, 1)', () => {
    const a = mulberry32(1);
    const b = mulberry32(1);
    const xs = Array.from({ length: 100 }, () => a());
    expect(xs).toEqual(Array.from({ length: 100 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it('draws v4 UUIDs', () => {
    expect(new Rng(7).uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('is identical for the same seed and different for another seed', () => {
    const a = generateDemoData(20261115, 0.2);
    expect(generateDemoData(20261115, 0.2)).toEqual(a);
    expect(generateDemoData(1, 0.2).flights[0]).not.toEqual(a.flights[0]);
  });

  it('matches the documented shape at scale 1', () => {
    const d = generateDemoData();
    expect(d.pilots).toHaveLength(12 + 1 + 8 + 6);
    expect(d.drones).toHaveLength(10 + 6 + 5);
    expect(d.flights.length).toBeGreaterThan(5500);
    expect(d.flights.length).toBeLessThan(7500);
    expect(d.incidents.length).toBeGreaterThan(150);
    expect(d.incidents.length).toBeLessThan(300);
    expect(d.pilots.some((p) => p[2] === SENTINEL_PILOT)).toBe(true);
    const notes = d.incidents.map((i) => i[6]);
    expect(notes.filter((n) => n === SENTINEL_NOTE)).toHaveLength(Math.floor(d.incidents.length / 50));
    // Every row belongs to one of the three operators, and districts belong to their operator.
    for (const f of d.flights) {
      const t = TENANTS.find((x) => x.id === f[1]);
      expect(t?.districts.map(([n]) => n)).toContain(f[8]);
    }
    // Maintenance never goes past the last generated day.
    expect(d.maintenance_events.every((m) => (m[3] as string) <= '2026-11-14')).toBe(true);
  });

  it('rejects a scale outside 0.05..1', () => {
    expect(() => generateDemoData(1, 2)).toThrow(/scale/);
  });
});
