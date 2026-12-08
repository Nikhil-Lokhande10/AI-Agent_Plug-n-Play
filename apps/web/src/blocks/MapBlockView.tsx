import { Map as MapLibreMap, type StyleSpecification } from 'maplibre-gl';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GeoJsonFeatureCollection, GeoJsonGeometry } from '../types.js';

export interface MapBlockViewProps {
  title?: string | undefined;
  geojson: GeoJsonFeatureCollection;
  bounds?: [number, number, number, number] | undefined;
  /** Trusted customer/offline tile style URL from application config only (never from model output). */
  tileStyleUrl?: string | null | undefined;
}

const OFFLINE_BASE_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: 'wm-offline-bg',
      type: 'background',
      paint: { 'background-color': '#e2e8f0' },
    },
  ],
};

function collectCoords(geom: GeoJsonGeometry, out: [number, number][]): void {
  switch (geom.type) {
    case 'Point':
      out.push(geom.coordinates);
      break;
    case 'MultiPoint':
    case 'LineString':
      for (const c of geom.coordinates) out.push(c);
      break;
    case 'MultiLineString':
    case 'Polygon':
      for (const ring of geom.coordinates) for (const c of ring) out.push(c);
      break;
    case 'MultiPolygon':
      for (const poly of geom.coordinates) for (const ring of poly) for (const c of ring) out.push(c);
      break;
  }
}

export function computeGeoJsonBounds(fc: GeoJsonFeatureCollection): [number, number, number, number] | null {
  const coords: [number, number][] = [];
  for (const f of fc.features) {
    if (f?.geometry) collectCoords(f.geometry, coords);
  }
  if (coords.length === 0) return null;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of coords) {
    if (lng < minLng) minLng = lng;
    if (lat < minLat) minLat = lat;
    if (lng > maxLng) maxLng = lng;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLng, minLat, maxLng, maxLat];
}

export function MapBlockView({ title, geojson, bounds, tileStyleUrl }: MapBlockViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const counts = useMemo(() => {
    let points = 0;
    let lines = 0;
    let polygons = 0;
    for (const f of geojson.features) {
      const t = f.geometry?.type;
      if (t === 'Point' || t === 'MultiPoint') points++;
      else if (t === 'LineString' || t === 'MultiLineString') lines++;
      else if (t === 'Polygon' || t === 'MultiPolygon') polygons++;
    }
    return { total: geojson.features.length, points, lines, polygons };
  }, [geojson]);

  const effectiveBounds = useMemo(() => bounds ?? computeGeoJsonBounds(geojson), [bounds, geojson]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let map: MapLibreMap | null = null;
    try {
      const style: string | StyleSpecification =
        typeof tileStyleUrl === 'string' && tileStyleUrl.length > 0 ? tileStyleUrl : OFFLINE_BASE_STYLE;
      map = new MapLibreMap({
        container: el,
        style,
        attributionControl: false,
      });

      map.on('load', () => {
        if (!map) return;
        map.addSource('wm-geojson', {
          type: 'geojson',
          data: geojson as unknown as GeoJSON.FeatureCollection,
        });
        map.addLayer({
          id: 'wm-polygons-fill',
          type: 'fill',
          source: 'wm-geojson',
          filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.25 },
        });
        map.addLayer({
          id: 'wm-lines',
          type: 'line',
          source: 'wm-geojson',
          filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']]],
          paint: { 'line-color': '#1d4ed8', 'line-width': 2.5 },
        });
        map.addLayer({
          id: 'wm-points',
          type: 'circle',
          source: 'wm-geojson',
          filter: ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]],
          paint: {
            'circle-radius': 6,
            'circle-color': '#dc2626',
            'circle-stroke-width': 1.5,
            'circle-stroke-color': '#ffffff',
          },
        });
        if (effectiveBounds) {
          const [minLng, minLat, maxLng, maxLat] = effectiveBounds;
          if (minLng === maxLng && minLat === maxLat) {
            map.setCenter([minLng, minLat]);
            map.setZoom(12);
          } else {
            map.fitBounds(
              [
                [minLng, minLat],
                [maxLng, maxLat],
              ],
              { padding: 32, duration: 0 },
            );
          }
        }
      });
    } catch {
      setWebglUnavailable(true);
    }

    return () => {
      map?.remove();
    };
  }, [geojson, effectiveBounds, tileStyleUrl]);

  return (
    <section className="wm-map-card" aria-label={title ? `Map: ${title}` : 'Geospatial map'}>
      <div className="wm-table-toolbar">
        <strong>{title ?? 'Map'}</strong>
        <span>
          {counts.total} {counts.total === 1 ? 'feature' : 'features'} ({counts.points} points, {counts.lines} tracks,{' '}
          {counts.polygons} polygons) · {tileStyleUrl ? 'Customer tiles' : 'Offline vector canvas'}
        </span>
      </div>
      {webglUnavailable ? (
        <div className="wm-notice" data-testid="map-fallback">
          Interactive WebGL canvas unavailable in this environment. Bounds:{' '}
          {effectiveBounds ? effectiveBounds.map((n) => n.toFixed(4)).join(', ') : 'none'}.
        </div>
      ) : (
        <div ref={containerRef} className="wm-map-canvas" data-testid="map-canvas" />
      )}
    </section>
  );
}
