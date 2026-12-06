import { PrismaClient } from '@prisma/client';
import {
  ACTIVE_CODE_VIOLATIONS_SOURCE,
  HISTORICAL_ACCELA_SOURCE,
} from './collector';
import { ActiveViolationFeedStatus } from './types';

export interface BackfillViolationRow {
  id: string;
  caseNumber: string;
  sourceName: string;
  enforcementStage: string;
  statusCurrentMapped: string;
  complianceDate: Date | null;
  lastUpdatedSource: Date | null;
  latestSourceRecordId: string | null;
  activeFeedStatus?: ActiveViolationFeedStatus | null;
  firstSeenInActiveFeedAt?: Date | null;
  lastSeenInActiveFeedAt?: Date | null;
  absentFromActiveFeedAt?: Date | null;
  lastActiveSnapshotRunId?: string | null;
}

export interface BackfillSourceRecordRow {
  id: string;
  sourceName: string;
  sourceRecordId: string;
  ingestionRunId: string | null;
  ingestedAt: Date;
}

export interface ActiveSnapshotRunSummary {
  id: string;
  startedAt: Date;
  completedAt: Date | null;
  status: string;
}

export type BackfillAmbiguityReason =
  | 'ACTIVE_SOURCE_NAME_WITHOUT_ACTIVE_PROVENANCE'
  | 'MISSING_ALL_SOURCE_PROVENANCE';

export interface ActiveFreshnessTargetFields {
  activeFeedStatus: ActiveViolationFeedStatus;
  firstSeenInActiveFeedAt: Date | null;
  lastSeenInActiveFeedAt: Date | null;
  absentFromActiveFeedAt: Date | null;
  lastActiveSnapshotRunId: string | null;
}

export type ViolationBackfillDecision =
  | {
      kind: 'CLASSIFIED';
      caseNumber: string;
      violationId: string;
      target: ActiveFreshnessTargetFields;
      changed: boolean;
      reason: string;
    }
  | {
      kind: 'AMBIGUOUS';
      caseNumber: string;
      violationId: string;
      ambiguityReason: BackfillAmbiguityReason;
      detail: string;
    };

export interface ActiveFreshnessBackfillOptions {
  dryRun?: boolean;
  now?: Date;
  publisherStaleDaysThreshold?: number;
}

export interface ActiveFreshnessBackfillReport {
  dryRun: boolean;
  evaluatedAt: string;
  totalViolationsScanned: number;
  classifiedPresentInActiveFeed: number;
  classifiedAbsentFromLatestActive: number;
  classifiedHistoricalBaselineOnly: number;
  ambiguousSkippedCount: number;
  updatedRowsCount: number;
  unchangedRowsCount: number;
  officiallyClosedCasesCount: number;
  historicalActiveOrPendingStagesCount: number;
  latestActiveRunId: string | null;
  latestActiveRunObservedAt: string | null;
  latestActivePublisherUpdatedAt: string | null;
  daysSincePublisherUpdate: number | null;
  publisherFreshnessWarning: string | null;
  ambiguousRecords: Array<{
    violationId: string;
    caseNumber: string;
    ambiguityReason: BackfillAmbiguityReason;
    detail: string;
  }>;
}

/**
 * Extracts the canonical caseNumber from a SourceRecord.sourceRecordId.
 * Supports both current in-place IDs ("CASE-25-00123") and future versioned
 * snapshot IDs ("CASE-25-00123@<sha256>").
 */
export function extractCaseNumberFromSourceRecordId(sourceRecordId: string): string {
  const trimmed = sourceRecordId.trim();
  const atIndex = trimmed.indexOf('@');
  return atIndex === -1 ? trimmed : trimmed.slice(0, atIndex);
}

function datesEqual(a: Date | null | undefined, b: Date | null | undefined): boolean {
  const ta = a ? a.getTime() : null;
  const tb = b ? b.getTime() : null;
  return ta === tb;
}

