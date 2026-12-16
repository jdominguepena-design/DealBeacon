import {
  ActiveViolationFeedStatus,
  CodeEnforcementPublisherContext,
  CodeViolationDTO,
  PublisherFreshnessState,
} from '@/types';

/**
 * Threshold (in days) beyond which upstream publisher data for the active code feed
 * is classified as STALE. Aligned with scripts/check-ingestion-health.ts (>30d = STAGNANT).
 */
export const ACTIVE_FEED_PUBLISHER_STALE_DAYS = 30;

export const OFFICIALLY_CLOSED_STAGES = new Set<string>([
  'CLOSED_COMPLIED',
  'CLOSED_UNFOUNDED',
  'CLOSED_HISTORICAL',
]);

export const OPEN_OR_PENDING_OFFICIAL_STAGES = new Set<string>([
  'ACTIVE_CONFIRMED_VIOLATION',
  'ACTIVE_LEGAL_CITATION',
  'INSPECTION_PENDING',
]);

/**
 * CodeViolation match statuses that are fail-closed quarantined due to cross-parcel PIN
 * conflicts or unverified historical-to-active PIN transitions.
 * Quarantined rows must never contribute to active-code filters, distress badges,
 * property summaries, CSV indicators, or future distress scoring.
 */
export const QUARANTINED_CODE_VIOLATION_MATCH_STATUSES = [
  'PIN_CONFLICT_REVIEW_REQUIRED',
  'PIN_TRANSITION_PENDING_VERIFICATION',
] as const;

export function isQuarantinedCodeViolationMatchStatus(
  matchStatus?: string | null
): boolean {
  return (
    matchStatus === 'PIN_CONFLICT_REVIEW_REQUIRED' ||
    matchStatus === 'PIN_TRANSITION_PENDING_VERIFICATION'
  );
}

export function filterNonQuarantinedCodeViolations<
  T extends { matchStatus?: string | null }
>(violations: T[] | null | undefined): T[] {
  if (!violations || violations.length === 0) return [];
  return violations.filter((v) => !isQuarantinedCodeViolationMatchStatus(v.matchStatus));
}

export interface DirectoryCodeFreshnessContext {
  hasStaleActiveFeed: boolean;
  publisherFreshnessState: PublisherFreshnessState;
  /** Formatted municipal publisher edit/update date (NEVER DealBeacon retrieval date) */
  publisherDateFormatted: string | null;
  /** Formatted DealBeacon retrieval / sync check date (kept strictly separate) */
  retrievedDateFormatted: string | null;
  /** Formatted max per-case publisher update date when distinct from layer edit date */
  maxCaseUpdatedFormatted: string | null;
  daysSinceUpdate: number | null;
}

/**
 * Builds directory-level active-code freshness metadata directly from authoritative
 * IngestionRun publisher context so warnings stay visible even on 0-row filtered views
 * and DealBeacon retrieval dates are never conflated with municipal publisher dates.
 */
export function buildDirectoryCodeFreshnessContext(
  publisherContext?: CodeEnforcementPublisherContext | null,
  referenceDate: Date = new Date()
): DirectoryCodeFreshnessContext | null {
  if (!publisherContext) return null;

  const {
    canonicalPublisherTimestamp,
    publisherLayerLastEditAt,
    publisherMaxCaseUpdatedAt,
  } = resolveActiveFeedPublisherDates(publisherContext, null);

  const retrievedIso = toIsoOrNull(publisherContext.lastObservedAt);
  if (!canonicalPublisherTimestamp && !retrievedIso) {
    return null;
  }

  const { publisherFreshnessState, daysSincePublisherUpdate } =
    evaluateCodeEnforcementPublisherFreshness(
      canonicalPublisherTimestamp,
      'PRESENT_IN_ACTIVE_FEED',
      referenceDate
    );

  const publisherDateFormatted = formatShortDate(
    publisherLayerLastEditAt || publisherMaxCaseUpdatedAt
  );
  const maxCaseUpdatedFormatted = formatShortDate(publisherMaxCaseUpdatedAt);
  const retrievedDateFormatted = formatShortDate(retrievedIso);

  return {
    hasStaleActiveFeed: publisherFreshnessState === 'STALE',
    publisherFreshnessState,
    publisherDateFormatted,
    retrievedDateFormatted,
    maxCaseUpdatedFormatted:
      maxCaseUpdatedFormatted && maxCaseUpdatedFormatted !== publisherDateFormatted
        ? maxCaseUpdatedFormatted
        : null,
    daysSinceUpdate: daysSincePublisherUpdate,
  };
}

export type CodeViolationEvidenceTier =
  | 'LATEST_ACTIVE_FEED'
  | 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED'
  | 'HISTORICAL_UNCONFIRMED_STAGE'
  | 'OFFICIALLY_CLOSED'
  | 'HISTORICAL_OTHER';

