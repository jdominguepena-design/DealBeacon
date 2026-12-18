/**
 * Shared Stage 20b.5 Map Explorer types and compact public-record DTOs.
 *
 * Pure TypeScript (no Prisma runtime or Node server imports) so both API
 * routes and future client map components share a single strict contract.
 *
 * Privacy guarantee: no type in this module may carry private investor data
 * (saved status, lead status, priority, private notes, or user/session IDs).
 */

import type { CodeEnforcementPublisherContext } from '@/types';
import type {
  PropertyAssessmentSummaryDTO,
  PropertyCodeEnforcementSummary,
  PaginationMeta,
  DisplayOwnerClassification,
} from '@/lib/repositories/property-repository';
import type {
  CompactPropertyScoreSummaryV2,
  ConfidenceLevelV2,
  ScoreCategoryV2,
  ScoreTierV2,
} from '@/lib/scoring/v2';
import type { PropertyImageryAsset } from '@/lib/imagery/types';

/**
 * Explicit location-quality classification derived strictly from authoritative
 * coordinate and parcel geometry provenance. Never fabricated.
 */
export type LocationQuality =
  | 'VERIFIED_PARCEL_GEOMETRY'
  | 'AUTHORITATIVE_ADDRESS_POINT'
  | 'APPROXIMATE_GEOCODE'
  | 'LOCATION_UNAVAILABLE';

export type MappableLocationQuality = Exclude<LocationQuality, 'LOCATION_UNAVAILABLE'>;

/**
 * Six-state accessible map marker classification strictly mirroring
 * Opportunity Scoring Engine v2 (zero independent scoring rules).
 */
export type MapScoreState =
  | 'HIGH'
  | 'MODERATE'
  | 'MILD'
  | 'LOW'
  | 'NOT_RANKED'
  | 'UNAVAILABLE';

export type MapScoreConfidenceFilter = 'HIGH' | 'MEDIUM' | 'LOW';
export type MapScoreFreshnessFilter = 'FRESH' | 'STALE_CAPPED';
export type MapQueryMode = 'auto' | 'clusters' | 'points';
export type MapQueryIncludeScope = 'all' | 'map' | 'list';

export interface MapBoundingBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface PropertyLocationClassification {
  isMappable: boolean;
  locationQuality: LocationQuality;
  latitude: number | null;
  longitude: number | null;
  /** Canonical 6-decimal "lat,lon" key for exact stacked-parcel grouping */
  coordinateKey: string | null;
  hasParcelGeometry: boolean;
}

/**
 * Compact map marker DTO for individual eligible Omaha parcels.
 * Omits full `scoreBreakdownJson`, full parcel polygon geometry, and all private investor data.
 */
export interface MapPropertyPointDTO {
  id: string;
  parcelId: string;
  address: string;
  hasAuthoritativeAddress: boolean;
  zip: string | null;
  propertyType: string;
  latitude: number;
  longitude: number;
  coordinateKey: string;
  /** True count of matching properties in the current scope sharing this exact coordinateKey */
  stackCount: number;
  locationQuality: MappableLocationQuality;
  hasParcelGeometry: boolean;
  scoreState: MapScoreState;
  /** 0..100 when scoreState is HIGH/MODERATE/MILD/LOW; null for NOT_RANKED or UNAVAILABLE */
  opportunityScore: number | null;
  scoreTier: ScoreTierV2 | null;
  scoreTierLabel: string | null;
  dataConfidence: ConfidenceLevelV2 | null;
  cappedByFreshness: boolean;
  totalAssessedValue: number | null;
  hasActiveCodeCase: boolean;
  hasTaxSaleRecord: boolean;
  hasUnverifiedConditionComplaint: boolean;
}

/**
 * Explicit stacked-coordinate summary preserving every distinct parcel sharing
 * identical coordinates (e.g., condominiums, townhomes, multi-parcel buildings)
 * without fabricating jittered coordinates.
 */
