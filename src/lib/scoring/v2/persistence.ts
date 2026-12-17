import type { ConfidenceLevel } from '@/types';
import { SCORING_CONFIG_V2, type ScoringConfigV2 } from './config';
import type {
  CategoryTotalsV2,
  ConfidenceAssessmentV2,
  ConfidenceLevelV2,
  ExcludedSignalV2,
  FreshnessCapReasonV2,
  OpportunityScoreV2Result,
  ScoreBreakdownV2,
  ScoreFactorV2,
  ScoreTierV2,
  ScoringEligibilityStatusV2,
} from './types';

export const PERSISTED_SCORE_SCHEMA_VERSION_V2 = 2 as const;

const VALID_ELIGIBILITY_STATUSES = new Set<ScoringEligibilityStatusV2>([
  'ELIGIBLE',
  'EXCLUDED_NON_INVESTABLE',
  'EXCLUDED_OUTSIDE_OMAHA',
]);

const VALID_SCORE_TIERS = new Set<ScoreTierV2>([
  'HIGH_SIGNAL_CLUSTER',
  'MODERATE_SIGNAL_CLUSTER',
  'MILD_SIGNAL_CLUSTER',
  'LOW_CONTEXT_ONLY',
  'EXCLUDED_NON_INVESTABLE',
  'EXCLUDED_OUTSIDE_OMAHA',
]);

const VALID_CONFIDENCE_LEVELS = new Set<ConfidenceLevelV2>([
  'HIGH',
  'MEDIUM',
  'LOW',
  'NOT_APPLICABLE',
]);

/**
 * Compact persisted representation stored in `properties.scoreBreakdownJson`.
 * Omits static boilerplate (`disclaimer`, `categoryCaps`, `tierLabel`) to minimize
 * Neon storage footprint (~40% smaller), rehydrating them deterministically from
 * `SCORING_CONFIG_V2` on read.
 */
export interface PersistedScoreBreakdownV2 {
  schemaVersion: typeof PERSISTED_SCORE_SCHEMA_VERSION_V2;
  scoreVersion: string;
  computedAt: string;
  parcelId: string | null;
  eligibilityStatus: ScoringEligibilityStatusV2;
  eligibilityReasons?: string[];
  score: number;
  tier: ScoreTierV2;
  confidence: ConfidenceAssessmentV2;
  categoryTotals: CategoryTotalsV2;
  factors: ScoreFactorV2[];
  excludedSignals?: ExcludedSignalV2[];
  limitations?: string[];
}

export interface PropertyScorePersistenceRow {
  opportunityScore: number;
  dataConfidence: ConfidenceLevel;
  scoreBreakdownJson: PersistedScoreBreakdownV2;
  lastScoredAt: Date;
}

export type UnscoredReasonV2 =
  | 'NEVER_SCORED'
  | 'MISSING_BREAKDOWN'
  | 'VERSION_MISMATCH'
  | 'CORRUPT_BREAKDOWN'
  | 'SCORE_COLUMN_MISMATCH'
  | 'STALE_SCORING_RUN';

export type HydratedPropertyScoreV2 =
  | {
      status: 'UNSCORED';
      reason: UnscoredReasonV2;
      score: null;
      tier: null;
      tierLabel: null;
      dataConfidence: null;
      cappedByFreshness: false;
      completenessScore: null;
      breakdown: null;
      lastScoredAt: string | null;
    }
  | {
      status: 'EXCLUDED_NON_INVESTABLE' | 'EXCLUDED_OUTSIDE_OMAHA';
      score: null;
      tier: 'EXCLUDED_NON_INVESTABLE' | 'EXCLUDED_OUTSIDE_OMAHA';
      tierLabel: string;
      dataConfidence: 'NOT_APPLICABLE';
      cappedByFreshness: false;
      completenessScore: null;
      breakdown: ScoreBreakdownV2;
      lastScoredAt: string;
    }
  | {
      status: 'SCORED';
      score: number;
      tier: ScoreTierV2;
      tierLabel: string;
      dataConfidence: ConfidenceLevelV2;
      cappedByFreshness: boolean;
      completenessScore: number | null;
      breakdown: ScoreBreakdownV2;
      lastScoredAt: string;
    };

