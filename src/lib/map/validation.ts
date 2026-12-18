/**
 * Stage 20b.5 Map Explorer geographic validation, location-quality classification,
 * and strict query parsing.
 *
 * Pure TypeScript (no Prisma runtime imports) so both server endpoints and
 * offline unit tests can share identical validation rules.
 */

import type { EligiblePropertyFilterParams } from '@/lib/repositories/property-repository';
import { ALL_DISCOVERY_FILTER_KEYS } from '@/lib/properties/filter-helpers';
import {
  extractDiscoveryParamsFromSearchParams,
  parseDiscoveryFilterParams,
} from '@/lib/properties/discovery-query';
import { getScoreTierMinScore } from '@/lib/properties/discovery-constants';
import {
  assertAllowedQueryParams,
  ResearchValidationError,
} from '@/lib/research/constants';
import type { CompactPropertyScoreSummaryV2 } from '@/lib/scoring/v2';
import { getOmahaNeighborhoodBySlug } from './neighborhoods';
import type {
  LocationQuality,
  MapBoundingBox,
  MapQueryIncludeScope,
  MapQueryMode,
  MapScoreConfidenceFilter,
  MapScoreFreshnessFilter,
  MapScoreState,
  PropertyLocationClassification,
} from './types';

/** Default Omaha map center (downtown Omaha, NE). */
export const OMAHA_DEFAULT_CENTER = {
  lat: 41.2565,
  lon: -95.9345,
} as const;

export const OMAHA_DEFAULT_ZOOM = 11.5;

/**
 * Authoritative WGS84 (EPSG:4326) bounding envelope for valid Douglas County /
 * City of Omaha parcel coordinates (empirically verified: lat 41.1908..41.3828,
 * lon -96.2647..-95.8765, with conservative countywide buffer).
 */
export const OMAHA_PARCEL_VALID_EXTENT = {
  minLat: 41.15,
  maxLat: 41.45,
  minLon: -96.35,
  maxLon: -95.8,
} as const;

/**
 * Permitted Omaha viewport bounding box clamp for interactive panning/zooming.
 * Prevents global queries outside Douglas County while preserving smooth panning.
 */
export const OMAHA_VIEWPORT_MAX_BOUNDS: Readonly<MapBoundingBox> = {
  west: -96.45,
  south: 41.05,
  east: -95.75,
  north: 41.48,
} as const;

export const OMAHA_DEFAULT_BBOX: Readonly<MapBoundingBox> = {
  west: -96.28,
  south: 41.18,
  east: -95.87,
  north: 41.39,
} as const;

export const MIN_MAP_ZOOM = 8;
export const MAX_MAP_ZOOM = 22;
export const POINT_MODE_MIN_ZOOM = 14.5;
export const STREET_LEVEL_FORCE_POINTS_ZOOM = 15.5;
export const AUTO_POINTS_LOW_DENSITY_THRESHOLD = 150;
export const DEFAULT_MAP_POINT_LIMIT = 400;
export const MAX_MAP_POINT_LIMIT = 400;
export const DEFAULT_MAP_LIST_PAGE_SIZE = 25;
export const MAX_MAP_LIST_PAGE_SIZE = 50;
export const DEFAULT_STACK_PAGE_SIZE = 25;
export const MAX_STACK_PAGE_SIZE = 50;

export const PARCEL_LAYER_MIN_ZOOM = 15.5;
export const MAX_PARCEL_LAYER_POLYGONS = 500;
export const CODE_LAYER_MIN_ZOOM = 12.5;
export const MAX_CODE_LAYER_FEATURES = 1000;
export const HOTLINE_311_LAYER_MIN_ZOOM = 12.5;
export const MAX_HOTLINE_311_LAYER_FEATURES = 500;
export const MAX_TAX_SALE_LAYER_FEATURES = 500;

export const MAX_TAX_SALE_AMOUNT_FILTER_DOLLARS = 10_000_000;

const VALID_MAP_MODES = new Set<MapQueryMode>(['auto', 'clusters', 'points']);
const VALID_INCLUDE_SCOPES = new Set<MapQueryIncludeScope>(['all', 'map', 'list']);
const VALID_CONFIDENCE_FILTERS = new Set<MapScoreConfidenceFilter>([
  'HIGH',
  'MEDIUM',
  'LOW',
]);
const VALID_FRESHNESS_FILTERS = new Set<MapScoreFreshnessFilter>([
  'FRESH',
  'STALE_CAPPED',
]);

