/**
 * Typed domain models for NebraskaMAP Statewide Parcels enrichment,
 * normalization, provenance tracking, dry-run planning, and UI DTOs.
 */

export interface NebraskaMapRawAttributes {
  OBJECTID: number;
  County_ID?: string | null;
  Parcel_ID?: string | null;
  Total_Assessed_Value?: number | null;
  Land_Value?: number | null;
  Improvements_Value?: number | null;
  Other_Impr_Value?: number | null;
  Ag_Land_Value?: number | null;
  RCN?: number | null;
  Sales_Date?: number | null; // Epoch milliseconds UTC
  Sales_Value?: number | null;
  Sale_Useability?: string | null;
  Source_Document?: string | null;
  School_District?: string | null;
  School_District_Name?: string | null;
  TAXDIST?: string | null;
  Zoning?: string | null;
  Classification_Code?: string | null;
  Neighborhood?: string | null;
  CAMAUpdate?: number | null; // Epoch milliseconds UTC
  ShapeUpdate?: number | null; // Epoch milliseconds UTC
  // Disallowed / ignored upstream fields retained optional for test safety assertions
  Parcel_URL?: string | null;
  State_PID?: string | null;
  Ownership_Type?: string | null;
  BuildingYear?: string | null;
  ImpSF?: number | null;
}

export interface NebraskaMapFeature {
  attributes: NebraskaMapRawAttributes;
}

export interface NebraskaMapPageResult {
  features: NebraskaMapFeature[];
  exceededTransferLimit: boolean;
  maxObjectId: number | null;
}

export type ValuationState =
  | 'ASSESSED_POSITIVE'
  | 'ZERO_ASSESSED_OR_EXEMPT'
  | 'UNAVAILABLE';

export type TransferDateStatus =
  | 'VALID'
  | 'QUARANTINED_FUTURE_OR_POST_SNAPSHOT'
  | 'QUARANTINED_PRE_1900'
  | 'MISSING';

export type ConsiderationStatus =
  | 'POSITIVE_SINGLE_PARCEL'
  | 'NOMINAL_UNDER_100'
  | 'MULTI_PARCEL_COMBINED_UNALLOCATED'
  | 'ZERO_OR_NON_MONETARY'
  | 'UNAVAILABLE';

export type InstrumentReferenceFormat =
  | 'TEN_DIGIT_YYYY_INSTRUMENT'
  | 'LEGACY_NUMERIC_REF'
  | 'OTHER';

export type RejectReasonCode =
  | 'REJECT_NON_DOUGLAS_COUNTY'
  | 'REJECT_BLANK_PIN'
  | 'REJECT_INVALID_PIN_FORMAT'
  | 'REJECT_MISSING_EFFECTIVE_DATE'
  | 'REJECT_DUPLICATE_SOURCE_PIN';

export interface NormalizedNebraskaMapSnapshot {
  sourceName: 'NEBRASKAMAP_STATEWIDE_PARCELS';
  sourceObjectId: number;
  sourceParcelId: string; // Exact 10-digit PIN preserving leading zeros
  countyId: '055';
  assessmentEffectiveDate: Date;
  assessmentEffectiveDateIso: string; // YYYY-MM-DD
  shapeUpdateDate: Date | null;
  shapeUpdateDateIso: string | null;
  assessmentYear: number;
  sourcePublishedAt: Date | null;
  extractedAt: Date;

  // Assessed Valuations (strictly statutory assessed values, never market values)
  totalAssessedValue: number | null;
  landAssessedValue: number | null;
  improvementsAssessedValue: number | null;
  otherImprovementsValue: number | null;
  agLandValue: number | null;
  replacementCostNew: number | null;
  valuationState: ValuationState;
  valuationSumMatches: boolean | null;
  valuationSumDelta: number | null;

  // Recorded Transfer Reference (never labeled verified deed or arm's-length market sale)
  recordedTransferDate: Date | null;
  recordedTransferDateIso: string | null;
  rawRecordedTransferDate: string | null;
  transferDateStatus: TransferDateStatus;
  /** Single-parcel consideration only; NULL when $0, missing, or shared multi-parcel instrument */
  recordedConsideration: number | null;
  /** Combined instrument consideration when shared across multiple parcels (never attributed to one parcel) */
  sharedInstrumentConsideration: number | null;
  considerationStatus: ConsiderationStatus;
  instrumentReference: string | null;
  instrumentReferenceFormat: InstrumentReferenceFormat | null;
  isMultiParcelInstrument: boolean;
  sharedInstrumentParcelCount: number | null;
  saleUseabilityCode: string | null;
  armsLengthVerified: false;

  // Jurisdiction & Raw CAMA Context
  schoolDistrictCode: string | null;
  schoolDistrictName: string | null;
  taxDistrictCode: string | null;
  zoningCode: string | null;
  classificationCode: string | null;
  neighborhoodCode: string | null;

  // Provenance, Data Quality & Versioning
  dataQualityFlags: string[];
  quarantineReason: string | null;
  contentSha256: string;
  sourceVersionKey: string;
  sanitizedSourcePayload: Record<string, unknown>;
}

export interface RejectedNebraskaMapRecord {
  sourceObjectId: number | null;
  rawParcelId: string | null;
  rawCountyId: string | null;
  reasonCode: RejectReasonCode;
  detail: string;
}

export interface NormalizationOutcome {
  ok: boolean;
  snapshot?: NormalizedNebraskaMapSnapshot;
  rejected?: RejectedNebraskaMapRecord;
}

