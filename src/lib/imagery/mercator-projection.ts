/**
 * Deterministic Web Mercator (EPSG:3857) parcel framing & SVG outline projector.
 *
 * Aligns canonical Douglas County parcel polygons (`properties.geometryGeoJson`)
 * with cached ArcGIS Web Mercator 256x256 orthoimagery tiles (`dcgis.org`)
 * to sub-pixel accuracy without instantiating WebGL maps per card.
 *
 * Pure TypeScript — zero database, network, or browser DOM dependencies.
 */

import {
  normalizeStoredParcelGeometry,
  type GeoJsonRing,
  type NormalizedPolygonalGeometry,
} from '@/lib/map/geojson-utils';
import type {
  PropertyImageryPreset,
  PropertyImageryTileSpec,
  PropertyImageryViewportSpec,
} from './types';

export const TILE_SIZE_PX = 256;

/**
 * Official geographic extent reported by
 * `https://dcgis.org/server/rest/services/2025_Douglas_County_NE_Imagery/MapServer/info/iteminfo?f=pjson`.
 */
export const DOGIS_2025_IMAGERY_EXTENT = {
  minLon: -96.51378719825775,
  maxLon: -95.8362139273693,
  minLat: 41.11443657470688,
  maxLat: 41.47080106167578,
} as const;

export const IMAGERY_PRESET_SPECS: Record<
  PropertyImageryPreset,
  {
    aspectWidth: number;
    aspectHeight: number;
    maxTiles: number;
    defaultCentroidZoom: number;
    maxZoom: number;
    minZoom: number;
  }
> = {
  // 240x150 (16:10): strictly <= 2x2 (4 tiles) at every parcel center offset
  card: {
    aspectWidth: 240,
    aspectHeight: 150,
    maxTiles: 4,
    defaultCentroidZoom: 19,
    maxZoom: 20,
    minZoom: 14,
  },
  // 320x192 (5:3): crisp preview drawer framing (<= 3x2 = 6 tiles)
  preview: {
    aspectWidth: 320,
    aspectHeight: 192,
    maxTiles: 6,
    defaultCentroidZoom: 19,
    maxZoom: 20,
    minZoom: 14,
  },
  // 448x252 (16:9): high-detail property profile framing (<= 3x2 = 6 tiles)
  detail: {
    aspectWidth: 448,
    aspectHeight: 252,
    maxTiles: 6,
    defaultCentroidZoom: 19,
    maxZoom: 20,
    minZoom: 14,
  },
};

export function isWithinDogis2025ImageryExtent(
  lon: number | null | undefined,
  lat: number | null | undefined
): boolean {
  if (
    lon === null ||
    lon === undefined ||
    lat === null ||
    lat === undefined ||
    !Number.isFinite(lon) ||
    !Number.isFinite(lat)
  ) {
    return false;
  }
  if (lon === 0 && lat === 0) return false;
  return (
    lon >= DOGIS_2025_IMAGERY_EXTENT.minLon &&
    lon <= DOGIS_2025_IMAGERY_EXTENT.maxLon &&
    lat >= DOGIS_2025_IMAGERY_EXTENT.minLat &&
    lat <= DOGIS_2025_IMAGERY_EXTENT.maxLat
  );
}

/**
 * Standard EPSG:3857 Web Mercator global pixel coordinates at integer zoom `z`,
 * matching ArcGIS Server origin `(-20037508.342787, 20037508.342787)` and 256px tiles.
 */
export function lngLatToWorldPixel(
  lon: number,
  lat: number,
  zoom: number
): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const worldSize = TILE_SIZE_PX * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * worldSize;
  const sinLat = Math.sin(latRad);
  const y =
    (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize;
  return { x, y };
}

function getPolygonsFromGeometry(
  geometry: NormalizedPolygonalGeometry
): GeoJsonRing[][] {
  if (geometry.type === 'Polygon') {
    return [geometry.coordinates];
  }
  return geometry.coordinates;
}