const STRICT_INT_RE = /^\d+$/;
const COORDINATE_KEY_RE = /^(-?\d+\.\d{1,6}),(-?\d+\.\d{1,6})$/;

/**
 * Exhaustive allowlist for `GET /api/map/properties`.
 * Explicitly excludes private/tenant keys (`userId`, `ownerId`, `role`, `savedOnly`, `includeNotes`).
 */
export const ALLOWED_MAP_PROPERTIES_QUERY_PARAMS = [
  ...ALL_DISCOVERY_FILTER_KEYS,
  'bbox',
  'zoom',
  'mode',
  'searchInBounds',
  'minScore',
  'confidence',
  'freshness',
  'taxSaleYear',
  'minTaxSaleAmount',
  'coordinateKey',
  'neighborhood',
  'page',
  'pageSize',
  'pointLimit',
  'include',
] as const;

export const ALLOWED_MAP_PARCELS_QUERY_PARAMS = [
  ...ALL_DISCOVERY_FILTER_KEYS,
  'bbox',
  'zoom',
  'minScore',
  'confidence',
  'freshness',
  'taxSaleYear',
  'minTaxSaleAmount',
  'neighborhood',
  'limit',
] as const;

export const ALLOWED_CODE_LAYER_QUERY_PARAMS = [
  'bbox',
  'zoom',
  'mode',
  'neighborhood',
  'limit',
] as const;

export const ALLOWED_311_LAYER_QUERY_PARAMS = [
  'bbox',
  'zoom',
  'conditionOnly',
  'neighborhood',
  'limit',
] as const;

export const ALLOWED_TAX_SALES_LAYER_QUERY_PARAMS = [
  'bbox',
  'zoom',
  'taxSaleYear',
  'minTaxSaleAmount',
  'neighborhood',
  'limit',
] as const;

export const ALLOWED_MAP_PREVIEW_QUERY_PARAMS = [
  'includeStack',
  'stackPage',
  'stackPageSize',
] as const;

/**
 * Formats valid WGS84 coordinates into a deterministic 6-decimal (~0.11m) stack key.
 */