export interface OfficialInstrumentLookup {
  instrumentReference: string;
  format: InstrumentReferenceFormat;
  label: 'Recorded Instrument Reference';
  portalUrl: string;
  portalLabel: string;
  secondaryPortalUrl?: string;
  secondaryPortalLabel?: string;
  accessDisclosure: string;
}

/**
 * Serializable Property Profile DTO for Assessment & Recorded Transfer display.
 * Designed so zero-assessed, unmatched, multi-parcel, and quarantined states
 * are always rendered honestly without fabricated values or misleading per-parcel prices.
 */
export interface PropertyAssessmentTransferDTO {
  snapshotId: string | null;
  sourceName: string;
  sourceLabel: string;
  sourceParcelId: string;
  assessmentEffectiveDate: string; // ISO YYYY-MM-DD
  shapeUpdateDate: string | null;
  assessmentYear: number;
  sourcePublishedAt: string | null;
  extractedAt: string; // ISO timestamp
  snapshotRevision: number;
  historicalSnapshotCount: number; // Explicitly prevents inventing history from 1 snapshot
  sourceVersionKey: string;

  // Assessed Valuations
  totalAssessedValue: number | null;
  landAssessedValue: number | null;
  improvementsAssessedValue: number | null;
  otherImprovementsValue: number | null;
  agLandValue: number | null;
  replacementCostNew: number | null;
  valuationState: ValuationState;
  valuationSumMatches: boolean | null;

  // Recorded Transfer & Instrument Reference
  recordedTransferDate: string | null;
  rawRecordedTransferDate: string | null;
  transferDateStatus: TransferDateStatus;
  recordedConsideration: number | null;
  sharedInstrumentConsideration: number | null;
  considerationStatus: ConsiderationStatus;
  instrumentReference: string | null;
  instrumentReferenceFormat: InstrumentReferenceFormat | null;
  isMultiParcelInstrument: boolean;
  sharedInstrumentParcelCount: number | null;
  saleUseabilityCode: string | null;
  armsLengthVerified: boolean;

  // School District & Context
  schoolDistrictCode: string | null;
  schoolDistrictName: string | null;
  taxDistrictCode: string | null;

  // Provenance & Flags
  dataQualityFlags: string[];
  quarantineReason: string | null;
}

export interface NebraskaMapImportOptions {
  /** Strictly defaults to true (0 DB writes). */
  dryRun?: boolean;
  /** Must be explicitly true AND paired with confirmLive token for any DB write. */
  executeLive?: boolean;
  confirmLive?: string;
  /** Restricts matching to eligible INSIDE_OMAHA parcels (default: true). */
  insideOmahaOnly?: boolean;
  /** Optional upper bound for controlled pilot runs (e.g. 100). */
  limit?: number;
  /** Optional explicit allowlist of 10-digit PINs for representative stratified pilot runs. */
  targetParcelIds?: string[];
  /** Optional exclusion list of 10-digit PINs (e.g. skip previously imported pilot parcels when sampling). */
  excludeParcelIds?: string[];
  /** Optional keyset resume cursor (`OBJECTID > startAfterObjectId`). */
  startAfterObjectId?: number;
  /** Optional batch size for atomic writes (default 250, max 500). */
  batchSize?: number;
  /** Optional pre-fetched raw features (used for offline testing or cached dry-run analysis). */
  prefetchedFeatures?: NebraskaMapFeature[];
  /** Reference "today" ISO date (YYYY-MM-DD) for deterministic date-anomaly validation. */
  referenceTodayIso?: string;
  /** Optional callback invoked after each committed atomic batch for durable progress logging. */
  onBatchComplete?: (telemetry: NebraskaMapBatchTelemetry) => void;
}

export interface NebraskaMapBatchTelemetry {
  batchIndex: number;
  totalBatches: number;
  batchRows: number;
  bulkInsertFirstCount: number;
  revisionPathCount: number;
  sourceRecordsCreated: number;
  durationMs: number;
  rowsPerSecond: number;
  lastObjectIdInBatch: number;
}

export interface NebraskaMapImportStats {
  mode: 'DRY_RUN' | 'LIVE_WRITE';
  neonDevEndpoint: string;
  insideOmahaOnly: boolean;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  totalSourceRowsExamined: number;
  uniqueValidSourcePins: number;
  blankOrInvalidSkipped: number;
  duplicateSourcePinRejected: number;
  duplicateSourcePinRows: number;
  nonDouglasRejected: number;
  matchedProperties: number;
  unmatchedDealBeaconProperties: number;
  unmatchedSourcePins: number;
  unchangedCount: number;
  proposedInserts: number;
  proposedCorrectionRevisions: number;
  proposedNewEffectiveDateSnapshots: number;
  appliedInserts: number;
  appliedBulkInserts: number;
  appliedCorrectionRevisions: number;
  appliedNewEffectiveDateSnapshots: number;
  dateAnomaliesQuarantined: number;
  multiParcelInstrumentsFlagged: number;
  zeroAssessedFlagged: number;
  taxExemptZeroAssessedFlagged: number;
  valuationSumMismatches: number;
  nominalConsiderationsFlagged: number;
  zeroDollarTransfersFlagged: number;
  lastProcessedObjectId: number;
  batchesCompleted: number;
  batchTelemetry: NebraskaMapBatchTelemetry[];
  errors: string[];
}
