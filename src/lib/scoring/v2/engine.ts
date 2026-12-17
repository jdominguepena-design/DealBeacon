import type { CodeViolationDTO, PublisherFreshnessState } from '@/types';
import { isInvestorEligible } from '@/lib/geo/eligibility';
import { isGovernmentOrPublicOwner } from '@/lib/ingestion/douglas-parcel/normalize';
import {
  assessCodeViolation,
  CodeViolationAssessment,
  evaluateCodeEnforcementPublisherFreshness,
  formatShortDate,
  getViolationFilingDate,
  isQuarantinedCodeViolationMatchStatus,
  resolveActiveFeedPublisherDates,
} from '@/lib/code-enforcement/freshness';
import { SCORING_CONFIG_V2, ScoringConfigV2 } from './config';
import type {
  CategoryTotalsV2,
  CompletenessAssessmentV2,
  CompletenessDimensionV2,
  ConfidenceAssessmentV2,
  ConfidenceLevelV2,
  ExcludedSignalV2,
  FreshnessCapReasonV2,
  OpportunityAssessmentSnapshotInput,
  OpportunityOwnershipInput,
  OpportunityPropertyInput,
  OpportunityScoreV2Input,
  OpportunityScoreV2Result,
  OpportunityTaxLienInput,
  ParcelRankingEligibilityResult,
  ScoreBreakdownV2,
  ScoreFactorV2,
  ScoreTierV2,
  SourceFreshnessAssessmentV2,
} from './types';

const MS_PER_DAY = 1000 * 60 * 60 * 24;
const DAYS_PER_YEAR = 365.25;

const RESOLVED_ABSENTEE_VALUES = new Set([
  'OWNER_OCCUPIED_ESTIMATED',
  'OWNER_OCCUPIED',
  'LIKELY_ABSENTEE_ESTIMATED',
  'ABSENTEE',
]);

const POSITIVE_ABSENTEE_VALUES = new Set(['LIKELY_ABSENTEE_ESTIMATED', 'ABSENTEE']);
const RESOLVED_OUT_OF_STATE_VALUES = new Set(['IN_STATE', 'OUT_OF_STATE']);

function parseValidDate(value?: string | Date | null): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toIsoOrNull(value?: string | Date | null): string | null {
  const d = parseValidDate(value);
  return d ? d.toISOString() : null;
}

function normalizeUpper(value?: string | null): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function canonicalCaseKey(v: Partial<CodeViolationDTO>, fallbackIndex: number): string {
  const num = normalizeUpper(v.caseNumber);
  if (num) return num;
  const id = normalizeUpper(v.id);
  if (id) return `ID:${id}`;
  return `INDEX:${fallbackIndex}`;
}

function activeFeedRank(v: Partial<CodeViolationDTO>): number {
  if (v.activeFeedStatus === 'PRESENT_IN_ACTIVE_FEED') return 3;
  if (v.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE') return 2;
  if (v.activeFeedStatus === 'HISTORICAL_BASELINE_ONLY') return 1;
  if (v.sourceName === 'OMAHA_CODE_VIOLATIONS_ACTIVE') return 3;
  return 1;
}

/**
 * Evaluates whether a canonical parcel is eligible for investor opportunity ranking.
 *
 * Strictly gates:
 * 1. Omaha municipal boundary (fail-closed INSIDE_OMAHA only)
 * 2. Public, tax-exempt, and utility parcels (prevents institutional false positives)
 *
 * NOTE: Gating applies ONLY to investor opportunity rankings — gated parcels retain
 * their full public-record profiles and searches.
 */
export function evaluateParcelRankingEligibility(
  property: OpportunityPropertyInput | null | undefined,
  ownership?: OpportunityOwnershipInput | null,
  config: ScoringConfigV2 = SCORING_CONFIG_V2
): ParcelRankingEligibilityResult {
  const reasons: string[] = [];

  if (!property || !isInvestorEligible({ municipalJurisdiction: property.municipalJurisdiction })) {
    reasons.push(
      `Parcel municipalJurisdiction is "${property?.municipalJurisdiction ?? 'MISSING'}" (strictly INSIDE_OMAHA required).`
    );
    return {
      status: 'EXCLUDED_OUTSIDE_OMAHA',
      isEligibleForRanking: false,
      reasons,
    };
  }

  const propType = normalizeUpper(property.propertyType);
  const countyClass = normalizeUpper(property.countyClass);
  const dcaType = normalizeUpper(property.dcaAccountType);
  const ownerClass = normalizeUpper(ownership?.ownerClassification);

  if (propType && config.nonInvestablePropertyTypes.includes(propType)) {
    reasons.push(`Property type "${property.propertyType}" is excluded from investor rankings.`);
  }
  if (countyClass && config.nonInvestableCountyClasses.includes(countyClass)) {
    reasons.push(`Douglas County class "${property.countyClass}" denotes a tax-exempt parcel.`);
  }
  if (dcaType && (dcaType.startsWith('EX ') || dcaType === 'EXEMPT' || dcaType === 'UTILITY')) {
    reasons.push(`Assessor account type "${property.dcaAccountType}" denotes a public/exempt/utility parcel.`);
  }
  if (ownerClass === 'GOVERNMENT_OR_PUBLIC') {
    reasons.push('Owner classification is GOVERNMENT_OR_PUBLIC.');
  } else if (isGovernmentOrPublicOwner(ownership?.ownerName, property.dcaAccountType)) {
    reasons.push('Owner record matches a government or public entity.');
  }

  if (reasons.length > 0) {
    return {
      status: 'EXCLUDED_NON_INVESTABLE',
      isEligibleForRanking: false,
      reasons,
    };
  }

  return {
    status: 'ELIGIBLE',
    isEligibleForRanking: true,
    reasons: [],
  };
}

interface AssessedCase {
  caseKey: string;
  violation: Partial<CodeViolationDTO>;
  assessment: CodeViolationAssessment;
}

/**
 * Filters quarantined/unmatched code violations and deterministically deduplicates
 * duplicate records sharing the same municipal case number so no case can ever
 * be scored twice (primary, repeat, or vacancy).
 */
export function filterAndDeduplicateCodeViolations(
  violations: Array<Partial<CodeViolationDTO>> | null | undefined,
  options: {
    publisherContext?: OpportunityScoreV2Input['codeEnforcementPublisherContext'];
    referenceDate: Date;
  }
): {
  uniqueAssessed: AssessedCase[];
  excluded: ExcludedSignalV2[];
} {
  const excluded: ExcludedSignalV2[] = [];
  if (!violations || violations.length === 0) {
    return { uniqueAssessed: [], excluded };
  }

  const quarantinedCaseKeys = new Set<string>();
  violations.forEach((v, idx) => {
    if (isQuarantinedCodeViolationMatchStatus(v.matchStatus)) {
      quarantinedCaseKeys.add(canonicalCaseKey(v, idx));
    }
  });

  const candidatesByKey = new Map<string, AssessedCase[]>();

  violations.forEach((v, idx) => {
    const sourceName = v.sourceName || 'OMAHA_CODE_ENFORCEMENT';
    const caseId = v.caseNumber?.trim() || v.id?.trim() || null;
    const caseKey = canonicalCaseKey(v, idx);

    if (isQuarantinedCodeViolationMatchStatus(v.matchStatus) || quarantinedCaseKeys.has(caseKey)) {
      excluded.push({
        reason: 'QUARANTINED_PIN_DISPUTE',
        sourceName,
        evidenceId: caseId,
        points: 0,
        note: `Case ${caseId || '(unknown)'} is fail-closed quarantined (${v.matchStatus || 'QUARANTINED_CASE'}) and excluded from scoring.`,
      });
      return;
    }

    const matchStatusUpper = normalizeUpper(v.matchStatus);
    if (matchStatusUpper === 'UNMATCHED_COUNTY_PIN' || matchStatusUpper === 'UNMATCHED') {
      excluded.push({
        reason: 'UNMATCHED_CODE_VIOLATION',
        sourceName,
        evidenceId: caseId,
        points: 0,
        note: `Case ${caseId || '(unknown)'} is not matched by exact county PIN (${v.matchStatus}) and excluded from scoring.`,
      });
      return;
    }

    const assessment = assessCodeViolation(v, {
      publisherContext: options.publisherContext,
      referenceDate: options.referenceDate,
    });
    const entry: AssessedCase = { caseKey, violation: v, assessment };
    const existing = candidatesByKey.get(caseKey);
    if (existing) {
      existing.push(entry);
    } else {
      candidatesByKey.set(caseKey, [entry]);
    }
  });

  const uniqueAssessed: AssessedCase[] = [];
  const sortedKeys = Array.from(candidatesByKey.keys()).sort();

  for (const key of sortedKeys) {
    const group = candidatesByKey.get(key)!;
    group.sort((a, b) => {
      const feedDiff = activeFeedRank(b.violation) - activeFeedRank(a.violation);
      if (feedDiff !== 0) return feedDiff;
      const closedDiff =
        (a.assessment.isOfficiallyClosed ? 1 : 0) - (b.assessment.isOfficiallyClosed ? 1 : 0);
      if (closedDiff !== 0) return closedDiff;
      const severeDiff =
        (b.assessment.isSevereCase ? 1 : 0) - (a.assessment.isSevereCase ? 1 : 0);
      if (severeDiff !== 0) return severeDiff;
      const dateA = parseValidDate(a.assessment.authoritativeEventDate)?.getTime() ?? 0;
      const dateB = parseValidDate(b.assessment.authoritativeEventDate)?.getTime() ?? 0;
      if (dateB !== dateA) return dateB - dateA;
      return (a.violation.id || '').localeCompare(b.violation.id || '');
    });

    uniqueAssessed.push(group[0]);
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      excluded.push({
        reason: 'DUPLICATE_CASE_SUPPRESSED',
        sourceName: dup.assessment.sourceName,
        evidenceId: dup.violation.caseNumber?.trim() || dup.violation.id || null,
        points: 0,
        note: `Duplicate municipal case entry for ${dup.assessment.caseNumber} suppressed to prevent duplicate scoring.`,
      });
    }
  }

  return { uniqueAssessed, excluded };
}