function computeGeometryGeographicBounds(
  geometry: NormalizedPolygonalGeometry
): { minLon: number; maxLon: number; minLat: number; maxLat: number } | null {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (const poly of getPolygonsFromGeometry(geometry)) {
    for (const ring of poly) {
      for (const [lon, lat] of ring) {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }

  if (!Number.isFinite(minLon) || !Number.isFinite(maxLat)) return null;
  return { minLon, maxLon, minLat, maxLat };
}

function roundCoord(value: number, decimals = 1): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function formatArcGisTileUrl(
  template: string,
  z: number,
  y: number,
  x: number
): string {
  return template
    .replace('{z}', String(z))
    .replace('{y}', String(y))
    .replace('{x}', String(x));
}

export interface ComputeParcelViewportResult {
  viewport: PropertyImageryViewportSpec;
  usedParcelGeometry: boolean;
}

/**
 * Computes a bounded tile mosaic and exact projected SVG parcel outline for a
 * single canonical Omaha parcel. Returns `null` when coordinates are missing,
 * invalid, or outside the verified DOGIS 2025 orthoimagery extent.
 */
export function computeParcelAerialViewport(params: {
  geometryGeoJson?: unknown;
  latitude: number | null;
  longitude: number | null;
  preset: PropertyImageryPreset;
  tileUrlTemplate: string;
}): ComputeParcelViewportResult | null {
  const spec = IMAGERY_PRESET_SPECS[params.preset];
  const normalizedGeom = normalizeStoredParcelGeometry(params.geometryGeoJson);

  let centerLon: number | null = null;
  let centerLat: number | null = null;
  let geomBounds: {
    minLon: number;
    maxLon: number;
    minLat: number;
    maxLat: number;
  } | null = null;
  let usedParcelGeometry = false;

  if (normalizedGeom) {
    const bounds = computeGeometryGeographicBounds(normalizedGeom);
    if (
      bounds &&
      isWithinDogis2025ImageryExtent(
        (bounds.minLon + bounds.maxLon) / 2,
        (bounds.minLat + bounds.maxLat) / 2
      )
    ) {
      geomBounds = bounds;
      centerLon = (bounds.minLon + bounds.maxLon) / 2;
      centerLat = (bounds.minLat + bounds.maxLat) / 2;
      usedParcelGeometry = true;
    }
  }

  if (!usedParcelGeometry) {
    if (!isWithinDogis2025ImageryExtent(params.longitude, params.latitude)) {
      return null;
    }
    centerLon = params.longitude as number;
    centerLat = params.latitude as number;
  }

  // Choose highest integer zoom where the full parcel outline fits comfortably
  // inside ~62% of the viewport width and height so street & yard context remain visible.
  let chosenZoom = spec.defaultCentroidZoom;
  if (usedParcelGeometry && geomBounds) {
    chosenZoom = spec.minZoom;
    for (let z = spec.maxZoom; z >= spec.minZoom; z--) {
      const nw = lngLatToWorldPixel(geomBounds.minLon, geomBounds.maxLat, z);
      const se = lngLatToWorldPixel(geomBounds.maxLon, geomBounds.minLat, z);
      const parcelWidthPx = Math.abs(se.x - nw.x);
      const parcelHeightPx = Math.abs(se.y - nw.y);
      if (
        parcelWidthPx <= spec.aspectWidth * 0.64 &&
        parcelHeightPx <= spec.aspectHeight * 0.64
      ) {
        chosenZoom = z;
        break;
      }
    }
  }

  const centerPx = lngLatToWorldPixel(
    centerLon as number,
    centerLat as number,
    chosenZoom
  );

  const viewMinX = centerPx.x - spec.aspectWidth / 2;
  const viewMinY = centerPx.y - spec.aspectHeight / 2;
  const viewMaxX = centerPx.x + spec.aspectWidth / 2;
  const viewMaxY = centerPx.y + spec.aspectHeight / 2;

  const maxTileIdx = Math.pow(2, chosenZoom) - 1;
  const minTx = Math.max(0, Math.floor(viewMinX / TILE_SIZE_PX));
  const maxTx = Math.min(maxTileIdx, Math.floor((viewMaxX - 1e-6) / TILE_SIZE_PX));
  const minTy = Math.max(0, Math.floor(viewMinY / TILE_SIZE_PX));
  const maxTy = Math.min(maxTileIdx, Math.floor((viewMaxY - 1e-6) / TILE_SIZE_PX));

  const tiles: PropertyImageryTileSpec[] = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      if (tiles.length >= spec.maxTiles) break;
      const tileOriginX = tx * TILE_SIZE_PX;
      const tileOriginY = ty * TILE_SIZE_PX;
      tiles.push({
        url: formatArcGisTileUrl(params.tileUrlTemplate, chosenZoom, ty, tx),
        z: chosenZoom,
        x: tx,
        y: ty,
        leftPct: roundCoord(((tileOriginX - viewMinX) / spec.aspectWidth) * 100, 3),
        topPct: roundCoord(((tileOriginY - viewMinY) / spec.aspectHeight) * 100, 3),
        widthPct: roundCoord((TILE_SIZE_PX / spec.aspectWidth) * 100, 3),
        heightPct: roundCoord((TILE_SIZE_PX / spec.aspectHeight) * 100, 3),
      });
    }
  }

  if (tiles.length === 0) return null;

  // Project exact canonical parcel polygon rings into the SVG viewBox
  const parcelOutlineSvgPaths: string[] = [];
  if (usedParcelGeometry && normalizedGeom) {
    for (const poly of getPolygonsFromGeometry(normalizedGeom)) {
      const ringSubpaths: string[] = [];
      for (const ring of poly) {
        if (ring.length < 4) continue;
        const cmds: string[] = [];
        for (let i = 0; i < ring.length; i++) {
          const [lon, lat] = ring[i];
          const px = lngLatToWorldPixel(lon, lat, chosenZoom);
          const vx = roundCoord(px.x - viewMinX, 1);
          const vy = roundCoord(px.y - viewMinY, 1);
          cmds.push(`${i === 0 ? 'M' : 'L'}${vx} ${vy}`);
        }
        cmds.push('Z');
        ringSubpaths.push(cmds.join(' '));
      }
      if (ringSubpaths.length > 0) {
        parcelOutlineSvgPaths.push(ringSubpaths.join(' '));
      }
    }
  }

  // Project canonical centroid marker if valid coordinates are present
  let centroidMarker: { x: number; y: number } | null = null;
  if (isWithinDogis2025ImageryExtent(params.longitude, params.latitude)) {
    const cpx = lngLatToWorldPixel(
      params.longitude as number,
      params.latitude as number,
      chosenZoom
    );
    centroidMarker = {
      x: roundCoord(cpx.x - viewMinX, 1),
      y: roundCoord(cpx.y - viewMinY, 1),
    };
  } else {
    centroidMarker = {
      x: roundCoord(spec.aspectWidth / 2, 1),
      y: roundCoord(spec.aspectHeight / 2, 1),
    };
  }

  return {
    viewport: {
      aspectWidth: spec.aspectWidth,
      aspectHeight: spec.aspectHeight,
      zoom: chosenZoom,
      tiles,
      parcelOutlineSvgPaths,
      centroidMarker,
    },
    usedParcelGeometry,
  };
}