export interface MapCoordinateStackDTO {
  coordinateKey: string;
  latitude: number;
  longitude: number;
  /** Total matching parcels in scope at this exact coordinate (may exceed loaded sample) */
  totalCount: number;
  loadedCount: number;
  primaryAddress: string;
  highestScoreState: MapScoreState;
  highestOpportunityScore: number | null;
  samplePropertyIds: string[];
  sampleParcelIds: string[];
}

/**
 * Server-side grid cluster DTO returned when zoomed out or when viewport density
 * exceeds the bounded point marker cap.
 * Invariant: SUM(cluster.count) === summary.mappableCount across all clusters.
 */
export interface MapClusterDTO {
  clusterId: string;
  count: number;
  centroidLat: number;
  centroidLon: number;
  bounds: MapBoundingBox;
  /** Verified v2 eligible counts by score tier */
  highCount: number;
  moderateCount: number;
  mildCount: number;
  /** Remaining mappable parcels in this cluster (low 0-14, Not Ranked, or Score Unavailable) */
  otherCount: number;
  /** Highest fail-closed valid v2 eligible score >= 15 inside this cluster (null if none >= 15) */
  maxOpportunityScore: number | null;
}

/**
 * Compact synced list item for the split-view sidebar.
 * Mirrors public `/properties` discovery data with zero full JSONB payloads and zero private data.
 */
export interface MapListItemDTO {
  id: string;
  parcelId: string;
  address: string;
  hasAuthoritativeAddress: boolean;
  city: string;
  state: string;
  zip: string | null;
  propertyType: string;
  countyClass: string | null;
  yearBuilt: number | null;
  squareFeet: number | null;
  latitude: number | null;
  longitude: number | null;
  coordinateKey: string | null;
  locationQuality: LocationQuality;
  hasParcelGeometry: boolean;
  municipalJurisdiction: 'INSIDE_OMAHA';
  assessorUrl: string | null;
  treasurerUrl: string | null;
  hasTaxSaleRecord: boolean;
  taxSaleYears: string[];
  hasPropertyConditionComplaint: boolean;
  codeEnforcementSummary: PropertyCodeEnforcementSummary;
  assessmentSummary: PropertyAssessmentSummaryDTO | null;
  opportunityScoreSummary: CompactPropertyScoreSummaryV2;
  scoreState: MapScoreState;
  imagery: PropertyImageryAsset;
  owner: {
    ownerName: string | null;
    ownerClassification: DisplayOwnerClassification;
    isAbsentee: boolean | null;
    isCorporate: boolean;
    absenteeStatus: string | null;
    outOfStateStatus: string | null;
  } | null;
}

export interface MapPropertiesResponseDTO {
  mode: 'clusters' | 'points';
  viewport: {
    bbox: MapBoundingBox;
    zoom: number;
    searchInBounds: boolean;
    bboxClamped: boolean;
    disjointFromOmaha: boolean;
  };
  summary: {
    totalMatching: number;
    mappableCount: number;
    unmappableCount: number;
    returnedPointCount: number;
    returnedClusterCount: number;
    truncatedPoints: boolean;
    /** True when zoomed in (>= 14.5) and adaptive fine clustering is active so >400 properties are never omitted */
    adaptiveClusterActive: boolean;
    pointLimit: number;
    clusterGridDegrees: number | null;
  };
  clusters: MapClusterDTO[];
  points: MapPropertyPointDTO[];
  stacks: MapCoordinateStackDTO[];
  list: {
    items: MapListItemDTO[];
    meta: PaginationMeta;
  };
  codeEnforcementPublisherContext: CodeEnforcementPublisherContext | null;
  provenance: {
    jurisdiction: 'INSIDE_OMAHA';
    scoringVersion: string;
    publicDataOnly: true;
    disclaimers: string[];
  };
}