function pickHighestPriorityCase(
  items: AssessedCase[],
  predicate: (item: AssessedCase) => boolean
): AssessedCase | null {
  const filtered = items.filter(predicate);
  if (filtered.length === 0) return null;

  filtered.sort((a, b) => {
    const scoreA =
      (a.assessment.isSevereCase ? 100 : 0) +
      (a.violation.hasDemoOrder ? 50 : 0) +
      (a.violation.isVacant ? 10 : 0) +
      (a.assessment.publisherFreshnessState === 'CURRENT' ? 5 : 0);
    const scoreB =
      (b.assessment.isSevereCase ? 100 : 0) +
      (b.violation.hasDemoOrder ? 50 : 0) +
      (b.violation.isVacant ? 10 : 0) +
      (b.assessment.publisherFreshnessState === 'CURRENT' ? 5 : 0);
    if (scoreA !== scoreB) return scoreB - scoreA;
    const dateA = parseValidDate(a.assessment.authoritativeEventDate)?.getTime() ?? 0;
    const dateB = parseValidDate(b.assessment.authoritativeEventDate)?.getTime() ?? 0;
    if (dateB !== dateA) return dateB - dateA;
    return a.caseKey.localeCompare(b.caseKey);
  });

  return filtered[0];
}

function resolveTaxLienAmountDollars(lien: OpportunityTaxLienInput): number {
  if (typeof lien.amountCents === 'number' && Number.isFinite(lien.amountCents) && lien.amountCents > 0) {
    return lien.amountCents / 100;
  }
  if (typeof lien.amountFormatted === 'string' && lien.amountFormatted.trim().length > 0) {
    const cleaned = lien.amountFormatted.replace(/[^0-9.-]/g, '');
    const parsed = Number.parseFloat(cleaned);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 0;
}

function parseTaxRollYear(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1900 && raw <= 2100) {
    return raw;
  }
  if (typeof raw === 'string') {
    const match = raw.trim().match(/^(\d{4})$/);
    if (match) {
      const year = Number.parseInt(match[1], 10);
      if (year >= 1900 && year <= 2100) return year;
    }
  }
  return null;
}

interface NormalizedTaxLien {
  dedupeKey: string;
  sourceName: string;
  evidenceId: string;
  taxYear: number | null;
  amountDollars: number;
  observationStatus: string;
  lastObservedAt: string | null;
  latestSourceRecordId: string | null;
}

function filterAndDeduplicateTaxLiens(
  taxLiens: OpportunityTaxLienInput[] | null | undefined
): {
  validLiens: NormalizedTaxLien[];
  excluded: ExcludedSignalV2[];
} {
  const excluded: ExcludedSignalV2[] = [];
  if (!taxLiens || taxLiens.length === 0) {
    return { validLiens: [], excluded };
  }

  const seen = new Map<string, NormalizedTaxLien>();

  for (const lien of taxLiens) {
    const sourceName = lien.sourceName || 'DOUGLAS_COUNTY_TAX_LIEN';
    const rollYear = parseTaxRollYear(lien.taxYear);
    const evidenceId =
      lien.sourceObjectId != null
        ? `TAX-SALE-${rollYear ?? 'UNSPECIFIED'}-OID-${lien.sourceObjectId}`
        : lien.id?.trim() || `TAX-SALE-${rollYear ?? 'UNSPECIFIED'}`;

    const matchStatus = normalizeUpper(lien.matchStatus);
    if (matchStatus && matchStatus !== 'MATCHED_TO_CANONICAL_PROPERTY') {
      excluded.push({
        reason: 'UNMATCHED_OR_QUARANTINED_TAX_LIEN',
        sourceName,
        evidenceId,
        points: 0,
        note: `Tax-sale record ${evidenceId} has matchStatus "${lien.matchStatus}" and is excluded from scoring.`,
      });
      continue;
    }

    const obsStatus = normalizeUpper(lien.observationStatus) || 'PRESENT_IN_CURRENT_SNAPSHOT';
    if (obsStatus === 'OFFICIALLY_CONFIRMED_RELEASED_OR_REDEEMED') {
      excluded.push({
        reason: 'OFFICIALLY_RELEASED_TAX_LIEN',
        sourceName,
        evidenceId,
        points: 0,
        note: `Tax-sale record ${evidenceId} is officially confirmed released/redeemed and contributes 0 points.`,
      });
      continue;
    }

    const amountDollars = resolveTaxLienAmountDollars(lien);
    const dedupeKey =
      lien.sourceObjectId != null
        ? `${sourceName}:OID:${lien.sourceObjectId}`
        : `${sourceName}:${rollYear ?? 'NONE'}:${Math.round(amountDollars * 100)}:${normalizeUpper(lien.sourcePin)}`;

    const normalized: NormalizedTaxLien = {
      dedupeKey,
      sourceName,
      evidenceId,
      taxYear: rollYear,
      amountDollars,
      observationStatus: obsStatus,
      lastObservedAt: toIsoOrNull(lien.lastObservedAt),
      latestSourceRecordId: lien.latestSourceRecordId ?? null,
    };

    if (seen.has(dedupeKey)) {
      excluded.push({
        reason: 'DUPLICATE_TAX_LIEN_SUPPRESSED',
        sourceName,
        evidenceId,
        points: 0,
        note: `Duplicate tax-sale snapshot record (${evidenceId}) suppressed.`,
      });
      continue;
    }
    seen.set(dedupeKey, normalized);
  }

  const validLiens = Array.from(seen.values()).sort((a, b) => {
    const yearDiff = (b.taxYear ?? -1) - (a.taxYear ?? -1);
    if (yearDiff !== 0) return yearDiff;
    if (b.amountDollars !== a.amountDollars) return b.amountDollars - a.amountDollars;
    return a.dedupeKey.localeCompare(b.dedupeKey);
  });

  return { validLiens, excluded };
}

/**
 * Pure Data Completeness + Source Freshness evaluation for Scoring Engine v2.
 * Strictly separates parcel record completeness (0-100) from upstream publisher freshness,
 * and caps final confidence at MEDIUM whenever stale/unverified municipal evidence drives the score.
 */
