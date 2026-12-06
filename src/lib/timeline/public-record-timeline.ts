import {
  CodeEnforcementPublisherContext,
  CodeViolationDTO,
} from '@/types';
import {
  PropertyHotlineReportDTO,
  PropertyTaxLienDTO,
} from '@/lib/repositories/property-repository';
import {
  assessCodeViolation,
  formatShortDate,
} from '@/lib/code-enforcement/freshness';

export type TimelineSourceCategory =
  | 'CODE_ACTIVE_FEED'
  | 'CODE_ABSENT_UNCONFIRMED'
  | 'CODE_HISTORICAL'
  | 'CODE_CLOSED'
  | 'HOTLINE_311'
  | 'TAX_SALE';

export interface PublicRecordTimelineEvent {
  id: string;
  /** Authoritative event date ISO string, or null when no authoritative date is recorded */
  eventDate: string | null;
  /** Formatted short UTC date (e.g. "Jun 21, 2024"), or null when date unknown */
  dateFormatted: string | null;
  dateStatus: 'RECORDED' | 'DATE_UNKNOWN';
  sourceCategory: TimelineSourceCategory;
  title: string;
  subtitle: string;
  referenceId: string | null;
  sourceLabel: string;
  /** Concise provenance tag (e.g. "In Latest Active Feed", "Historical 2024", "Unverified 311") */
  provenanceTag: string;
  externalUrl: string | null;
}

export interface PublicRecordTimelineResult {
  datedEvents: PublicRecordTimelineEvent[];
  undatedEvents: PublicRecordTimelineEvent[];
  totalCount: number;
}

