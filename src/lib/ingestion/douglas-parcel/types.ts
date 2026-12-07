/**
 * TypeScript type definitions for Douglas County parcel ingestion.
 */

export interface DouglasParcelRawAttributes {
  OBJECTID: number;
  PIN: string;
  PROPERTY_A: string | null;
  HOUSE?: string | null;
  STREET_DIR?: string | null;
  STREET_NAM?: string | null;
  STREET_TYP?: string | null;
  APARTMENT?: string | null;
  PROP_CITY: string | null;
  PROP_ZIP: string | null;
  OWNER_NAME: string | null;
  ADDRESS1: string | null;
  ADDRESS2?: string | null;
  OWNER_CITY: string | null;
  OWNER_STAT: string | null;
  OWNER_ZIP: string | null;
  CLASS: string | null;
  DCAACCTYPE?: string | null;
  TAX_DIST?: string | null;
  NUMBLDGS?: number | null;
  BLDG_NUMB?: string | null;
  BLDG_SF?: number | null;
  BLDG_STORY?: number | null;
  BLDG_YRBLT?: number | null;
  BLDG_DESC?: string | null;
  QUALITY?: string | null;
  CONDITION?: string | null;
  ACRES?: number | null;
  SQ_FEET?: number | null;
  ASSESSOR?: string | null;
  TREASURER?: string | null;
  X_COORD?: number | null;
  Y_COORD?: number | null;
  SEC_TWN_RN?: string | null;
  ADDITION_N?: string | null;
  BLOCK?: string | null;
  LOT?: string | null;
  LEGAL1?: string | null;
  LEGAL2?: string | null;
  LEGAL3?: string | null;
  LEGAL4?: string | null;
}

export interface DouglasParcelPolygonGeometry {
  rings?: number[][][]; // [ [ [lon, lat], ... ] ]
}

export interface DouglasParcelFeature {
  attributes: DouglasParcelRawAttributes;
  geometry?: DouglasParcelPolygonGeometry;
}

export interface DouglasParcelEnvelope {
  minObjectId: number;
  maxObjectId: number;
  totalCount: number;
}

/**
 * Explicit Stage 19b estimated occupancy/absentee categories.
 * Classifications are ALWAYS algorithmic estimates from public mailing vs. situs records —
 * never verified occupancy claims.
 */
export type EstimatedAbsenteeStatus =
  | 'OWNER_OCCUPIED_ESTIMATED'
  | 'LIKELY_ABSENTEE_ESTIMATED'
  | 'UNKNOWN';

/**
 * Legacy pre-Stage-19b persisted enum strings retained strictly for read-side
 * backward compatibility until an approved Neon DEV backfill is executed.
 */
export type LegacyAbsenteeStatus = 'ABSENTEE' | 'OWNER_OCCUPIED';

export type AbsenteeStatus = EstimatedAbsenteeStatus;
export type StoredOrEstimatedAbsenteeStatus = EstimatedAbsenteeStatus | LegacyAbsenteeStatus;

export type AbsenteeEvaluationReasonCode =
  | 'EXACT_RESIDENTIAL_INDIVIDUAL_MATCH'
  | 'OUT_OF_STATE_MAILING'
  | 'DIFFERENT_CITY_MAILING'
  | 'DIFFERENT_STREET_MAILING'
  | 'DIFFERENT_UNIT_MAILING'
  | 'DISTANT_PO_BOX'
  | 'MISSING_SITUS_ADDRESS'
  | 'MISSING_MAILING_STREET'
  | 'INCOMPLETE_MAILING_CITY_OR_STATE'
  | 'CONFIDENTIAL_OR_UNKNOWN_MAILING'
  | 'GOVERNMENT_OR_PUBLIC_OWNER'
  | 'TRUST_OR_ESTATE_MATCH_AMBIGUOUS'
  | 'ENTITY_OR_CORPORATE_MATCH_AMBIGUOUS'
  | 'CARE_OF_LINE_MATCH_AMBIGUOUS'
  | 'NON_RESIDENTIAL_OR_UNIMPROVED_MATCH_AMBIGUOUS'
  | 'LOCAL_PO_BOX_AMBIGUOUS'
  | 'UNIT_MISMATCH_OR_PARTIAL_UNIT_AMBIGUOUS'
  | 'SIMILAR_ADDRESS_AMBIGUOUS'
  | 'ZIP_MISMATCH_ON_SAME_STREET_AMBIGUOUS';