export function calculateConfidenceV2(params: {
  ownership?: OpportunityOwnershipInput | null;
  assessmentSnapshot?: OpportunityAssessmentSnapshotInput | null;
  activeCodeFeedState: PublisherFreshnessState | 'NOT_PRESENT';
  activeCodePublisherUpdatedAt: string | null;
  activeCodeRetrievedAt: string | null;
  activeCodeDaysSincePublisherUpdate: number | null;
  activeCodeDrivesScore: boolean;
  historicalCodeOnlyDrivesScore: boolean;
  taxSaleLatestRollYear: number | null;
  taxSaleDrivesScore: boolean;
  config?: ScoringConfigV2;
}): ConfidenceAssessmentV2 {
  const cfg = params.config ?? SCORING_CONFIG_V2;
  const rubric = cfg.completenessRubric;

  const presentDimensions: CompletenessDimensionV2[] = [];
  const missingDimensions: CompletenessDimensionV2[] = [];
  let completenessScore = 0;

  const hasAssessmentSnapshot = Boolean(
    params.assessmentSnapshot &&
      normalizeUpper(params.assessmentSnapshot.valuationState) !== '' &&
      normalizeUpper(params.assessmentSnapshot.valuationState) !== 'UNAVAILABLE'
  );
  if (hasAssessmentSnapshot) {
    completenessScore += rubric.assessmentSnapshotPoints;
    presentDimensions.push('ASSESSMENT_SNAPSHOT');
  } else {
    missingDimensions.push('ASSESSMENT_SNAPSHOT');
  }

  const hasValidTransferDate = Boolean(
    params.assessmentSnapshot &&
      normalizeUpper(params.assessmentSnapshot.transferDateStatus) === 'VALID' &&
      parseValidDate(params.assessmentSnapshot.recordedTransferDate) !== null
  );
  if (hasValidTransferDate) {
    completenessScore += rubric.validTransferDatePoints;
    presentDimensions.push('VALID_TRANSFER_DATE');
  } else {
    missingDimensions.push('VALID_TRANSFER_DATE');
  }

  const absenteeUpper = normalizeUpper(params.ownership?.absenteeStatus);
  const hasResolvedAbsentee = RESOLVED_ABSENTEE_VALUES.has(absenteeUpper);
  if (hasResolvedAbsentee) {
    completenessScore += rubric.resolvedAbsenteeStatusPoints;
    presentDimensions.push('ABSENTEE_CLASSIFICATION');
  } else {
    missingDimensions.push('ABSENTEE_CLASSIFICATION');
  }

  const outOfStateUpper = normalizeUpper(params.ownership?.outOfStateStatus);
  const hasResolvedOutOfState = RESOLVED_OUT_OF_STATE_VALUES.has(outOfStateUpper);
  if (hasResolvedOutOfState) {
    completenessScore += rubric.resolvedOutOfStateStatusPoints;
    presentDimensions.push('OUT_OF_STATE_CLASSIFICATION');
  } else {
    missingDimensions.push('OUT_OF_STATE_CLASSIFICATION');
  }

  const completenessLevel: ConfidenceLevelV2 =
    completenessScore >= rubric.highThreshold
      ? 'HIGH'
      : completenessScore >= rubric.mediumThreshold
      ? 'MEDIUM'
      : 'LOW';

  const completeness: CompletenessAssessmentV2 = {
    score: completenessScore,
    level: completenessLevel,
    presentDimensions,
    missingDimensions,
  };

  const freshness: SourceFreshnessAssessmentV2 = {
    activeCodeFeedState: params.activeCodeFeedState,
    activeCodePublisherUpdatedAt: params.activeCodePublisherUpdatedAt,
    activeCodeRetrievedAt: params.activeCodeRetrievedAt,
    activeCodeDaysSincePublisherUpdate: params.activeCodeDaysSincePublisherUpdate,
    activeCodeDrivesScore: params.activeCodeDrivesScore,
    historicalCodeOnlyDrivesScore: params.historicalCodeOnlyDrivesScore,
    taxSaleLatestRollYear: params.taxSaleLatestRollYear,
    taxSaleDrivesScore: params.taxSaleDrivesScore,
    assessmentEffectiveDate: toIsoOrNull(params.assessmentSnapshot?.assessmentEffectiveDate),
  };

  let finalLevel: ConfidenceLevelV2 = completenessLevel;
  let cappedByFreshness = false;
  let capReason: FreshnessCapReasonV2 | null = null;

  if (params.activeCodeDrivesScore) {
    if (params.activeCodeFeedState === 'STALE') {
      if (finalLevel === 'HIGH') {
        finalLevel = 'MEDIUM';
        cappedByFreshness = true;
        capReason = 'ACTIVE_CODE_PUBLISHER_STALE';
      }
    } else if (params.activeCodeFeedState === 'UNKNOWN') {
      if (finalLevel === 'HIGH') {
        finalLevel = 'MEDIUM';
        cappedByFreshness = true;
        capReason = 'ACTIVE_CODE_PUBLISHER_FRESHNESS_UNKNOWN';
      }
    }
  } else if (params.historicalCodeOnlyDrivesScore && finalLevel === 'HIGH') {
    finalLevel = 'MEDIUM';
    cappedByFreshness = true;
    capReason = 'HISTORICAL_CODE_EVIDENCE_ONLY';
  }

  const explanationParts: string[] = [
    `Parcel data completeness is ${completenessScore}/100 (${completenessLevel}).`,
  ];
  if (missingDimensions.length > 0) {
    explanationParts.push(`Missing/unknown completeness dimensions: ${missingDimensions.join(', ')}.`);
  }
  if (cappedByFreshness && capReason === 'ACTIVE_CODE_PUBLISHER_STALE') {
    const pubLabel = formatShortDate(params.activeCodePublisherUpdatedAt) || 'over 30 days ago';
    explanationParts.push(
      `Final confidence capped at MEDIUM because stale active code-enforcement data (publisher last updated ${pubLabel}) contributes to the score.`
    );
  } else if (cappedByFreshness && capReason === 'ACTIVE_CODE_PUBLISHER_FRESHNESS_UNKNOWN') {
    explanationParts.push(
      'Final confidence capped at MEDIUM because active code-enforcement publisher freshness is unknown.'
    );
  } else if (cappedByFreshness && capReason === 'HISTORICAL_CODE_EVIDENCE_ONLY') {
    explanationParts.push(
      'Final confidence capped at MEDIUM because code-enforcement points derive solely from historical or unconfirmed records.'
    );
  } else if (params.activeCodeDrivesScore && params.activeCodeFeedState === 'STALE') {
    const pubLabel = formatShortDate(params.activeCodePublisherUpdatedAt) || 'over 30 days ago';
    explanationParts.push(
      `Active code-enforcement publisher feed is stale (last updated ${pubLabel}).`
    );
  }

  return {
    level: finalLevel,
    completeness,
    freshness,
    cappedByFreshness,
    capReason,
    explanation: explanationParts.join(' '),
  };
}

function resolveScoreTier(
  score: number,
  eligibilityStatus: ParcelRankingEligibilityResult['status'],
  config: ScoringConfigV2
): ScoreTierV2 {
  if (eligibilityStatus === 'EXCLUDED_OUTSIDE_OMAHA') return 'EXCLUDED_OUTSIDE_OMAHA';
  if (eligibilityStatus === 'EXCLUDED_NON_INVESTABLE') return 'EXCLUDED_NON_INVESTABLE';
  if (score >= config.tiers.highSignalMinScore) return 'HIGH_SIGNAL_CLUSTER';
  if (score >= config.tiers.moderateSignalMinScore) return 'MODERATE_SIGNAL_CLUSTER';
  if (score >= config.tiers.mildSignalMinScore) return 'MILD_SIGNAL_CLUSTER';
  return 'LOW_CONTEXT_ONLY';
}

function sortExcludedSignalsDeterministically(items: ExcludedSignalV2[]): ExcludedSignalV2[] {
  return [...items].sort((a, b) => {
    const r = a.reason.localeCompare(b.reason);
    if (r !== 0) return r;
    const s = a.sourceName.localeCompare(b.sourceName);
    if (s !== 0) return s;
    return (a.evidenceId || '').localeCompare(b.evidenceId || '');
  });
}

/**
 * Pure, deterministic Opportunity Scoring Engine v2 (0-100).
 *
 * Consumes real Omaha property, Stage 19b ownership, NebraskaMAP assessment/transfer,
 * Douglas County tax-sale, Accela/active code enforcement, and 311 hotline structures.
 * Performs zero database calls and zero mutations.
 */