export type CompactPropertyScoreSummaryV2 =
  | {
      status: 'UNSCORED';
      reason: UnscoredReasonV2;
      score: null;
      tier: null;
      tierLabel: null;
      dataConfidence: null;
      cappedByFreshness: false;
      completenessScore: null;
      lastScoredAt: string | null;
    }
  | {
      status: 'EXCLUDED_NON_INVESTABLE' | 'EXCLUDED_OUTSIDE_OMAHA';
      score: null;
      tier: 'EXCLUDED_NON_INVESTABLE' | 'EXCLUDED_OUTSIDE_OMAHA';
      tierLabel: string;
      dataConfidence: 'NOT_APPLICABLE';
      cappedByFreshness: false;
      completenessScore: null;
      scoreVersion: string;
      lastScoredAt: string;
    }
  | {
      status: 'SCORED';
      score: number;
      tier: ScoreTierV2;
      tierLabel: string;
      dataConfidence: ConfidenceLevelV2;
      cappedByFreshness: boolean;
      capReason: FreshnessCapReasonV2 | null;
      completenessScore: number | null;
      activeCodePublisherUpdatedAt: string | null;
      scoreVersion: string;
      lastScoredAt: string;
    };

/**
 * Projects a fail-closed hydrated v2 score into a compact summary DTO for dense
 * directory and saved-list views, omitting full `factors`, `excludedSignals`,
 * `limitations`, and `disclaimer` payloads from RSC serialization.
 */
export function toCompactPropertyScoreSummaryV2(
  hydrated: HydratedPropertyScoreV2
): CompactPropertyScoreSummaryV2 {
  if (hydrated.status === 'UNSCORED') {
    return {
      status: 'UNSCORED',
      reason: hydrated.reason,
      score: null,
      tier: null,
      tierLabel: null,
      dataConfidence: null,
      cappedByFreshness: false,
      completenessScore: null,
      lastScoredAt: hydrated.lastScoredAt,
    };
  }

  if (hydrated.status !== 'SCORED') {
    return {
      status: hydrated.status,
      score: null,
      tier: hydrated.tier,
      tierLabel: hydrated.tierLabel,
      dataConfidence: 'NOT_APPLICABLE',
      cappedByFreshness: false,
      completenessScore: null,
      scoreVersion: hydrated.breakdown.scoreVersion,
      lastScoredAt: hydrated.lastScoredAt,
    };
  }

  return {
    status: 'SCORED',
    score: hydrated.score,
    tier: hydrated.tier,
    tierLabel: hydrated.tierLabel,
    dataConfidence: hydrated.dataConfidence,
    cappedByFreshness: hydrated.cappedByFreshness,
    capReason: hydrated.breakdown.confidence.capReason,
    completenessScore: hydrated.completenessScore,
    activeCodePublisherUpdatedAt:
      hydrated.breakdown.confidence.freshness.activeCodePublisherUpdatedAt,
    scoreVersion: hydrated.breakdown.scoreVersion,
    lastScoredAt: hydrated.lastScoredAt,
  };
}

/**
 * Serializes a full `ScoreBreakdownV2` into its compact, versioned JSON form
 * for storage in `properties.scoreBreakdownJson`.
 */
export function serializeScoreBreakdownV2(
  breakdown: ScoreBreakdownV2
): PersistedScoreBreakdownV2 {
  const payload: PersistedScoreBreakdownV2 = {
    schemaVersion: PERSISTED_SCORE_SCHEMA_VERSION_V2,
    scoreVersion: breakdown.scoreVersion,
    computedAt: breakdown.computedAt,
    parcelId: breakdown.parcelId,
    eligibilityStatus: breakdown.eligibilityStatus,
    score: breakdown.score,
    tier: breakdown.tier,
    confidence: breakdown.confidence,
    categoryTotals: breakdown.categoryTotals,
    factors: breakdown.factors,
  };

  if (breakdown.eligibilityReasons.length > 0) {
    payload.eligibilityReasons = breakdown.eligibilityReasons;
  }
  if (breakdown.excludedSignals.length > 0) {
    payload.excludedSignals = breakdown.excludedSignals;
  }
  if (breakdown.limitations.length > 0) {
    payload.limitations = breakdown.limitations;
  }

  return payload;
}

/**
 * Maps an `OpportunityScoreV2Result` onto existing `Property` scoring columns
 * without requiring any Prisma schema migration.
 *
 * - Non-eligible parcels persist `opportunityScore = 0` and Prisma enum `LOW` while
 *   preserving authoritative `eligibilityStatus` and `confidence.level = 'NOT_APPLICABLE'`
 *   inside `scoreBreakdownJson`.
 */
