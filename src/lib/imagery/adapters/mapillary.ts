/**
 * Optional Mapillary Street-Level Imagery Adapter (DESIGN ONLY — DISABLED IN PHASE 4).
 *
 * Phase 4 Authorization Constraint:
 * - Strictly disabled; makes ZERO network calls, requires ZERO credentials, and
 *   incurs ZERO API usage or charges.
 * - Activation requires separate approval confirming:
 *   1. Mapillary API v4 access token & rate-limit budgeting.
 *   2. Compliance with CC BY-SA 4.0 attribution and Mapillary developer terms.
 *   3. Verification that UI labels never claim nearby street imagery is a verified
 *      photo of the parcel's building.
 *
 * Future Parcel-Matching Specification:
 * 1. Query Mapillary Graph API `/images` within a small bounding box around the
 *    canonical parcel centroid (`<= 35m` search radius).
 * 2. Request `id,captured_at,compass_angle,computed_compass_angle,geometry,is_pano,thumb_1024_url`.
 * 3. Evaluate each candidate via `evaluateStreetCameraCandidate()` against
 *    `MAPILLARY_FUTURE_MATCH_POLICY`:
 *    - Camera distance `<= 35m` from canonical parcel centroid.
 *    - Prefer `computed_compass_angle` over raw `compass_angle`; require heading
 *      within `±35°` of the initial bearing toward the parcel centroid (or use
 *      360° panorama viewport rotated to that exact bearing).
 *    - Require non-null `captured_at` timestamp; rank newest capture first while
 *      flagging captures older than 5 years.
 *    - Reject sequences with missing orientation or ambiguous cul-de-sac/alley angles.
 * 4. Display strictly as:
 *    "Nearby Street-Level View (Mapillary, <YYYY-MM>) — Approximate Camera Alignment"
 *    with explicit caveat that trees, parked vehicles, fences, or adjacent Omaha
 *    structures may partially or fully obscure the target parcel.
 */

import { buildUnavailableImageryAsset } from '../dogis-aerial';
import type { StreetCameraMatchPolicy } from '../street-level-matching';
import type {
  PropertyImageryAdapter,
  PropertyImageryAsset,
  PropertyImageryProviderDescriptor,
  PropertyImageryResolveInput,
} from '../types';

export const MAPILLARY_DISABLED_REASON =
  'Mapillary street-level imagery adapter is design-only and strictly disabled in Stage 20b.5 Phase 4 (no API key configured, zero external requests).';

export const MAPILLARY_FUTURE_MATCH_POLICY: StreetCameraMatchPolicy = {
  maxCameraDistanceMeters: 35,
  maxBearingDeviationDegrees: 35,
  allowPanoramicHeadingCrop: true,
  recommendedMaxAgeYears: 5,
  displayLabelFormat:
    'Nearby Street-Level View (Mapillary, {capturedDate}) — Approximate Camera Alignment',
};

export const mapillaryStreetAdapter: PropertyImageryAdapter = {
  providerId: 'MAPILLARY',
  providerLabel: 'Mapillary Street-Level (Disabled)',
  imageKind: 'STREET_LEVEL_CAMERA',
  requiresPaidApiOrKey: true,

  describe(): PropertyImageryProviderDescriptor {
    return {
      providerId: 'MAPILLARY',
      providerLabel: 'Mapillary Street-Level (Disabled)',
      imageKind: 'STREET_LEVEL_CAMERA',
      enabled: false,
      permissionsVerified: false,
      requiresPaidApiOrKey: true,
      disabledReason: MAPILLARY_DISABLED_REASON,
      attributionSummary: 'Mapillary (CC BY-SA 4.0) — disabled in Phase 4',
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
      reason: MAPILLARY_DISABLED_REASON,
      isMultiParcelStack: input.isMultiParcelStack,
    });
  },
};
