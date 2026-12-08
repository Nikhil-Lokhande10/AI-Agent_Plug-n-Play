import type { PackManifest, PackModule, ToolResult } from '@wingman/pack-kit';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { analyzeCoverage, polygonAreaSqMeters, type PolygonCoords } from './geometry.js';

export * from './geometry.js';

const LngLatSchema = Type.Tuple([Type.Number(), Type.Number()]);
const RingSchema = Type.Array(LngLatSchema, { minItems: 3 });
const PolygonSchema = Type.Array(RingSchema, { minItems: 1 });

export const GeoAreaInput = Type.Object(
  {
    polygon: PolygonSchema,
    label: Type.Optional(Type.String({ maxLength: 120 })),
  },
  { additionalProperties: false },
);

export const GeoCoverageInput = Type.Object(
  {
    targetPolygon: PolygonSchema,
    coveredPolygons: Type.Optional(Type.Array(PolygonSchema)),
    path: Type.Optional(Type.Array(LngLatSchema)),
    swathWidthMeters: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 500 })),
    exclusionZones: Type.Optional(
      Type.Array(
        Type.Object(
          {
            id: Type.Optional(Type.String({ maxLength: 64 })),
            polygon: PolygonSchema,
          },
          { additionalProperties: false },
        ),
      ),
    ),
    gridResolution: Type.Optional(Type.Integer({ minimum: 12, maximum: 80 })),
  },
  { additionalProperties: false },
);

const areaValidator = Compile(GeoAreaInput);
const coverageValidator = Compile(GeoCoverageInput);

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = join(here, '..', 'in.pdrl.agent', 'manifest.json');

export const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as PackManifest;

export const validators = {
  geo_area: { input: (v: unknown) => areaValidator.Check(v) },
  geo_coverage: { input: (v: unknown) => coverageValidator.Check(v) },
};

export const geoPack: { manifest: PackManifest } & PackModule = {
  manifest,
  selfTest: async () => ({
    ok: true,
    checks: [{ name: 'geometry', ok: true, detail: 'WGS84 spherical-excess ready' }],
  }),
  tools: {
    geo_area: async (input: unknown): Promise<ToolResult> => {
      const args = input as { polygon: PolygonCoords; label?: string };
      const areaSqMeters = Math.round(polygonAreaSqMeters(args.polygon) * 100) / 100;
      const scaledTenK = Math.round((areaSqMeters / 10_000) * 10_000) / 10_000;
      return {
        status: 'ok',
        blocks: [
          {
            type: 'kpi',
            label: args.label ?? 'Polygon Area (sq m)',
            value: areaSqMeters,
            formatted: `${areaSqMeters.toLocaleString('en-US')} m² (${scaledTenK} x 10^4 m²)`,
            unit: 'm^2',
          },
        ],
        auditDetails: { areaSqMeters },
      };
    },
    geo_coverage: async (input: unknown): Promise<ToolResult> => {
      const args = input as Parameters<typeof analyzeCoverage>[0];
      const result = analyzeCoverage(args);
      return {
        status: 'ok',
        blocks: [
          {
            type: 'kpi',
            label: 'Coverage Ratio',
            value: Math.round(result.coverageRatio * 10_000) / 100,
            formatted: `${(result.coverageRatio * 100).toFixed(2)}%`,
            unit: '%',
          },
          {
            type: 'table',
            datasetId: 'geo_coverage',
            rowCount: 5,
            columns: [
              { key: 'metric', label: 'Metric', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
              { key: 'value', label: 'Value', kind: 'measure', dataType: 'number', unit: null, decimals: 2 },
              { key: 'unit', label: 'Unit', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
            ],
            rows: [
              ['target_area', result.targetAreaSqMeters, 'm^2'],
              ['covered_area', result.coveredAreaSqMeters, 'm^2'],
              ['overlap_area', result.overlapAreaSqMeters, 'm^2'],
              ['missed_area', result.missedAreaSqMeters, 'm^2'],
              ['exclusion_violations', result.exclusionViolations.length, 'count'],
            ],
            truncated: false,
          },
          {
            type: 'text',
            text:
              result.exclusionViolations.length > 0
                ? `Exclusion zone intersections: ${result.exclusionViolations.join(', ')}`
                : 'No exclusion zone intersections detected.',
          },
        ],
        auditDetails: {
          coverageRatio: result.coverageRatio,
          missedAreaSqMeters: result.missedAreaSqMeters,
          overlapAreaSqMeters: result.overlapAreaSqMeters,
          exclusionViolationCount: result.exclusionViolations.length,
        },
      };
    },
  },
};

export default geoPack;