export function buildPropertyScorePersistenceRow(
  result: OpportunityScoreV2Result
): PropertyScorePersistenceRow {
  const scalarScore =
    result.eligibilityStatus === 'ELIGIBLE'
      ? Math.min(Math.max(Math.trunc(result.totalScore), 0), 100)
      : 0;

  const prismaConfidence: ConfidenceLevel =
    result.dataConfidence === 'HIGH' ||
    result.dataConfidence === 'MEDIUM' ||
    result.dataConfidence === 'LOW'
      ? result.dataConfidence
      : 'LOW';

  const parsedDate = new Date(result.breakdown.computedAt);
  const lastScoredAt = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

  return {
    opportunityScore: scalarScore,
    dataConfidence: prismaConfidence,
    scoreBreakdownJson: serializeScoreBreakdownV2(result.breakdown),
    lastScoredAt,
  };
}

function makeUnscoredResult(
  reason: UnscoredReasonV2,
  lastScoredAtIso: string | null
): HydratedPropertyScoreV2 {
  return {
    status: 'UNSCORED',
    reason,
    score: null,
    tier: null,
    tierLabel: null,
    dataConfidence: null,
    cappedByFreshness: false,
    completenessScore: null,
    breakdown: null,
    lastScoredAt: lastScoredAtIso,
  };
}

function isFiniteNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Fail-closed rehydrator for persisted `Property` scoring columns.
 *
 * Guarantees:
 * - Unscored properties (`lastScoredAt == null`) ALWAYS return `status: 'UNSCORED'`
 *   and `score: null`, even though `Property.opportunityScore` defaults to `0`.
 * - Missing, legacy array-shaped (v1), corrupt, version-mismatched, column-desynced,
 *   or stale persisted breakdowns fail closed to `status: 'UNSCORED'`.
 * - Excluded parcels (`EXCLUDED_NON_INVESTABLE`, `EXCLUDED_OUTSIDE_OMAHA`) hydrate
 *   with `score: null` and `dataConfidence: 'NOT_APPLICABLE'` while preserving full
 *   transparency reasons and public-record profile access.
 */
