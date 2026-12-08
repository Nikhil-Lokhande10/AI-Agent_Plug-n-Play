import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '@wingman/pack-kit';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { analyzeCoverage, geoPack, type PolygonCoords, polygonAreaSqMeters } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');

const TARGET_SQUARE: PolygonCoords = [
  [
    [73.8, 18.5],
    [73.801, 18.5],
    [73.801, 18.501],
    [73.8, 18.501],
    [73.8, 18.5],
  ],
];

describe('T6.06 geospatial pack & domain bundle', () => {
  it('validates the pdrl.geo manifest with pack-kit', () => {
    const packRoot = join(here, '..');
    const result = validateManifest(packRoot);
    expect(result.ok).toBe(true);
  });

  it('computes spherical WGS84 polygon area matching geographic scale', async () => {
    const area = polygonAreaSqMeters(TARGET_SQUARE);
    // ~0.001 deg lon (~105.6m) * ~0.001 deg lat (~111.3m) ≈ 11,700 m^2
    expect(area).toBeGreaterThan(11_000);
    expect(area).toBeLessThan(12_500);

    const res = await geoPack.tools.geo_area!({ polygon: TARGET_SQUARE, label: 'Target Plot' }, {} as never);
    expect(res.status).toBe('ok');
    expect(res.blocks[0]?.type).toBe('kpi');
    expect((res.auditDetails as { areaSqMeters: number }).areaSqMeters).toBeGreaterThan(11_000);
  });

  it('computes coverage, overlap, missed area, exclusion violations, and map layers', async () => {
    const analysis = analyzeCoverage({
      targetPolygon: TARGET_SQUARE,
      path: [
        [73.8001, 18.5002],
        [73.8009, 18.5002],
        [73.8009, 18.5003],
        [73.8001, 18.5003],
      ],
      swathWidthMeters: 25,
      exclusionZones: [
        {
          id: 'zone-substation',
          polygon: [
            [
              [73.8004, 18.50015],
              [73.8006, 18.50015],
              [73.8006, 18.50025],
              [73.8004, 18.50025],
              [73.8004, 18.50015],
            ],
          ],
        },
      ],
    });

    expect(analysis.coveredAreaSqMeters).toBeGreaterThan(1_000);
    expect(analysis.missedAreaSqMeters).toBeGreaterThan(0);
    expect(analysis.overlapAreaSqMeters).toBeGreaterThan(0);
    expect(analysis.coverageRatio).toBeGreaterThan(0);
    expect(analysis.coverageRatio).toBeLessThan(1);
    expect(analysis.exclusionViolations).toEqual(['zone-substation']);
    expect(analysis.mapCollection.features.some((f) => f.properties.layer === 'path')).toBe(true);
    expect(analysis.mapCollection.features.some((f) => f.properties.layer === 'exclusion')).toBe(true);

    const toolRes = await geoPack.tools.geo_coverage!(
      {
        targetPolygon: TARGET_SQUARE,
        path: [
          [73.8001, 18.5005],
          [73.8009, 18.5005],
        ],
        swathWidthMeters: 20,
      },
      {} as never,
    );
    expect(toolRes.blocks.map((b) => b.type)).toEqual(['kpi', 'table', 'text']);
  });

  it('stores domain semantic layer and eval set purely as data', () => {
    const layer = parse(readFileSync(join(root, 'bundles', 'drone-ops', 'layer.yaml'), 'utf8')) as {
      source: string;
      mapLayers: Array<{ id: string }>;
    };
    expect(layer.source).toBe('drone-ops');
    expect(layer.mapLayers.map((l) => l.id)).toEqual(['flight_path', 'sprayed_area', 'missed_area', 'no_fly_zone']);

    const evalSet = parse(readFileSync(join(root, 'evals', 'drone-ops-geo.yaml'), 'utf8')) as {
      cases: Array<{ id: string }>;
    };
    expect(evalSet.cases.length).toBeGreaterThanOrEqual(8);
  });
});
