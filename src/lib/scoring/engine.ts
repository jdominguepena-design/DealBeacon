import { SCORING_CONFIG } from './scoring.config';
import {
  ConfidenceLevel,
  ScoreFactor,
  TaxRecordDTO,
  CodeViolationDTO,
  CodeEnforcementPublisherContext,
  OwnershipRecordDTO,
  SignalDTO,
  MunicipalJurisdiction,
} from '@/types';
import { isInvestorEligible } from '../geo/eligibility';
import {
  assessCodeViolation,
  CodeViolationAssessment,
  filterNonQuarantinedCodeViolations,
  formatShortDate,
  getViolationFilingDate,
} from '../code-enforcement/freshness';

export interface PropertyScoreContext {
  ownership?: OwnershipRecordDTO | null;
  taxRecords?: TaxRecordDTO[];
  codeViolations?: CodeViolationDTO[];
  signals?: SignalDTO[];
  /** Optional unverified Omaha 311 Hotline complaints — strictly 0 official code-enforcement weight */
  hotlineReports?: Array<{ id: string; requestId?: string | null; recordKind?: string | null }>;
  /** Optional active-feed publisher freshness metadata from latest OMAHA_CODE_VIOLATIONS_ACTIVE run */
  codeEnforcementPublisherContext?: CodeEnforcementPublisherContext | null;
  referenceDate?: Date;
  municipalJurisdiction?: MunicipalJurisdiction | string | null;
}

export interface ScoreCalculationResult {
  totalScore: number;
  dataConfidence: ConfidenceLevel;
  breakdown: ScoreFactor[];
  categoryTotals: {
    financial: number;
    property: number;
    ownership: number;
    recency: number;
    compound: number;
  };
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;
const REPEAT_WINDOW_DAYS = 730; // 24 months

function pickHighestPriorityCase(
  items: Array<{ violation: CodeViolationDTO; assessment: CodeViolationAssessment }>,
  predicate: (item: { violation: CodeViolationDTO; assessment: CodeViolationAssessment }) => boolean
): { violation: CodeViolationDTO; assessment: CodeViolationAssessment } | null {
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
    const dateA = a.assessment.authoritativeEventDate
      ? new Date(a.assessment.authoritativeEventDate).getTime()
      : 0;
    const dateB = b.assessment.authoritativeEventDate
      ? new Date(b.assessment.authoritativeEventDate).getTime()
      : 0;
    return dateB - dateA;
  });

  return filtered[0];
}

