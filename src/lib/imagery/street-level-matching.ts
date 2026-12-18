/**
 * Street-level camera-to-parcel geometric matching primitives (Design Only).
 *
 * Used by the disabled Mapillary and Google Street View future adapters to document
 * and test exact geometric gating criteria before any street-level provider is
 * ever approved for activation.
 *
 * Key accuracy principle:
 * Even when a street camera is nearby and oriented toward a parcel centroid,
 * DealBeacon MUST NEVER label nearby street-camera imagery as a verified photo
 * of the property's building (due to trees, fences, parked vehicles, adjacent
 * narrow Omaha lots, and multi-unit facades).
 */

export interface StreetCameraMatchPolicy {
  /** Maximum horizontal distance in meters from street camera to parcel centroid */
  maxCameraDistanceMeters: number;
  /** Maximum angular difference (degrees) between camera compass angle and bearing to parcel */
  maxBearingDeviationDegrees: number;
  /** Whether panoramic (360°) captures may be rotated toward the computed parcel bearing */
  allowPanoramicHeadingCrop: boolean;
  /** Maximum capture age in years before flagging as stale street context */
  recommendedMaxAgeYears: number;
  /** Mandatory non-deceptive display label template */
  displayLabelFormat: string;
}

export interface StreetCameraCandidate {
  cameraLatitude: number;
  cameraLongitude: number;
  /** Compass heading in degrees [0, 360) clockwise from true north; null if unknown */
  compassAngleDegrees: number | null;
  isPanoramic: boolean;
  capturedAtIso: string | null;
}

export interface StreetCameraMatchEvaluation {
  eligible: boolean;
  distanceMeters: number;
  bearingToParcelDegrees: number;
  bearingDeltaDegrees: number | null;
  rejectionReason: string | null;
}

const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDegrees(rad: number): number {
  return (rad * 180) / Math.PI;
}

/**
 * Great-circle distance in meters between two WGS84 points.
 */
export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_METERS * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Initial compass bearing in degrees [0, 360) from point A (camera) toward point B (parcel).
 */
export function computeInitialBearingDegrees(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number
): number {
  const phi1 = toRadians(fromLat);
  const phi2 = toRadians(toLat);
  const lambda = toRadians(toLon - fromLon);
  const y = Math.sin(lambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(lambda);
  const raw = toDegrees(Math.atan2(y, x));
  return (raw + 360) % 360;
}

/**
 * Smallest unsigned angular difference in degrees [0, 180].
 */
export function computeAngularDeltaDegrees(a: number, b: number): number {
  const diff = Math.abs(((a % 360) + 360) % 360 - (((b % 360) + 360) % 360));
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Pure geometric evaluator for future street-level camera candidates.
 * Enforces distance, heading alignment, and capture date presence.
 */
export function evaluateStreetCameraCandidate(
  parcelLat: number,
  parcelLon: number,
  candidate: StreetCameraCandidate,
  policy: StreetCameraMatchPolicy
): StreetCameraMatchEvaluation {
  const distanceMeters = haversineDistanceMeters(
    candidate.cameraLatitude,
    candidate.cameraLongitude,
    parcelLat,
    parcelLon
  );
  const bearingToParcelDegrees = computeInitialBearingDegrees(
    candidate.cameraLatitude,
    candidate.cameraLongitude,
    parcelLat,
    parcelLon
  );

  if (distanceMeters > policy.maxCameraDistanceMeters) {
    return {
      eligible: false,
      distanceMeters: Math.round(distanceMeters * 10) / 10,
      bearingToParcelDegrees: Math.round(bearingToParcelDegrees * 10) / 10,
      bearingDeltaDegrees: null,
      rejectionReason: `Camera is ${Math.round(distanceMeters)}m from parcel centroid (exceeds ${policy.maxCameraDistanceMeters}m threshold).`,
    };
  }

  if (!candidate.capturedAtIso) {
    return {
      eligible: false,
      distanceMeters: Math.round(distanceMeters * 10) / 10,
      bearingToParcelDegrees: Math.round(bearingToParcelDegrees * 10) / 10,
      bearingDeltaDegrees: null,
      rejectionReason: 'Camera image is missing authoritative capture date metadata.',
    };
  }

  if (candidate.isPanoramic && policy.allowPanoramicHeadingCrop) {
    return {
      eligible: true,
      distanceMeters: Math.round(distanceMeters * 10) / 10,
      bearingToParcelDegrees: Math.round(bearingToParcelDegrees * 10) / 10,
      bearingDeltaDegrees: 0,
      rejectionReason: null,
    };
  }

  if (candidate.compassAngleDegrees === null || !Number.isFinite(candidate.compassAngleDegrees)) {
    return {
      eligible: false,
      distanceMeters: Math.round(distanceMeters * 10) / 10,
      bearingToParcelDegrees: Math.round(bearingToParcelDegrees * 10) / 10,
      bearingDeltaDegrees: null,
      rejectionReason: 'Non-panoramic street capture is missing compass heading metadata.',
    };
  }

  const delta = computeAngularDeltaDegrees(
    candidate.compassAngleDegrees,
    bearingToParcelDegrees
  );
  if (delta > policy.maxBearingDeviationDegrees) {
    return {
      eligible: false,
      distanceMeters: Math.round(distanceMeters * 10) / 10,
      bearingToParcelDegrees: Math.round(bearingToParcelDegrees * 10) / 10,
      bearingDeltaDegrees: Math.round(delta * 10) / 10,
      rejectionReason: `Camera heading diverges by ${Math.round(delta)}° from parcel centroid (max ${policy.maxBearingDeviationDegrees}°).`,
    };
  }

  return {
    eligible: true,
    distanceMeters: Math.round(distanceMeters * 10) / 10,
    bearingToParcelDegrees: Math.round(bearingToParcelDegrees * 10) / 10,
    bearingDeltaDegrees: Math.round(delta * 10) / 10,
    rejectionReason: null,
  };
}
