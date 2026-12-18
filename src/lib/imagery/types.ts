/**
 * Provider-agnostic Property Imagery Architecture (Stage 20b.5 Phase 4).
 *
 * Pure TypeScript contracts shared across server repositories, API DTOs,
 * and client preview components.
 *
 * Accuracy & Legal Principles:
 * - Every imagery asset is bound strictly to canonical `(propertyId, parcelId)`.
 * - Never scrapes Zillow, Redfin, Realtor.com, MLS, or Schneider Beacon.
 * - Never generates fictional/AI property photos or substitutes neighboring parcels.
 * - Never exposes private investor records or raw multi-kilobyte GeoJSON blobs.
 * - Explicitly distinguishes aerial orthophotos from street-level imagery and
 *   surfaces capture dates, attribution, usage restrictions, and match confidence.
 */

export type PropertyImageryProviderId =
  | 'DOGIS_COUNTY_AERIAL'
  | 'MAPILLARY'
  | 'GOOGLE_STREET_VIEW'
  | 'NONE';

export type PropertyImageKind =
  | 'PARCEL_AERIAL_ORTHO'
  | 'STREET_LEVEL_CAMERA'
  | 'NONE';

export type PropertyImageMatchMethod =
  | 'CANONICAL_PARCEL_GEOMETRY'
  | 'CANONICAL_PARCEL_CENTROID'
  | 'STREET_CAMERA_HEADING_MATCH'
  | 'UNAVAILABLE';

export type PropertyImageMatchConfidence =
  | 'HIGH'
  | 'MEDIUM'
  | 'LOW'
  | 'UNAVAILABLE';

export type PropertyImageryPreset = 'card' | 'preview' | 'detail';

/**
 * Direct-fetch tiled imagery tile positioned in percentage coordinates within
 * the responsive aspect-ratio preview frame. Browser loads official provider
 * tiles directly with zero server-side caching, proxying, or redistribution.
 */
export interface PropertyImageryTileSpec {
  url: string;
  z: number;
  x: number;
  y: number;
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

/**
 * Compact Web Mercator crop viewport + normalized SVG parcel outline overlay.
 * Replaces dozens of live WebGL map instances with a bounded 1–6 tile mosaic
 * and pixel-accurate canonical parcel polygon outline.
 */
export interface PropertyImageryViewportSpec {
  aspectWidth: number;
  aspectHeight: number;
  zoom: number;
  tiles: PropertyImageryTileSpec[];
  /**
   * Compact SVG path `d` strings in `(0..aspectWidth, 0..aspectHeight)` space,
   * one per polygon (exterior ring + any interior holes using `fill-rule="evenodd"`).
   */
  parcelOutlineSvgPaths: string[];
  /** Projected canonical parcel centroid in `(0..aspectWidth, 0..aspectHeight)` space */
  centroidMarker: { x: number; y: number } | null;
}

/**
 * Canonical property imagery resolution payload attached to map cards,
 * preview drawers, and full property detail views.
 */
export interface PropertyImageryAsset {
  status: 'AVAILABLE' | 'UNAVAILABLE';
  propertyId: string;
  parcelId: string;
  provider: PropertyImageryProviderId;
  providerLabel: string;
  imageKind: PropertyImageKind;
  /** Required display label (e.g. "County Aerial View — DOGIS, Spring 2025") */
  label: string;
  /** ISO-style capture date or YYYY-MM period when authoritatively known */
  capturedDate: string | null;
  /** Human-readable capture period (e.g. "Spring 2025 (Mar 13–25, 2025)") */
  capturedPeriodLabel: string | null;
  attributionText: string | null;
  sourceUrl: string | null;
  usageRestrictions: string;
  disclaimerText: string;
  matchMethod: PropertyImageMatchMethod;
  matchConfidence: PropertyImageMatchConfidence;
  isParcelOutlineShown: boolean;
  /** True when multiple distinct parcels share the same building/coordinate stack (e.g. condos) */
  isMultiParcelStack: boolean;
  unavailableReason: string | null;
  viewport: PropertyImageryViewportSpec | null;
}

export interface PropertyImageryResolveInput {
  propertyId: string;
  parcelId: string;
  latitude: number | null;
  longitude: number | null;
  geometryGeoJson?: unknown;
  preset?: PropertyImageryPreset;
  isMultiParcelStack?: boolean;
}

export interface PropertyImageryProviderDescriptor {
  providerId: PropertyImageryProviderId;
  providerLabel: string;
  imageKind: PropertyImageKind;
  enabled: boolean;
  permissionsVerified: boolean;
  requiresPaidApiOrKey: boolean;
  disabledReason: string | null;
  attributionSummary: string;
}

export interface PropertyImageryAdapter {
  readonly providerId: PropertyImageryProviderId;
  readonly providerLabel: string;
  readonly imageKind: PropertyImageKind;
  readonly requiresPaidApiOrKey: boolean;
  describe(env?: Record<string, string | undefined>): PropertyImageryProviderDescriptor;
  isEnabled(env?: Record<string, string | undefined>): boolean;
  resolve(
    input: PropertyImageryResolveInput,
    env?: Record<string, string | undefined>
  ): PropertyImageryAsset;
}
