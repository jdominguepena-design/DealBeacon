/**
 * Opt-In Douglas County GIS (DOGIS) Spring 2025 County Aerial Imagery Adapter.
 *
 * Legal & Licensing Gate (Stage 20b.5 Audit):
 * - Service: `https://dcgis.org/server/rest/services/2025_Douglas_County_NE_Imagery/MapServer`
 * - ArcGIS `iteminfo`: 1" orthoimagery of Douglas County NE captured by Eagleview
 *   between March 13-25, 2025 (`licenseInfo: ""`, `copyrightText: ""`, `TilesOnly,Tilemap`).
 * - Because public technical access (`HTTP 200` + CORS) does NOT constitute explicit
 *   written commercial web-app authorization for EagleView-captured county imagery,
 *   this adapter is **DISABLED BY DEFAULT** when `NEXT_PUBLIC_ENABLE_DOGIS_AERIAL`
 *   is unset. Only an explicit `NEXT_PUBLIC_ENABLE_DOGIS_AERIAL=true` enables it
 *   (controlling basemap, sidebar cards, preview drawer, and detail pages together).
 * - When explicitly enabled after written authorization:
 *   1. Direct browser tile display only — zero bulk downloading, zero server-side
 *      image caching/proxying, zero redistribution of downloaded tiles.
 *   2. Explicit attribution on every view: "County Aerial View — DOGIS, Spring 2025".
 *   3. Explicit "as-is" disclaimer — never represented as a street-facing photo,
 *      legal survey, appraisal, or evidence of current physical building condition.
 *   4. Strict canonical parcel matching — never falls back to neighboring parcels.
 */

import { resolveDogisAerialOverlayConfig } from '@/lib/map/basemap-config';
import { computeParcelAerialViewport } from './mercator-projection';
import type {
  PropertyImageryAdapter,
  PropertyImageryAsset,
  PropertyImageryProviderDescriptor,
  PropertyImageryResolveInput,
} from './types';

export const DOGIS_AERIAL_REQUIRED_LABEL =
  'County Aerial View — DOGIS, Spring 2025';

export const DOGIS_AERIAL_CAPTURED_DATE = '2025-03';
export const DOGIS_AERIAL_CAPTURED_PERIOD = 'Spring 2025 (Mar 13–25, 2025)';

export const DOGIS_AERIAL_USAGE_RESTRICTIONS =
  'Provided "as is" by Douglas County GIS (DOGIS) / City of Omaha for informational public mapping. Displayed directly from official public tiles without bulk downloading, permanent caching, or redistribution; not a legal survey or appraisal.';

export const DOGIS_AERIAL_DISCLAIMER =
  'Aerial orthophoto captured March 13–25, 2025 (DOGIS / Eagleview). This is not a street-facing photograph and does not verify current building condition, occupancy, or repairs.';

export const UNAVAILABLE_IMAGERY_DISCLAIMER =
  'Verified property-specific imagery is unavailable for this parcel. DealBeacon does not substitute neighboring properties or generate fictional photos.';

export function buildUnavailableImageryAsset(params: {
  propertyId: string;
  parcelId: string;
  reason: string;
  isMultiParcelStack?: boolean;
}): PropertyImageryAsset {
  return {
    status: 'UNAVAILABLE',
    propertyId: params.propertyId,
    parcelId: params.parcelId,
    provider: 'NONE',
    providerLabel: 'None',
    imageKind: 'NONE',
    label: 'No Verified Imagery Available',
    capturedDate: null,
    capturedPeriodLabel: null,
    attributionText: null,
    sourceUrl: null,
    usageRestrictions:
      'No external imagery loaded. Official Douglas County Assessor and Treasurer links remain available.',
    disclaimerText: UNAVAILABLE_IMAGERY_DISCLAIMER,
    matchMethod: 'UNAVAILABLE',
    matchConfidence: 'UNAVAILABLE',
    isParcelOutlineShown: false,
    isMultiParcelStack: Boolean(params.isMultiParcelStack),
    unavailableReason: params.reason,
    viewport: null,
  };
}