export function hydratePersistedScoreV2(
  row: {
    opportunityScore?: number | null;
    dataConfidence?: string | null;
    scoreBreakdownJson?: unknown;
    lastScoredAt?: Date | string | null;
  },
  options?: {
    config?: ScoringConfigV2;
    expectedScoreVersion?: string;
    maxAgeDays?: number;
    referenceDate?: Date;
  }
): HydratedPropertyScoreV2 {
  const cfg = options?.config ?? SCORING_CONFIG_V2;
  const expectedVersion = options?.expectedScoreVersion ?? cfg.scoreVersion;

  // 1. Distinguish unscored properties from genuinely scored 0/100 properties
  if (!row.lastScoredAt) {
    return makeUnscoredResult('NEVER_SCORED', null);
  }
  const scoredDate =
    row.lastScoredAt instanceof Date ? row.lastScoredAt : new Date(row.lastScoredAt);
  if (Number.isNaN(scoredDate.getTime())) {
    return makeUnscoredResult('CORRUPT_BREAKDOWN', null);
  }
  const lastScoredAtIso = scoredDate.toISOString();

  // 2. Optional max-age staleness guard on scoring run timestamp
  if (typeof options?.maxAgeDays === 'number' && options.maxAgeDays >= 0) {
    const refDate = options.referenceDate ?? new Date();
    const ageDays = (refDate.getTime() - scoredDate.getTime()) / (1000 * 60 * 60 * 24);
    if (ageDays > options.maxAgeDays) {
      return makeUnscoredResult('STALE_SCORING_RUN', lastScoredAtIso);
    }
  }

  // 3. Require structured object breakdown (reject null, primitives, and legacy v1 arrays)
  const raw = row.scoreBreakdownJson;
  if (raw === null || raw === undefined) {
    return makeUnscoredResult('MISSING_BREAKDOWN', lastScoredAtIso);
  }
  if (!isPlainObject(raw)) {
    return makeUnscoredResult('VERSION_MISMATCH', lastScoredAtIso);
  }

  // 4. Strict schemaVersion + scoreVersion checks
  if (
    raw.schemaVersion !== PERSISTED_SCORE_SCHEMA_VERSION_V2 ||
    raw.scoreVersion !== expectedVersion
  ) {
    return makeUnscoredResult('VERSION_MISMATCH', lastScoredAtIso);
  }

  // 5. Structural validation of persisted fields
  const eligibilityStatus = raw.eligibilityStatus as ScoringEligibilityStatusV2;
  const tier = raw.tier as ScoreTierV2;
  const score = raw.score;
  const computedAt = raw.computedAt;
  const categoryTotals = raw.categoryTotals;
  const confidence = raw.confidence;
  const factors = raw.factors;

  if (
    !VALID_ELIGIBILITY_STATUSES.has(eligibilityStatus) ||
    !VALID_SCORE_TIERS.has(tier) ||
    !isFiniteNonNegInt(score) ||
    score > cfg.maxScore ||
    typeof computedAt !== 'string' ||
    !isPlainObject(categoryTotals) ||
    !isFiniteNonNegInt(categoryTotals.codeEnforcement) ||
    !isFiniteNonNegInt(categoryTotals.taxSaleHistory) ||
    !isFiniteNonNegInt(categoryTotals.ownershipAndTenure) ||
    !isFiniteNonNegInt(categoryTotals.signalRecency) ||
    !isFiniteNonNegInt(categoryTotals.signalConvergence) ||
    !isPlainObject(confidence) ||
    !VALID_CONFIDENCE_LEVELS.has(confidence.level as ConfidenceLevelV2) ||
    !isPlainObject(confidence.completeness) ||
    !isPlainObject(confidence.freshness) ||
    !Array.isArray(factors)
  ) {
    return makeUnscoredResult('CORRUPT_BREAKDOWN', lastScoredAtIso);
  }

  // 6. Verify scalar Property.opportunityScore agrees with persisted JSON score
  const expectedScalarScore = eligibilityStatus === 'ELIGIBLE' ? score : 0;
  if (
    row.opportunityScore === null ||
    row.opportunityScore === undefined ||
    row.opportunityScore !== expectedScalarScore
  ) {
    return makeUnscoredResult('SCORE_COLUMN_MISMATCH', lastScoredAtIso);
  }

  // 7. Rehydrate static metadata from SCORING_CONFIG_V2
  const tierLabel = cfg.tiers.labels[tier];
  const categoryCaps: CategoryTotalsV2 = {
    codeEnforcement: cfg.categories.CODE_ENFORCEMENT.maxPoints,
    taxSaleHistory: cfg.categories.TAX_SALE_HISTORY.maxPoints,
    ownershipAndTenure: cfg.categories.OWNERSHIP_AND_TENURE.maxPoints,
    signalRecency: cfg.categories.SIGNAL_RECENCY.maxPoints,
    signalConvergence: cfg.categories.SIGNAL_CONVERGENCE.maxPoints,
  };

  const rehydratedBreakdown: ScoreBreakdownV2 = {
    scoreVersion: raw.scoreVersion,
    computedAt,
    parcelId: typeof raw.parcelId === 'string' ? raw.parcelId : null,
    eligibilityStatus,
    eligibilityReasons: Array.isArray(raw.eligibilityReasons)
      ? (raw.eligibilityReasons as string[])
      : [],
    score,
    tier,
    tierLabel,
    confidence: confidence as unknown as ConfidenceAssessmentV2,
    categoryTotals: categoryTotals as unknown as CategoryTotalsV2,
    categoryCaps,
    factors: factors as ScoreFactorV2[],
    excludedSignals: Array.isArray(raw.excludedSignals)
      ? (raw.excludedSignals as ExcludedSignalV2[])
      : [],
    limitations: Array.isArray(raw.limitations) ? (raw.limitations as string[]) : [],
    disclaimer: cfg.disclaimer,
  };

  if (
    eligibilityStatus === 'EXCLUDED_NON_INVESTABLE' ||
    eligibilityStatus === 'EXCLUDED_OUTSIDE_OMAHA'
  ) {
    return {
      status: eligibilityStatus,
      score: null,
      tier: eligibilityStatus,
      tierLabel,
      dataConfidence: 'NOT_APPLICABLE',
      cappedByFreshness: false,
      completenessScore: null,
      breakdown: rehydratedBreakdown,
      lastScoredAt: lastScoredAtIso,
    };
  }

  const typedConfidence = confidence as unknown as ConfidenceAssessmentV2;
  return {
    status: 'SCORED',
    score,
    tier,
    tierLabel,
    dataConfidence: typedConfidence.level,
    cappedByFreshness: Boolean(typedConfidence.cappedByFreshness),
    completenessScore: typedConfidence.completeness.score,
    breakdown: rehydratedBreakdown,
    lastScoredAt: lastScoredAtIso,
  };
}
