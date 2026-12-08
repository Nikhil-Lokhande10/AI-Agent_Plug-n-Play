const EARTH_RADIUS_M = 6_378_137;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export type LngLat = [number, number];
export type PolygonCoords = LngLat[][];

export interface GeoFeature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: { type: 'Polygon'; coordinates: PolygonCoords } | { type: 'LineString'; coordinates: LngLat[] };
}

export interface GeoFeatureCollection {
  type: 'FeatureCollection';
  features: GeoFeature[];
}

export interface CoverageInput {
  targetPolygon: PolygonCoords;
  coveredPolygons?: PolygonCoords[];
  path?: LngLat[];
  swathWidthMeters?: number;
  exclusionZones?: Array<{ id?: string; polygon: PolygonCoords }>;
  gridResolution?: number;
}

export interface CoverageAnalysis {
  targetAreaSqMeters: number;
  coveredAreaSqMeters: number;
  overlapAreaSqMeters: number;
  missedAreaSqMeters: number;
  coverageRatio: number;
  exclusionViolations: string[];
  mapCollection: GeoFeatureCollection;
}

/**
 * WGS84 spherical-excess ring area in square meters (matches standard GIS / turf.js formula).
 */
export function ringAreaSqMeters(ring: LngLat[]): number {
  if (ring.length < 3) return 0;
  let total = 0;
  const len = ring.length;
  for (let i = 0; i < len; i++) {
    const p1 = ring[i]!;
    const p2 = ring[(i + 1) % len]!;
    const p3 = ring[(i + 2) % len]!;
    total += (p3[0] - p1[0]) * DEG_TO_RAD * Math.sin(p2[1] * DEG_TO_RAD);
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

/** Polygon area in square meters (outer ring minus interior hole rings). */
export function polygonAreaSqMeters(coords: PolygonCoords): number {
  if (coords.length === 0) return 0;
  let area = ringAreaSqMeters(coords[0]!);
  for (let i = 1; i < coords.length; i++) {
    area -= ringAreaSqMeters(coords[i]!);
  }
  return Math.max(0, area);
}

/** Ray-casting point-in-ring test on `[lon, lat]`. */
export function pointInRing(pt: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersect = yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Point-in-polygon check supporting outer ring + holes. */
export function pointInPolygon(pt: LngLat, coords: PolygonCoords): boolean {
  if (coords.length === 0 || !pointInRing(pt, coords[0]!)) return false;
  for (let i = 1; i < coords.length; i++) {
    if (pointInRing(pt, coords[i]!)) return false;
  }
  return true;
}

/** Convert a `[lon, lat]` track segment into a rectangular buffer polygon of `swathWidthMeters`. */
export function segmentToSwathPolygon(a: LngLat, b: LngLat, swathWidthMeters: number): PolygonCoords {
  const midLatRad = ((a[1] + b[1]) / 2) * DEG_TO_RAD;
  const metersPerDegLat = 111_320;
  const metersPerDegLon = Math.max(1e-6, 111_320 * Math.cos(midLatRad));

  const dx = (b[0] - a[0]) * metersPerDegLon;
  const dy = (b[1] - a[1]) * metersPerDegLat;
  const len = Math.hypot(dx, dy);
  if (len === 0) {
    const halfDeg = (swathWidthMeters / 2 / metersPerDegLat) * RAD_TO_DEG * DEG_TO_RAD;
    return [
      [
        [a[0] - halfDeg, a[1] - halfDeg],
        [a[0] + halfDeg, a[1] - halfDeg],
        [a[0] + halfDeg, a[1] + halfDeg],
        [a[0] - halfDeg, a[1] + halfDeg],
        [a[0] - halfDeg, a[1] - halfDeg],
      ],
    ];
  }

  const halfW = swathWidthMeters / 2;
  const nx = (-dy / len) * halfW;
  const ny = (dx / len) * halfW;
  const dLon = nx / metersPerDegLon;
  const dLat = ny / metersPerDegLat;

  const p1: LngLat = [a[0] + dLon, a[1] + dLat];
  const p2: LngLat = [b[0] + dLon, b[1] + dLat];
  const p3: LngLat = [b[0] - dLon, b[1] - dLat];
  const p4: LngLat = [a[0] - dLon, a[1] - dLat];
  return [[p1, p2, p3, p4, p1]];
}

/** Build styled map features for target, path, covered, missed, and exclusion layers. */
export const MAP_LAYER_STYLES = {
  target: { stroke: '#0f172a', fill: '#e2e8f0', fillOpacity: 0.15, dashArray: '4 4' },
  covered: { stroke: '#15803d', fill: '#22c55e', fillOpacity: 0.4 },
  missed: { stroke: '#b45309', fill: '#f59e0b', fillOpacity: 0.35, dashArray: '2 2' },
  exclusion: { stroke: '#b91c1c', fill: '#ef4444', fillOpacity: 0.45 },
  path: { stroke: '#1d4ed8', strokeWidth: 2 },
} as const;

/**
 * Deterministic grid-sampled planar/spherical coverage analysis: computes target, covered,
 * overlap, and missed area (in m^2) plus exclusion-zone intersections and styled map layers.
 */
export function analyzeCoverage(input: CoverageInput): CoverageAnalysis {
  const targetArea = polygonAreaSqMeters(input.targetPolygon);
  const swaths: PolygonCoords[] = [...(input.coveredPolygons ?? [])];
  if (input.path && input.path.length >= 2) {
    const width = input.swathWidthMeters ?? 6;
    for (let i = 0; i < input.path.length - 1; i++) {
      swaths.push(segmentToSwathPolygon(input.path[i]!, input.path[i + 1]!, width));
    }
  }

  const outer = input.targetPolygon[0] ?? [];
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of outer) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  const n = Math.min(80, Math.max(12, input.gridResolution ?? 32));
  let insideTarget = 0;
  let coveredCells = 0;
  let overlapCells = 0;
  const exclusionViolations = new Set<string>();
  const zones = input.exclusionZones ?? [];

  if (Number.isFinite(minLon) && maxLon > minLon && maxLat > minLat) {
    const stepLon = (maxLon - minLon) / n;
    const stepLat = (maxLat - minLat) / n;
    for (let gx = 0; gx < n; gx++) {
      for (let gy = 0; gy < n; gy++) {
        const pt: LngLat = [minLon + (gx + 0.5) * stepLon, minLat + (gy + 0.5) * stepLat];
        if (!pointInPolygon(pt, input.targetPolygon)) continue;
        insideTarget++;
        let hitCount = 0;
        for (const poly of swaths) {
          if (pointInPolygon(pt, poly)) hitCount++;
        }
        if (hitCount >= 1) {
          coveredCells++;
          for (let z = 0; z < zones.length; z++) {
            const zone = zones[z]!;
            if (pointInPolygon(pt, zone.polygon)) {
              exclusionViolations.add(zone.id ?? `zone-${z + 1}`);
            }
          }
        }
        if (hitCount >= 2) overlapCells++;
      }
    }
  }

  // Also check path vertices directly against exclusion zones
  if (input.path) {
    for (const pt of input.path) {
      for (let z = 0; z < zones.length; z++) {
        const zone = zones[z]!;
        if (pointInPolygon(pt, zone.polygon)) {
          exclusionViolations.add(zone.id ?? `zone-${z + 1}`);
        }
      }
    }
  }

  const coverageRatio = insideTarget > 0 ? coveredCells / insideTarget : 0;
  const coveredAreaSqMeters = targetArea * coverageRatio;
  const overlapAreaSqMeters = insideTarget > 0 ? targetArea * (overlapCells / insideTarget) : 0;
  const missedAreaSqMeters = Math.max(0, targetArea - coveredAreaSqMeters);

  const features: GeoFeature[] = [
    {
      type: 'Feature',
      properties: { layer: 'target', areaSqMeters: Math.round(targetArea), style: MAP_LAYER_STYLES.target },
      geometry: { type: 'Polygon', coordinates: input.targetPolygon },
    },
    ...swaths.map(
      (coords, idx): GeoFeature => ({
        type: 'Feature',
        properties: { layer: 'covered', index: idx, style: MAP_LAYER_STYLES.covered },
        geometry: { type: 'Polygon', coordinates: coords },
      }),
    ),
    ...zones.map(
      (z, idx): GeoFeature => ({
        type: 'Feature',
        properties: { layer: 'exclusion', id: z.id ?? `zone-${idx + 1}`, style: MAP_LAYER_STYLES.exclusion },
        geometry: { type: 'Polygon', coordinates: z.polygon },
      }),
    ),
  ];

  if (input.path && input.path.length >= 2) {
    features.push({
      type: 'Feature',
      properties: { layer: 'path', swathWidthMeters: input.swathWidthMeters ?? 6, style: MAP_LAYER_STYLES.path },
      geometry: { type: 'LineString', coordinates: input.path },
    });
  }

  return {
    targetAreaSqMeters: Math.round(targetArea * 100) / 100,
    coveredAreaSqMeters: Math.round(coveredAreaSqMeters * 100) / 100,
    overlapAreaSqMeters: Math.round(overlapAreaSqMeters * 100) / 100,
    missedAreaSqMeters: Math.round(missedAreaSqMeters * 100) / 100,
    coverageRatio: Math.round(coverageRatio * 10_000) / 10_000,
    exclusionViolations: [...exclusionViolations].sort(),
    mapCollection: { type: 'FeatureCollection', features },
  };
}