export type OutOfStateStatus = 'OUT_OF_STATE' | 'IN_STATE' | 'UNKNOWN';
export type CorporateStatus = 'PROBABLE_CORPORATE_NAME' | 'INDIVIDUAL' | 'UNKNOWN';

export interface NormalizedMailingAddress {
  streetLine: string | null;
  careOfOrSupplementalLine: string | null;
  secondaryStreetLine: string | null;
  formattedMailingAddress: string;
  city: string;
  state: string;
  zip: string;
  isPoBox: boolean;
  hasCareOfLine: boolean;
  isConfidentialOrUnknown: boolean;
  isComplete: boolean;
  sourceLineUsed: 'ADDRESS2' | 'ADDRESS1_AND_ADDRESS2' | 'ADDRESS1_FALLBACK' | 'NONE';
}

export type GisFieldValueState = 'POPULATED' | 'ZERO_OR_NOT_APPLICABLE' | 'MISSING';

export interface AuthoritativeGisAttributes {
  buildingCount: number | null;
  buildingCountState: GisFieldValueState;
  stories: number | null;
  storiesState: GisFieldValueState;
  buildingDescription: string | null;
  buildingDescriptionState: GisFieldValueState;
  acres: number | null;
  acresState: GisFieldValueState;
  additionName: string | null;
  additionNameState: GisFieldValueState;
  taxDistrict: string | null;
  taxDistrictState: GisFieldValueState;
  sectionTownshipRange: string | null;
  sectionTownshipRangeState: GisFieldValueState;
  apartmentUnit: string | null;
  rawLegalLines: string[];
}

export interface NormalizedParcelRecord {
  parcelId: string; // PIN
  sourceObjectId: number;
  address: string;
  hasAuthoritativeAddress: boolean; // false when source PROPERTY_A was missing or blank
  city: string; // From PROP_CITY source attribute (not verified legal jurisdiction)
  rawPropCity: string | null;
  state: string;
  zip: string;
  propertyType: string; // Mapped conservatively (e.g. RESIDENTIAL, COMMERCIAL, etc.)
  countyClass: string | null; // Raw CLASS ('R', 'C', etc.)
  buildingDesc: string | null;
  yearBuilt: number | null;
  squareFeet: number | null;
  lotSizeSqFt: number | null;
  condition: string | null;
  quality: string | null;
  dcaAccountType: string | null;
  legalDescription: string | null;
  assessorUrl: string | null;
  treasurerUrl: string | null;
  latitude: number | null;
  longitude: number | null;
  geometryGeoJson: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  } | null;

  // Ownership evaluation
  ownerName: string;
  mailingAddress: string;
  mailingStreetLine?: string | null;
  mailingCareOfLine?: string | null;
  mailingCity: string;
  mailingState: string;
  mailingZip: string;
  absenteeStatus: AbsenteeStatus;
  absenteeReasonCode?: AbsenteeEvaluationReasonCode;
  isAbsentee: boolean;
  outOfStateStatus: OutOfStateStatus;
  isOutOfState: boolean;
  corporateStatus: CorporateStatus;
  isCorporate: boolean;
  ownershipEvaluationNotes: string[];

  // Structured Authoritative GIS Attributes (Stage 19b)
  gisAttributes?: AuthoritativeGisAttributes;

  // Spatial Boundary Classification & Provenance
  boundaryClassification?: {
    outcome: 'INSIDE_OMAHA' | 'OUTSIDE_OMAHA' | 'CROSSES_BOUNDARY' | 'UNRESOLVED';
    totalVertices: number;
    insideVertices: number;
    outsideVertices: number;
    centroidInsideBoundary: boolean;
    notes: string[];
  };

  // Snapshot metadata
  contentHash: string;
  sanitizedPayload: DouglasParcelRawAttributes & {
    centroid?: { lat: number; lon: number } | null;
  };
}

export interface ImportParcelsStats {
  runId: string;
  sourceName: string;
  fetched: number;
  inserted: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  
  // Spatial Classification Metrics
  insideOmaha: number;
  outsideOmahaSkipped: number;
  crossesBoundaryQuarantined: number;
  unresolvedQuarantined: number;
  quarantined: number;
  quarantinedRecords?: Array<{
    parcelId: string;
    address: string;
    outcome: string;
    reason: string;
  }>;
  failedRecords?: Array<{
    parcelId: string;
    sourceObjectId: number;
    error: string;
  }>;

  sourceMinObjectId?: number;
  sourceMaxObjectId?: number;
  totalInSource?: number;
  startAfterObjectId?: number;
  lastProcessedObjectId?: number;
  pageCount?: number;
  durationMs: number;
  errors: string[];
}