export type CodeViolationVacancyIndicator =
  | 'NONE'
  | 'LATEST_ACTIVE_FEED_VACANCY'
  | 'PREVIOUSLY_ACTIVE_UNCONFIRMED_VACANCY'
  | 'HISTORICAL_VACANCY';

export type CodeViolationDemoIndicator =
  | 'NONE'
  | 'LATEST_ACTIVE_FEED_DEMO'
  | 'PREVIOUSLY_ACTIVE_UNCONFIRMED_DEMO'
  | 'HISTORICAL_DEMO';

export interface CodeViolationAssessment {
  caseNumber: string;
  sourceName: string;
  sourceDisplayLabel: string;
  activeFeedStatus: ActiveViolationFeedStatus;
  officialStage: string;
  officialStageLabel: string;
  isOfficiallyClosed: boolean;
  isOfficiallyUnfounded: boolean;
  isOfficialOpenOrPending: boolean;
  isPendingInspection: boolean;
  isLegalCitation: boolean;
  isSevereCase: boolean;
  evidenceTier: CodeViolationEvidenceTier;
  /** Accurate feed/freshness badge label — never asserts "verified active today" */
  feedBadgeLabel: string;
  /** Short provenance note clarifying what the status does and does not prove */
  provenanceNote: string;
  vacancyIndicator: CodeViolationVacancyIndicator;
  vacancyLabel: string | null;
  demoOrderIndicator: CodeViolationDemoIndicator;
  demoOrderLabel: string | null;
  /** Authoritative city/municipal event date (never DealBeacon ingestion timestamp) */
  authoritativeEventDate: string | null;
  /** Canonical publisher freshness timestamp (standardized precedence across banners & cards) */
  publisherTimestamp: string | null;
  /** Distinct city ArcGIS layer modification timestamp, when available */
  publisherLayerLastEditAt: string | null;
  /** Distinct most-recent city case update timestamp across the active feed, when available */
  publisherMaxCaseUpdatedAt: string | null;
  /** DealBeacon's latest observation timestamp in the active feed (kept separate from eventDate) */
  dealBeaconObservedAt: string | null;
  publisherFreshnessState: PublisherFreshnessState;
  daysSincePublisherUpdate: number | null;
}

export interface PropertyCodeEnforcementBadge {
  variant:
    | 'LATEST_ACTIVE_FEED'
    | 'ABSENT_UNCONFIRMED'
    | 'HISTORICAL_UNCONFIRMED'
    | 'HISTORICAL_CLOSED';
  label: string;
  tooltip: string;
}

export interface PropertyCodeEnforcementSummary {
  totalCases: number;
  inLatestActiveFeedCount: number;
  absentFromLatestActiveCount: number;
  historicalUnconfirmedStageCount: number;
  officiallyClosedCount: number;
  otherHistoricalCount: number;
  hasLatestActiveFeedCase: boolean;
  hasAbsentFromActiveFeedCase: boolean;
  hasHistoricalOnlyCase: boolean;
  hasHistoricalUnconfirmedOpenCase: boolean;
  hasLatestActiveFeedVacancy: boolean;
  hasHistoricalOrUnconfirmedVacancy: boolean;
  hasLatestActiveFeedDemoOrder: boolean;
  hasHistoricalOrUnconfirmedDemoOrder: boolean;
  latestPublisherUpdateAt: string | null;
  publisherLayerLastEditAt: string | null;
  publisherMaxCaseUpdatedAt: string | null;
  latestObservedInActiveFeedAt: string | null;
  publisherFreshnessState: PublisherFreshnessState;
  daysSincePublisherUpdate: number | null;
  primaryBadge: PropertyCodeEnforcementBadge | null;
}

