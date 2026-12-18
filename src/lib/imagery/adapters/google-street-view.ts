/**
 * Optional Google Street View Adapter (DESIGN ONLY — DISABLED IN PHASE 4).
 *
 * Phase 4 Authorization Constraint:
 * - Strictly disabled; makes ZERO network calls, requires ZERO credentials, and
 *   incurs ZERO Google Maps Platform charges.
 * - Activation requires separate product & legal approval confirming:
 *   1. Approved Google Maps Platform billing budget & hard daily quota caps.
 *   2. Full compliance with Google Maps Platform Terms of Service (including
 *      required attribution/logo, non-caching rules, and map-display rules).
 *   3. Verification that UI labels never describe nearby Street View imagery as
 *      a verified photograph of the parcel's building or current condition.
 *
 * Future Parcel-Matching Specification:
 * 1. Call the free/low-cost Street View Metadata endpoint first (`source=outdoor`,
 *    `location={parcelLat},{parcelLon}`, `radius=35`) — never fetch imagery directly
 *    without a verified metadata pre-check.
 * 2. Verify `status === 'OK'`, non-null `pano_id`, and authoritative `date` (`YYYY-MM`).
 * 3. Evaluate `location` via `evaluateStreetCameraCandidate()` against
 *    `GOOGLE_STREET_VIEW_FUTURE_MATCH_POLICY`:
 *    - Panorama camera location must be `<= 35m` from the canonical parcel centroid.
 *    - Compute exact `heading = computeInitialBearingDegrees(panoLat, panoLon, parcelLat, parcelLon)`
 *      so the static panorama viewport points toward the parcel centroid (`fov=75`, `pitch=0`).
 *    - Reject indoor panoramas (`source=outdoor` required) and flag captures older
 *      than 5 years.
 * 4. Display strictly as:
 *    "Nearby Street-Level Imagery (Google Street View, <YYYY-MM>) — May Show Adjacent Structures or Obstructions"
 */

import { buildUnavailableImageryAsset } from '../dogis-aerial';
import type { StreetCameraMatchPolicy } from '../street-level-matching';
import type {
  PropertyImageryAdapter,
  PropertyImageryAsset,
  PropertyImageryProviderDescriptor,
  PropertyImageryResolveInput,
} from '../types';

export const GOOGLE_STREET_VIEW_DISABLED_REASON =
  'Google Street View adapter is design-only and strictly disabled in Stage 20b.5 Phase 4 (no paid API key configured, zero external requests).';

export const GOOGLE_STREET_VIEW_FUTURE_MATCH_POLICY: StreetCameraMatchPolicy = {
  maxCameraDistanceMeters: 35,
  maxBearingDeviationDegrees: 25,
  allowPanoramicHeadingCrop: true,
  recommendedMaxAgeYears: 5,
  displayLabelFormat:
    'Nearby Street-Level Imagery (Google Street View, {capturedDate}) — Approximate Street View',
};

export const googleStreetViewAdapter: PropertyImageryAdapter = {
  providerId: 'GOOGLE_STREET_VIEW',
  providerLabel: 'Google Street View (Disabled)',
  imageKind: 'STREET_LEVEL_CAMERA',
  requiresPaidApiOrKey: true,

  describe(): PropertyImageryProviderDescriptor {
    return {
      providerId: 'GOOGLE_STREET_VIEW',
      providerLabel: 'Google Street View (Disabled)',
      imageKind: 'STREET_LEVEL_CAMERA',
      enabled: false,
      permissionsVerified: false,
      requiresPaidApiOrKey: true,
      disabledReason: GOOGLE_STREET_VIEW_DISABLED_REASON,
      attributionSummary: 'Google Street View — disabled in Phase 4',
    };
  },

  isEnabled(): boolean {
    // Hard-disabled in Phase 4 regardless of environment variables.
    return false;
  },

  resolve(input: PropertyImageryResolveInput): PropertyImageryAsset {
    return buildUnavailableImageryAsset({
      propertyId: input.propertyId,
      parcelId: input.parcelId,
      reason: GOOGLE_STREET_VIEW_DISABLED_REASON,
      isMultiParcelStack: input.isMultiParcelStack,
    });
  },
};