export function calculateOpportunityScoreV2(
  input: OpportunityScoreV2Input,
  config: ScoringConfigV2 = SCORING_CONFIG_V2
): OpportunityScoreV2Result {
  const refDate = input.referenceDate ?? new Date();
  const computedAt = refDate.toISOString();
  const parcelId = input.property?.parcelId?.trim() || null;

  const categoryCaps: CategoryTotalsV2 = {
    codeEnforcement: config.categories.CODE_ENFORCEMENT.maxPoints,
    taxSaleHistory: config.categories.TAX_SALE_HISTORY.maxPoints,
    ownershipAndTenure: config.categories.OWNERSHIP_AND_TENURE.maxPoints,
    signalRecency: config.categories.SIGNAL_RECENCY.maxPoints,
    signalConvergence: config.categories.SIGNAL_CONVERGENCE.maxPoints,
  };

  // STEP 0: Omaha boundary & public/exempt/utility ranking gate
  const eligibility = evaluateParcelRankingEligibility(input.property, input.ownership, config);
  if (!eligibility.isEligibleForRanking) {
    const tier = resolveScoreTier(0, eligibility.status, config);
    const zeroTotals: CategoryTotalsV2 = {
      codeEnforcement: 0,
      taxSaleHistory: 0,
      ownershipAndTenure: 0,
      signalRecency: 0,
      signalConvergence: 0,
    };
    const gatedConfidence: ConfidenceAssessmentV2 = {
      level: 'NOT_APPLICABLE',
      completeness: {
        score: null,
        level: 'NOT_APPLICABLE',
        presentDimensions: [],
        missingDimensions: [],
      },
      freshness: {
        activeCodeFeedState: 'NOT_APPLICABLE',
        activeCodePublisherUpdatedAt: null,
        activeCodeRetrievedAt: null,
        activeCodeDaysSincePublisherUpdate: null,
        activeCodeDrivesScore: false,
        historicalCodeOnlyDrivesScore: false,
        taxSaleLatestRollYear: null,
        taxSaleDrivesScore: false,
        assessmentEffectiveDate: toIsoOrNull(input.assessmentSnapshot?.assessmentEffectiveDate),
      },
      cappedByFreshness: false,
      capReason: null,
      explanation:
        eligibility.status === 'EXCLUDED_OUTSIDE_OMAHA'
          ? 'Parcel is outside Omaha municipal limits or unresolved; investor scoring is not applicable.'
          : 'Parcel is gated from investor opportunity rankings as a public, tax-exempt, or utility property; its public-record profile remains accessible.',
    };

    const breakdown: ScoreBreakdownV2 = {
      scoreVersion: config.scoreVersion,
      computedAt,
      parcelId,
      eligibilityStatus: eligibility.status,
      eligibilityReasons: eligibility.reasons,
      score: 0,
      tier,
      tierLabel: config.tiers.labels[tier],
      confidence: gatedConfidence,
      categoryTotals: zeroTotals,
      categoryCaps,
      factors: [],
      excludedSignals: [],
      limitations: [
        ...eligibility.reasons,
        'Public-record profile visibility is preserved; gating affects investor opportunity ranking only.',
      ],
      disclaimer: config.disclaimer,
    };

    return {
      scoreVersion: config.scoreVersion,
      eligibilityStatus: eligibility.status,
      totalScore: 0,
      tier,
      tierLabel: config.tiers.labels[tier],
      dataConfidence: 'NOT_APPLICABLE',
      categoryTotals: zeroTotals,
      breakdown,
    };
  }

  const factors: ScoreFactorV2[] = [];
  const excludedSignals: ExcludedSignalV2[] = [];
  const limitationsSet = new Set<string>();

  // Record unverified Omaha 311 Hotline reports strictly as 0-pt excluded signals
  if (input.hotlineReports && input.hotlineReports.length > 0) {
    for (const report of input.hotlineReports) {
      const evidenceId = report.requestId?.trim() || report.id;
      excludedSignals.push({
        reason: 'UNVERIFIED_311_COMPLAINT',
        sourceName: 'OMAHA_HOTLINE',
        evidenceId,
        points: 0,
        note: `Unverified Omaha 311 Hotline complaint (${evidenceId}) contributes strictly 0 scoring points.`,
      });
    }
    limitationsSet.add(
      'Unverified Omaha 311 citizen complaints are excluded from positive scoring (0 points).'
    );
  }

  // =========================================================================
  // CATEGORY 1: VERIFIED MUNICIPAL CODE ENFORCEMENT (Max 45 pts)
  // =========================================================================
  const cfgCode = config.categories.CODE_ENFORCEMENT;
  const { uniqueAssessed, excluded: excludedViolations } = filterAndDeduplicateCodeViolations(
    input.codeViolations,
    {
      publisherContext: input.codeEnforcementPublisherContext,
      referenceDate: refDate,
    }
  );
  excludedSignals.push(...excludedViolations);

  // Separate officially closed & unfounded cases (strictly 0 positive pts)
  const openAssessed: AssessedCase[] = [];
  for (const item of uniqueAssessed) {
    if (item.assessment.isOfficiallyUnfounded) {
      excludedSignals.push({
        reason: 'OFFICIALLY_UNFOUNDED_CASE',
        sourceName: item.assessment.sourceName,
        evidenceId: item.assessment.caseNumber,
        points: 0,
        note: `Case ${item.assessment.caseNumber} was closed as unfounded (no violation found) and contributes 0 points.`,
      });
      continue;
    }
    if (item.assessment.isOfficiallyClosed) {
      excludedSignals.push({
        reason: 'OFFICIALLY_CLOSED_CASE',
        sourceName: item.assessment.sourceName,
        evidenceId: item.assessment.caseNumber,
        points: 0,
        note: `Case ${item.assessment.caseNumber} is officially closed (${item.assessment.officialStage}) and contributes 0 points.`,
      });
      continue;
    }
    openAssessed.push(item);
  }

  let codeEnforcementPoints = 0;
  let hasConfirmedActiveCode = false;
  let activeCodeDrivesScore = false;
  let historicalCodeOnlyDrivesScore = false;
  let severePrimaryCaseKey: string | null = null;
  let severePrimaryRuleId: string | null = null;
  let severePrimaryPoints = 0;

  // 1A. Primary Code Case (highest provenance/severity tier wins)
  const activeFeedSevere = pickHighestPriorityCase(
    openAssessed,
    ({ assessment }) => assessment.evidenceTier === 'LATEST_ACTIVE_FEED' && assessment.isSevereCase
  );
  const activeFeedConfirmed = pickHighestPriorityCase(
    openAssessed,
    ({ assessment }) =>
      assessment.evidenceTier === 'LATEST_ACTIVE_FEED' && !assessment.isPendingInspection
  );
  const activeFeedPending = pickHighestPriorityCase(
    openAssessed,
    ({ assessment }) =>
      assessment.evidenceTier === 'LATEST_ACTIVE_FEED' && assessment.isPendingInspection
  );
  const absentActiveUnconfirmed = pickHighestPriorityCase(
    openAssessed,
    ({ assessment }) => assessment.evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED'
  );
  const historicalUnconfirmed = pickHighestPriorityCase(
    openAssessed,
    ({ assessment }) => assessment.evidenceTier === 'HISTORICAL_UNCONFIRMED_STAGE'
  );

  if (activeFeedSevere) {
    const { caseKey, violation, assessment } = activeFeedSevere;
    const isFresh = assessment.publisherFreshnessState === 'CURRENT';
    const r = isFresh
      ? cfgCode.rules.CODE_ACTIVE_SEVERE_FRESH
      : cfgCode.rules.CODE_ACTIVE_SEVERE_STALE;
    const pubDate = formatShortDate(assessment.publisherTimestamp);
    codeEnforcementPoints += r.points;
    hasConfirmedActiveCode = true;
    activeCodeDrivesScore = true;
    severePrimaryCaseKey = caseKey;
    severePrimaryRuleId = r.id;
    severePrimaryPoints = r.points;
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${assessment.caseNumber})`,
      points: r.points,
      description: isFresh
        ? `Case #${assessment.caseNumber} (${violation.hasDemoOrder ? 'demolition order' : violation.severity}) is present in Omaha's latest active code snapshot (publisher updated ${pubDate}).`
        : `Case #${assessment.caseNumber} (${violation.hasDemoOrder ? 'demolition order' : violation.severity}) is in the latest imported active snapshot, discounted because publisher data was last updated ${pubDate || 'at an unknown time'}.`,
      sourceName: assessment.sourceName,
      provenanceTier: 'LATEST_ACTIVE_FEED',
      evidenceId: assessment.caseNumber,
      sourceRecordId: violation.latestSourceRecordId ?? null,
      authoritativeEventDate: assessment.authoritativeEventDate,
      publisherUpdatedAt: assessment.publisherTimestamp,
      retrievedAt: assessment.dealBeaconObservedAt,
      publisherFreshness: assessment.publisherFreshnessState,
      limitationNote: isFresh
        ? 'Active-feed snapshot membership reflects published municipal records, not independent field verification today.'
        : 'Upstream active code publisher feed is stale or unverified; discounted weight applied and snapshot membership does not confirm active condition today.',
    });
  } else if (activeFeedConfirmed) {
    const { violation, assessment } = activeFeedConfirmed;
    const isFresh = assessment.publisherFreshnessState === 'CURRENT';
    const r = isFresh
      ? cfgCode.rules.CODE_ACTIVE_CONFIRMED_FRESH
      : cfgCode.rules.CODE_ACTIVE_CONFIRMED_STALE;
    const pubDate = formatShortDate(assessment.publisherTimestamp);
    codeEnforcementPoints += r.points;
    hasConfirmedActiveCode = true;
    activeCodeDrivesScore = true;
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${assessment.caseNumber})`,
      points: r.points,
      description: isFresh
        ? `Case #${assessment.caseNumber} (${assessment.officialStageLabel}) is present in Omaha's latest active code snapshot (publisher updated ${pubDate}).`
        : `Case #${assessment.caseNumber} (${assessment.officialStageLabel}) is in the latest imported active snapshot, discounted because publisher data was last updated ${pubDate || 'at an unknown time'}.`,
      sourceName: assessment.sourceName,
      provenanceTier: 'LATEST_ACTIVE_FEED',
      evidenceId: assessment.caseNumber,
      sourceRecordId: violation.latestSourceRecordId ?? null,
      authoritativeEventDate: assessment.authoritativeEventDate,
      publisherUpdatedAt: assessment.publisherTimestamp,
      retrievedAt: assessment.dealBeaconObservedAt,
      publisherFreshness: assessment.publisherFreshnessState,
      limitationNote: isFresh
        ? 'Active-feed snapshot membership reflects published municipal records, not independent field verification today.'
        : 'Upstream active code publisher feed is stale or unverified; discounted weight applied and snapshot membership does not confirm active condition today.',
    });
  } else if (activeFeedPending) {
    const { violation, assessment } = activeFeedPending;
    const isFresh = assessment.publisherFreshnessState === 'CURRENT';
    const r = isFresh
      ? cfgCode.rules.CODE_ACTIVE_PENDING_FRESH
      : cfgCode.rules.CODE_ACTIVE_PENDING_STALE;
    const pubDate = formatShortDate(assessment.publisherTimestamp);
    codeEnforcementPoints += r.points;
    activeCodeDrivesScore = true;
    // NOTE: INSPECTION_PENDING intentionally does NOT set hasConfirmedActiveCode = true.
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${assessment.caseNumber})`,
      points: r.points,
      description: `Case #${assessment.caseNumber} is in Omaha's latest active snapshot with stage INSPECTION_PENDING (violation not yet verified${pubDate ? `; publisher updated ${pubDate}` : ''}).`,
      sourceName: assessment.sourceName,
      provenanceTier: 'LATEST_ACTIVE_FEED',
      evidenceId: assessment.caseNumber,
      sourceRecordId: violation.latestSourceRecordId ?? null,
      authoritativeEventDate: assessment.authoritativeEventDate,
      publisherUpdatedAt: assessment.publisherTimestamp,
      retrievedAt: assessment.dealBeaconObservedAt,
      publisherFreshness: assessment.publisherFreshnessState,
      limitationNote:
        'Pending municipal inspection has not confirmed a code violation and does not unlock multi-signal convergence.',
    });
  } else if (absentActiveUnconfirmed) {
    const { caseKey, violation, assessment } = absentActiveUnconfirmed;
    const r = assessment.isSevereCase
      ? cfgCode.rules.CODE_ABSENT_ACTIVE_SEVERE
      : cfgCode.rules.CODE_ABSENT_ACTIVE_UNCONFIRMED;
    const absentStr = formatShortDate(violation.absentFromActiveFeedAt);
    codeEnforcementPoints += r.points;
    historicalCodeOnlyDrivesScore = true;
    if (assessment.isSevereCase) {
      severePrimaryCaseKey = caseKey;
      severePrimaryRuleId = r.id;
      severePrimaryPoints = r.points;
    }
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${assessment.caseNumber})`,
      points: r.points,
      description: `Case #${assessment.caseNumber} (${assessment.officialStageLabel}) was previously observed in Omaha's active feed and absent from the latest snapshot${absentStr ? ` (${absentStr})` : ''}.`,
      sourceName: assessment.sourceName,
      provenanceTier: 'ABSENT_FROM_LATEST_ACTIVE',
      evidenceId: assessment.caseNumber,
      sourceRecordId: violation.latestSourceRecordId ?? null,
      authoritativeEventDate: assessment.authoritativeEventDate,
      publisherUpdatedAt: assessment.publisherTimestamp,
      retrievedAt: assessment.dealBeaconObservedAt,
      publisherFreshness: assessment.publisherFreshnessState,
      limitationNote:
        'Absence from the active feed does not confirm official closure or compliance; reduced unconfirmed weight applied.',
    });
  } else if (historicalUnconfirmed) {
    const { caseKey, violation, assessment } = historicalUnconfirmed;
    const r = assessment.isSevereCase
      ? cfgCode.rules.CODE_HISTORICAL_OPEN_SEVERE
      : assessment.isPendingInspection
      ? cfgCode.rules.CODE_HISTORICAL_OPEN_PENDING
      : cfgCode.rules.CODE_HISTORICAL_OPEN_STANDARD;
    const eventStr = formatShortDate(assessment.authoritativeEventDate);
    codeEnforcementPoints += r.points;
    historicalCodeOnlyDrivesScore = true;
    if (assessment.isSevereCase) {
      severePrimaryCaseKey = caseKey;
      severePrimaryRuleId = r.id;
      severePrimaryPoints = r.points;
    }
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${assessment.caseNumber})`,
      points: r.points,
      description: `Case #${assessment.caseNumber} (${assessment.officialStageLabel}${eventStr ? `, updated ${eventStr}` : ''}) exists only in the static 2024 historical Accela extract and was never observed in Omaha's active feed.`,
      sourceName: assessment.sourceName,
      provenanceTier: 'HISTORICAL_BASELINE_ONLY',
      evidenceId: assessment.caseNumber,
      sourceRecordId: violation.latestSourceRecordId ?? null,
      authoritativeEventDate: assessment.authoritativeEventDate,
      publisherUpdatedAt: assessment.publisherTimestamp,
      retrievedAt: null,
      publisherFreshness: 'HISTORICAL_EXTRACT',
      limitationNote:
        'Historical 2024 extract only; current enforcement status is unverified and does not unlock convergence.',
    });
  }

  // 1B. Repeat Open Non-Closed Municipal Code Cases (2+ distinct cases filed within 24 months)
  const recentOpenCases = openAssessed.filter(({ violation }) => {
    const filingIso = getViolationFilingDate(violation);
    const filingDate = parseValidDate(filingIso);
    if (!filingDate) return false;
    const daysAgo = (refDate.getTime() - filingDate.getTime()) / MS_PER_DAY;
    return daysAgo >= 0 && daysAgo <= config.repeatViolationWindowDays;
  });

  if (recentOpenCases.length >= 2) {
    const activeRepeatLead = pickHighestPriorityCase(
      recentOpenCases,
      ({ assessment }) => assessment.evidenceTier === 'LATEST_ACTIVE_FEED'
    );
    if (activeRepeatLead) {
      const isFresh = activeRepeatLead.assessment.publisherFreshnessState === 'CURRENT';
      const r = isFresh
        ? cfgCode.rules.CODE_REPEAT_ACTIVE_24M_FRESH
        : cfgCode.rules.CODE_REPEAT_ACTIVE_24M_STALE;
      codeEnforcementPoints += r.points;
      activeCodeDrivesScore = true;
      if (!activeRepeatLead.assessment.isPendingInspection) {
        hasConfirmedActiveCode = true;
      }
      factors.push({
        ruleId: r.id,
        category: r.category,
        label: `${r.label} (${recentOpenCases.length} distinct cases)`,
        points: r.points,
        description: `${recentOpenCases.length} distinct non-closed municipal code cases opened within 24 months, including active-feed case #${activeRepeatLead.assessment.caseNumber}.`,
        sourceName: activeRepeatLead.assessment.sourceName,
        provenanceTier: 'LATEST_ACTIVE_FEED',
        evidenceId: activeRepeatLead.assessment.caseNumber,
        sourceRecordId: activeRepeatLead.violation.latestSourceRecordId ?? null,
        authoritativeEventDate: activeRepeatLead.assessment.authoritativeEventDate,
        publisherUpdatedAt: activeRepeatLead.assessment.publisherTimestamp,
        retrievedAt: activeRepeatLead.assessment.dealBeaconObservedAt,
        publisherFreshness: activeRepeatLead.assessment.publisherFreshnessState,
        limitationNote:
          'Repeat count strictly excludes closed, unfounded, quarantined, and duplicate case entries.',
      });
    } else {
      const lead = pickHighestPriorityCase(recentOpenCases, () => true)!;
      const r = cfgCode.rules.CODE_REPEAT_HISTORICAL_24M;
      codeEnforcementPoints += r.points;
      if (!activeCodeDrivesScore) {
        historicalCodeOnlyDrivesScore = true;
      }
      factors.push({
        ruleId: r.id,
        category: r.category,
        label: `${r.label} (${recentOpenCases.length} distinct cases)`,
        points: r.points,
        description: `${recentOpenCases.length} distinct non-closed historical/unconfirmed code cases opened within 24 months (e.g. #${lead.assessment.caseNumber}), none present in the latest active feed.`,
        sourceName: lead.assessment.sourceName,
        provenanceTier:
          lead.assessment.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE'
            ? 'ABSENT_FROM_LATEST_ACTIVE'
            : 'HISTORICAL_BASELINE_ONLY',
        evidenceId: lead.assessment.caseNumber,
        sourceRecordId: lead.violation.latestSourceRecordId ?? null,
        authoritativeEventDate: lead.assessment.authoritativeEventDate,
        publisherUpdatedAt: lead.assessment.publisherTimestamp,
        retrievedAt: lead.assessment.dealBeaconObservedAt,
        publisherFreshness: lead.assessment.publisherFreshnessState,
        limitationNote:
          'Historical/unconfirmed repeat cases only; current active enforcement is not verified.',
      });
    }
  }

  // 1C. Municipal Vacancy Flag (prefer separate case before same-case capped severe case)
  const separateActiveVacancy = severePrimaryCaseKey
    ? pickHighestPriorityCase(
        openAssessed,
        ({ caseKey, assessment }) =>
          assessment.vacancyIndicator === 'LATEST_ACTIVE_FEED_VACANCY' &&
          caseKey !== severePrimaryCaseKey
      )
    : null;
  const activeVacancyCase =
    separateActiveVacancy ??
    pickHighestPriorityCase(
      openAssessed,
      ({ assessment }) => assessment.vacancyIndicator === 'LATEST_ACTIVE_FEED_VACANCY'
    );

  const separateHistoricalVacancy = severePrimaryCaseKey
    ? pickHighestPriorityCase(
        openAssessed,
        ({ caseKey, assessment }) =>
          (assessment.vacancyIndicator === 'HISTORICAL_VACANCY' ||
            assessment.vacancyIndicator === 'PREVIOUSLY_ACTIVE_UNCONFIRMED_VACANCY') &&
          caseKey !== severePrimaryCaseKey
      )
    : null;
  const historicalVacancyCase =
    separateHistoricalVacancy ??
    pickHighestPriorityCase(
      openAssessed,
      ({ assessment }) =>
        assessment.vacancyIndicator === 'HISTORICAL_VACANCY' ||
        assessment.vacancyIndicator === 'PREVIOUSLY_ACTIVE_UNCONFIRMED_VACANCY'
    );

  if (activeVacancyCase) {
    const { caseKey, violation, assessment } = activeVacancyCase;
    const isFresh = assessment.publisherFreshnessState === 'CURRENT';
    const isSameSevereCase = Boolean(severePrimaryCaseKey && caseKey === severePrimaryCaseKey);
    const uncappedRule = isFresh
      ? cfgCode.rules.VACANCY_ACTIVE_FRESH
      : cfgCode.rules.VACANCY_ACTIVE_STALE;
    const r = isSameSevereCase
      ? isFresh
        ? cfgCode.rules.VACANCY_SAME_CASE_CAPPED_FRESH
        : cfgCode.rules.VACANCY_SAME_CASE_CAPPED_STALE
      : uncappedRule;
    const pubDate = formatShortDate(assessment.publisherTimestamp);
    codeEnforcementPoints += r.points;
    activeCodeDrivesScore = true;
    if (!assessment.isPendingInspection) {
      hasConfirmedActiveCode = true;
    }
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${assessment.caseNumber})`,
      points: r.points,
      description: isSameSevereCase
        ? `Same-case stacking cap applied: Case #${assessment.caseNumber} already triggered ${severePrimaryRuleId} (+${severePrimaryPoints}), so its vacancy flag is capped at +${r.points} (reduced from +${uncappedRule.points}).`
        : isFresh
        ? `Case #${assessment.caseNumber} carries a municipal vacancy flag in Omaha's latest active snapshot (publisher updated ${pubDate}).`
        : `Case #${assessment.caseNumber} carries a municipal vacancy flag in the latest imported active snapshot, discounted because publisher data was last updated ${pubDate || 'at an unknown time'}.`,
      sourceName: assessment.sourceName,
      provenanceTier: 'LATEST_ACTIVE_FEED',
      evidenceId: assessment.caseNumber,
      sourceRecordId: violation.latestSourceRecordId ?? null,
      authoritativeEventDate: assessment.authoritativeEventDate,
      publisherUpdatedAt: assessment.publisherTimestamp,
      retrievedAt: assessment.dealBeaconObservedAt,
      publisherFreshness: assessment.publisherFreshnessState,
      limitationNote:
        'A municipal vacancy flag reflects an inspection snapshot record and does not confirm current occupancy today.',
      sameCaseCapApplied: isSameSevereCase || undefined,
      uncappedPoints: isSameSevereCase ? uncappedRule.points : undefined,
    });
  } else if (historicalVacancyCase) {
    const { caseKey, violation, assessment } = historicalVacancyCase;
    const isSameSevereCase = Boolean(severePrimaryCaseKey && caseKey === severePrimaryCaseKey);
    const uncappedRule = cfgCode.rules.VACANCY_HISTORICAL_OPEN;
    const r = isSameSevereCase
      ? cfgCode.rules.VACANCY_HISTORICAL_SAME_CASE_CAPPED
      : uncappedRule;
    codeEnforcementPoints += r.points;
    if (!activeCodeDrivesScore) {
      historicalCodeOnlyDrivesScore = true;
    }
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${assessment.caseNumber})`,
      points: r.points,
      description: isSameSevereCase
        ? `Same-case stacking cap applied: Historical Case #${assessment.caseNumber} already triggered ${severePrimaryRuleId} (+${severePrimaryPoints}), capping historical vacancy at +${r.points} (reduced from +${uncappedRule.points}).`
        : `Case #${assessment.caseNumber} noted vacancy in ${assessment.sourceDisplayLabel} but is not present in the latest active feed.`,
      sourceName: assessment.sourceName,
      provenanceTier:
        assessment.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE'
          ? 'ABSENT_FROM_LATEST_ACTIVE'
          : 'HISTORICAL_BASELINE_ONLY',
      evidenceId: assessment.caseNumber,
      sourceRecordId: violation.latestSourceRecordId ?? null,
      authoritativeEventDate: assessment.authoritativeEventDate,
      publisherUpdatedAt: assessment.publisherTimestamp,
      retrievedAt: assessment.dealBeaconObservedAt,
      publisherFreshness: assessment.publisherFreshnessState,
      limitationNote:
        'Historical vacancy evidence is not verified in the latest active code snapshot and does not confirm current occupancy.',
      sameCaseCapApplied: isSameSevereCase || undefined,
      uncappedPoints: isSameSevereCase ? uncappedRule.points : undefined,
    });
  }

  codeEnforcementPoints = Math.min(codeEnforcementPoints, cfgCode.maxPoints);

  // =========================================================================
  // CATEGORY 2: HISTORICAL TAX-SALE SNAPSHOTS (Max 20 pts)
  // =========================================================================
  const cfgTax = config.categories.TAX_SALE_HISTORY;
  const { validLiens, excluded: excludedTaxLiens } = filterAndDeduplicateTaxLiens(input.taxLiens);
  excludedSignals.push(...excludedTaxLiens);

  let taxSalePoints = 0;
  let hasSubstantiveTaxSale = false;
  let taxSaleLatestRollYear: number | null = null;

  if (validLiens.length > 0) {
    const threshold = cfgTax.nominalCertificateThresholdDollars;
    const substantiveLiens = validLiens.filter((l) => l.amountDollars >= threshold);
    const refYear = refDate.getUTCFullYear();

    const allYears = validLiens
      .map((l) => l.taxYear)
      .filter((y): y is number => y !== null);
    if (allYears.length > 0) {
      taxSaleLatestRollYear = Math.max(...allYears);
    }

    if (substantiveLiens.length > 0) {
      hasSubstantiveTaxSale = true;
      const lead = substantiveLiens[0]; // deterministically sorted by year desc, amount desc
      const rollAge = lead.taxYear !== null ? refYear - lead.taxYear : null;
      const formattedAmt = `$${lead.amountDollars.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;

      const primaryRule =
        rollAge !== null && rollAge >= 0 && rollAge <= cfgTax.recentRollMaxAgeYears
          ? cfgTax.rules.TAX_SALE_RECENT_ROLL
          : rollAge !== null && rollAge >= 0 && rollAge <= cfgTax.olderRollMaxAgeYears
          ? cfgTax.rules.TAX_SALE_OLDER_ROLL
          : cfgTax.rules.TAX_SALE_AGED_OR_UNSPECIFIED_ROLL;

      taxSalePoints += primaryRule.points;
      const yearLabel = lead.taxYear !== null ? `${lead.taxYear} roll` : 'roll year unspecified';
      const absentCaveat =
        lead.observationStatus === 'ABSENT_FROM_LATEST_SNAPSHOT'
          ? ' Previously observed in snapshot; absent from latest snapshot (redemption unconfirmed).'
          : '';

      factors.push({
        ruleId: primaryRule.id,
        category: primaryRule.category,
        label: `${primaryRule.label} (${yearLabel}, ${formattedAmt})`,
        points: primaryRule.points,
        description: `Parcel appears in Douglas County tax-sale snapshot (${yearLabel}, certificate ${formattedAmt}).${absentCaveat}`,
        sourceName: lead.sourceName,
        provenanceTier: 'COUNTY_TAX_SALE_SNAPSHOT',
        evidenceId: lead.evidenceId,
        sourceRecordId: lead.latestSourceRecordId,
        authoritativeEventDate: lead.taxYear !== null ? `${lead.taxYear}-01-01T00:00:00.000Z` : null,
        publisherUpdatedAt: null,
        retrievedAt: lead.lastObservedAt,
        publisherFreshness: 'SNAPSHOT_STATIC',
        limitationNote:
          'Historical Douglas County tax-sale snapshot does not confirm current unpaid delinquency, redemption status, or active foreclosure.',
      });

      const distinctSubstantiveYears = new Set(
        substantiveLiens
          .map((l) => l.taxYear)
          .filter((y): y is number => y !== null)
      );
      if (distinctSubstantiveYears.size >= 2) {
        const multiRule = cfgTax.rules.TAX_SALE_MULTI_YEAR_APPEARANCE;
        const sortedYears = Array.from(distinctSubstantiveYears).sort((a, b) => b - a);
        taxSalePoints += multiRule.points;
        factors.push({
          ruleId: multiRule.id,
          category: multiRule.category,
          label: `${multiRule.label} (${sortedYears.join(', ')})`,
          points: multiRule.points,
          description: `Substantive tax-sale certificates (>= $${threshold.toFixed(2)}) observed across ${sortedYears.length} distinct roll years: ${sortedYears.join(', ')}.`,
          sourceName: lead.sourceName,
          provenanceTier: 'COUNTY_TAX_SALE_SNAPSHOT',
          evidenceId: `TAX-SALE-YEARS-${sortedYears.join('-')}`,
          sourceRecordId: lead.latestSourceRecordId,
          authoritativeEventDate: `${sortedYears[0]}-01-01T00:00:00.000Z`,
          publisherUpdatedAt: null,
          retrievedAt: lead.lastObservedAt,
          publisherFreshness: 'SNAPSHOT_STATIC',
          limitationNote:
            'Multi-year historical tax-sale appearances do not confirm current tax delinquency or foreclosure.',
        });
      }

      limitationsSet.add(
        'Historical Douglas County tax-sale snapshots do not prove current unpaid delinquency or active foreclosure.'
      );
    } else {
      // Nominal-certificate sliver-lot cap (< configurable threshold, default $100)
      const leadNominal = validLiens[0];
      const nominalRule = cfgTax.rules.TAX_SALE_NOMINAL_CERTIFICATE_CAPPED;
      const formattedAmt = `$${leadNominal.amountDollars.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
      const yearLabel =
        leadNominal.taxYear !== null ? `${leadNominal.taxYear} roll` : 'roll year unspecified';
      taxSalePoints += nominalRule.points;
      factors.push({
        ruleId: nominalRule.id,
        category: nominalRule.category,
        label: `${nominalRule.label} (${yearLabel}, ${formattedAmt} < $${threshold})`,
        points: nominalRule.points,
        description: `Matched tax-sale certificate (${yearLabel}, ${formattedAmt}) is below the $${threshold.toFixed(2)} substantive threshold; capped at +${nominalRule.points} to avoid sliver-lot inflation and excluded from convergence.`,
        sourceName: leadNominal.sourceName,
        provenanceTier: 'COUNTY_TAX_SALE_SNAPSHOT',
        evidenceId: leadNominal.evidenceId,
        sourceRecordId: leadNominal.latestSourceRecordId,
        authoritativeEventDate:
          leadNominal.taxYear !== null ? `${leadNominal.taxYear}-01-01T00:00:00.000Z` : null,
        publisherUpdatedAt: null,
        retrievedAt: leadNominal.lastObservedAt,
        publisherFreshness: 'SNAPSHOT_STATIC',
        limitationNote:
          'Nominal tax-sale certificates often represent sliver lots or minor fee balances and do not confirm substantive financial distress.',
      });
      limitationsSet.add(
        `Tax-sale certificate below the $${threshold} substantive threshold was capped to prevent sliver-lot false positives.`
      );
    }
  }

  taxSalePoints = Math.min(taxSalePoints, cfgTax.maxPoints);

  // =========================================================================
  // CATEGORY 3: OWNERSHIP & RECORDED TRANSFER TENURE (Max 16 / Standalone 14)
  // =========================================================================
  const cfgOwn = config.categories.OWNERSHIP_AND_TENURE;
  let ownershipPoints = 0;

  const outOfStateUpper = normalizeUpper(input.ownership?.outOfStateStatus);
  const absenteeUpper = normalizeUpper(input.ownership?.absenteeStatus);

  if (outOfStateUpper === 'OUT_OF_STATE') {
    const r = cfgOwn.rules.OWNER_OUT_OF_STATE;
    ownershipPoints += r.points;
    const stateSuffix = input.ownership?.mailingState?.trim()
      ? ` [${input.ownership.mailingState.trim().toUpperCase()}]`
      : '';
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label}${stateSuffix}`,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_ASSESSOR',
      provenanceTier: 'COUNTY_OWNERSHIP_RECORD',
      evidenceId: input.ownership?.id ?? parcelId,
      sourceRecordId: null,
      authoritativeEventDate: null,
      publisherUpdatedAt: null,
      retrievedAt: null,
      publisherFreshness: 'SNAPSHOT_STATIC',
      limitationNote:
        'Out-of-state mailing classification is estimated from public county mailing vs. situs addresses and does not confirm vacancy or seller motivation.',
    });
  } else if (POSITIVE_ABSENTEE_VALUES.has(absenteeUpper)) {
    const r = cfgOwn.rules.OWNER_ABSENTEE_IN_STATE;
    ownershipPoints += r.points;
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: r.label,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_ASSESSOR',
      provenanceTier: 'COUNTY_OWNERSHIP_RECORD',
      evidenceId: input.ownership?.id ?? parcelId,
      sourceRecordId: null,
      authoritativeEventDate: null,
      publisherUpdatedAt: null,
      retrievedAt: null,
      publisherFreshness: 'SNAPSHOT_STATIC',
      limitationNote:
        'Likely-absentee status is an algorithmic mailing-vs-situs estimate, not verified occupancy.',
    });
  }

  // Recorded transfer tenure strictly requires NebraskaMAP transferDateStatus === 'VALID'
  const snap = input.assessmentSnapshot;
  const transferStatusUpper = normalizeUpper(snap?.transferDateStatus);
  if (transferStatusUpper.startsWith('QUARANTINED_')) {
    excludedSignals.push({
      reason: 'QUARANTINED_TRANSFER_DATE',
      sourceName: snap?.sourceName || 'NEBRASKAMAP_STATEWIDE_PARCELS',
      evidenceId: snap?.id ?? snap?.sourceParcelId ?? parcelId,
      points: 0,
      note: `Recorded transfer date was quarantined (${snap?.transferDateStatus}) and excluded from tenure scoring.`,
    });
  } else if (transferStatusUpper === 'VALID') {
    const transferDate = parseValidDate(snap?.recordedTransferDate);
    if (transferDate && transferDate.getTime() <= refDate.getTime()) {
      const tenureYears = (refDate.getTime() - transferDate.getTime()) / (MS_PER_DAY * DAYS_PER_YEAR);
      const wholeYears = Math.floor(tenureYears);
      const transferIso = transferDate.toISOString();
      const snapshotSource = snap?.sourceName || 'NEBRASKAMAP_STATEWIDE_PARCELS';

      if (tenureYears >= cfgOwn.longTenureMinYears) {
        const r = cfgOwn.rules.TRANSFER_TENURE_LONG;
        ownershipPoints += r.points;
        factors.push({
          ruleId: r.id,
          category: r.category,
          label: `${r.label} (~${wholeYears} yrs)`,
          points: r.points,
          description: `Last valid recorded transfer date (${formatShortDate(transferIso)}) is approximately ${wholeYears} years before the evaluation date.`,
          sourceName: snapshotSource,
          provenanceTier: 'STATE_ASSESSMENT_SNAPSHOT',
          evidenceId: snap?.id ?? snap?.sourceParcelId ?? parcelId,
          sourceRecordId: snap?.latestSourceRecordId ?? null,
          authoritativeEventDate: transferIso,
          publisherUpdatedAt: toIsoOrNull(snap?.sourcePublishedAt) ?? toIsoOrNull(snap?.assessmentEffectiveDate),
          retrievedAt: toIsoOrNull(snap?.extractedAt),
          publisherFreshness: 'SNAPSHOT_STATIC',
          limitationNote:
            'Recorded transfer date is not proof of uninterrupted current ownership duration, mortgage balance, or equity.',
        });
      } else if (tenureYears >= cfgOwn.mediumTenureMinYears) {
        const r = cfgOwn.rules.TRANSFER_TENURE_MEDIUM;
        ownershipPoints += r.points;
        factors.push({
          ruleId: r.id,
          category: r.category,
          label: `${r.label} (~${wholeYears} yrs)`,
          points: r.points,
          description: `Last valid recorded transfer date (${formatShortDate(transferIso)}) is approximately ${wholeYears} years before the evaluation date.`,
          sourceName: snapshotSource,
          provenanceTier: 'STATE_ASSESSMENT_SNAPSHOT',
          evidenceId: snap?.id ?? snap?.sourceParcelId ?? parcelId,
          sourceRecordId: snap?.latestSourceRecordId ?? null,
          authoritativeEventDate: transferIso,
          publisherUpdatedAt: toIsoOrNull(snap?.sourcePublishedAt) ?? toIsoOrNull(snap?.assessmentEffectiveDate),
          retrievedAt: toIsoOrNull(snap?.extractedAt),
          publisherFreshness: 'SNAPSHOT_STATIC',
          limitationNote:
            'Recorded transfer date is not proof of uninterrupted current ownership duration, mortgage balance, or equity.',
        });
      }
    }
  }

  const hasAnyCodeOrTaxDistress = codeEnforcementPoints > 0 || taxSalePoints > 0;
  const effectiveOwnershipCap = hasAnyCodeOrTaxDistress
    ? cfgOwn.maxPoints
    : Math.min(cfgOwn.maxPoints, cfgOwn.standaloneMaxPoints);
  ownershipPoints = Math.min(ownershipPoints, effectiveOwnershipCap);

  if (ownershipPoints > 0) {
    limitationsSet.add(
      'Ownership mailing classifications and recorded transfer tenure are contextual public-record indicators, not confirmed occupancy or equity.'
    );
  }

  // =========================================================================
  // CATEGORY 4: AUTHORITATIVE SIGNAL RECENCY (Max 9 pts)
  // Strictly authoritative municipal eventDate on confirmed active-feed cases.
  // DealBeacon ingestion / sync timestamps are strictly excluded.
  // =========================================================================
  const cfgRec = config.categories.SIGNAL_RECENCY;
  let recencyPoints = 0;

  let newestActiveEvent: {
    daysAgo: number;
    eventDate: string;
    caseKey: string;
    caseNumber: string;
    sourceName: string;
    sourceRecordId: string | null;
    publisherUpdatedAt: string | null;
    retrievedAt: string | null;
    publisherFreshness: PublisherFreshnessState;
  } | null = null;

  for (const { caseKey, violation, assessment } of openAssessed) {
    if (assessment.evidenceTier !== 'LATEST_ACTIVE_FEED') continue;
    if (assessment.isPendingInspection) continue;
    const eventDate = parseValidDate(assessment.authoritativeEventDate);
    if (!eventDate) continue;
    const diffMs = refDate.getTime() - eventDate.getTime();
    if (diffMs < 0) continue; // Ignore anomalous future municipal dates
    const daysAgo = Math.floor(diffMs / MS_PER_DAY);
    if (
      newestActiveEvent === null ||
      daysAgo < newestActiveEvent.daysAgo ||
      (daysAgo === newestActiveEvent.daysAgo && caseKey.localeCompare(newestActiveEvent.caseKey) < 0)
    ) {
      newestActiveEvent = {
        daysAgo,
        eventDate: eventDate.toISOString(),
        caseKey,
        caseNumber: assessment.caseNumber,
        sourceName: assessment.sourceName,
        sourceRecordId: violation.latestSourceRecordId ?? null,
        publisherUpdatedAt: assessment.publisherTimestamp,
        retrievedAt: assessment.dealBeaconObservedAt,
        publisherFreshness: assessment.publisherFreshnessState,
      };
    }
  }

  if (newestActiveEvent !== null) {
    const recRule =
      newestActiveEvent.daysAgo <= 30
        ? cfgRec.rules.RECENCY_UNDER_30_DAYS
        : newestActiveEvent.daysAgo <= 90
        ? cfgRec.rules.RECENCY_31_TO_90_DAYS
        : newestActiveEvent.daysAgo <= 180
        ? cfgRec.rules.RECENCY_91_TO_180_DAYS
        : null;

    if (recRule) {
      recencyPoints = Math.min(recRule.points, cfgRec.maxPoints);
      activeCodeDrivesScore = true;
      factors.push({
        ruleId: recRule.id,
        category: recRule.category,
        label: `${recRule.label} (${newestActiveEvent.daysAgo}d ago, #${newestActiveEvent.caseNumber})`,
        points: recencyPoints,
        description: `Authoritative municipal event recorded on ${formatShortDate(newestActiveEvent.eventDate)} for Case #${newestActiveEvent.caseNumber}. DealBeacon retrieval timestamps are excluded.`,
        sourceName: newestActiveEvent.sourceName,
        provenanceTier: 'LATEST_ACTIVE_FEED',
        evidenceId: newestActiveEvent.caseNumber,
        sourceRecordId: newestActiveEvent.sourceRecordId,
        authoritativeEventDate: newestActiveEvent.eventDate,
        publisherUpdatedAt: newestActiveEvent.publisherUpdatedAt,
        retrievedAt: newestActiveEvent.retrievedAt,
        publisherFreshness: newestActiveEvent.publisherFreshness,
        limitationNote:
          'Recency reflects the latest authoritative municipal event timestamp, not DealBeacon sync time.',
      });
    }
  }

  // =========================================================================
  // CATEGORY 5: INDEPENDENT SIGNAL CONVERGENCE (Max 10 pts)
  // Requires at least one verified distress pillar (confirmed active code OR
  // substantive tax-sale >= threshold) plus independent corroboration.
  // =========================================================================
  const cfgConv = config.categories.SIGNAL_CONVERGENCE;
  let convergencePoints = 0;

  const activePillars: string[] = [];
  if (hasConfirmedActiveCode) activePillars.push('Confirmed Active-Feed Code Enforcement');
  if (hasSubstantiveTaxSale) activePillars.push('Substantive Historical Tax-Sale Record');
  if (ownershipPoints > 0) activePillars.push('Ownership / Transfer-Tenure Context');

  if (activePillars.length >= 3) {
    const r = cfgConv.rules.CONVERGENCE_THREE_WAY;
    convergencePoints = Math.min(r.points, cfgConv.maxPoints);
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: r.label,
      points: convergencePoints,
      description: `Three independent public-record pillars converge: ${activePillars.join(' + ')}.`,
      sourceName: 'DEALBEACON_SIGNAL_CONVERGENCE',
      provenanceTier: 'DERIVED_CONVERGENCE',
      evidenceId: parcelId,
      sourceRecordId: null,
      authoritativeEventDate: null,
      publisherUpdatedAt: null,
      retrievedAt: null,
      publisherFreshness: 'NOT_APPLICABLE',
      limitationNote:
        'Convergence measures multiple independent public-record signals and does not confirm property condition or seller intent.',
    });
  } else if (activePillars.length === 2 && (hasConfirmedActiveCode || hasSubstantiveTaxSale)) {
    const r = cfgConv.rules.CONVERGENCE_TWO_WAY;
    convergencePoints = Math.min(r.points, cfgConv.maxPoints);
    factors.push({
      ruleId: r.id,
      category: r.category,
      label: r.label,
      points: convergencePoints,
      description: `Two independent public-record pillars converge: ${activePillars.join(' + ')}.`,
      sourceName: 'DEALBEACON_SIGNAL_CONVERGENCE',
      provenanceTier: 'DERIVED_CONVERGENCE',
      evidenceId: parcelId,
      sourceRecordId: null,
      authoritativeEventDate: null,
      publisherUpdatedAt: null,
      retrievedAt: null,
      publisherFreshness: 'NOT_APPLICABLE',
      limitationNote:
        'Convergence measures multiple independent public-record signals and does not confirm property condition or seller intent.',
    });
  }

  // =========================================================================
  // TOTAL SCORE & TIER
  // =========================================================================
  const categoryTotals: CategoryTotalsV2 = {
    codeEnforcement: codeEnforcementPoints,
    taxSaleHistory: taxSalePoints,
    ownershipAndTenure: ownershipPoints,
    signalRecency: recencyPoints,
    signalConvergence: convergencePoints,
  };

  const rawTotal =
    categoryTotals.codeEnforcement +
    categoryTotals.taxSaleHistory +
    categoryTotals.ownershipAndTenure +
    categoryTotals.signalRecency +
    categoryTotals.signalConvergence;
  const totalScore = Math.min(Math.max(rawTotal, 0), config.maxScore);
  const tier = resolveScoreTier(totalScore, eligibility.status, config);

  // =========================================================================
  // CONFIDENCE (Separate Data Completeness vs Source Freshness + Stale Cap)
  // =========================================================================
  const resolvedPubDates = resolveActiveFeedPublisherDates(input.codeEnforcementPublisherContext);
  const activeFeedViolations = openAssessed.filter(
    ({ assessment }) => assessment.evidenceTier === 'LATEST_ACTIVE_FEED'
  );

  let activeCodeFeedState: PublisherFreshnessState | 'NOT_PRESENT' = 'NOT_PRESENT';
  let activeCodePublisherUpdatedAt: string | null = resolvedPubDates.canonicalPublisherTimestamp;
  let activeCodeRetrievedAt: string | null = toIsoOrNull(
    input.codeEnforcementPublisherContext?.lastObservedAt
  );
  let activeCodeDaysSincePublisherUpdate: number | null = null;

  if (input.codeEnforcementPublisherContext || activeFeedViolations.length > 0) {
    if (!activeCodePublisherUpdatedAt && activeFeedViolations.length > 0) {
      activeCodePublisherUpdatedAt = activeFeedViolations[0].assessment.publisherTimestamp;
    }
    if (!activeCodeRetrievedAt && activeFeedViolations.length > 0) {
      activeCodeRetrievedAt = activeFeedViolations[0].assessment.dealBeaconObservedAt;
    }
    const evaluatedFreshness = evaluateCodeEnforcementPublisherFreshness(
      activeCodePublisherUpdatedAt,
      'PRESENT_IN_ACTIVE_FEED',
      refDate
    );
    activeCodeFeedState = evaluatedFreshness.publisherFreshnessState;
    activeCodeDaysSincePublisherUpdate = evaluatedFreshness.daysSincePublisherUpdate;
  }

  if (activeCodeDrivesScore && activeCodeFeedState === 'STALE') {
    const pubLabel = formatShortDate(activeCodePublisherUpdatedAt) || 'over 30 days ago';
    const retLabel = formatShortDate(activeCodeRetrievedAt);
    limitationsSet.add(
      `City of Omaha active code-enforcement publisher feed is stale (publisher last updated ${pubLabel}${
        retLabel ? `; DealBeacon retrieved ${retLabel}` : ''
      }); active code weights are discounted and confidence is capped at MEDIUM.`
    );
  } else if (activeCodeDrivesScore && activeCodeFeedState === 'UNKNOWN') {
    limitationsSet.add(
      'City of Omaha active code-enforcement publisher update date is unavailable; active code weights are discounted and confidence is capped at MEDIUM.'
    );
  }

  const confidence = calculateConfidenceV2({
    ownership: input.ownership,
    assessmentSnapshot: input.assessmentSnapshot,
    activeCodeFeedState,
    activeCodePublisherUpdatedAt,
    activeCodeRetrievedAt,
    activeCodeDaysSincePublisherUpdate,
    activeCodeDrivesScore,
    historicalCodeOnlyDrivesScore: historicalCodeOnlyDrivesScore && !activeCodeDrivesScore,
    taxSaleLatestRollYear,
    taxSaleDrivesScore: taxSalePoints > 0,
    config,
  });

  if (confidence.completeness.missingDimensions.length > 0) {
    limitationsSet.add(
      `Incomplete or unknown public-record fields: ${confidence.completeness.missingDimensions.join(', ')}.`
    );
  }

  const sortedExcluded = sortExcludedSignalsDeterministically(excludedSignals);
  const breakdown: ScoreBreakdownV2 = {
    scoreVersion: config.scoreVersion,
    computedAt,
    parcelId,
    eligibilityStatus: eligibility.status,
    eligibilityReasons: [],
    score: totalScore,
    tier,
    tierLabel: config.tiers.labels[tier],
    confidence,
    categoryTotals,
    categoryCaps,
    factors,
    excludedSignals: sortedExcluded,
    limitations: Array.from(limitationsSet),
    disclaimer: config.disclaimer,
  };

  return {
    scoreVersion: config.scoreVersion,
    eligibilityStatus: eligibility.status,
    totalScore,
    tier,
    tierLabel: config.tiers.labels[tier],
    dataConfidence: confidence.level,
    categoryTotals,
    breakdown,
  };
}