export function calculateOpportunityScore(
  context: PropertyScoreContext
): ScoreCalculationResult {
  // Fail-closed safeguard: strictly reject every context whose municipalJurisdiction is not explicitly INSIDE_OMAHA.
  // Missing (undefined), null, blank, OUTSIDE_OMAHA, CROSSES_BOUNDARY, UNRESOLVED, or unrecognized values yield score 0.
  if (!isInvestorEligible({ municipalJurisdiction: context.municipalJurisdiction })) {
    return {
      totalScore: 0,
      dataConfidence: 'LOW',
      breakdown: [],
      categoryTotals: {
        financial: 0,
        property: 0,
        ownership: 0,
        recency: 0,
        compound: 0,
      },
    };
  }

  const refDate = context.referenceDate || new Date();
  const breakdown: ScoreFactor[] = [];

  let financialPoints = 0;
  let propertyPoints = 0;
  let ownershipPoints = 0;
  let recencyPoints = 0;
  let compoundPoints = 0;

  // Tracks whether property distress comes from latest-active-feed or verified non-historical signals
  // (historical-only low-weight records alone do not trigger the +10 concurrent compound convergence bonus)
  let hasActivePropertyDistress = false;

  // 1. FINANCIAL DISTRESS RULES (Max 35 pts)
  const taxRecords = context.taxRecords || [];
  const delinquentRecords = taxRecords.filter((t) => t.isDelinquent);
  const totalDelinquentAmount = delinquentRecords.reduce(
    (sum, t) => sum + (t.amountDelinquent || 0),
    0
  );
  const maxDelinquentYears = delinquentRecords.reduce(
    (max, t) => Math.max(max, t.delinquentYears || (t.isDelinquent ? 1 : 0)),
    0
  );

  const cfgFin = SCORING_CONFIG.categories.FINANCIAL_DISTRESS;
  if (maxDelinquentYears >= 2) {
    const r = cfgFin.rules.TAX_DELINQUENT_MULTI_YEAR;
    financialPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: r.label,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_TREASURER',
      provenanceTier: 'COUNTY_RECORD',
    });
  } else if (maxDelinquentYears === 1 || delinquentRecords.length > 0) {
    const r = cfgFin.rules.TAX_DELINQUENT_SINGLE_YEAR;
    financialPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: r.label,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_TREASURER',
      provenanceTier: 'COUNTY_RECORD',
    });
  }

  if (totalDelinquentAmount >= (cfgFin.rules.HIGH_DELINQUENT_BALANCE.threshold || 3000)) {
    const r = cfgFin.rules.HIGH_DELINQUENT_BALANCE;
    financialPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} ($${totalDelinquentAmount.toLocaleString()})`,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_TREASURER',
      provenanceTier: 'COUNTY_RECORD',
    });
  }
  financialPoints = Math.min(financialPoints, cfgFin.maxPoints);

  // 2. PROPERTY DISTRESS RULES (Max 35 pts) — Provenance- & Publisher-Freshness-Aware
  // NOTE: Unverified Omaha 311 Hotline reports (context.hotlineReports) and quarantined
  // code violations (PIN conflict / unverified transition) contribute strictly 0 points.
  const violations = filterNonQuarantinedCodeViolations(context.codeViolations);
  const assessedViolations = violations.map((violation) => ({
    violation,
    assessment: assessCodeViolation(violation, {
      publisherContext: context.codeEnforcementPublisherContext,
      referenceDate: refDate,
    }),
  }));

  const cfgProp = SCORING_CONFIG.categories.PROPERTY_DISTRESS;

  // 2A. Primary Code-Enforcement Case Contribution (highest provenance tier wins)
  const activeFeedSevere = pickHighestPriorityCase(
    assessedViolations,
    ({ assessment }) => assessment.evidenceTier === 'LATEST_ACTIVE_FEED' && assessment.isSevereCase
  );
  const activeFeedConfirmed = pickHighestPriorityCase(
    assessedViolations,
    ({ assessment }) =>
      assessment.evidenceTier === 'LATEST_ACTIVE_FEED' && !assessment.isPendingInspection
  );
  const activeFeedPending = pickHighestPriorityCase(
    assessedViolations,
    ({ assessment }) =>
      assessment.evidenceTier === 'LATEST_ACTIVE_FEED' && assessment.isPendingInspection
  );
  const absentActiveUnconfirmed = pickHighestPriorityCase(
    assessedViolations,
    ({ assessment }) => assessment.evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED'
  );
  const historicalUnconfirmed = pickHighestPriorityCase(
    assessedViolations,
    ({ assessment }) => assessment.evidenceTier === 'HISTORICAL_UNCONFIRMED_STAGE'
  );
  const closedNonUnfounded = assessedViolations.filter(
    ({ assessment }) => assessment.isOfficiallyClosed && !assessment.isOfficiallyUnfounded
  );

  // Track whether primary code-enforcement scoring came from a severe/demolition case
  // so same-case vacancy stacking can be capped cleanly while keeping separate cases independent.
  let severePrimaryCaseNumber: string | null = null;
  let severePrimaryRuleId: string | null = null;
  let severePrimaryPoints = 0;

  if (activeFeedSevere) {
    const { violation, assessment } = activeFeedSevere;
    const isStale = assessment.publisherFreshnessState === 'STALE';
    const r = isStale
      ? cfgProp.rules.CODE_ACTIVE_FEED_SEVERE_STALE
      : cfgProp.rules.CODE_ACTIVE_FEED_SEVERE;
    const pubDate = formatShortDate(assessment.publisherTimestamp);
    propertyPoints += r.points;
    hasActivePropertyDistress = true;
    severePrimaryCaseNumber = violation.caseNumber;
    severePrimaryRuleId = r.id;
    severePrimaryPoints = r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${violation.caseNumber})`,
      points: r.points,
      description: isStale
        ? `Case #${violation.caseNumber} (${violation.hasDemoOrder ? 'demolition order' : violation.severity}) is in DealBeacon's latest imported active snapshot, but city publisher data was last updated ${pubDate || 'over 30 days ago'} — discounted weight; does not prove active condition today.`
        : `Case #${violation.caseNumber} (${violation.hasDemoOrder ? 'demolition order' : violation.severity}) is present in Omaha's latest active code snapshot${pubDate ? ` (city updated ${pubDate})` : ''}.`,
      sourceRecordId: violation.latestSourceRecordId ?? undefined,
      caseNumber: violation.caseNumber,
      sourceName: assessment.sourceName,
      provenanceTier: 'LATEST_ACTIVE_FEED',
      eventDate: assessment.authoritativeEventDate ?? undefined,
      observedAt: assessment.dealBeaconObservedAt ?? undefined,
      publisherFreshness: assessment.publisherFreshnessState,
    });
  } else if (activeFeedConfirmed) {
    const { violation, assessment } = activeFeedConfirmed;
    const isStale = assessment.publisherFreshnessState === 'STALE';
    const r = isStale
      ? cfgProp.rules.CODE_ACTIVE_FEED_CONFIRMED_STALE
      : cfgProp.rules.CODE_ACTIVE_FEED_CONFIRMED;
    const pubDate = formatShortDate(assessment.publisherTimestamp);
    propertyPoints += r.points;
    hasActivePropertyDistress = true;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${violation.caseNumber})`,
      points: r.points,
      description: isStale
        ? `Case #${violation.caseNumber} (${assessment.officialStageLabel}) is in the latest imported active snapshot, but city publisher data was last updated ${pubDate || 'over 30 days ago'} — discounted weight; snapshot membership does not confirm active status today.`
        : `Case #${violation.caseNumber} (${assessment.officialStageLabel}) is present in Omaha's latest active code snapshot${pubDate ? ` (city updated ${pubDate})` : ''}.`,
      sourceRecordId: violation.latestSourceRecordId ?? undefined,
      caseNumber: violation.caseNumber,
      sourceName: assessment.sourceName,
      provenanceTier: 'LATEST_ACTIVE_FEED',
      eventDate: assessment.authoritativeEventDate ?? undefined,
      observedAt: assessment.dealBeaconObservedAt ?? undefined,
      publisherFreshness: assessment.publisherFreshnessState,
    });
  } else if (activeFeedPending) {
    const { violation, assessment } = activeFeedPending;
    const isStale = assessment.publisherFreshnessState === 'STALE';
    const r = isStale
      ? cfgProp.rules.CODE_ACTIVE_FEED_PENDING_STALE
      : cfgProp.rules.CODE_ACTIVE_FEED_PENDING;
    const pubDate = formatShortDate(assessment.publisherTimestamp);
    propertyPoints += r.points;
    hasActivePropertyDistress = true;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${violation.caseNumber})`,
      points: r.points,
      description: `Case #${violation.caseNumber} is in Omaha's latest active snapshot with stage INSPECTION_PENDING (violation not yet verified${pubDate ? `; city updated ${pubDate}` : ''}).`,
      sourceRecordId: violation.latestSourceRecordId ?? undefined,
      caseNumber: violation.caseNumber,
      sourceName: assessment.sourceName,
      provenanceTier: 'LATEST_ACTIVE_FEED',
      eventDate: assessment.authoritativeEventDate ?? undefined,
      observedAt: assessment.dealBeaconObservedAt ?? undefined,
      publisherFreshness: assessment.publisherFreshnessState,
    });
  } else if (absentActiveUnconfirmed) {
    const { violation, assessment } = absentActiveUnconfirmed;
    const r = cfgProp.rules.CODE_ABSENT_ACTIVE_UNCONFIRMED;
    const pts = assessment.isSevereCase ? 8 : r.points;
    const absentStr = formatShortDate(violation.absentFromActiveFeedAt);
    propertyPoints += pts;
    if (assessment.isSevereCase) {
      severePrimaryCaseNumber = violation.caseNumber;
      severePrimaryRuleId = r.id;
      severePrimaryPoints = pts;
    }
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${violation.caseNumber})`,
      points: pts,
      description: `Case #${violation.caseNumber} (${assessment.officialStageLabel}) was previously observed in Omaha's active code feed and absent from the latest snapshot${absentStr ? ` (${absentStr})` : ''}. Absence does not confirm official closure, so reduced historical risk weight (+${pts}) is applied.`,
      sourceRecordId: violation.latestSourceRecordId ?? undefined,
      caseNumber: violation.caseNumber,
      sourceName: assessment.sourceName,
      provenanceTier: 'ABSENT_FROM_LATEST_ACTIVE',
      eventDate: assessment.authoritativeEventDate ?? undefined,
      observedAt: assessment.dealBeaconObservedAt ?? undefined,
      publisherFreshness: assessment.publisherFreshnessState,
    });
  } else if (historicalUnconfirmed) {
    const { violation, assessment } = historicalUnconfirmed;
    const r = assessment.isSevereCase
      ? cfgProp.rules.CODE_HISTORICAL_UNCONFIRMED_SEVERE
      : assessment.isPendingInspection
      ? cfgProp.rules.CODE_HISTORICAL_UNCONFIRMED_PENDING
      : cfgProp.rules.CODE_HISTORICAL_UNCONFIRMED_STANDARD;
    const eventStr = formatShortDate(assessment.authoritativeEventDate);
    propertyPoints += r.points;
    if (assessment.isSevereCase) {
      severePrimaryCaseNumber = violation.caseNumber;
      severePrimaryRuleId = r.id;
      severePrimaryPoints = r.points;
    }
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${violation.caseNumber})`,
      points: r.points,
      description: `Case #${violation.caseNumber} (${assessment.officialStageLabel}${eventStr ? `, last updated ${eventStr}` : ''}) exists only in the static 2024 Accela extract and was never observed in Omaha's active feed. Contributes reduced historical risk (+${r.points}) instead of current-activity weight.`,
      sourceRecordId: violation.latestSourceRecordId ?? undefined,
      caseNumber: violation.caseNumber,
      sourceName: assessment.sourceName,
      provenanceTier: 'HISTORICAL_BASELINE_ONLY',
      eventDate: assessment.authoritativeEventDate ?? undefined,
      publisherFreshness: 'HISTORICAL_EXTRACT',
    });
  } else if (
    closedNonUnfounded.length >= 2 &&
    cfgProp.rules.CODE_HISTORICAL_CLOSED_REPEAT.points > 0
  ) {
    const newestClosed = closedNonUnfounded[0];
    const r = cfgProp.rules.CODE_HISTORICAL_CLOSED_REPEAT;
    propertyPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (${closedNonUnfounded.length} closed cases)`,
      points: r.points,
      description: `${closedNonUnfounded.length} officially closed non-unfounded municipal cases (most recent #${newestClosed.violation.caseNumber}) contribute minimal historical maintenance context (+${r.points}); officially closed records never receive active enforcement weight.`,
      sourceRecordId: newestClosed.violation.latestSourceRecordId ?? undefined,
      caseNumber: newestClosed.violation.caseNumber,
      sourceName: newestClosed.assessment.sourceName,
      provenanceTier: 'OFFICIALLY_CLOSED',
      eventDate: newestClosed.assessment.authoritativeEventDate ?? undefined,
      publisherFreshness: 'HISTORICAL_EXTRACT',
    });
  }

  // 2B. Repeat Code Enforcement Pattern (strictly 24-month municipal filing window, excluding unfounded cases)
  const recentNonUnfoundedCases = assessedViolations.filter(({ violation, assessment }) => {
    if (assessment.isOfficiallyUnfounded) return false;
    const filingIso = getViolationFilingDate(violation);
    if (!filingIso) return false;
    const filingTime = new Date(filingIso).getTime();
    if (isNaN(filingTime)) return false;
    const daysAgo = (refDate.getTime() - filingTime) / MS_PER_DAY;
    return daysAgo >= 0 && daysAgo <= REPEAT_WINDOW_DAYS;
  });

  if (recentNonUnfoundedCases.length >= 2) {
    const activeRepeatLead = pickHighestPriorityCase(
      recentNonUnfoundedCases,
      ({ assessment }) => assessment.evidenceTier === 'LATEST_ACTIVE_FEED'
    );
    if (activeRepeatLead) {
      const isStale = activeRepeatLead.assessment.publisherFreshnessState === 'STALE';
      const r = isStale
        ? cfgProp.rules.CODE_REPEAT_ACTIVE_24M_STALE
        : cfgProp.rules.CODE_REPEAT_ACTIVE_24M;
      propertyPoints += r.points;
      hasActivePropertyDistress = true;
      breakdown.push({
        ruleId: r.id,
        category: r.category,
        label: `${r.label} (${recentNonUnfoundedCases.length} cases)`,
        points: r.points,
        description: `${recentNonUnfoundedCases.length} non-unfounded municipal code cases opened within 24 months, including active-feed case #${activeRepeatLead.violation.caseNumber}.`,
        sourceRecordId: activeRepeatLead.violation.latestSourceRecordId ?? undefined,
        caseNumber: activeRepeatLead.violation.caseNumber,
        sourceName: activeRepeatLead.assessment.sourceName,
        provenanceTier: 'LATEST_ACTIVE_FEED',
        eventDate: activeRepeatLead.assessment.authoritativeEventDate ?? undefined,
        observedAt: activeRepeatLead.assessment.dealBeaconObservedAt ?? undefined,
        publisherFreshness: activeRepeatLead.assessment.publisherFreshnessState,
      });
    } else {
      const lead = recentNonUnfoundedCases[0];
      const r = cfgProp.rules.CODE_REPEAT_HISTORICAL_24M;
      propertyPoints += r.points;
      breakdown.push({
        ruleId: r.id,
        category: r.category,
        label: `${r.label} (${recentNonUnfoundedCases.length} cases)`,
        points: r.points,
        description: `${recentNonUnfoundedCases.length} non-unfounded historical code cases opened within 24 months (e.g. #${lead.violation.caseNumber}), with none present in the latest active feed.`,
        sourceRecordId: lead.violation.latestSourceRecordId ?? undefined,
        caseNumber: lead.violation.caseNumber,
        sourceName: lead.assessment.sourceName,
        provenanceTier:
          lead.assessment.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE'
            ? 'ABSENT_FROM_LATEST_ACTIVE'
            : 'HISTORICAL_BASELINE_ONLY',
        eventDate: lead.assessment.authoritativeEventDate ?? undefined,
        publisherFreshness: lead.assessment.publisherFreshnessState,
      });
    }
  }

  // 2C. Vacancy Evidence (latest active feed vs historical-only vs explicit active signal)
  // Prefer a genuinely separate active-feed vacancy case before falling back to the same case
  // that already triggered severe/demolition scoring, so separate cases keep independent weight
  // while same-case severe+vacancy stacking is explicitly capped to avoid double-counting.
  const signals = context.signals || [];
  const separateActiveVacancyCase = severePrimaryCaseNumber
    ? pickHighestPriorityCase(
        assessedViolations,
        ({ violation, assessment }) =>
          assessment.vacancyIndicator === 'LATEST_ACTIVE_FEED_VACANCY' &&
          violation.caseNumber !== severePrimaryCaseNumber
      )
    : null;
  const activeVacancyCase =
    separateActiveVacancyCase ??
    pickHighestPriorityCase(
      assessedViolations,
      ({ assessment }) => assessment.vacancyIndicator === 'LATEST_ACTIVE_FEED_VACANCY'
    );

  const separateHistoricalVacancyCase = severePrimaryCaseNumber
    ? pickHighestPriorityCase(
        assessedViolations,
        ({ violation, assessment }) =>
          (assessment.vacancyIndicator === 'HISTORICAL_VACANCY' ||
            assessment.vacancyIndicator === 'PREVIOUSLY_ACTIVE_UNCONFIRMED_VACANCY') &&
          !assessment.isOfficiallyClosed &&
          !assessment.isOfficiallyUnfounded &&
          violation.caseNumber !== severePrimaryCaseNumber
      )
    : null;
  const historicalOrAbsentVacancyCase =
    separateHistoricalVacancyCase ??
    pickHighestPriorityCase(
      assessedViolations,
      ({ assessment }) =>
        (assessment.vacancyIndicator === 'HISTORICAL_VACANCY' ||
          assessment.vacancyIndicator === 'PREVIOUSLY_ACTIVE_UNCONFIRMED_VACANCY') &&
        !assessment.isOfficiallyClosed &&
        !assessment.isOfficiallyUnfounded
    );
  const activeVacancySignal = signals.find(
    (s) => s.signalType === 'VACANCY_INDICATOR' && s.status !== 'HISTORICAL' && s.status !== 'RESOLVED'
  );

  if (activeVacancyCase) {
    const { violation, assessment } = activeVacancyCase;
    const isStale = assessment.publisherFreshnessState === 'STALE';
    const isSameSevereCase = Boolean(
      severePrimaryCaseNumber && violation.caseNumber === severePrimaryCaseNumber
    );
    const uncappedRule = isStale
      ? cfgProp.rules.VACANCY_LATEST_ACTIVE_FEED_STALE
      : cfgProp.rules.VACANCY_LATEST_ACTIVE_FEED;
    const r = isSameSevereCase
      ? isStale
        ? cfgProp.rules.VACANCY_SAME_CASE_CAPPED_STALE
        : cfgProp.rules.VACANCY_SAME_CASE_CAPPED_FRESH
      : uncappedRule;
    const pubDate = formatShortDate(assessment.publisherTimestamp);
    propertyPoints += r.points;
    hasActivePropertyDistress = true;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${violation.caseNumber})`,
      points: r.points,
      description: isSameSevereCase
        ? `Same-case stacking cap applied: Case #${violation.caseNumber} already triggered ${severePrimaryRuleId} (+${severePrimaryPoints}), so its vacancy flag is capped at +${r.points} (reduced from +${uncappedRule.points}) to prevent single-case double-counting.${
            isStale
              ? ` City publisher last updated ${pubDate || 'over 30 days ago'} — does not prove current vacancy today.`
              : pubDate
              ? ` City updated ${pubDate}.`
              : ''
          }`
        : isStale
        ? `Case #${violation.caseNumber} carries a municipal vacancy flag in the latest imported active snapshot, but publisher data was last updated ${pubDate || 'over 30 days ago'} — discounted weight; does not prove current vacancy today.`
        : `Case #${violation.caseNumber} carries a municipal vacancy flag in Omaha's latest active snapshot${pubDate ? ` (city updated ${pubDate})` : ''}.`,
      sourceRecordId: violation.latestSourceRecordId ?? undefined,
      caseNumber: violation.caseNumber,
      sourceName: assessment.sourceName,
      provenanceTier: 'LATEST_ACTIVE_FEED',
      eventDate: assessment.authoritativeEventDate ?? undefined,
      observedAt: assessment.dealBeaconObservedAt ?? undefined,
      publisherFreshness: assessment.publisherFreshnessState,
      sameCaseCapApplied: isSameSevereCase || undefined,
      uncappedPoints: isSameSevereCase ? uncappedRule.points : undefined,
    });
  } else if (activeVacancySignal) {
    const r = cfgProp.rules.VACANCY_INDICATOR;
    propertyPoints += r.points;
    hasActivePropertyDistress = true;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: r.label,
      points: r.points,
      description: `${r.description} (Source: ${activeVacancySignal.sourceType}).`,
      signalId: activeVacancySignal.id,
      sourceRecordId: activeVacancySignal.sourceRecordId ?? undefined,
      sourceName: activeVacancySignal.sourceType,
      provenanceTier: 'DERIVED_SIGNAL',
      eventDate: activeVacancySignal.eventDate,
    });
  } else if (historicalOrAbsentVacancyCase) {
    const { violation, assessment } = historicalOrAbsentVacancyCase;
    const isSameSevereCase = Boolean(
      severePrimaryCaseNumber && violation.caseNumber === severePrimaryCaseNumber
    );
    const uncappedRule = cfgProp.rules.VACANCY_HISTORICAL_RISK;
    const r = isSameSevereCase
      ? cfgProp.rules.VACANCY_HISTORICAL_SAME_CASE_CAPPED
      : uncappedRule;
    const eventStr = formatShortDate(assessment.authoritativeEventDate);
    propertyPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (#${violation.caseNumber})`,
      points: r.points,
      description: isSameSevereCase
        ? `Same-case stacking cap applied: Historical Case #${violation.caseNumber} already triggered ${severePrimaryRuleId} (+${severePrimaryPoints}), so its historical vacancy flag is capped at +${r.points} (reduced from +${uncappedRule.points}). Not present in latest active feed.`
        : `Case #${violation.caseNumber} noted vacancy in ${assessment.sourceDisplayLabel}${eventStr ? ` (${eventStr})` : ''}, but is not present in the latest active feed. Contributes reduced historical risk (+${r.points}) rather than verified current vacancy weight.`,
      sourceRecordId: violation.latestSourceRecordId ?? undefined,
      caseNumber: violation.caseNumber,
      sourceName: assessment.sourceName,
      provenanceTier:
        assessment.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE'
          ? 'ABSENT_FROM_LATEST_ACTIVE'
          : 'HISTORICAL_BASELINE_ONLY',
      eventDate: assessment.authoritativeEventDate ?? undefined,
      observedAt: assessment.dealBeaconObservedAt ?? undefined,
      publisherFreshness: assessment.publisherFreshnessState,
      sameCaseCapApplied: isSameSevereCase || undefined,
      uncappedPoints: isSameSevereCase ? uncappedRule.points : undefined,
    });
  }

  propertyPoints = Math.min(propertyPoints, cfgProp.maxPoints);

  // 3. OWNERSHIP SIGNALS (Max 25 pts)
  const ownership = context.ownership;
  const cfgOwn = SCORING_CONFIG.categories.OWNERSHIP_SIGNALS;

  if (ownership?.isOutOfState) {
    const r = cfgOwn.rules.ABSENTEE_OUT_OF_STATE;
    ownershipPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} [${ownership.mailingState || 'Out-of-State'}]`,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_ASSESSOR',
      provenanceTier: 'COUNTY_RECORD',
    });
  } else if (ownership?.isAbsentee) {
    const r = cfgOwn.rules.ABSENTEE_IN_STATE;
    ownershipPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} [${ownership.mailingCity || 'In-State'}]`,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_ASSESSOR',
      provenanceTier: 'COUNTY_RECORD',
    });
  }

  const tenureYears = ownership?.ownershipYears || 0;
  if (tenureYears >= (cfgOwn.rules.LONG_TERM_OWNERSHIP.thresholdYears || 15)) {
    const r = cfgOwn.rules.LONG_TERM_OWNERSHIP;
    ownershipPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (${Math.round(tenureYears)} yrs)`,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_ASSESSOR',
      provenanceTier: 'COUNTY_RECORD',
    });
  } else if (tenureYears >= (cfgOwn.rules.MEDIUM_TERM_OWNERSHIP.thresholdYears || 8)) {
    const r = cfgOwn.rules.MEDIUM_TERM_OWNERSHIP;
    ownershipPoints += r.points;
    breakdown.push({
      ruleId: r.id,
      category: r.category,
      label: `${r.label} (${Math.round(tenureYears)} yrs)`,
      points: r.points,
      description: r.description,
      sourceName: 'DOUGLAS_COUNTY_ASSESSOR',
      provenanceTier: 'COUNTY_RECORD',
    });
  }
  ownershipPoints = Math.min(ownershipPoints, cfgOwn.maxPoints);

  // 4. RECENCY BONUS (Max 10 pts)
  // Strictly uses authoritative municipal eventDate (never DealBeacon ingestion / lastSeenInActiveFeedAt).
  const cfgRec = SCORING_CONFIG.categories.RECENCY_BONUS;
  let newestEvent: {
    daysAgo: number;
    eventDate: string;
    sourceName: string;
    signalId?: string;
    caseNumber?: string;
    sourceRecordId?: string;
  } | null = null;

  for (const s of signals) {
    if (s.status === 'HISTORICAL' || s.status === 'RESOLVED') continue;
    const eventTime = new Date(s.eventDate).getTime();
    if (!isNaN(eventTime)) {
      const daysAgo = Math.max(0, Math.floor((refDate.getTime() - eventTime) / MS_PER_DAY));
      if (newestEvent === null || daysAgo < newestEvent.daysAgo) {
        newestEvent = {
          daysAgo,
          eventDate: s.eventDate,
          sourceName: s.sourceType,
          signalId: s.id,
          sourceRecordId: s.sourceRecordId ?? undefined,
        };
      }
    }
  }

  // Only latest-active-feed (non-closed) cases contribute to recency, using real city event dates only.
  for (const { violation, assessment } of assessedViolations) {
    if (assessment.evidenceTier !== 'LATEST_ACTIVE_FEED') continue;
    if (!assessment.authoritativeEventDate) continue;
    const eventTime = new Date(assessment.authoritativeEventDate).getTime();
    if (!isNaN(eventTime)) {
      const daysAgo = Math.max(0, Math.floor((refDate.getTime() - eventTime) / MS_PER_DAY));
      if (newestEvent === null || daysAgo < newestEvent.daysAgo) {
        newestEvent = {
          daysAgo,
          eventDate: assessment.authoritativeEventDate,
          sourceName: assessment.sourceName,
          caseNumber: violation.caseNumber,
          sourceRecordId: violation.latestSourceRecordId ?? undefined,
        };
      }
    }
  }

  if (newestEvent !== null) {
    if (newestEvent.daysAgo <= 30) {
      const r = cfgRec.rules.SIGNAL_UNDER_30_DAYS;
      recencyPoints += r.points;
      breakdown.push({
        ruleId: r.id,
        category: r.category,
        label: `${r.label} (${newestEvent.daysAgo} days ago)`,
        points: r.points,
        description: `Authoritative source event recorded on ${formatShortDate(newestEvent.eventDate) || newestEvent.eventDate} (${newestEvent.caseNumber ? `Case #${newestEvent.caseNumber}` : newestEvent.sourceName}). DealBeacon ingestion timestamps are excluded from recency scoring.`,
        signalId: newestEvent.signalId,
        caseNumber: newestEvent.caseNumber,
        sourceRecordId: newestEvent.sourceRecordId,
        sourceName: newestEvent.sourceName,
        provenanceTier: newestEvent.caseNumber ? 'LATEST_ACTIVE_FEED' : 'DERIVED_SIGNAL',
        eventDate: newestEvent.eventDate,
      });
    } else if (newestEvent.daysAgo <= 90) {
      const r = cfgRec.rules.SIGNAL_UNDER_90_DAYS;
      recencyPoints += r.points;
      breakdown.push({
        ruleId: r.id,
        category: r.category,
        label: `${r.label} (${newestEvent.daysAgo} days ago)`,
        points: r.points,
        description: `Authoritative source event recorded on ${formatShortDate(newestEvent.eventDate) || newestEvent.eventDate} (${newestEvent.caseNumber ? `Case #${newestEvent.caseNumber}` : newestEvent.sourceName}). DealBeacon ingestion timestamps are excluded from recency scoring.`,
        signalId: newestEvent.signalId,
        caseNumber: newestEvent.caseNumber,
        sourceRecordId: newestEvent.sourceRecordId,
        sourceName: newestEvent.sourceName,
        provenanceTier: newestEvent.caseNumber ? 'LATEST_ACTIVE_FEED' : 'DERIVED_SIGNAL',
        eventDate: newestEvent.eventDate,
      });
    }
  }
  recencyPoints = Math.min(recencyPoints, cfgRec.maxPoints);

  // 5. COMPOUND BONUS (10 pts)
  // Requires 3+ distinct categories with substantive current/active distress; historical-only
  // code records alone do not qualify property distress as concurrent active convergence.
  const activeCategoriesCount = [
    financialPoints > 0,
    hasActivePropertyDistress,
    ownershipPoints > 0,
  ].filter(Boolean).length;

  const cfgCompound = SCORING_CONFIG.categories.COMPOUND_BONUS;
  if (activeCategoriesCount >= cfgCompound.minDistinctCategories) {
    compoundPoints = cfgCompound.points;
    breakdown.push({
      ruleId: cfgCompound.rule.id,
      category: cfgCompound.rule.category,
      label: cfgCompound.rule.label,
      points: cfgCompound.rule.points,
      description: cfgCompound.rule.description,
      provenanceTier: 'DERIVED_SIGNAL',
    });
  }

  // Calculate Raw Total and clamp
  const rawTotal =
    financialPoints + propertyPoints + ownershipPoints + recencyPoints + compoundPoints;
  const totalScore = Math.min(Math.max(rawTotal, 0), SCORING_CONFIG.maxScore);

  // Calculate Data Confidence
  const dataConfidence = calculateConfidenceLevel(context);

  return {
    totalScore,
    dataConfidence,
    breakdown,
    categoryTotals: {
      financial: financialPoints,
      property: propertyPoints,
      ownership: ownershipPoints,
      recency: recencyPoints,
      compound: compoundPoints,
    },
  };
}

export function calculateConfidenceLevel(context: PropertyScoreContext): ConfidenceLevel {
  let score = 0;

  // Has verified ownership record
  if (context.ownership?.ownerName) score += 2;
  // Has official tax record
  if (context.taxRecords && context.taxRecords.length > 0) score += 2;
  // Has multiple signals or recent verification
  if (context.signals && context.signals.length >= 2) score += 2;
  // Has code violation records or clear absence of violation
  if (context.codeViolations && context.codeViolations.length > 0) score += 1;

  if (score >= 6) return 'HIGH';
  if (score >= 3) return 'MEDIUM';
  return 'LOW';
}