export function formatCoordinateKey(latitude: number, longitude: number): string {
  return `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
}

/**
 * Validates that a (latitude, longitude) pair is finite, non-zero, unswapped,
 * and falls strictly inside the Douglas County / Omaha geographic extent.
 */
export function isValidOmahaCoordinate(
  latitude: number | null | undefined,
  longitude: number | null | undefined
): boolean {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    return false;
  }
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return false;
  }
  if (latitude === 0 && longitude === 0) {
    return false;
  }
  return (
    latitude >= OMAHA_PARCEL_VALID_EXTENT.minLat &&
    latitude <= OMAHA_PARCEL_VALID_EXTENT.maxLat &&
    longitude >= OMAHA_PARCEL_VALID_EXTENT.minLon &&
    longitude <= OMAHA_PARCEL_VALID_EXTENT.maxLon
  );
}

/**
 * Classifies a property's coordinate quality strictly from authoritative metadata.
 * Never fabricates coordinates or upgrades approximate points to parcel geometry.
 */
export function classifyPropertyLocation(input: {
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  hasParcelGeometry?: boolean;
  sourceKind?: 'PARCEL_GEOMETRY' | 'ADDRESS_POINT' | 'GEOCODE';
}): PropertyLocationClassification {
  const lat = input.latitude;
  const lon = input.longitude;
  const hasParcelGeometry = Boolean(input.hasParcelGeometry);

  if (!isValidOmahaCoordinate(lat, lon)) {
    return {
      isMappable: false,
      locationQuality: 'LOCATION_UNAVAILABLE',
      latitude: null,
      longitude: null,
      coordinateKey: null,
      hasParcelGeometry: false,
    };
  }

  const validLat = Number((lat as number).toFixed(6));
  const validLon = Number((lon as number).toFixed(6));

  let locationQuality: Exclude<LocationQuality, 'LOCATION_UNAVAILABLE'>;
  if (hasParcelGeometry) {
    locationQuality = 'VERIFIED_PARCEL_GEOMETRY';
  } else if (input.sourceKind === 'GEOCODE') {
    locationQuality = 'APPROXIMATE_GEOCODE';
  } else {
    locationQuality = 'AUTHORITATIVE_ADDRESS_POINT';
  }

  return {
    isMappable: true,
    locationQuality,
    latitude: validLat,
    longitude: validLon,
    coordinateKey: formatCoordinateKey(validLat, validLon),
    hasParcelGeometry,
  };
}

/**
 * Maps a fail-closed CompactPropertyScoreSummaryV2 into the 6-state accessible
 * map marker state without introducing any independent scoring logic.
 */
export function deriveMapScoreState(
  summary: CompactPropertyScoreSummaryV2
): MapScoreState {
  if (summary.status === 'UNSCORED') {
    return 'UNAVAILABLE';
  }
  if (summary.status !== 'SCORED') {
    return 'NOT_RANKED';
  }
  switch (summary.tier) {
    case 'HIGH_SIGNAL_CLUSTER':
      return 'HIGH';
    case 'MODERATE_SIGNAL_CLUSTER':
      return 'MODERATE';
    case 'MILD_SIGNAL_CLUSTER':
      return 'MILD';
    case 'LOW_CONTEXT_ONLY':
      return 'LOW';
    default:
      return 'NOT_RANKED';
  }
}

const SCORE_STATE_PRIORITY: Readonly<Record<MapScoreState, number>> = {
  HIGH: 5,
  MODERATE: 4,
  MILD: 3,
  LOW: 2,
  NOT_RANKED: 1,
  UNAVAILABLE: 0,
};

export function compareMapScoreStatesDesc(a: MapScoreState, b: MapScoreState): number {
  return SCORE_STATE_PRIORITY[b] - SCORE_STATE_PRIORITY[a];
}

/**
 * Deterministic zoom-scaled clustering grid step in WGS84 degrees.
 * Continues subdividing at street zoom (>= 14.5) so high-density viewports (>400
 * distinct coordinates) stay accurately clustered without silently omitting parcels.
 */
export function getClusterGridStepDegrees(zoom: number): number {
  if (zoom < 10.5) return 0.035;
  if (zoom < 11.5) return 0.02;
  if (zoom < 12.5) return 0.012;
  if (zoom < 13.5) return 0.006;
  if (zoom < 14.5) return 0.003;
  if (zoom < 15.5) return 0.0016;
  if (zoom < 16.5) return 0.0009;
  if (zoom < 17.5) return 0.00045;
  return 0.00025;
}

/**
 * Parses and validates a `west,south,east,north` WGS84 bounding box string,
 * clamping it safely to the Omaha / Douglas County envelope and flagging boxes
 * completely disjoint from Omaha.
 */
export function parseAndClampOmahaBbox(raw: string): {
  bbox: MapBoundingBox;
  bboxClamped: boolean;
  disjointFromOmaha: boolean;
} {
  const parts = raw.split(',').map((s) => s.trim());
  if (parts.length !== 4 || parts.some((p) => p === '')) {
    throw new ResearchValidationError(
      'Invalid bbox parameter. Expected "west,south,east,north" as four decimal numbers.'
    );
  }

  const [west, south, east, north] = parts.map((p) => Number(p));
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(north)
  ) {
    throw new ResearchValidationError(
      'Invalid bbox parameter. All four bounds must be finite decimal numbers.'
    );
  }

  if (west < -180 || east > 180 || south < -90 || north > 90) {
    throw new ResearchValidationError(
      'Invalid bbox parameter. Coordinates must be valid WGS84 latitude/longitude bounds.'
    );
  }

  if (west >= east || south >= north) {
    throw new ResearchValidationError(
      'Invalid bbox parameter. Expected west < east and south < north.'
    );
  }

  // Check if viewport does not intersect Omaha/Douglas County bounds at all
  const disjointFromOmaha =
    east < OMAHA_VIEWPORT_MAX_BOUNDS.west ||
    west > OMAHA_VIEWPORT_MAX_BOUNDS.east ||
    north < OMAHA_VIEWPORT_MAX_BOUNDS.south ||
    south > OMAHA_VIEWPORT_MAX_BOUNDS.north;

  if (disjointFromOmaha) {
    return {
      bbox: { west, south, east, north },
      bboxClamped: false,
      disjointFromOmaha: true,
    };
  }

  const clampedWest = Math.max(west, OMAHA_VIEWPORT_MAX_BOUNDS.west);
  const clampedSouth = Math.max(south, OMAHA_VIEWPORT_MAX_BOUNDS.south);
  const clampedEast = Math.min(east, OMAHA_VIEWPORT_MAX_BOUNDS.east);
  const clampedNorth = Math.min(north, OMAHA_VIEWPORT_MAX_BOUNDS.north);

  const bboxClamped =
    clampedWest !== west ||
    clampedSouth !== south ||
    clampedEast !== east ||
    clampedNorth !== north;

  return {
    bbox: {
      west: Number(clampedWest.toFixed(6)),
      south: Number(clampedSouth.toFixed(6)),
      east: Number(clampedEast.toFixed(6)),
      north: Number(clampedNorth.toFixed(6)),
    },
    bboxClamped,
    disjointFromOmaha: false,
  };
}

export function parseCoordinateKeyParam(
  raw: string
): { latitude: number; longitude: number; coordinateKey: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(COORDINATE_KEY_RE);
  if (!match) {
    throw new ResearchValidationError(
      'Invalid coordinateKey parameter. Expected "latitude,longitude" with up to 6 decimal places.'
    );
  }
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (!isValidOmahaCoordinate(lat, lon)) {
    throw new ResearchValidationError(
      'Invalid coordinateKey parameter. Coordinates must be inside the Omaha / Douglas County extent.'
    );
  }
  return {
    latitude: Number(lat.toFixed(6)),
    longitude: Number(lon.toFixed(6)),
    coordinateKey: formatCoordinateKey(lat, lon),
  };
}

export function assertNoDuplicateQueryParams(searchParams: URLSearchParams): void {
  const seen = new Set<string>();
  for (const key of searchParams.keys()) {
    if (seen.has(key)) {
      throw new ResearchValidationError(`Duplicate query parameter: ${key}.`);
    }
    seen.add(key);
  }
}

function parseStrictBoundedInt(
  raw: string | null,
  paramName: string,
  min: number,
  max: number,
  defaultValue: number
): number {
  if (raw === null || raw.trim() === '') return defaultValue;
  const trimmed = raw.trim();
  if (!STRICT_INT_RE.test(trimmed)) {
    throw new ResearchValidationError(
      `Invalid ${paramName}. Expected an integer between ${min} and ${max}.`
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new ResearchValidationError(
      `${paramName} must be an integer between ${min} and ${max}.`
    );
  }
  return parsed;
}

export interface MapExtendedFilterParams {
  minScore?: number;
  confidence?: MapScoreConfidenceFilter;
  freshness?: MapScoreFreshnessFilter;
  taxSaleYear?: string;
  minTaxSaleAmountDollars?: number;
  neighborhoodSlug?: string;
  coordinateKey?: {
    latitude: number;
    longitude: number;
    coordinateKey: string;
  };
}

export interface ParsedMapPropertiesQuery {
  discoveryFilters: EligiblePropertyFilterParams;
  mapFilters: MapExtendedFilterParams;
  bbox: MapBoundingBox;
  bboxClamped: boolean;
  disjointFromOmaha: boolean;
  searchInBounds: boolean;
  zoom: number;
  mode: MapQueryMode;
  include: MapQueryIncludeScope;
  page: number;
  pageSize: number;
  pointLimit: number;
}

/**
 * Strictly parses and validates all query parameters for `GET /api/map/properties`.
 * Reuses `parseDiscoveryFilterParams(..., { strict: true })` to guarantee 100%
 * filter parity with `/properties` and `/api/properties/export`.
 */
export function parseMapPropertiesQuery(
  searchParams: URLSearchParams,
  options?: { referenceDateIso?: string }
): ParsedMapPropertiesQuery {
  assertNoDuplicateQueryParams(searchParams);
  assertAllowedQueryParams(searchParams, ALLOWED_MAP_PROPERTIES_QUERY_PARAMS);

  const rawDiscovery = extractDiscoveryParamsFromSearchParams(searchParams);
  const { filters: discoveryFilters } = parseDiscoveryFilterParams(rawDiscovery, {
    strict: true,
    referenceDateIso: options?.referenceDateIso,
  });

  // Bbox + searchInBounds
  const rawBbox = searchParams.get('bbox');
  let bbox: MapBoundingBox = { ...OMAHA_DEFAULT_BBOX };
  let bboxClamped = false;
  let disjointFromOmaha = false;

  if (rawBbox !== null && rawBbox.trim() !== '') {
    const parsedBbox = parseAndClampOmahaBbox(rawBbox);
    bbox = parsedBbox.bbox;
    bboxClamped = parsedBbox.bboxClamped;
    disjointFromOmaha = parsedBbox.disjointFromOmaha;
  }

  const rawSearchInBounds = searchParams.get('searchInBounds');
  let searchInBounds: boolean;
  if (rawSearchInBounds === null || rawSearchInBounds.trim() === '') {
    searchInBounds = rawBbox !== null && rawBbox.trim() !== '';
  } else if (rawSearchInBounds === 'true') {
    searchInBounds = true;
  } else if (rawSearchInBounds === 'false') {
    searchInBounds = false;
  } else {
    throw new ResearchValidationError(
      'Invalid searchInBounds value. Expected "true" or "false".'
    );
  }

  // Zoom
  const rawZoom = searchParams.get('zoom');
  let zoom = OMAHA_DEFAULT_ZOOM;
  if (rawZoom !== null && rawZoom.trim() !== '') {
    const parsedZoom = Number(rawZoom.trim());
    if (!Number.isFinite(parsedZoom) || parsedZoom < MIN_MAP_ZOOM || parsedZoom > MAX_MAP_ZOOM) {
      throw new ResearchValidationError(
        `Invalid zoom parameter. Expected a number between ${MIN_MAP_ZOOM} and ${MAX_MAP_ZOOM}.`
      );
    }
    zoom = Number(parsedZoom.toFixed(2));
  }

  // Mode
  const rawMode = searchParams.get('mode');
  let mode: MapQueryMode = 'auto';
  if (rawMode !== null && rawMode.trim() !== '') {
    const trimmedMode = rawMode.trim() as MapQueryMode;
    if (!VALID_MAP_MODES.has(trimmedMode)) {
      throw new ResearchValidationError(
        'Invalid mode parameter. Allowed values: auto, clusters, points.'
      );
    }
    mode = trimmedMode;
  }

  // Include scope (allows fast sidebar-only pagination without re-clustering the map)
  const rawInclude = searchParams.get('include');
  let include: MapQueryIncludeScope = 'all';
  if (rawInclude !== null && rawInclude.trim() !== '') {
    const trimmedInclude = rawInclude.trim() as MapQueryIncludeScope;
    if (!VALID_INCLUDE_SCOPES.has(trimmedInclude)) {
      throw new ResearchValidationError(
        'Invalid include parameter. Allowed values: all, map, list.'
      );
    }
    include = trimmedInclude;
  }

  // Extended Map Filters (strictly additive on top of discoveryFilters)
  const mapFilters: MapExtendedFilterParams = {};

  const rawMinScore = searchParams.get('minScore');
  if (rawMinScore !== null && rawMinScore.trim() !== '') {
    const parsedMinScore = parseStrictBoundedInt(rawMinScore, 'minScore', 0, 100, 0);
    const tierMin = discoveryFilters.scoreTier
      ? getScoreTierMinScore(discoveryFilters.scoreTier)
      : 0;
    mapFilters.minScore = Math.max(parsedMinScore, tierMin);
  }

  const rawConfidence = searchParams.get('confidence');
  if (rawConfidence !== null && rawConfidence.trim() !== '') {
    const upper = rawConfidence.trim().toUpperCase() as MapScoreConfidenceFilter;
    if (!VALID_CONFIDENCE_FILTERS.has(upper)) {
      throw new ResearchValidationError(
        'Invalid confidence parameter. Allowed values: HIGH, MEDIUM, LOW.'
      );
    }
    mapFilters.confidence = upper;
  }

  const rawFreshness = searchParams.get('freshness');
  if (rawFreshness !== null && rawFreshness.trim() !== '') {
    const upper = rawFreshness.trim().toUpperCase() as MapScoreFreshnessFilter;
    if (!VALID_FRESHNESS_FILTERS.has(upper)) {
      throw new ResearchValidationError(
        'Invalid freshness parameter. Allowed values: FRESH, STALE_CAPPED.'
      );
    }
    mapFilters.freshness = upper;
  }

  const rawTaxSaleYear = searchParams.get('taxSaleYear');
  if (rawTaxSaleYear !== null && rawTaxSaleYear.trim() !== '') {
    const yearInt = parseStrictBoundedInt(rawTaxSaleYear, 'taxSaleYear', 2000, 2100, 2024);
    mapFilters.taxSaleYear = String(yearInt);
  }

  const rawMinTaxSaleAmount = searchParams.get('minTaxSaleAmount');
  if (rawMinTaxSaleAmount !== null && rawMinTaxSaleAmount.trim() !== '') {
    mapFilters.minTaxSaleAmountDollars = parseStrictBoundedInt(
      rawMinTaxSaleAmount,
      'minTaxSaleAmount',
      0,
      MAX_TAX_SALE_AMOUNT_FILTER_DOLLARS,
      0
    );
  }

  const rawCoordKey = searchParams.get('coordinateKey');
  if (rawCoordKey !== null && rawCoordKey.trim() !== '') {
    mapFilters.coordinateKey = parseCoordinateKeyParam(rawCoordKey);
  }

  const rawNeighborhood = searchParams.get('neighborhood');
  if (rawNeighborhood !== null && rawNeighborhood.trim() !== '') {
    const matched = getOmahaNeighborhoodBySlug(rawNeighborhood);
    if (!matched) {
      throw new ResearchValidationError(
        'Invalid neighborhood parameter. Must match an official City of Omaha registered neighborhood association.'
      );
    }
    mapFilters.neighborhoodSlug = matched.properties.slug;
  }

  // Pagination & point cap
  const page = parseStrictBoundedInt(
    searchParams.get('page'),
    'page',
    1,
    10_000,
    1
  );
  const pageSize = parseStrictBoundedInt(
    searchParams.get('pageSize'),
    'pageSize',
    1,
    MAX_MAP_LIST_PAGE_SIZE,
    DEFAULT_MAP_LIST_PAGE_SIZE
  );
  const pointLimit = parseStrictBoundedInt(
    searchParams.get('pointLimit'),
    'pointLimit',
    1,
    MAX_MAP_POINT_LIMIT,
    DEFAULT_MAP_POINT_LIMIT
  );

  return {
    discoveryFilters,
    mapFilters,
    bbox,
    bboxClamped,
    disjointFromOmaha,
    searchInBounds,
    zoom,
    mode,
    include,
    page,
    pageSize,
    pointLimit,
  };
}

export interface ParsedMapPreviewQuery {
  includeStack: boolean;
  stackPage: number;
  stackPageSize: number;
}

export function parseMapPreviewQuery(
  searchParams: URLSearchParams
): ParsedMapPreviewQuery {
  assertNoDuplicateQueryParams(searchParams);
  assertAllowedQueryParams(searchParams, ALLOWED_MAP_PREVIEW_QUERY_PARAMS);

  const rawIncludeStack = searchParams.get('includeStack');
  let includeStack = false;
  if (rawIncludeStack === 'true') {
    includeStack = true;
  } else if (rawIncludeStack !== null && rawIncludeStack !== '' && rawIncludeStack !== 'false') {
    throw new ResearchValidationError(
      'Invalid includeStack value. Expected "true" or "false".'
    );
  }

  const stackPage = parseStrictBoundedInt(
    searchParams.get('stackPage'),
    'stackPage',
    1,
    500,
    1
  );
  const stackPageSize = parseStrictBoundedInt(
    searchParams.get('stackPageSize'),
    'stackPageSize',
    1,
    MAX_STACK_PAGE_SIZE,
    DEFAULT_STACK_PAGE_SIZE
  );

  return { includeStack, stackPage, stackPageSize };
}

export interface ParsedMapParcelsQuery {
  discoveryFilters: EligiblePropertyFilterParams;
  mapFilters: MapExtendedFilterParams;
  bbox: MapBoundingBox;
  bboxClamped: boolean;
  disjointFromOmaha: boolean;
  zoom: number;
  limit: number;
}

export function parseMapParcelsQuery(
  searchParams: URLSearchParams,
  options?: { referenceDateIso?: string }
): ParsedMapParcelsQuery {
  assertNoDuplicateQueryParams(searchParams);
  assertAllowedQueryParams(searchParams, ALLOWED_MAP_PARCELS_QUERY_PARAMS);

  const rawDiscovery = extractDiscoveryParamsFromSearchParams(searchParams);
  const { filters: discoveryFilters } = parseDiscoveryFilterParams(rawDiscovery, {
    strict: true,
    referenceDateIso: options?.referenceDateIso,
  });

  const rawBbox = searchParams.get('bbox');
  let bbox: MapBoundingBox = { ...OMAHA_DEFAULT_BBOX };
  let bboxClamped = false;
  let disjointFromOmaha = false;
  if (rawBbox !== null && rawBbox.trim() !== '') {
    const parsedBbox = parseAndClampOmahaBbox(rawBbox);
    bbox = parsedBbox.bbox;
    bboxClamped = parsedBbox.bboxClamped;
    disjointFromOmaha = parsedBbox.disjointFromOmaha;
  }

  const rawZoom = searchParams.get('zoom');
  let zoom = OMAHA_DEFAULT_ZOOM;
  if (rawZoom !== null && rawZoom.trim() !== '') {
    const parsedZoom = Number(rawZoom.trim());
    if (!Number.isFinite(parsedZoom) || parsedZoom < MIN_MAP_ZOOM || parsedZoom > MAX_MAP_ZOOM) {
      throw new ResearchValidationError(
        `Invalid zoom parameter. Expected a number between ${MIN_MAP_ZOOM} and ${MAX_MAP_ZOOM}.`
      );
    }
    zoom = Number(parsedZoom.toFixed(2));
  }

  const mapFilters: MapExtendedFilterParams = {};
  const rawMinScore = searchParams.get('minScore');
  if (rawMinScore !== null && rawMinScore.trim() !== '') {
    const parsedMinScore = parseStrictBoundedInt(rawMinScore, 'minScore', 0, 100, 0);
    const tierMin = discoveryFilters.scoreTier
      ? getScoreTierMinScore(discoveryFilters.scoreTier)
      : 0;
    mapFilters.minScore = Math.max(parsedMinScore, tierMin);
  }
  const rawConfidence = searchParams.get('confidence');
  if (rawConfidence !== null && rawConfidence.trim() !== '') {
    const upper = rawConfidence.trim().toUpperCase() as MapScoreConfidenceFilter;
    if (!VALID_CONFIDENCE_FILTERS.has(upper)) {
      throw new ResearchValidationError(
        'Invalid confidence parameter. Allowed values: HIGH, MEDIUM, LOW.'
      );
    }
    mapFilters.confidence = upper;
  }
  const rawFreshness = searchParams.get('freshness');
  if (rawFreshness !== null && rawFreshness.trim() !== '') {
    const upper = rawFreshness.trim().toUpperCase() as MapScoreFreshnessFilter;
    if (!VALID_FRESHNESS_FILTERS.has(upper)) {
      throw new ResearchValidationError(
        'Invalid freshness parameter. Allowed values: FRESH, STALE_CAPPED.'
      );
    }
    mapFilters.freshness = upper;
  }
  const rawTaxSaleYear = searchParams.get('taxSaleYear');
  if (rawTaxSaleYear !== null && rawTaxSaleYear.trim() !== '') {
    mapFilters.taxSaleYear = String(
      parseStrictBoundedInt(rawTaxSaleYear, 'taxSaleYear', 2000, 2100, 2024)
    );
  }
  const rawMinTaxSaleAmount = searchParams.get('minTaxSaleAmount');
  if (rawMinTaxSaleAmount !== null && rawMinTaxSaleAmount.trim() !== '') {
    mapFilters.minTaxSaleAmountDollars = parseStrictBoundedInt(
      rawMinTaxSaleAmount,
      'minTaxSaleAmount',
      0,
      MAX_TAX_SALE_AMOUNT_FILTER_DOLLARS,
      0
    );
  }
  const rawNeighborhood = searchParams.get('neighborhood');
  if (rawNeighborhood !== null && rawNeighborhood.trim() !== '') {
    const matched = getOmahaNeighborhoodBySlug(rawNeighborhood);
    if (!matched) {
      throw new ResearchValidationError(
        'Invalid neighborhood parameter. Must match an official City of Omaha registered neighborhood association.'
      );
    }
    mapFilters.neighborhoodSlug = matched.properties.slug;
  }

  const limit = parseStrictBoundedInt(
    searchParams.get('limit'),
    'limit',
    1,
    MAX_PARCEL_LAYER_POLYGONS,
    MAX_PARCEL_LAYER_POLYGONS
  );

  return {
    discoveryFilters,
    mapFilters,
    bbox,
    bboxClamped,
    disjointFromOmaha,
    zoom,
    limit,
  };
}

function parseOverlayBboxZoomNeighborhood(searchParams: URLSearchParams) {
  const rawBbox = searchParams.get('bbox');
  let bbox: MapBoundingBox = { ...OMAHA_DEFAULT_BBOX };
  let disjointFromOmaha = false;
  if (rawBbox !== null && rawBbox.trim() !== '') {
    const parsedBbox = parseAndClampOmahaBbox(rawBbox);
    bbox = parsedBbox.bbox;
    disjointFromOmaha = parsedBbox.disjointFromOmaha;
  }

  const rawZoom = searchParams.get('zoom');
  let zoom = OMAHA_DEFAULT_ZOOM;
  if (rawZoom !== null && rawZoom.trim() !== '') {
    const parsedZoom = Number(rawZoom.trim());
    if (!Number.isFinite(parsedZoom) || parsedZoom < MIN_MAP_ZOOM || parsedZoom > MAX_MAP_ZOOM) {
      throw new ResearchValidationError(
        `Invalid zoom parameter. Expected a number between ${MIN_MAP_ZOOM} and ${MAX_MAP_ZOOM}.`
      );
    }
    zoom = Number(parsedZoom.toFixed(2));
  }

  let neighborhoodSlug: string | undefined;
  const rawNeighborhood = searchParams.get('neighborhood');
  if (rawNeighborhood !== null && rawNeighborhood.trim() !== '') {
    const matched = getOmahaNeighborhoodBySlug(rawNeighborhood);
    if (!matched) {
      throw new ResearchValidationError(
        'Invalid neighborhood parameter. Must match an official City of Omaha registered neighborhood association.'
      );
    }
    neighborhoodSlug = matched.properties.slug;
  }

  return { bbox, disjointFromOmaha, zoom, neighborhoodSlug };
}

export interface ParsedCodeEnforcementLayerQuery {
  bbox: MapBoundingBox;
  disjointFromOmaha: boolean;
  zoom: number;
  mode: 'all' | 'active' | 'historical';
  neighborhoodSlug?: string;
  limit: number;
}

export function parseCodeEnforcementLayerQuery(
  searchParams: URLSearchParams
): ParsedCodeEnforcementLayerQuery {
  assertNoDuplicateQueryParams(searchParams);
  assertAllowedQueryParams(searchParams, ALLOWED_CODE_LAYER_QUERY_PARAMS);

  const base = parseOverlayBboxZoomNeighborhood(searchParams);
  const rawMode = (searchParams.get('mode') ?? 'all').trim().toLowerCase();
  if (rawMode !== 'all' && rawMode !== 'active' && rawMode !== 'historical') {
    throw new ResearchValidationError(
      'Invalid mode parameter. Allowed values: all, active, historical.'
    );
  }
  const limit = parseStrictBoundedInt(
    searchParams.get('limit'),
    'limit',
    1,
    MAX_CODE_LAYER_FEATURES,
    MAX_CODE_LAYER_FEATURES
  );

  return { ...base, mode: rawMode, limit };
}

export interface ParsedUnverified311LayerQuery {
  bbox: MapBoundingBox;
  disjointFromOmaha: boolean;
  zoom: number;
  conditionOnly: boolean;
  neighborhoodSlug?: string;
  limit: number;
}

export function parseUnverified311LayerQuery(
  searchParams: URLSearchParams
): ParsedUnverified311LayerQuery {
  assertNoDuplicateQueryParams(searchParams);
  assertAllowedQueryParams(searchParams, ALLOWED_311_LAYER_QUERY_PARAMS);

  const base = parseOverlayBboxZoomNeighborhood(searchParams);
  const rawCond = searchParams.get('conditionOnly');
  let conditionOnly = true;
  if (rawCond === 'false') {
    conditionOnly = false;
  } else if (rawCond !== null && rawCond !== '' && rawCond !== 'true') {
    throw new ResearchValidationError(
      'Invalid conditionOnly parameter. Expected "true" or "false".'
    );
  }

  const limit = parseStrictBoundedInt(
    searchParams.get('limit'),
    'limit',
    1,
    MAX_HOTLINE_311_LAYER_FEATURES,
    MAX_HOTLINE_311_LAYER_FEATURES
  );

  return { ...base, conditionOnly, limit };
}

export interface ParsedTaxSalesLayerQuery {
  bbox: MapBoundingBox;
  disjointFromOmaha: boolean;
  zoom: number;
  taxSaleYear?: string;
  minTaxSaleAmountDollars?: number;
  neighborhoodSlug?: string;
  limit: number;
}

export function parseTaxSalesLayerQuery(
  searchParams: URLSearchParams
): ParsedTaxSalesLayerQuery {
  assertNoDuplicateQueryParams(searchParams);
  assertAllowedQueryParams(searchParams, ALLOWED_TAX_SALES_LAYER_QUERY_PARAMS);

  const base = parseOverlayBboxZoomNeighborhood(searchParams);

  let taxSaleYear: string | undefined;
  const rawYear = searchParams.get('taxSaleYear');
  if (rawYear !== null && rawYear.trim() !== '') {
    taxSaleYear = String(
      parseStrictBoundedInt(rawYear, 'taxSaleYear', 2000, 2100, 2024)
    );
  }

  let minTaxSaleAmountDollars: number | undefined;
  const rawAmt = searchParams.get('minTaxSaleAmount');
  if (rawAmt !== null && rawAmt.trim() !== '') {
    minTaxSaleAmountDollars = parseStrictBoundedInt(
      rawAmt,
      'minTaxSaleAmount',
      0,
      MAX_TAX_SALE_AMOUNT_FILTER_DOLLARS,
      0
    );
  }

  const limit = parseStrictBoundedInt(
    searchParams.get('limit'),
    'limit',
    1,
    MAX_TAX_SALE_LAYER_FEATURES,
    MAX_TAX_SALE_LAYER_FEATURES
  );

  return { ...base, taxSaleYear, minTaxSaleAmountDollars, limit };
}