export interface CodeViolationAssessmentOptions {
  publisherContext?: CodeEnforcementPublisherContext | null;
  referenceDate?: Date;
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;

function parseValidDate(value?: string | Date | null): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

function toIsoOrNull(value?: string | Date | null): string | null {
  const d = parseValidDate(value);
  return d ? d.toISOString() : null;
}

export function formatShortDate(value?: string | Date | null): string | null {
  const d = parseValidDate(value);
  if (!d) return null;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Resolves the authoritative active-feed membership status of a CodeViolation record.
 * Never infers PRESENT_IN_ACTIVE_FEED from enforcementStage alone.
 */
export function resolveActiveFeedStatus(
  v: Partial<CodeViolationDTO>
): ActiveViolationFeedStatus {
  if (
    v.activeFeedStatus === 'PRESENT_IN_ACTIVE_FEED' ||
    v.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE' ||
    v.activeFeedStatus === 'HISTORICAL_BASELINE_ONLY'
  ) {
    return v.activeFeedStatus;
  }

  // Fallback for records serialized before activeFeedStatus was populated
  if (v.sourceName === 'OMAHA_CODE_VIOLATIONS_ACTIVE') {
    return 'PRESENT_IN_ACTIVE_FEED';
  }
  if (v.sourceName === 'OMAHA_ACCELA_CODE_ENFORCEMENT') {
    return 'HISTORICAL_BASELINE_ONLY';
  }

  // Legacy synthetic fixtures (no sourceName and no activeFeedStatus):
  // If explicitly open/condemned with no Accela historical sourceName, treat as active-feed only
  // when neither historical sourceName nor closed status is present.
  if (!v.sourceName) {
    const upperStatus = (v.status || '').toUpperCase();
    if (
      upperStatus === 'OPEN' ||
      upperStatus === 'ACTIVE' ||
      upperStatus === 'CONDEMNED' ||
      upperStatus === 'IN_VIOLATION'
    ) {
      return 'PRESENT_IN_ACTIVE_FEED';
    }
  }

  return 'HISTORICAL_BASELINE_ONLY';
}

/**
 * Determines whether a case is OFFICIALLY closed based solely on official municipal
 * enforcementStage, mapped status, or complianceDate.
 *
 * CRITICAL RULE: Absence from the active feed (ABSENT_FROM_LATEST_ACTIVE) NEVER
 * implies official closure.
 */
export function isCodeViolationOfficiallyClosed(v: Partial<CodeViolationDTO>): boolean {
  const stage = (v.enforcementStage || '').toUpperCase();
  if (OFFICIALLY_CLOSED_STAGES.has(stage)) {
    return true;
  }

  // If enforcementStage explicitly reports an active/pending official stage,
  // it is NOT officially closed (even if absent from the active feed).
  if (OPEN_OR_PENDING_OFFICIAL_STAGES.has(stage)) {
    return false;
  }

  const mapped = (v.statusCurrentMapped || '').trim().toLowerCase();
  if (
    mapped === 'closed' ||
    mapped === 'citation record closed' ||
    mapped === 'no violation found' ||
    mapped === 'complied' ||
    mapped === 'resolved'
  ) {
    return true;
  }

  const rawStatus = (v.status || '').trim().toUpperCase();
  if (
    rawStatus === 'CLOSED' ||
    rawStatus === 'RESOLVED' ||
    rawStatus === 'COMPLIED' ||
    rawStatus === 'CLOSED_HISTORICAL' ||
    rawStatus === 'CLOSED_COMPLIED' ||
    rawStatus === 'CLOSED_UNFOUNDED'
  ) {
    return true;
  }

  return false;
}

export function isCodeViolationOfficiallyUnfounded(v: Partial<CodeViolationDTO>): boolean {
  const stage = (v.enforcementStage || '').toUpperCase();
  if (stage === 'CLOSED_UNFOUNDED') return true;
  const current = (v.statusCurrent || '').toLowerCase();
  const mapped = (v.statusCurrentMapped || '').toLowerCase();
  return current.includes('no violati') || mapped.includes('no violati');
}

export function isCodeViolationOfficialOpenOrPending(v: Partial<CodeViolationDTO>): boolean {
  if (isCodeViolationOfficiallyClosed(v)) return false;

  const stage = (v.enforcementStage || '').toUpperCase();
  if (OPEN_OR_PENDING_OFFICIAL_STAGES.has(stage)) {
    return true;
  }

  const mapped = (v.statusCurrentMapped || '').trim().toLowerCase();
  if (
    mapped === 'active violation' ||
    mapped === 'citation issued' ||
    mapped === 'inspection scheduled' ||
    mapped === 'awaiting staff review'
  ) {
    return true;
  }

  const rawStatus = (v.status || '').trim().toUpperCase();
  if (
    rawStatus === 'OPEN' ||
    rawStatus === 'ACTIVE' ||
    rawStatus === 'CONDEMNED' ||
    rawStatus === 'IN_VIOLATION' ||
    rawStatus === 'PENDING'
  ) {
    return true;
  }

  return false;
}

/**
 * Evaluates source-level publisher freshness without inventing timestamps.
 */
export function evaluateCodeEnforcementPublisherFreshness(
  publisherTimestamp: string | Date | null | undefined,
  activeFeedStatus: ActiveViolationFeedStatus,
  referenceDate: Date = new Date()
): {
  publisherFreshnessState: PublisherFreshnessState;
  daysSincePublisherUpdate: number | null;
} {
  if (activeFeedStatus === 'HISTORICAL_BASELINE_ONLY') {
    const parsed = parseValidDate(publisherTimestamp);
    const days = parsed
      ? Math.max(0, Math.round(((referenceDate.getTime() - parsed.getTime()) / MS_PER_DAY) * 10) / 10)
      : null;
    return {
      publisherFreshnessState: 'HISTORICAL_EXTRACT',
      daysSincePublisherUpdate: days,
    };
  }

  const parsed = parseValidDate(publisherTimestamp);
  if (!parsed) {
    return {
      publisherFreshnessState: 'UNKNOWN',
      daysSincePublisherUpdate: null,
    };
  }

  const days = Math.max(
    0,
    Math.round(((referenceDate.getTime() - parsed.getTime()) / MS_PER_DAY) * 10) / 10
  );
  return {
    publisherFreshnessState: days > ACTIVE_FEED_PUBLISHER_STALE_DAYS ? 'STALE' : 'CURRENT',
    daysSincePublisherUpdate: days,
  };
}

/**
 * Standardized publisher-date precedence used consistently across freshness evaluation,
 * banners, case cards, and scoring. Keeps layer modification date and max case-update date
 * explicitly distinct while providing one canonical freshness timestamp.
 */
export function resolveActiveFeedPublisherDates(
  publisherContext?: CodeEnforcementPublisherContext | null,
  fallbackRecordTimestamp?: string | Date | null
): {
  canonicalPublisherTimestamp: string | null;
  publisherLayerLastEditAt: string | null;
  publisherMaxCaseUpdatedAt: string | null;
} {
  const publisherLayerLastEditAt = toIsoOrNull(publisherContext?.upstreamLayerLastEditAt);
  const publisherMaxCaseUpdatedAt = toIsoOrNull(publisherContext?.upstreamMaxCaseUpdatedAt);
  const fallbackIso = toIsoOrNull(fallbackRecordTimestamp);

  return {
    canonicalPublisherTimestamp:
      publisherLayerLastEditAt || publisherMaxCaseUpdatedAt || fallbackIso || null,
    publisherLayerLastEditAt,
    publisherMaxCaseUpdatedAt,
  };
}

/**
 * Returns the authoritative municipal event date for a CodeViolation record.
 * Strictly excludes DealBeacon ingestion/observation timestamps (lastSeenInActiveFeedAt, createdAt).
 */
export function getAuthoritativeViolationEventDate(v: Partial<CodeViolationDTO>): string | null {
  return (
    toIsoOrNull(v.lastUpdatedSource) ||
    toIsoOrNull(v.lastReInspectionDate) ||
    toIsoOrNull(v.initialInspectionDate) ||
    toIsoOrNull(v.openedDate) ||
    toIsoOrNull(v.violationDate) ||
    null
  );
}

/**
 * Returns the case opening / filing date (preferred for 24-month repeat violation window).
 */
export function getViolationFilingDate(v: Partial<CodeViolationDTO>): string | null {
  return (
    toIsoOrNull(v.openedDate) ||
    toIsoOrNull(v.initialInspectionDate) ||
    toIsoOrNull(v.violationDate) ||
    toIsoOrNull(v.lastUpdatedSource) ||
    null
  );
}

function getOfficialStageLabel(v: Partial<CodeViolationDTO>): string {
  const stage = (v.enforcementStage || '').toUpperCase();
  if (stage === 'ACTIVE_CONFIRMED_VIOLATION') return 'Official Stage: Active Violation';
  if (stage === 'ACTIVE_LEGAL_CITATION') return 'Official Stage: Legal Citation Issued';
  if (stage === 'INSPECTION_PENDING') return 'Official Stage: Inspection Pending';
  if (stage === 'CLOSED_UNFOUNDED') return 'Official Stage: Closed — No Violation Found';
  if (stage === 'CLOSED_COMPLIED') return 'Official Stage: Closed — Complied';
  if (stage === 'CLOSED_HISTORICAL') {
    const mapped = v.statusCurrentMapped || v.statusCurrent || 'Closed';
    return `Official Stage: ${mapped}`;
  }
  if (v.statusCurrentMapped && v.statusCurrentMapped !== 'Unknown') {
    return `Official Stage: ${v.statusCurrentMapped}`;
  }
  if (v.statusCurrent && v.statusCurrent !== 'Unknown') {
    return `Official Stage: ${v.statusCurrent}`;
  }
  return 'Official Stage: Unspecified';
}

/**
 * Produces a complete, provenance-aware assessment for a single CodeViolation record.
 * Explicitly separates official enforcementStage, active-feed membership, historical-only
 * evidence, official closure, publisher freshness, and DealBeacon observation time.
 */
export function assessCodeViolation(
  v: Partial<CodeViolationDTO>,
  options: CodeViolationAssessmentOptions = {}
): CodeViolationAssessment {
  const referenceDate = options.referenceDate ?? new Date();
  const activeFeedStatus = resolveActiveFeedStatus(v);
  const isOfficiallyClosed = isCodeViolationOfficiallyClosed(v);
  const isOfficiallyUnfounded = isCodeViolationOfficiallyUnfounded(v);
  const isOfficialOpenOrPending = isCodeViolationOfficialOpenOrPending(v);

  const stage = (v.enforcementStage || 'UNKNOWN_STAGE').toUpperCase();
  const isPendingInspection =
    !isOfficiallyClosed &&
    (stage === 'INSPECTION_PENDING' ||
      v.statusCurrentMapped === 'Inspection Scheduled' ||
      v.statusCurrentMapped === 'Awaiting Staff Review');
  const isLegalCitation =
    !isOfficiallyClosed &&
    (stage === 'ACTIVE_LEGAL_CITATION' || v.statusCurrentMapped === 'Citation Issued');

  const isSevereCase = Boolean(
    v.hasDemoOrder ||
      v.severity === 'CRITICAL' ||
      v.violationType === 'STRUCTURAL' ||
      v.violationType === 'VACANT_UNSECURED' ||
      (v.status || '').toUpperCase() === 'CONDEMNED'
  );

  let evidenceTier: CodeViolationEvidenceTier;
  if (isOfficiallyClosed) {
    evidenceTier = 'OFFICIALLY_CLOSED';
  } else if (activeFeedStatus === 'PRESENT_IN_ACTIVE_FEED') {
    evidenceTier = 'LATEST_ACTIVE_FEED';
  } else if (activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE') {
    evidenceTier = 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED';
  } else if (isOfficialOpenOrPending) {
    evidenceTier = 'HISTORICAL_UNCONFIRMED_STAGE';
  } else {
    evidenceTier = 'HISTORICAL_OTHER';
  }

  const sourceName =
    v.sourceName ||
    (activeFeedStatus === 'PRESENT_IN_ACTIVE_FEED'
      ? 'OMAHA_CODE_VIOLATIONS_ACTIVE'
      : 'OMAHA_ACCELA_CODE_ENFORCEMENT');

  const sourceDisplayLabel =
    activeFeedStatus === 'PRESENT_IN_ACTIVE_FEED'
      ? sourceName === 'OMAHA_ACCELA_CODE_ENFORCEMENT'
        ? 'Omaha Active Code Feed (Linked to 2024 Accela Case)'
        : 'Omaha Active Code Violations Feed'
      : activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE'
      ? 'Previously Observed in Omaha Active Feed'
      : 'Omaha 2024 Historical Accela Extract';

  const authoritativeEventDate = getAuthoritativeViolationEventDate(v);

  // Standardized publisher-date precedence: layer modification date > max case update > case update.
  // Layer modification and max case update are also returned separately so UI can label both explicitly.
  const {
    canonicalPublisherTimestamp,
    publisherLayerLastEditAt,
    publisherMaxCaseUpdatedAt,
  } = resolveActiveFeedPublisherDates(
    options.publisherContext,
    toIsoOrNull(v.lastUpdatedSource) || authoritativeEventDate
  );

  const publisherTimestamp =
    activeFeedStatus === 'HISTORICAL_BASELINE_ONLY'
      ? toIsoOrNull(v.lastUpdatedSource) || authoritativeEventDate
      : canonicalPublisherTimestamp;

  const { publisherFreshnessState, daysSincePublisherUpdate } =
    evaluateCodeEnforcementPublisherFreshness(
      publisherTimestamp,
      activeFeedStatus,
      referenceDate
    );

  const dealBeaconObservedAt =
    toIsoOrNull(v.lastSeenInActiveFeedAt) ||
    toIsoOrNull(v.absentFromActiveFeedAt) ||
    (activeFeedStatus !== 'HISTORICAL_BASELINE_ONLY'
      ? toIsoOrNull(options.publisherContext?.lastObservedAt)
      : null);

  const pubDateLabel = formatShortDate(publisherTimestamp);

  let feedBadgeLabel: string;
  let provenanceNote: string;

  switch (evidenceTier) {
    case 'LATEST_ACTIVE_FEED': {
      feedBadgeLabel = isLegalCitation
        ? 'In Latest Active Feed — Citation'
        : isPendingInspection
        ? 'In Latest Active Feed — Inspection Pending'
        : 'In Latest Active Feed';
      if (publisherFreshnessState === 'STALE' && pubDateLabel) {
        provenanceNote = `Present in DealBeacon's latest imported city active-feed snapshot, but the city publisher last updated this feed on ${pubDateLabel} (${Math.round(
          daysSincePublisherUpdate ?? 0
        )}d ago). Snapshot membership does not verify the case remains active today.`;
      } else if (pubDateLabel) {
        provenanceNote = `Present in DealBeacon's latest imported city active-feed snapshot (city feed updated ${pubDateLabel}). Snapshot membership reflects the city's published dataset, not independent field verification today.`;
      } else {
        provenanceNote = `Present in DealBeacon's latest imported city active-feed snapshot. Snapshot membership does not independently verify the case remains active today.`;
      }
      break;
    }
    case 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED': {
      feedBadgeLabel = 'Absent From Latest Active Feed (Closure Unconfirmed)';
      const absentStr = formatShortDate(v.absentFromActiveFeedAt);
      provenanceNote = `Previously observed in Omaha's active code feed, but absent from the latest complete snapshot${
        absentStr ? ` (first absent ${absentStr})` : ''
      }. Absence from the active feed does not confirm official closure or compliance.`;
      break;
    }
    case 'HISTORICAL_UNCONFIRMED_STAGE': {
      feedBadgeLabel = isPendingInspection
        ? 'Historical Record — Pending in 2024 Baseline'
        : isLegalCitation
        ? 'Historical Record — Citation in 2024 Baseline'
        : 'Historical Record — Open in 2024 Baseline (Unverified)';
      provenanceNote = `Sourced only from the static 2024 historical Accela extract and never observed in Omaha's active code feed. Official historical stage is preserved, but current status is unverified (neither proven active today nor officially confirmed closed).`;
      break;
    }
    case 'OFFICIALLY_CLOSED': {
      feedBadgeLabel = isOfficiallyUnfounded
        ? 'Officially Closed — No Violation Found'
        : stage === 'CLOSED_COMPLIED' || v.complianceDate
        ? 'Officially Closed — Complied'
        : 'Officially Closed (Historical)';
      provenanceNote =
        'Official municipal record documents this case as closed. Preserved for property enforcement history.';
      break;
    }
    default: {
      feedBadgeLabel = 'Historical Record (2024 Baseline)';
      provenanceNote =
        'Historical municipal enforcement record from the 2024 Accela baseline extract. Preserved for property history.';
      break;
    }
  }

  // Vacancy indicator — strictly separates latest-active-feed vs unconfirmed/historical evidence
  let vacancyIndicator: CodeViolationVacancyIndicator = 'NONE';
  let vacancyLabel: string | null = null;
  if (v.isVacant) {
    const reasonSuffix = v.vacateReason ? ` (${v.vacateReason})` : '';
    if (evidenceTier === 'LATEST_ACTIVE_FEED') {
      vacancyIndicator = 'LATEST_ACTIVE_FEED_VACANCY';
      vacancyLabel = pubDateLabel
        ? `Flagged Vacant in Latest City Active Feed${reasonSuffix} — Snapshot ${pubDateLabel} (not verified today)`
        : `Flagged Vacant in Latest City Active Feed${reasonSuffix} (snapshot record; not verified today)`;
    } else if (evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED') {
      vacancyIndicator = 'PREVIOUSLY_ACTIVE_UNCONFIRMED_VACANCY';
      vacancyLabel = `Prior Active-Feed Vacancy Flag${reasonSuffix} — Absent from latest active snapshot (current occupancy unconfirmed)`;
    } else {
      vacancyIndicator = 'HISTORICAL_VACANCY';
      vacancyLabel = isOfficiallyClosed
        ? `Historical Record: Flagged vacant during closed case${reasonSuffix}`
        : `Historical Evidence Only: Flagged vacant in 2024 baseline${reasonSuffix} — Not in latest active feed`;
    }
  }

  // Demolition-order indicator — strictly separates latest-active-feed vs unconfirmed/historical evidence
  let demoOrderIndicator: CodeViolationDemoIndicator = 'NONE';
  let demoOrderLabel: string | null = null;
  if (v.hasDemoOrder) {
    const issuedStr = formatShortDate(v.demoIssuedDate);
    const issuedPart = issuedStr ? ` issued ${issuedStr}` : '';
    if (evidenceTier === 'LATEST_ACTIVE_FEED') {
      demoOrderIndicator = 'LATEST_ACTIVE_FEED_DEMO';
      demoOrderLabel = pubDateLabel
        ? `Demolition Order in Latest City Active Feed${issuedPart} — Snapshot ${pubDateLabel} (verify current status)`
        : `Demolition Order in Latest City Active Feed${issuedPart} (snapshot record; verify current status)`;
    } else if (evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED') {
      demoOrderIndicator = 'PREVIOUSLY_ACTIVE_UNCONFIRMED_DEMO';
      demoOrderLabel = `Prior Active-Feed Demolition Order${issuedPart} — Absent from latest active snapshot (current status unconfirmed)`;
    } else {
      demoOrderIndicator = 'HISTORICAL_DEMO';
      demoOrderLabel = isOfficiallyClosed
        ? `Historical Record: Demolition order${issuedPart} during closed case`
        : `Historical Evidence Only: Demolition order${issuedPart} in 2024 baseline — Not in latest active feed`;
    }
  }

  return {
    caseNumber: v.caseNumber || 'UNKNOWN',
    sourceName,
    sourceDisplayLabel,
    activeFeedStatus,
    officialStage: stage,
    officialStageLabel: getOfficialStageLabel(v),
    isOfficiallyClosed,
    isOfficiallyUnfounded,
    isOfficialOpenOrPending,
    isPendingInspection,
    isLegalCitation,
    isSevereCase,
    evidenceTier,
    feedBadgeLabel,
    provenanceNote,
    vacancyIndicator,
    vacancyLabel,
    demoOrderIndicator,
    demoOrderLabel,
    authoritativeEventDate,
    publisherTimestamp,
    publisherLayerLastEditAt,
    publisherMaxCaseUpdatedAt,
    dealBeaconObservedAt,
    publisherFreshnessState,
    daysSincePublisherUpdate,
  };
}

/**
 * Computes a concise, provenance-accurate property-level code-enforcement summary
 * for property cards, search tables, detail headers, and audits.
 */
export function summarizePropertyCodeEnforcement(
  violations: Array<Partial<CodeViolationDTO>> | null | undefined,
  options: CodeViolationAssessmentOptions = {}
): PropertyCodeEnforcementSummary {
  const list = filterNonQuarantinedCodeViolations(violations);
  const assessments = list.map((v) => assessCodeViolation(v, options));

  let inLatestActiveFeedCount = 0;
  let absentFromLatestActiveCount = 0;
  let historicalUnconfirmedStageCount = 0;
  let officiallyClosedCount = 0;
  let otherHistoricalCount = 0;
  let hasHistoricalOnlyCase = false;
  let hasLatestActiveFeedVacancy = false;
  let hasHistoricalOrUnconfirmedVacancy = false;
  let hasLatestActiveFeedDemoOrder = false;
  let hasHistoricalOrUnconfirmedDemoOrder = false;
  let latestPublisherMs: number | null = null;
  let latestObservedMs: number | null = null;

  for (const a of assessments) {
    if (a.activeFeedStatus === 'HISTORICAL_BASELINE_ONLY') {
      hasHistoricalOnlyCase = true;
    }

    if (a.evidenceTier === 'LATEST_ACTIVE_FEED') {
      inLatestActiveFeedCount++;
      if (a.publisherTimestamp) {
        const ms = new Date(a.publisherTimestamp).getTime();
        if (!isNaN(ms) && (latestPublisherMs === null || ms > latestPublisherMs)) {
          latestPublisherMs = ms;
        }
      }
      if (a.dealBeaconObservedAt) {
        const ms = new Date(a.dealBeaconObservedAt).getTime();
        if (!isNaN(ms) && (latestObservedMs === null || ms > latestObservedMs)) {
          latestObservedMs = ms;
        }
      }
    } else if (a.evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED') {
      absentFromLatestActiveCount++;
      if (a.dealBeaconObservedAt) {
        const ms = new Date(a.dealBeaconObservedAt).getTime();
        if (!isNaN(ms) && (latestObservedMs === null || ms > latestObservedMs)) {
          latestObservedMs = ms;
        }
      }
    } else if (a.evidenceTier === 'HISTORICAL_UNCONFIRMED_STAGE') {
      historicalUnconfirmedStageCount++;
    } else if (a.evidenceTier === 'OFFICIALLY_CLOSED') {
      officiallyClosedCount++;
    } else {
      otherHistoricalCount++;
    }

    if (a.vacancyIndicator === 'LATEST_ACTIVE_FEED_VACANCY') {
      hasLatestActiveFeedVacancy = true;
    } else if (
      a.vacancyIndicator === 'HISTORICAL_VACANCY' ||
      a.vacancyIndicator === 'PREVIOUSLY_ACTIVE_UNCONFIRMED_VACANCY'
    ) {
      hasHistoricalOrUnconfirmedVacancy = true;
    }

    if (a.demoOrderIndicator === 'LATEST_ACTIVE_FEED_DEMO') {
      hasLatestActiveFeedDemoOrder = true;
    } else if (
      a.demoOrderIndicator === 'HISTORICAL_DEMO' ||
      a.demoOrderIndicator === 'PREVIOUSLY_ACTIVE_UNCONFIRMED_DEMO'
    ) {
      hasHistoricalOrUnconfirmedDemoOrder = true;
    }
  }

  const resolvedContextDates = resolveActiveFeedPublisherDates(options.publisherContext);

  // Standardized publisher timestamp precedence from context
  if (latestPublisherMs === null && inLatestActiveFeedCount > 0 && resolvedContextDates.canonicalPublisherTimestamp) {
    const fallback = parseValidDate(resolvedContextDates.canonicalPublisherTimestamp);
    if (fallback) latestPublisherMs = fallback.getTime();
  }
  if (latestObservedMs === null && (inLatestActiveFeedCount > 0 || absentFromLatestActiveCount > 0)) {
    const fallback = parseValidDate(options.publisherContext?.lastObservedAt);
    if (fallback) latestObservedMs = fallback.getTime();
  }

  const latestPublisherUpdateAt =
    latestPublisherMs !== null ? new Date(latestPublisherMs).toISOString() : null;
  const latestObservedInActiveFeedAt =
    latestObservedMs !== null ? new Date(latestObservedMs).toISOString() : null;

  const effectiveFeedStatus: ActiveViolationFeedStatus =
    inLatestActiveFeedCount > 0
      ? 'PRESENT_IN_ACTIVE_FEED'
      : absentFromLatestActiveCount > 0
      ? 'ABSENT_FROM_LATEST_ACTIVE'
      : 'HISTORICAL_BASELINE_ONLY';

  const { publisherFreshnessState, daysSincePublisherUpdate } =
    list.length === 0
      ? { publisherFreshnessState: 'UNKNOWN' as PublisherFreshnessState, daysSincePublisherUpdate: null }
      : evaluateCodeEnforcementPublisherFreshness(
          latestPublisherUpdateAt,
          effectiveFeedStatus,
          options.referenceDate ?? new Date()
        );

  const pubDateLabel = formatShortDate(latestPublisherUpdateAt);

  let primaryBadge: PropertyCodeEnforcementBadge | null = null;
  if (inLatestActiveFeedCount > 0) {
    const staleNote =
      publisherFreshnessState === 'STALE' && pubDateLabel
        ? ` City publisher last updated ${pubDateLabel} (stale >${ACTIVE_FEED_PUBLISHER_STALE_DAYS}d).`
        : pubDateLabel
        ? ` City publisher updated ${pubDateLabel}.`
        : '';
    primaryBadge = {
      variant: 'LATEST_ACTIVE_FEED',
      label:
        inLatestActiveFeedCount === 1
          ? 'In Latest Active Code Feed'
          : `${inLatestActiveFeedCount} in Latest Active Code Feed`,
      tooltip: `Present in DealBeacon's latest imported Omaha active code-violations snapshot.${staleNote} Does not independently confirm active status today.`,
    };
  } else if (absentFromLatestActiveCount > 0) {
    primaryBadge = {
      variant: 'ABSENT_UNCONFIRMED',
      label: 'Prior Active-Feed Case (Unconfirmed)',
      tooltip:
        'Previously observed in Omaha active code feed but absent from the latest snapshot. Official closure has not been confirmed.',
    };
  } else if (historicalUnconfirmedStageCount > 0) {
    primaryBadge = {
      variant: 'HISTORICAL_UNCONFIRMED',
      label: 'Historical Code Record (2024)',
      tooltip:
        'Open or pending in the static 2024 Accela historical extract only; not present in Omaha latest active code feed. Neither confirmed active today nor officially closed.',
    };
  } else if (list.length > 0) {
    primaryBadge = {
      variant: 'HISTORICAL_CLOSED',
      label: list.length === 1 ? 'Closed Code History' : `Closed Code History (${list.length})`,
      tooltip: 'Historical municipal code enforcement records documented as closed.',
    };
  }

  return {
    totalCases: list.length,
    inLatestActiveFeedCount,
    absentFromLatestActiveCount,
    historicalUnconfirmedStageCount,
    officiallyClosedCount,
    otherHistoricalCount,
    hasLatestActiveFeedCase: inLatestActiveFeedCount > 0,
    hasAbsentFromActiveFeedCase: absentFromLatestActiveCount > 0,
    hasHistoricalOnlyCase,
    hasHistoricalUnconfirmedOpenCase: historicalUnconfirmedStageCount > 0,
    hasLatestActiveFeedVacancy,
    hasHistoricalOrUnconfirmedVacancy,
    hasLatestActiveFeedDemoOrder,
    hasHistoricalOrUnconfirmedDemoOrder,
    latestPublisherUpdateAt,
    publisherLayerLastEditAt: resolvedContextDates.publisherLayerLastEditAt,
    publisherMaxCaseUpdatedAt: resolvedContextDates.publisherMaxCaseUpdatedAt,
    latestObservedInActiveFeedAt,
    publisherFreshnessState,
    daysSincePublisherUpdate,
    primaryBadge,
  };
}
