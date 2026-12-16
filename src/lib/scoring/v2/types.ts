import type {
  CodeEnforcementPublisherContext,
  CodeViolationDTO,
  MunicipalJurisdiction,
  PublisherFreshnessState,
} from '@/types';
import type {
  CorporateStatus,
  OutOfStateStatus,
  StoredOrEstimatedAbsenteeStatus,
} from '@/lib/ingestion/douglas-parcel/types';
import type {
  TransferDateStatus,
  ValuationState,
} from '@/lib/ingestion/nebraskamap-parcels/types';

export type ScoreCategoryV2 =
  | 'CODE_ENFORCEMENT'
  | 'TAX_SALE_HISTORY'
  | 'OWNERSHIP_AND_TENURE'
  | 'SIGNAL_RECENCY'
  | 'SIGNAL_CONVERGENCE';

export type ScoringEligibilityStatusV2 =
  | 'ELIGIBLE'
  | 'EXCLUDED_OUTSIDE_OMAHA'
  | 'EXCLUDED_NON_INVESTABLE';

export type ScoreTierV2 =
  | 'HIGH_SIGNAL_CLUSTER'
  | 'MODERATE_SIGNAL_CLUSTER'
  | 'MILD_SIGNAL_CLUSTER'
  | 'LOW_CONTEXT_ONLY'
  | 'EXCLUDED_NON_INVESTABLE'
  | 'EXCLUDED_OUTSIDE_OMAHA';

export type ConfidenceLevelV2 = 'HIGH' | 'MEDIUM' | 'LOW' | 'NOT_APPLICABLE';

export type CompletenessDimensionV2 =
  | 'ASSESSMENT_SNAPSHOT'
  | 'VALID_TRANSFER_DATE'
  | 'ABSENTEE_CLASSIFICATION'
  | 'OUT_OF_STATE_CLASSIFICATION';

export type FreshnessCapReasonV2 =
  | 'ACTIVE_CODE_PUBLISHER_STALE'
  | 'ACTIVE_CODE_PUBLISHER_FRESHNESS_UNKNOWN'
  | 'HISTORICAL_CODE_EVIDENCE_ONLY';

export type ExcludedSignalReasonV2 =
  | 'QUARANTINED_PIN_DISPUTE'
  | 'UNMATCHED_CODE_VIOLATION'
  | 'DUPLICATE_CASE_SUPPRESSED'
  | 'OFFICIALLY_CLOSED_CASE'
  | 'OFFICIALLY_UNFOUNDED_CASE'
  | 'UNVERIFIED_311_COMPLAINT'
  | 'UNMATCHED_OR_QUARANTINED_TAX_LIEN'
  | 'OFFICIALLY_RELEASED_TAX_LIEN'
  | 'DUPLICATE_TAX_LIEN_SUPPRESSED'
  | 'QUARANTINED_TRANSFER_DATE';

export type ProvenanceTierV2 =
  | 'LATEST_ACTIVE_FEED'
  | 'ABSENT_FROM_LATEST_ACTIVE'
  | 'HISTORICAL_BASELINE_ONLY'
  | 'COUNTY_TAX_SALE_SNAPSHOT'
  | 'COUNTY_OWNERSHIP_RECORD'
  | 'STATE_ASSESSMENT_SNAPSHOT'
  | 'DERIVED_CONVERGENCE';

/**
 * Real Omaha canonical Property fields consumed by Scoring Engine v2.
 */
export interface OpportunityPropertyInput {
  id?: string | null;
  parcelId?: string | null;
  address?: string | null;
  municipalJurisdiction?: MunicipalJurisdiction | string | null;
  propertyType?: string | null;
  countyClass?: string | null;
  dcaAccountType?: string | null;
  yearBuilt?: number | null;
  squareFeet?: number | null;
  hasAuthoritativeAddress?: boolean | null;
}

/**
 * Real Douglas County OwnershipRecord fields (Stage 19b tri-state classifications).
 * Never relies on legacy isAbsentee / isOutOfState booleans or unpopulated ownershipYears.
 */
export interface OpportunityOwnershipInput {
  id?: string | null;
  ownerName?: string | null;
  /** Optional explicit owner classification (e.g. GOVERNMENT_OR_PUBLIC) */
  ownerClassification?: string | null;
  absenteeStatus?: StoredOrEstimatedAbsenteeStatus | string | null;
  outOfStateStatus?: OutOfStateStatus | string | null;
  corporateStatus?: CorporateStatus | string | null;
  mailingCity?: string | null;
  mailingState?: string | null;
  isCurrent?: boolean | null;
}

/**
 * Real latest NebraskaMAP ParcelAssessmentSnapshot fields.
 */
export interface OpportunityAssessmentSnapshotInput {
  id?: string | null;
  sourceName?: string | null;
  sourceParcelId?: string | null;
  assessmentYear?: number | null;
  assessmentEffectiveDate?: string | Date | null;
  sourcePublishedAt?: string | Date | null;
  extractedAt?: string | Date | null;
  valuationState?: ValuationState | string | null;
  totalAssessedValue?: number | string | null;
  transferDateStatus?: TransferDateStatus | string | null;
  recordedTransferDate?: string | Date | null;
  rawRecordedTransferDate?: string | null;
  latestSourceRecordId?: string | null;
}

/**
 * Real Douglas County TaxLienRecord snapshot row.
 */
