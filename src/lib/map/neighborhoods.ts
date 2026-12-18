/**
 * Verified City of Omaha Registered Neighborhood Associations boundary dataset.
 *
 * Source: City of Omaha Planning Department / Douglas-Omaha GIS (DOGIS)
 * ArcGIS Public Feature Service (`Omaha_Neighborhood_Associations_VIEW_ONLY`,
 * Item ID `c08bea52ec44446bba48e5f356829208`), filtered strictly to active
 * neighborhood associations (`STATUS = 'Production' AND TYPE = 'Neighborhood'`).
 *
 * Accuracy guardrails:
 * - Zero fabricated boundaries or invented neighborhood names.
 * - Never equates NebraskaMAP/CAMA appraisal neighborhood codes with geographic neighborhoods.
 * - All personal contact fields (emails, phone numbers, officer names) stripped.
 * - Uses exact polygon containment (including MultiPolygon and interior holes).
 */

import rawDataset from '@/data/omaha-neighborhoods.geojson.json';
import {
  isPointInPolygonalGeometry,
  type NormalizedPolygonalGeometry,
} from './geojson-utils';
import type { MapBoundingBox } from './types';

export interface OmahaNeighborhoodProperties {
  slug: string;
  objectId: number;
  name: string;
  type: string;
  status: string;
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface OmahaNeighborhoodFeature {
  type: 'Feature';
  id: string;
  properties: OmahaNeighborhoodProperties;
  geometry: NormalizedPolygonalGeometry;
}

export interface OmahaNeighborhoodDatasetMetadata {
  sourceName: string;
  sourceUrl: string;
  arcgisItemId: string;
  attribution: string;
  licenseNote: string;
  coverageNote: string;
  retrievedAt: string;
  featureCount: number;
}

export interface OmahaNeighborhoodOption {
  slug: string;
  name: string;
  bbox: MapBoundingBox;
}

interface RawNeighborhoodDataset {
  type: 'FeatureCollection';
  metadata: OmahaNeighborhoodDatasetMetadata;
  features: OmahaNeighborhoodFeature[];
}

const dataset = rawDataset as unknown as RawNeighborhoodDataset;

export const OMAHA_NEIGHBORHOOD_METADATA: Readonly<OmahaNeighborhoodDatasetMetadata> =
  dataset.metadata;

export const OMAHA_NEIGHBORHOOD_FEATURES: ReadonlyArray<OmahaNeighborhoodFeature> =
  dataset.features;

const NEIGHBORHOOD_BY_SLUG = new Map<string, OmahaNeighborhoodFeature>(
  dataset.features.map((f) => [f.properties.slug, f])
);

export const OMAHA_NEIGHBORHOOD_OPTIONS: ReadonlyArray<OmahaNeighborhoodOption> =
  dataset.features.map((f) => ({
    slug: f.properties.slug,
    name: f.properties.name,
    bbox: {
      west: f.properties.west,
      south: f.properties.south,
      east: f.properties.east,
      north: f.properties.north,
    },
  }));

/**
 * Resolves a verified active City of Omaha neighborhood association by exact slug.
 * Returns `null` for any unknown or fabricated neighborhood name.
 */
export function getOmahaNeighborhoodBySlug(
  slug: string | null | undefined
): OmahaNeighborhoodFeature | null {
  if (!slug || typeof slug !== 'string') return null;
  const key = slug.trim().toLowerCase();
  if (!key) return null;
  return NEIGHBORHOOD_BY_SLUG.get(key) ?? null;
}

export function getOmahaNeighborhoodBbox(
  feature: OmahaNeighborhoodFeature
): MapBoundingBox {
  return {
    west: feature.properties.west,
    south: feature.properties.south,
    east: feature.properties.east,
    north: feature.properties.north,
  };
}

/**
 * Returns the complete GeoJSON FeatureCollection for MapLibre boundary visualization.
 */
export function getOmahaNeighborhoodsFeatureCollection(): {
  type: 'FeatureCollection';
  metadata: OmahaNeighborhoodDatasetMetadata;
  features: OmahaNeighborhoodFeature[];
} {
  return {
    type: 'FeatureCollection',
    metadata: dataset.metadata,
    features: dataset.features,
  };
}

/**
 * Filters coordinate-bearing candidate records strictly to those whose WGS84 point
 * falls inside the verified neighborhood polygon (exact ray-casting containment).
 */
export function filterRecordsInsideNeighborhood<
  T extends { latitude: number | null; longitude: number | null }
>(records: T[], neighborhood: OmahaNeighborhoodFeature): T[] {
  const { west, south, east, north } = neighborhood.properties;
  const result: T[] = [];
  for (const rec of records) {
    if (rec.latitude === null || rec.longitude === null) continue;
    if (
      rec.longitude < west ||
      rec.longitude > east ||
      rec.latitude < south ||
      rec.latitude > north
    ) {
      continue;
    }
    if (isPointInPolygonalGeometry(rec.longitude, rec.latitude, neighborhood.geometry)) {
      result.push(rec);
    }
  }
  return result;
}
