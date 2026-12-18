/**
 * Pure GeoJSON geometry utilities for Stage 20b.5 Phase 3:
 * - RFC 7946 normalization of stored Douglas County ArcGIS parcel polygons
 *   (correctly handling multipart polygons and interior holes without altering vertices).
 * - Exact ray-casting point-in-polygon containment (supporting MultiPolygon & holes)
 *   for verified City of Omaha neighborhood boundary filtering.
 *
 * Pure TypeScript — zero database or browser runtime dependencies.
 */

export type GeoJsonPosition = [number, number];
export type GeoJsonRing = GeoJsonPosition[];

export interface NormalizedPolygonGeometry {
  type: 'Polygon';
  coordinates: GeoJsonRing[];
}

export interface NormalizedMultiPolygonGeometry {
  type: 'MultiPolygon';
  coordinates: GeoJsonRing[][];
}

export type NormalizedPolygonalGeometry =
  | NormalizedPolygonGeometry
  | NormalizedMultiPolygonGeometry;

/**
 * Computes twice the signed planar area of a linear ring via Green's theorem.
 * Positive => counter-clockwise (RFC 7946 exterior ring).
 * Negative => clockwise (RFC 7946 interior hole / ArcGIS exterior ring).
 */
export function computeSignedRingArea2(ring: GeoJsonRing): number {
  let area2 = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    area2 += x0 * y1 - x1 * y0;
  }
  return area2;
}

/**
 * Exact ray-casting point-in-ring test (inclusive of vertices and boundary segments).
 */
export function isPointInRing(
  lon: number,
  lat: number,
  ring: GeoJsonRing
): boolean {
  if (ring.length < 4) return false;
  let inside = false;

  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    // Check exact colinear segment inclusion (handles parcel centroids lying on shared border)
    const cross = (lat - yi) * (xj - xi) - (lon - xi) * (yj - yi);
    if (Math.abs(cross) < 1e-12) {
      const minX = Math.min(xi, xj) - 1e-12;
      const maxX = Math.max(xi, xj) + 1e-12;
      const minY = Math.min(yi, yj) - 1e-12;
      const maxY = Math.max(yi, yj) + 1e-12;
      if (lon >= minX && lon <= maxX && lat >= minY && lat <= maxY) {
        return true;
      }
    }

    const intersects =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }

  return inside;
}

/**
 * Exact point-in-polygon containment supporting GeoJSON Polygon, MultiPolygon,
 * and interior holes (a point inside a hole is NOT inside the polygon).
 */
export function isPointInPolygonalGeometry(
  lon: number,
  lat: number,
  geometry: NormalizedPolygonalGeometry | { type: string; coordinates: any }
): boolean {
  if (!geometry || !Array.isArray(geometry.coordinates)) return false;

  const checkSinglePolygon = (rings: GeoJsonRing[]): boolean => {
    if (!Array.isArray(rings) || rings.length === 0) return false;
    // Must be inside exterior ring (rings[0])
    if (!isPointInRing(lon, lat, rings[0])) return false;
    // Must NOT be strictly inside any interior hole (rings[1..n])
    for (let h = 1; h < rings.length; h++) {
      if (isPointInRing(lon, lat, rings[h])) {
        return false;
      }
    }
    return true;
  };

  if (geometry.type === 'Polygon') {
    return checkSinglePolygon(geometry.coordinates as GeoJsonRing[]);
  }
  if (geometry.type === 'MultiPolygon') {
    for (const poly of geometry.coordinates as GeoJsonRing[][]) {
      if (checkSinglePolygon(poly)) return true;
    }
    return false;
  }
  return false;
}

function sanitizeRing(rawRing: unknown): GeoJsonRing | null {
  if (!Array.isArray(rawRing) || rawRing.length < 3) return null;
  const pts: GeoJsonRing = [];
  for (const pt of rawRing) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const lon = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    pts.push([lon, lat]);
  }
  if (pts.length < 3) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    pts.push([first[0], first[1]]);
  }
  if (pts.length < 4) return null;
  const absArea = Math.abs(computeSignedRingArea2(pts));
  if (absArea < 1e-14) return null;
  return pts;
}

function ensureWinding(ring: GeoJsonRing, wantCcw: boolean): GeoJsonRing {
  const area2 = computeSignedRingArea2(ring);
  const isCcw = area2 > 0;
  if (isCcw === wantCcw) return ring;
  return [...ring].reverse();
}