function minDate(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.getTime() <= b.getTime() ? a : b;
}

function maxDate(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

/**
 * Pure, deterministic classification of a single CodeViolation's active-feed observation state.
 *
 * Uses authoritative SourceRecord provenance across ALL active/historical SourceRecords
 * (never relying solely on CodeViolation.latestSourceRecordId, which may change if another
 * source later touches the case).
 *
 * Strictly preserves enforcementStage, statusCurrentMapped, complianceDate, propertyId,
 * and matchStatus — this function only computes the 5 additive observation-state columns.
 */
export function classifyViolationActiveFreshness(params: {
  violation: BackfillViolationRow;
  activeSourceRecords: BackfillSourceRecordRow[];
  historicalSourceRecords: BackfillSourceRecordRow[];
  latestSuccessfulActiveRun: ActiveSnapshotRunSummary | null;
  runCompletedAtById: Map<string, Date>;
}): ViolationBackfillDecision {
  const {
    violation,
    activeSourceRecords,
    historicalSourceRecords,
    latestSuccessfulActiveRun,
    runCompletedAtById,
  } = params;

  // Case 1: Authoritative OMAHA_CODE_VIOLATIONS_ACTIVE SourceRecord provenance exists
  if (activeSourceRecords.length > 0) {
    let earliestObserved: Date | null = violation.firstSeenInActiveFeedAt ?? null;
    let latestObserved: Date | null = violation.lastSeenInActiveFeedAt ?? null;
    let latestObservedRunId: string | null = violation.lastActiveSnapshotRunId ?? null;
    let latestSrTimestamp: Date | null = null;
    let presentInLatestRun = false;

    for (const sr of activeSourceRecords) {
      const runTs = sr.ingestionRunId ? runCompletedAtById.get(sr.ingestionRunId) : undefined;
      const observedAt = runTs ?? sr.ingestedAt;

      earliestObserved = minDate(earliestObserved, sr.ingestedAt);
      earliestObserved = minDate(earliestObserved, observedAt);

      if (!latestSrTimestamp || observedAt.getTime() >= latestSrTimestamp.getTime()) {
        latestSrTimestamp = observedAt;
        if (sr.ingestionRunId) {
          latestObservedRunId = sr.ingestionRunId;
        }
      }
      latestObserved = maxDate(latestObserved, observedAt);

      if (latestSuccessfulActiveRun && sr.ingestionRunId === latestSuccessfulActiveRun.id) {
        presentInLatestRun = true;
      }
    }

    // If no SUCCESS active IngestionRun exists in metadata, fall back to treating active SR as present
    // only when no newer active snapshot run proves absence.
    const isPresentInLatestActiveFeed =
      !latestSuccessfulActiveRun || presentInLatestRun;

    const latestRunTimestamp =
      latestSuccessfulActiveRun?.completedAt ?? latestSuccessfulActiveRun?.startedAt ?? null;

    const target: ActiveFreshnessTargetFields = isPresentInLatestActiveFeed
      ? {
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          firstSeenInActiveFeedAt: earliestObserved,
          lastSeenInActiveFeedAt: latestObserved,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId:
            latestSuccessfulActiveRun?.id ?? latestObservedRunId,
        }
      : {
          activeFeedStatus: 'ABSENT_FROM_LATEST_ACTIVE',
          firstSeenInActiveFeedAt: earliestObserved,
          lastSeenInActiveFeedAt: latestObserved,
          // Preserve previously recorded absence timestamp for idempotency
          absentFromActiveFeedAt:
            violation.absentFromActiveFeedAt ?? latestRunTimestamp,
          lastActiveSnapshotRunId:
            latestSuccessfulActiveRun?.id ?? latestObservedRunId,
        };

    const changed =
      violation.activeFeedStatus !== target.activeFeedStatus ||
      !datesEqual(violation.firstSeenInActiveFeedAt, target.firstSeenInActiveFeedAt) ||
      !datesEqual(violation.lastSeenInActiveFeedAt, target.lastSeenInActiveFeedAt) ||
      !datesEqual(violation.absentFromActiveFeedAt, target.absentFromActiveFeedAt) ||
      (violation.lastActiveSnapshotRunId ?? null) !== target.lastActiveSnapshotRunId;

    return {
      kind: 'CLASSIFIED',
      caseNumber: violation.caseNumber,
      violationId: violation.id,
      target,
      changed,
      reason: isPresentInLatestActiveFeed
        ? 'Verified via authoritative OMAHA_CODE_VIOLATIONS_ACTIVE SourceRecord in latest active snapshot run'
        : 'Verified prior OMAHA_CODE_VIOLATIONS_ACTIVE SourceRecord, absent from latest active snapshot run (closure unconfirmed)',
    };
  }

  // Case 2: No active SourceRecord provenance — check for contradictory active sourceName
  if (violation.sourceName === ACTIVE_CODE_VIOLATIONS_SOURCE) {
    return {
      kind: 'AMBIGUOUS',
      caseNumber: violation.caseNumber,
      violationId: violation.id,
      ambiguityReason: 'ACTIVE_SOURCE_NAME_WITHOUT_ACTIVE_PROVENANCE',
      detail:
        'CodeViolation.sourceName is OMAHA_CODE_VIOLATIONS_ACTIVE, but no matching OMAHA_CODE_VIOLATIONS_ACTIVE SourceRecord exists. Failing closed for manual review.',
    };
  }

  // Case 3: No active AND no historical SourceRecord provenance -> fail closed as ambiguous
  if (historicalSourceRecords.length === 0) {
    return {
      kind: 'AMBIGUOUS',
      caseNumber: violation.caseNumber,
      violationId: violation.id,
      ambiguityReason: 'MISSING_ALL_SOURCE_PROVENANCE',
      detail:
        'No OMAHA_CODE_VIOLATIONS_ACTIVE or OMAHA_ACCELA_CODE_ENFORCEMENT SourceRecord provenance found for this caseNumber. Failing closed for manual review.',
    };
  }

  // Case 4: Authoritative historical baseline provenance only
  const target: ActiveFreshnessTargetFields = {
    activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
    firstSeenInActiveFeedAt: null,
    lastSeenInActiveFeedAt: null,
    absentFromActiveFeedAt: null,
    lastActiveSnapshotRunId: null,
  };

  const changed =
    violation.activeFeedStatus !== target.activeFeedStatus ||
    !datesEqual(violation.firstSeenInActiveFeedAt, target.firstSeenInActiveFeedAt) ||
    !datesEqual(violation.lastSeenInActiveFeedAt, target.lastSeenInActiveFeedAt) ||
    !datesEqual(violation.absentFromActiveFeedAt, target.absentFromActiveFeedAt) ||
    (violation.lastActiveSnapshotRunId ?? null) !== target.lastActiveSnapshotRunId;

  return {
    kind: 'CLASSIFIED',
    caseNumber: violation.caseNumber,
    violationId: violation.id,
    target,
    changed,
    reason: 'Verified via OMAHA_ACCELA_CODE_ENFORCEMENT historical baseline SourceRecord only (never observed in active feed)',
  };
}

/**
 * Idempotent backfill runner for CodeViolation active-feed freshness columns.
 *
 * Guarantees:
 * - Dry-run performs strictly zero writes.
 * - Live execution writes ONLY the 5 additive freshness columns on rows whose computed
 *   values differ from current values (repeated execution performs 0 writes).
 * - Never modifies enforcementStage, official case statuses, complianceDate, propertyId,
 *   matchStatus, or any SourceRecord / HotlineReport rows.
 * - Explicitly distinguishes DealBeacon observation date vs. upstream publisher freshness.
 */
export async function runActiveViolationFreshnessBackfill(
  prisma: PrismaClient,
  options: ActiveFreshnessBackfillOptions = {}
): Promise<ActiveFreshnessBackfillReport> {
  const dryRun = options.dryRun ?? true;
  const now = options.now ?? new Date();
  const publisherStaleDaysThreshold = options.publisherStaleDaysThreshold ?? 30;

  const [violations, activeSourceRecords, historicalSourceRecords, activeRuns] =
    await Promise.all([
      (prisma as any).codeViolation.findMany({
        select: {
          id: true,
          caseNumber: true,
          sourceName: true,
          enforcementStage: true,
          statusCurrentMapped: true,
          complianceDate: true,
          lastUpdatedSource: true,
          latestSourceRecordId: true,
          activeFeedStatus: true,
          firstSeenInActiveFeedAt: true,
          lastSeenInActiveFeedAt: true,
          absentFromActiveFeedAt: true,
          lastActiveSnapshotRunId: true,
        },
      }) as Promise<BackfillViolationRow[]>,
      prisma.sourceRecord.findMany({
        where: { sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE },
        select: {
          id: true,
          sourceName: true,
          sourceRecordId: true,
          ingestionRunId: true,
          ingestedAt: true,
        },
      }) as Promise<BackfillSourceRecordRow[]>,
      prisma.sourceRecord.findMany({
        where: { sourceName: HISTORICAL_ACCELA_SOURCE },
        select: {
          id: true,
          sourceName: true,
          sourceRecordId: true,
          ingestionRunId: true,
          ingestedAt: true,
        },
      }) as Promise<BackfillSourceRecordRow[]>,
      prisma.ingestionRun.findMany({
        where: { sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE, status: 'SUCCESS' },
        orderBy: [{ completedAt: 'desc' }, { startedAt: 'desc' }],
        select: {
          id: true,
          startedAt: true,
          completedAt: true,
          status: true,
        },
      }) as Promise<ActiveSnapshotRunSummary[]>,
    ]);

  const activeSrByCase = new Map<string, BackfillSourceRecordRow[]>();
  for (const sr of activeSourceRecords) {
    const cn = extractCaseNumberFromSourceRecordId(sr.sourceRecordId);
    const list = activeSrByCase.get(cn) ?? [];
    list.push(sr);
    activeSrByCase.set(cn, list);
  }

  const histSrByCase = new Map<string, BackfillSourceRecordRow[]>();
  for (const sr of historicalSourceRecords) {
    const cn = extractCaseNumberFromSourceRecordId(sr.sourceRecordId);
    const list = histSrByCase.get(cn) ?? [];
    list.push(sr);
    histSrByCase.set(cn, list);
  }

  const runCompletedAtById = new Map<string, Date>();
  for (const run of activeRuns) {
    runCompletedAtById.set(run.id, run.completedAt ?? run.startedAt);
  }
  const latestSuccessfulActiveRun = activeRuns[0] ?? null;

  const report: ActiveFreshnessBackfillReport = {
    dryRun,
    evaluatedAt: now.toISOString(),
    totalViolationsScanned: violations.length,
    classifiedPresentInActiveFeed: 0,
    classifiedAbsentFromLatestActive: 0,
    classifiedHistoricalBaselineOnly: 0,
    ambiguousSkippedCount: 0,
    updatedRowsCount: 0,
    unchangedRowsCount: 0,
    officiallyClosedCasesCount: 0,
    historicalActiveOrPendingStagesCount: 0,
    latestActiveRunId: latestSuccessfulActiveRun?.id ?? null,
    latestActiveRunObservedAt:
      (latestSuccessfulActiveRun?.completedAt ?? latestSuccessfulActiveRun?.startedAt)?.toISOString() ??
      null,
    latestActivePublisherUpdatedAt: null,
    daysSincePublisherUpdate: null,
    publisherFreshnessWarning: null,
    ambiguousRecords: [],
  };

  let maxActivePublisherDate: Date | null = null;
  const rowsToUpdate: Array<{ id: string; target: ActiveFreshnessTargetFields }> = [];

  for (const violation of violations) {
    if (
      violation.enforcementStage === 'CLOSED_COMPLIED' ||
      violation.enforcementStage === 'CLOSED_UNFOUNDED' ||
      violation.enforcementStage === 'CLOSED_HISTORICAL'
    ) {
      report.officiallyClosedCasesCount++;
    }

    const decision = classifyViolationActiveFreshness({
      violation,
      activeSourceRecords: activeSrByCase.get(violation.caseNumber) ?? [],
      historicalSourceRecords: histSrByCase.get(violation.caseNumber) ?? [],
      latestSuccessfulActiveRun,
      runCompletedAtById,
    });

    if (decision.kind === 'AMBIGUOUS') {
      report.ambiguousSkippedCount++;
      report.ambiguousRecords.push({
        violationId: decision.violationId,
        caseNumber: decision.caseNumber,
        ambiguityReason: decision.ambiguityReason,
        detail: decision.detail,
      });
      continue;
    }

    if (decision.target.activeFeedStatus === 'PRESENT_IN_ACTIVE_FEED') {
      report.classifiedPresentInActiveFeed++;
      maxActivePublisherDate = maxDate(maxActivePublisherDate, violation.lastUpdatedSource);
    } else if (decision.target.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE') {
      report.classifiedAbsentFromLatestActive++;
    } else {
      report.classifiedHistoricalBaselineOnly++;
      if (
        violation.enforcementStage === 'ACTIVE_CONFIRMED_VIOLATION' ||
        violation.enforcementStage === 'ACTIVE_LEGAL_CITATION' ||
        violation.enforcementStage === 'INSPECTION_PENDING'
      ) {
        report.historicalActiveOrPendingStagesCount++;
      }
    }

    if (decision.changed) {
      report.updatedRowsCount++;
      rowsToUpdate.push({ id: decision.violationId, target: decision.target });
    } else {
      report.unchangedRowsCount++;
    }
  }

  if (maxActivePublisherDate) {
    report.latestActivePublisherUpdatedAt = maxActivePublisherDate.toISOString();
    const days = parseFloat(
      ((now.getTime() - maxActivePublisherDate.getTime()) / (1000 * 60 * 60 * 24)).toFixed(1)
    );
    report.daysSincePublisherUpdate = days;
    if (days > publisherStaleDaysThreshold) {
      report.publisherFreshnessWarning =
        `Upstream active publisher feed is stagnant (${days}d since ${maxActivePublisherDate.toISOString().split('T')[0]}). ` +
        `PRESENT_IN_ACTIVE_FEED reflects membership in the latest published snapshot only, NOT confirmed current enforcement status as of ${now.toISOString().split('T')[0]}.`;
    }
  }

  if (!dryRun && rowsToUpdate.length > 0) {
    const CHUNK_SIZE = 50;
    for (let i = 0; i < rowsToUpdate.length; i += CHUNK_SIZE) {
      const chunk = rowsToUpdate.slice(i, i + CHUNK_SIZE);
      await Promise.all(
        chunk.map(({ id, target }) =>
          (prisma as any).codeViolation.update({
            where: { id },
            // Strictly write ONLY the 5 additive observation-state fields;
            // never mutate enforcementStage, status, complianceDate, propertyId, or matchStatus.
            data: {
              activeFeedStatus: target.activeFeedStatus,
              firstSeenInActiveFeedAt: target.firstSeenInActiveFeedAt,
              lastSeenInActiveFeedAt: target.lastSeenInActiveFeedAt,
              absentFromActiveFeedAt: target.absentFromActiveFeedAt,
              lastActiveSnapshotRunId: target.lastActiveSnapshotRunId,
            },
          })
        )
      );
    }
  }

  return report;
}