export const dogisCountyAerialAdapter: PropertyImageryAdapter = {
  providerId: 'DOGIS_COUNTY_AERIAL',
  providerLabel: 'Douglas County GIS (DOGIS)',
  imageKind: 'PARCEL_AERIAL_ORTHO',
  requiresPaidApiOrKey: false,

  describe(
    env: Record<string, string | undefined> = process.env
  ): PropertyImageryProviderDescriptor {
    const cfg = resolveDogisAerialOverlayConfig(env);
    return {
      providerId: 'DOGIS_COUNTY_AERIAL',
      providerLabel: 'Douglas County GIS (DOGIS)',
      imageKind: 'PARCEL_AERIAL_ORTHO',
      enabled: cfg.enabled,
      permissionsVerified: cfg.permissionsVerified,
      requiresPaidApiOrKey: false,
      disabledReason: cfg.enabled ? null : cfg.unavailableReason,
      attributionSummary: DOGIS_AERIAL_REQUIRED_LABEL,
    };
  },

  isEnabled(env: Record<string, string | undefined> = process.env): boolean {
    return resolveDogisAerialOverlayConfig(env).enabled;
  },

  resolve(
    input: PropertyImageryResolveInput,
    env: Record<string, string | undefined> = process.env
  ): PropertyImageryAsset {
    const cfg = resolveDogisAerialOverlayConfig(env);
    if (!cfg.enabled || !cfg.tileUrlTemplate) {
      return buildUnavailableImageryAsset({
        propertyId: input.propertyId,
        parcelId: input.parcelId,
        reason: cfg.unavailableReason,
        isMultiParcelStack: input.isMultiParcelStack,
      });
    }

    const preset = input.preset ?? 'preview';
    const computed = computeParcelAerialViewport({
      geometryGeoJson: input.geometryGeoJson,
      latitude: input.latitude,
      longitude: input.longitude,
      preset,
      tileUrlTemplate: cfg.tileUrlTemplate,
    });

    if (!computed) {
      return buildUnavailableImageryAsset({
        propertyId: input.propertyId,
        parcelId: input.parcelId,
        reason:
          'Canonical parcel geometry and verified Douglas County coordinates are unavailable or outside DOGIS 2025 imagery coverage.',
        isMultiParcelStack: input.isMultiParcelStack,
      });
    }

    const hasOutline = computed.viewport.parcelOutlineSvgPaths.length > 0;
    const matchMethod = computed.usedParcelGeometry
      ? 'CANONICAL_PARCEL_GEOMETRY'
      : 'CANONICAL_PARCEL_CENTROID';
    const matchConfidence = computed.usedParcelGeometry ? 'HIGH' : 'MEDIUM';

    return {
      status: 'AVAILABLE',
      propertyId: input.propertyId,
      parcelId: input.parcelId,
      provider: 'DOGIS_COUNTY_AERIAL',
      providerLabel: 'Douglas County GIS (DOGIS)',
      imageKind: 'PARCEL_AERIAL_ORTHO',
      label: DOGIS_AERIAL_REQUIRED_LABEL,
      capturedDate: DOGIS_AERIAL_CAPTURED_DATE,
      capturedPeriodLabel: DOGIS_AERIAL_CAPTURED_PERIOD,
      attributionText: DOGIS_AERIAL_REQUIRED_LABEL,
      sourceUrl: cfg.sourceInfoUrl,
      usageRestrictions: DOGIS_AERIAL_USAGE_RESTRICTIONS,
      disclaimerText: input.isMultiParcelStack
        ? `${DOGIS_AERIAL_DISCLAIMER} Multiple distinct parcels share this building footprint (condominium or multi-unit stack); aerial view depicts the shared structure footprint.`
        : DOGIS_AERIAL_DISCLAIMER,
      matchMethod,
      matchConfidence,
      isParcelOutlineShown: hasOutline,
      isMultiParcelStack: Boolean(input.isMultiParcelStack),
      unavailableReason: null,
      viewport: computed.viewport,
    };
  },
};