function ringBbox(ring: GeoJsonRing): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function bboxContains(
  outer: [number, number, number, number],
  inner: [number, number, number, number]
): boolean {
  return (
    outer[0] <= inner[0] + 1e-10 &&
    outer[1] <= inner[1] + 1e-10 &&
    outer[2] >= inner[2] - 1e-10 &&
    outer[3] >= inner[3] - 1e-10
  );
}

/**
 * Normalizes a stored `properties.geometryGeoJson` payload into valid RFC 7946
 * `Polygon` or `MultiPolygon` geometry:
 * - Preserves exact source vertices (zero fabrication or simplification).
 * - Correctly separates multiple disconnected exterior rings (ArcGIS multipart parcels)
 *   into `MultiPolygon` rather than treating secondary exteriors as holes.
 * - Correctly attaches interior holes to their smallest enclosing exterior ring
 *   and enforces RFC 7946 winding (CCW exterior, CW holes).
 */
export function normalizeStoredParcelGeometry(
  rawGeoJson: unknown
): NormalizedPolygonalGeometry | null {
  if (!rawGeoJson || typeof rawGeoJson !== 'object') return null;
  const obj = rawGeoJson as { type?: unknown; coordinates?: unknown };

  const allRawRings: unknown[] = [];
  if (obj.type === 'Polygon' && Array.isArray(obj.coordinates)) {
    for (const ring of obj.coordinates) allRawRings.push(ring);
  } else if (obj.type === 'MultiPolygon' && Array.isArray(obj.coordinates)) {
    for (const poly of obj.coordinates) {
      if (Array.isArray(poly)) {
        for (const ring of poly) allRawRings.push(ring);
      }
    }
  } else {
    return null;
  }

  const rings: Array<{
    coords: GeoJsonRing;
    absArea: number;
    bbox: [number, number, number, number];
  }> = [];

  for (const r of allRawRings) {
    const clean = sanitizeRing(r);
    if (!clean) continue;
    rings.push({
      coords: clean,
      absArea: Math.abs(computeSignedRingArea2(clean)),
      bbox: ringBbox(clean),
    });
  }

  if (rings.length === 0) return null;

  // Fast path for the 99%+ single-ring parcel polygons
  if (rings.length === 1) {
    return {
      type: 'Polygon',
      coordinates: [ensureWinding(rings[0].coords, true)],
    };
  }

  // Sort rings largest-area-first so enclosing containers always precede inner rings
  rings.sort((a, b) => b.absArea - a.absArea);

  const parentIndex = new Array<number>(rings.length).fill(-1);
  const depth = new Array<number>(rings.length).fill(0);

  for (let i = 0; i < rings.length; i++) {
    const testPt = rings[i].coords[0];
    // Find the smallest-area ring j < i that strictly contains ring i
    let bestParent = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (!bboxContains(rings[j].bbox, rings[i].bbox)) continue;
      if (isPointInRing(testPt[0], testPt[1], rings[j].coords)) {
        bestParent = j;
        break; // rings sorted descending by area, so highest j < i is smallest enclosing ring
      }
    }
    parentIndex[i] = bestParent;
    depth[i] = bestParent === -1 ? 0 : depth[bestParent] + 1;
  }

  // Even depth (0, 2, ...) => exterior polygon; odd depth (1, 3, ...) => hole of parent
  const polygonsByExteriorIdx = new Map<number, GeoJsonRing[]>();
  for (let i = 0; i < rings.length; i++) {
    if (depth[i] % 2 === 0) {
      polygonsByExteriorIdx.set(i, [ensureWinding(rings[i].coords, true)]);
    }
  }

  for (let i = 0; i < rings.length; i++) {
    if (depth[i] % 2 === 1) {
      const pIdx = parentIndex[i];
      const host = polygonsByExteriorIdx.get(pIdx);
      if (host) {
        host.push(ensureWinding(rings[i].coords, false));
      }
    }
  }

  const polygons = Array.from(polygonsByExteriorIdx.values());
  if (polygons.length === 0) return null;
  if (polygons.length === 1) {
    return {
      type: 'Polygon',
      coordinates: polygons[0],
    };
  }
  return {
    type: 'MultiPolygon',
    coordinates: polygons,
  };
}