export interface MapPreviewFactorDTO {
  ruleId: string;
  category: ScoreCategoryV2;
  label: string;
  points: number;
  description: string;
  sourceName: string;
  evidenceId: string | null;
  authoritativeEventDate: string | null;
}

export interface MapStackedParcelSiblingDTO {
  id: string;
  parcelId: string;
  address: string;
  hasAuthoritativeAddress: boolean;
  propertyType: string;
  scoreState: MapScoreState;
  opportunityScore: number | null;
  scoreTier: ScoreTierV2 | null;
  totalAssessedValue: number | null;
  hasActiveCodeCase: boolean;
  hasTaxSaleRecord: boolean;
}

export type MapPropertyImageryPlaceholderDTO = PropertyImageryAsset;

/**
 * Public-data-only preview DTO returned by `GET /api/map/preview/[id]`.
 * Strictly excludes all private investor records (saved state, notes, lead status).
 */
export interface MapPropertyPreviewDTO {
  id: string;
  parcelId: string;
  address: string;
  hasAuthoritativeAddress: boolean;
  city: string;
  state: string;
  zip: string | null;
  propertyType: string;
  countyClass: string | null;
  yearBuilt: number | null;
  squareFeet: number | null;
  lotSizeSqFt: number | null;
  municipalJurisdiction: 'INSIDE_OMAHA';
  assessorUrl: string | null;
  treasurerUrl: string | null;
  location: PropertyLocationClassification;
  scoreState: MapScoreState;
  opportunityScoreSummary: CompactPropertyScoreSummaryV2;
  scoreExplanation: {
    topFactors: MapPreviewFactorDTO[];
    eligibilityReasons: string[];
    excludedSignalCount: number;
    limitations: string[];
  };
  signals: {
    codeEnforcementSummary: PropertyCodeEnforcementSummary;
    hasTaxSaleRecord: boolean;
    taxSaleYears: string[];
    latestTaxSaleObservedAt: string | null;
    taxSaleDisclaimer: string | null;
    unverifiedConditionComplaintCount: number;
    unverifiedComplaintDisclaimer: string;
  };
  assessmentSummary: PropertyAssessmentSummaryDTO | null;
  owner: {
    ownerName: string | null;
    ownerClassification: DisplayOwnerClassification;
    isAbsentee: boolean | null;
    isCorporate: boolean;
    absenteeStatus: string | null;
    outOfStateStatus: string | null;
  } | null;
  stack: {
    coordinateKey: string | null;
    totalParcelsAtCoordinate: number;
    hasMultipleParcels: boolean;
    siblings?: {
      items: MapStackedParcelSiblingDTO[];
      meta: PaginationMeta;
    };
  };
  imagery: PropertyImageryAsset;
  codeEnforcementPublisherContext: CodeEnforcementPublisherContext | null;
  provenance: {
    sourceName: string | null;
    sourceRecordId: string | null;
    ingestedAt: string | null;
    publicDataOnly: true;
  };
}

// ============================================================================
// Stage 20b.5 Phase 3 — Geographic Overlay Layer DTOs (Public Data Only)
// ============================================================================

export interface MapParcelPolygonFeatureProperties {
  id: string;
  parcelId: string;
  address: string;
  hasAuthoritativeAddress: boolean;
  propertyType: string;
  scoreState: MapScoreState;
  opportunityScore: number | null;
  totalAssessedValue: number | null;
  coordinateKey: string | null;
}

export interface MapParcelPolygonFeature {
  type: 'Feature';
  id: string;
  properties: MapParcelPolygonFeatureProperties;
  geometry:
    | { type: 'Polygon'; coordinates: number[][][] }
    | { type: 'MultiPolygon'; coordinates: number[][][][] };
}