function parseValidIso(value?: string | null): string | null {
  if (!value) return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

/**
 * Synthesizes a chronological, strictly authoritative-date property history from
 * official code enforcement cases, unverified 311 Hotline reports, and annual
 * Douglas County tax-sale snapshots.
 *
 * INVARIANTS:
 * - NEVER substitutes DealBeacon database `createdAt` or sync timestamps as official event dates.
 * - Explicitly separates events lacking an authoritative date into `undatedEvents`.
 * - Preserves historical vs. active-feed vs. closed vs. unverified-311 distinctions.
 */
export function buildPublicRecordTimeline(input: {
  codeViolations?: CodeViolationDTO[];
  hotlineReports?: PropertyHotlineReportDTO[];
  taxLiens?: PropertyTaxLienDTO[];
  publisherContext?: CodeEnforcementPublisherContext | null;
  referenceDate?: Date;
}): PublicRecordTimelineResult {
  const datedEvents: PublicRecordTimelineEvent[] = [];
  const undatedEvents: PublicRecordTimelineEvent[] = [];

  // 1. Official City of Omaha Code Enforcement milestones
  for (const v of input.codeViolations || []) {
    const a = assessCodeViolation(v, {
      publisherContext: input.publisherContext,
      referenceDate: input.referenceDate,
    });

    const sourceCategory: TimelineSourceCategory =
      a.evidenceTier === 'LATEST_ACTIVE_FEED'
        ? 'CODE_ACTIVE_FEED'
        : a.evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED'
        ? 'CODE_ABSENT_UNCONFIRMED'
        : a.evidenceTier === 'OFFICIALLY_CLOSED'
        ? 'CODE_CLOSED'
        : 'CODE_HISTORICAL';

    const provenanceTag =
      a.evidenceTier === 'LATEST_ACTIVE_FEED'
        ? 'In Latest Active Feed'
        : a.evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED'
        ? 'Absent (Closure Unconfirmed)'
        : a.evidenceTier === 'OFFICIALLY_CLOSED'
        ? a.isOfficiallyUnfounded
          ? 'Officially Unfounded'
          : 'Officially Closed'
        : 'Historical 2024 Baseline';

    const caseTypeLabel =
      v.caseType || v.violationType?.replace(/_/g, ' ') || 'Housing Inspection Case';
    const caseRef = v.caseNumber;
    const url = v.accelaUrl || null;

    // Collect distinct authoritative municipal milestones for this case (NEVER createdAt!)
    const openedIso = parseValidIso(v.openedDate || v.violationDate);
    const initialInspIso = parseValidIso(v.initialInspectionDate);
    const demoIso = v.hasDemoOrder ? parseValidIso(v.demoIssuedDate) : null;
    const reInspIso = parseValidIso(v.lastReInspectionDate);
    const complianceIso = parseValidIso(v.complianceDate);
    const sourceUpdateIso = parseValidIso(v.lastUpdatedSource);

    const addedDays = new Set<string>();
    let addedAnyForCase = false;

    const pushDatedCodeMilestone = (
      suffix: string,
      iso: string | null,
      title: string,
      subtitle: string,
      dedupeByDay = false
    ) => {
      if (!iso) return;
      const key = `${suffix}:${dayKey(iso)}`;
      if (dedupeByDay && addedDays.has(dayKey(iso))) return;
      addedDays.add(dayKey(iso));
      addedAnyForCase = true;
      datedEvents.push({
        id: `tl-code-${v.id || caseRef}-${key}`,
        eventDate: iso,
        dateFormatted: formatShortDate(iso),
        dateStatus: 'RECORDED',
        sourceCategory,
        title,
        subtitle,
        referenceId: caseRef,
        sourceLabel: a.sourceDisplayLabel,
        provenanceTag,
        externalUrl: url,
      });
    };

    pushDatedCodeMilestone(
      'opened',
      openedIso,
      `Code Case Opened`,
      `${caseTypeLabel} · ${a.officialStageLabel}`
    );

    if (demoIso) {
      const demoTitle =
        a.demoOrderIndicator === 'LATEST_ACTIVE_FEED_DEMO'
          ? 'Demolition Order Recorded (Active Feed)'
          : 'Historical Demolition Order Recorded';
      pushDatedCodeMilestone(
        'demo',
        demoIso,
        demoTitle,
        `${caseTypeLabel} · Verify current municipal status`
      );
    }

    if (initialInspIso && (!openedIso || dayKey(initialInspIso) !== dayKey(openedIso))) {
      pushDatedCodeMilestone(
        'init-insp',
        initialInspIso,
        'Initial Municipal Inspection',
        `${caseTypeLabel} · ${a.officialStageLabel}`
      );
    }

    if (
      reInspIso &&
      (!initialInspIso || dayKey(reInspIso) !== dayKey(initialInspIso))
    ) {
      pushDatedCodeMilestone(
        'reinsp',
        reInspIso,
        'Municipal Re-Inspection Recorded',
        `${caseTypeLabel} · ${a.officialStageLabel}`
      );
    }

    if (complianceIso) {
      pushDatedCodeMilestone(
        'complied',
        complianceIso,
        'Official Compliance Recorded',
        `${caseTypeLabel} · ${a.officialStageLabel}`
      );
    }

    if (sourceUpdateIso) {
      pushDatedCodeMilestone(
        'updated',
        sourceUpdateIso,
        'City Code Record Updated',
        `${caseTypeLabel} · ${a.officialStageLabel}`,
        true
      );
    }

    // If ZERO authoritative municipal dates exist, surface explicitly as DATE_UNKNOWN (never createdAt)
    if (!addedAnyForCase) {
      undatedEvents.push({
        id: `tl-code-undated-${v.id || caseRef}`,
        eventDate: null,
        dateFormatted: null,
        dateStatus: 'DATE_UNKNOWN',
        sourceCategory,
        title: `Official Code Case (${caseTypeLabel})`,
        subtitle: `${a.officialStageLabel} — Official opening and update dates not recorded in source dataset`,
        referenceId: caseRef,
        sourceLabel: a.sourceDisplayLabel,
        provenanceTag,
        externalUrl: url,
      });
    }
  }

  // 2. Omaha 311 Citizen Hotline Reports (Strictly labeled unverified citizen input)
  for (const r of input.hotlineReports || []) {
    const reportedIso = parseValidIso(r.reportedAt);
    const completedIso = parseValidIso(r.completedAt);
    const reqRef = r.requestId ? `Req #${r.requestId}` : null;
    const category = r.reportCategory || 'Citizen Service Request';
    const disputedSuffix = r.isDisputed
      ? ' · Association under review (off-site reference)'
      : '';

    if (reportedIso) {
      datedEvents.push({
        id: `tl-311-rep-${r.id}`,
        eventDate: reportedIso,
        dateFormatted: formatShortDate(reportedIso),
        dateStatus: 'RECORDED',
        sourceCategory: 'HOTLINE_311',
        title: `311 Citizen Report: ${category}`,
        subtitle: `${r.problemType || 'Citizen request recorded via Omaha 311'}${disputedSuffix}`,
        referenceId: reqRef,
        sourceLabel: "Omaha Mayor's Hotline (311)",
        provenanceTag: 'Unverified Citizen Input',
        externalUrl: r.sourceUrl || null,
      });
    }

    if (completedIso && (!reportedIso || dayKey(completedIso) !== dayKey(reportedIso))) {
      datedEvents.push({
        id: `tl-311-closed-${r.id}`,
        eventDate: completedIso,
        dateFormatted: formatShortDate(completedIso),
        dateStatus: 'RECORDED',
        sourceCategory: 'HOTLINE_311',
        title: `311 Citizen Request Closed`,
        subtitle: `${category} (${r.status || 'Closed'})${disputedSuffix}`,
        referenceId: reqRef,
        sourceLabel: "Omaha Mayor's Hotline (311)",
        provenanceTag: 'Unverified Citizen Input',
        externalUrl: r.sourceUrl || null,
      });
    }

    if (!reportedIso && !completedIso) {
      undatedEvents.push({
        id: `tl-311-undated-${r.id}`,
        eventDate: null,
        dateFormatted: null,
        dateStatus: 'DATE_UNKNOWN',
        sourceCategory: 'HOTLINE_311',
        title: `311 Citizen Report: ${category}`,
        subtitle: `Report date not recorded in imported batch${disputedSuffix}`,
        referenceId: reqRef,
        sourceLabel: "Omaha Mayor's Hotline (311)",
        provenanceTag: 'Unverified Citizen Input',
        externalUrl: r.sourceUrl || null,
      });
    }
  }

  // 3. Douglas County Annual Tax-Sale Snapshot Observations
  for (const lien of input.taxLiens || []) {
    const observedIso = parseValidIso(lien.firstObservedAt);
    const yearText = lien.taxYear ? `Tax Year ${lien.taxYear}` : 'Tax Year Unspecified';
    const amountText = lien.amountFormatted || 'Amount unlisted';

    if (observedIso) {
      datedEvents.push({
        id: `tl-tax-${lien.id}`,
        eventDate: observedIso,
        dateFormatted: formatShortDate(observedIso),
        dateStatus: 'RECORDED',
        sourceCategory: 'TAX_SALE',
        title: `Annual Tax-Sale Snapshot Observed (${yearText})`,
        subtitle: `Certificate amount ${amountText} · Annual roll snapshot (not active foreclosure)`,
        referenceId: `OID #${lien.sourceObjectId}`,
        sourceLabel: 'Douglas County Treasurer Tax-Sale Roll',
        provenanceTag: 'Annual Snapshot',
        externalUrl: null,
      });
    } else {
      undatedEvents.push({
        id: `tl-tax-undated-${lien.id}`,
        eventDate: null,
        dateFormatted: null,
        dateStatus: 'DATE_UNKNOWN',
        sourceCategory: 'TAX_SALE',
        title: `Annual Tax-Sale Snapshot (${yearText})`,
        subtitle: `Certificate amount ${amountText} · Observation date not recorded`,
        referenceId: `OID #${lien.sourceObjectId}`,
        sourceLabel: 'Douglas County Treasurer Tax-Sale Roll',
        provenanceTag: 'Annual Snapshot',
        externalUrl: null,
      });
    }
  }

  // Sort strictly descending by authoritative date (newest first)
  datedEvents.sort((a, b) => {
    const timeA = a.eventDate ? new Date(a.eventDate).getTime() : 0;
    const timeB = b.eventDate ? new Date(b.eventDate).getTime() : 0;
    return timeB - timeA;
  });

  return {
    datedEvents,
    undatedEvents,
    totalCount: datedEvents.length + undatedEvents.length,
  };
}