export interface OpportunityTaxLienInput {
  id?: string | null;
  sourceName?: string | null;
  sourceObjectId?: number | null;
  sourcePin?: string | null;
  taxYear?: string | number | null;
  amountCents?: number | null;
  amountFormatted?: string | null;
  matchStatus?:
    | 'MATCHED_TO_CANONICAL_PROPERTY'
    | 'UNMATCHED_COUNTY_PIN'
    | 'QUARANTINED_MALFORMED'
    | string
    | null;
  observationStatus?:
    | 'PRESENT_IN_CURRENT_SNAPSHOT'
    | 'ABSENT_FROM_LATEST_SNAPSHOT'
    | 'OFFICIALLY_CONFIRMED_RELEASED_OR_REDEEMED'
    | string
    | null;
  firstObservedAt?: string | Date | null;
  lastObservedAt?: string | Date | null;
  latestSourceRecordId?: string | null;
}

/**
 * Real Omaha 311 HotlineReport row — strictly 0 positive scoring weight.
 */
export interface OpportunityHotlineReportInput {
  id: string;
  requestId?: string | null;
  reportCategory?: string | null;
  problemType?: string | null;
  status?: string | null;
  recordKind?: string | null;
  reportedAt?: string | Date | null;
  matchStatus?: string | null;
}

/**
 * Pure input payload for Opportunity Scoring Engine v2.
 * Consumes real Omaha database structures only (no legacy tax_records or signals tables).
 */
export interface OpportunityScoreV2Input {
  property: OpportunityPropertyInput;
  ownership?: OpportunityOwnershipInput | null;
  assessmentSnapshot?: OpportunityAssessmentSnapshotInput | null;
  taxLiens?: OpportunityTaxLienInput[];
  codeViolations?: Array<Partial<CodeViolationDTO>>;
  hotlineReports?: OpportunityHotlineReportInput[];
  codeEnforcementPublisherContext?: CodeEnforcementPublisherContext | null;
  referenceDate?: Date;
}

export interface ScoreFactorV2 {
  ruleId: string;
  category: ScoreCategoryV2;
  label: string;
  points: number;
  description: string;
  sourceName: string;
  provenanceTier: ProvenanceTierV2;
  /** Evidence identifier (e.g., municipal case number, tax-sale roll year, snapshot ID) */
  evidenceId: string | null;
  sourceRecordId: string | null;
  /** Authoritative municipal/county/state event or effective date (never DealBeacon sync time) */
  authoritativeEventDate: string | null;
  /** Upstream publisher modification timestamp when distinct from event date */
  publisherUpdatedAt: string | null;
  /** DealBeacon retrieval / observation timestamp (kept strictly separate from event dates) */
  retrievedAt: string | null;
  publisherFreshness: PublisherFreshnessState | 'SNAPSHOT_STATIC' | 'NOT_APPLICABLE';
  limitationNote: string;
  sameCaseCapApplied?: boolean;
  uncappedPoints?: number;
}

export interface ExcludedSignalV2 {
  reason: ExcludedSignalReasonV2;
  sourceName: string;
  evidenceId: string | null;
  points: 0;
  note: string;
}

export interface CategoryTotalsV2 {
  codeEnforcement: number;
  taxSaleHistory: number;
  ownershipAndTenure: number;
  signalRecency: number;
  signalConvergence: number;
}

export interface CompletenessAssessmentV2 {
  score: number | null; // 0-100 for eligible parcels; null when excluded
  level: ConfidenceLevelV2;
  presentDimensions: CompletenessDimensionV2[];
  missingDimensions: CompletenessDimensionV2[];
}

export interface SourceFreshnessAssessmentV2 {
  activeCodeFeedState: PublisherFreshnessState | 'NOT_PRESENT' | 'NOT_APPLICABLE';
  activeCodePublisherUpdatedAt: string | null;
  activeCodeRetrievedAt: string | null;
  activeCodeDaysSincePublisherUpdate: number | null;
  activeCodeDrivesScore: boolean;
  historicalCodeOnlyDrivesScore: boolean;
  taxSaleLatestRollYear: number | null;
  taxSaleDrivesScore: boolean;
  assessmentEffectiveDate: string | null;
}

export interface ConfidenceAssessmentV2 {
  level: ConfidenceLevelV2;
  completeness: CompletenessAssessmentV2;
  freshness: SourceFreshnessAssessmentV2;
  cappedByFreshness: boolean;
  capReason: FreshnessCapReasonV2 | null;
  explanation: string;
}

export interface ParcelRankingEligibilityResult {
  status: ScoringEligibilityStatusV2;
  isEligibleForRanking: boolean;
  reasons: string[];
}

export interface ScoreBreakdownV2 {
  scoreVersion: string;
  computedAt: string;
  parcelId: string | null;
  eligibilityStatus: ScoringEligibilityStatusV2;
  eligibilityReasons: string[];
  score: number;
  tier: ScoreTierV2;
  tierLabel: string;
  confidence: ConfidenceAssessmentV2;
  categoryTotals: CategoryTotalsV2;
  categoryCaps: CategoryTotalsV2;
  factors: ScoreFactorV2[];
  excludedSignals: ExcludedSignalV2[];
  limitations: string[];
  disclaimer: string;
}

export interface OpportunityScoreV2Result {
  scoreVersion: string;
  eligibilityStatus: ScoringEligibilityStatusV2;
  totalScore: number;
  tier: ScoreTierV2;
  tierLabel: string;
  dataConfidence: ConfidenceLevelV2;
  categoryTotals: CategoryTotalsV2;
  breakdown: ScoreBreakdownV2;
}