export interface MapParcelsResponseDTO {
  zoomRequired: boolean;
  minZoom: number;
  zoom: number;
  bbox: MapBoundingBox;
  totalMatchingInViewport: number;
  returnedCount: number;
  truncated: boolean;
  maxPolygons: number;
  notice: string | null;
  featureCollection: {
    type: 'FeatureCollection';
    features: MapParcelPolygonFeature[];
  };
  provenance: {
    sourceName: string;
    jurisdiction: 'INSIDE_OMAHA';
    publicDataOnly: true;
  };
}

export type CodeEnforcementLayerCategory = 'ACTIVE_FEED' | 'HISTORICAL_OR_CLOSED';

export interface MapCodeEnforcementLayerFeatureDTO {
  id: string;
  propertyId: string;
  parcelId: string;
  address: string;
  latitude: number;
  longitude: number;
  coordinateKey: string;
  caseNumber: string;
  category: CodeEnforcementLayerCategory;
  violationType: string;
  caseType: string | null;
  status: string;
  enforcementStage: string | null;
  activeFeedStatus: string;
  isVacant: boolean;
  hasDemoOrder: boolean;
  openedDate: string | null;
  lastUpdatedSource: string | null;
  sourceName: string;
}

export interface MapCodeEnforcementClusterDTO {
  clusterId: string;
  count: number;
  activeCount: number;
  historicalCount: number;
  centroidLat: number;
  centroidLon: number;
  bounds: MapBoundingBox;
}

export interface MapCodeEnforcementLayerResponseDTO {
  zoomRequired: boolean;
  minZoom: number;
  mode: 'all' | 'active' | 'historical';
  displayMode: 'points' | 'clusters';
  bbox: MapBoundingBox;
  totalCasesInViewport: number;
  returnedCount: number;
  activeCount: number;
  historicalCount: number;
  truncated: boolean;
  maxFeatures: number;
  notice: string | null;
  clusters: MapCodeEnforcementClusterDTO[];
  features: MapCodeEnforcementLayerFeatureDTO[];
  publisherContext: CodeEnforcementPublisherContext | null;
  provenance: {
    sourceName: string;
    deduplicationBasis: string;
    disclaimer: string;
    publicDataOnly: true;
  };
}

export interface MapUnverified311FeatureDTO {
  id: string;
  requestId: string | null;
  propertyId: string | null;
  parcelId: string | null;
  address: string | null;
  latitude: number;
  longitude: number;
  locationQuality: 'LINKED_PARCEL_CENTROID' | 'APPROXIMATE_GEOCODE';
  reportCategory: string | null;
  problemType: string | null;
  status: string | null;
  reportedAt: string | null;
  isVerifiedViolation: false;
  scorePoints: 0;
  locationWarning: string;
}

export interface MapUnverified311LayerResponseDTO {
  zoomRequired: boolean;
  minZoom: number;
  bbox: MapBoundingBox;
  totalReportsInViewport: number;
  returnedCount: number;
  truncated: boolean;
  maxFeatures: number;
  features: MapUnverified311FeatureDTO[];
  provenance: {
    layerLabel: 'Unverified 311 Reports — 0 Score Points';
    sourceName: string;
    scoreContribution: 0;
    disclaimer: string;
    publicDataOnly: true;
  };
}

export interface MapTaxSaleLayerFeatureDTO {
  id: string;
  propertyId: string;
  parcelId: string;
  address: string;
  latitude: number;
  longitude: number;
  coordinateKey: string;
  taxYear: string;
  amountCents: number;
  amountFormatted: string;
  sourceName: string;
  observationStatus: string;
  lastObservedAt: string | null;
}

export interface MapTaxSalesLayerResponseDTO {
  bbox: MapBoundingBox;
  totalRecordsInViewport: number;
  returnedCount: number;
  truncated: boolean;
  maxFeatures: number;
  availableYears: string[];
  features: MapTaxSaleLayerFeatureDTO[];
  provenance: {
    sourceName: string;
    historicalDisclaimer: string;
    publicDataOnly: true;
  };
}
