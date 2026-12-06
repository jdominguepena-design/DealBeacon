import React from 'react';
import { CodeEnforcementPublisherContext, CodeViolationDTO } from '@/types';
import {
  ACTIVE_FEED_PUBLISHER_STALE_DAYS,
  assessCodeViolation,
  CodeViolationEvidenceTier,
  formatShortDate,
  resolveActiveFeedPublisherDates,
  summarizePropertyCodeEnforcement,
} from '@/lib/code-enforcement/freshness';
import {
  FileWarning,
  CheckCircle,
  AlertOctagon,
  ExternalLink,
  Home,
  AlertTriangle,
  Info,
  History,
  Clock,
} from 'lucide-react';

interface CodeViolationsCardProps {
  violations?: CodeViolationDTO[];
  publisherContext?: CodeEnforcementPublisherContext | null;
}

const TIER_SORT_ORDER: Record<CodeViolationEvidenceTier, number> = {
  LATEST_ACTIVE_FEED: 1,
  PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED: 2,
  HISTORICAL_UNCONFIRMED_STAGE: 3,
  OFFICIALLY_CLOSED: 4,
  HISTORICAL_OTHER: 5,
};

export function CodeViolationsCard({
  violations,
  publisherContext,
}: CodeViolationsCardProps) {
  const records = violations || [];
  const summary = summarizePropertyCodeEnforcement(records, { publisherContext });

  const assessed = records
    .map((v) => ({
      violation: v,
      assessment: assessCodeViolation(v, { publisherContext }),
    }))
    .sort((a, b) => {
      const rankA = TIER_SORT_ORDER[a.assessment.evidenceTier] ?? 9;
      const rankB = TIER_SORT_ORDER[b.assessment.evidenceTier] ?? 9;
      if (rankA !== rankB) return rankA - rankB;
      const dateA = new Date(
        a.violation.openedDate || a.violation.violationDate || a.violation.createdAt || 0
      ).getTime();
      const dateB = new Date(
        b.violation.openedDate || b.violation.violationDate || b.violation.createdAt || 0
      ).getTime();
      return dateB - dateA;
    });

  const resolvedPubDates = resolveActiveFeedPublisherDates(
    publisherContext,
    summary.latestPublisherUpdateAt
  );
  const layerModifiedDate = formatShortDate(resolvedPubDates.publisherLayerLastEditAt);
  const maxCaseUpdatedDate = formatShortDate(resolvedPubDates.publisherMaxCaseUpdatedAt);
  const canonicalPubDate = formatShortDate(resolvedPubDates.canonicalPublisherTimestamp);
  const activeFeedObservedDate = formatShortDate(
    publisherContext?.lastObservedAt || summary.latestObservedInActiveFeedAt
  );

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 shadow-lg space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <FileWarning className="w-4 h-4 text-amber-400" />
              <span>City of Omaha — Official Code Enforcement Cases</span>
            </h3>
            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700">
              Official Municipal Records
            </span>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Official Accela Planning housing inspection records (distinct from unverified 311 citizen Hotline complaints).
          </p>
        </div>

        {/* Provenance-accurate summary pills — never counts historical-only cases as current active */}
        <div className="flex flex-wrap items-center gap-1.5">
          {summary.inLatestActiveFeedCount > 0 && (
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-700/60">
              {summary.inLatestActiveFeedCount} In Latest Active Feed
            </span>
          )}
          {summary.absentFromLatestActiveCount > 0 && (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800/60">
              {summary.absentFromLatestActiveCount} Absent (Closure Unconfirmed)
            </span>
          )}
          {summary.historicalUnconfirmedStageCount > 0 && (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-slate-800 text-amber-200 border border-amber-800/40">
              {summary.historicalUnconfirmedStageCount} Historical Open/Pending (2024)
            </span>
          )}
          {summary.officiallyClosedCount > 0 && (
            <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-800/80 text-slate-300 border border-slate-700">
              {summary.officiallyClosedCount} Officially Closed
            </span>
          )}
          {summary.otherHistoricalCount > 0 && (
            <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-700/80">
              {summary.otherHistoricalCount} Historical Other / Unspecified Stage
            </span>
          )}
          <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-950 text-slate-400 border border-slate-800">
            {records.length} Total
          </span>
        </div>
      </div>

      {/* Freshness & Provenance Context Banner */}
      {records.length > 0 && (
        <div
          className={`p-3 rounded-lg border text-[11px] space-y-1.5 ${
            summary.inLatestActiveFeedCount > 0 && summary.publisherFreshnessState === 'STALE'
              ? 'bg-amber-950/30 border-amber-700/50 text-amber-200/90'
              : 'bg-slate-950/80 border-slate-800 text-slate-300'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold flex items-center gap-1.5 text-slate-200">
              <Info className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>Feed Membership vs. Official Status &amp; Publisher Freshness</span>
            </span>
            <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-400">
              {layerModifiedDate ? (
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3 h-3 text-amber-400" />
                  <span>
                    City Layer Last Modified:{' '}
                    <strong
                      className={
                        summary.publisherFreshnessState === 'STALE'
                          ? 'text-amber-300'
                          : 'text-slate-200'
                      }
                    >
                      {layerModifiedDate}
                    </strong>
                    {summary.publisherFreshnessState === 'STALE' &&
                    summary.daysSincePublisherUpdate !== null
                      ? ` (Stale: ${Math.round(summary.daysSincePublisherUpdate)}d > ${ACTIVE_FEED_PUBLISHER_STALE_DAYS}d)`
                      : ''}
                  </span>
                </span>
              ) : canonicalPubDate ? (
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3 h-3 text-amber-400" />
                  <span>
                    City Active Feed Updated:{' '}
                    <strong
                      className={
                        summary.publisherFreshnessState === 'STALE'
                          ? 'text-amber-300'
                          : 'text-slate-200'
                      }
                    >
                      {canonicalPubDate}
                    </strong>
                    {summary.publisherFreshnessState === 'STALE' &&
                    summary.daysSincePublisherUpdate !== null
                      ? ` (Stale: ${Math.round(summary.daysSincePublisherUpdate)}d > ${ACTIVE_FEED_PUBLISHER_STALE_DAYS}d)`
                      : ''}
                  </span>
                </span>
              ) : null}
              {maxCaseUpdatedDate && maxCaseUpdatedDate !== layerModifiedDate && (
                <span>
                  Latest Case Record Update:{' '}
                  <strong className="text-slate-200">{maxCaseUpdatedDate}</strong>
                </span>
              )}
              {activeFeedObservedDate && (
                <span>
                  DealBeacon Last Synced Active Feed:{' '}
                  <strong className="text-slate-200">{activeFeedObservedDate}</strong>
                </span>
              )}
            </div>
          </div>
          <p className="text-slate-400 leading-relaxed">
            <strong>In Latest Active Feed</strong> indicates membership in DealBeacon&apos;s latest
            imported Omaha active snapshot, not independent proof that a violation remains open today.{' '}
            <strong>Historical 2024 Baseline</strong> records were never observed in the active feed
            and are preserved for audit history without asserting current enforcement status. Absence
            from the active feed does not confirm official closure.
          </p>
        </div>
      )}

      {assessed.length === 0 ? (
        <div className="p-4 rounded-lg bg-slate-950/60 border border-slate-800/80 text-center">
          <CheckCircle className="w-6 h-6 text-emerald-500/70 mx-auto mb-1.5" />
          <p className="text-xs text-slate-300 font-medium">
            No municipal code enforcement cases recorded in imported datasets
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            No matched housing inspection cases or citations were found in Omaha&apos;s imported
            active or 2024 historical Accela datasets. This does not certify the absence of unrecorded
            or unlinked cases.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {assessed.map(({ violation: v, assessment: a }) => {
            const openedStr = formatShortDate(v.openedDate || v.violationDate);
            const initialInspStr = formatShortDate(v.initialInspectionDate);
            const lastReInspStr = formatShortDate(v.lastReInspectionDate);
            const deadlineStr = formatShortDate(v.complianceDeadline);
            const complianceStr = formatShortDate(v.complianceDate);
            const sourceUpdateStr = formatShortDate(v.lastUpdatedSource);
            const firstSeenStr = formatShortDate(v.firstSeenInActiveFeedAt);
            const lastSeenStr = formatShortDate(v.lastSeenInActiveFeedAt);
            const absentStr = formatShortDate(v.absentFromActiveFeedAt);

            const isLatestActive = a.evidenceTier === 'LATEST_ACTIVE_FEED';
            const isAbsentUnconfirmed =
              a.evidenceTier === 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED';
            const isHistoricalUnconfirmed =
              a.evidenceTier === 'HISTORICAL_UNCONFIRMED_STAGE';
            const isClosed = a.evidenceTier === 'OFFICIALLY_CLOSED';

            return (
              <div
                key={v.id || v.caseNumber}
                className={`p-3.5 rounded-lg border space-y-3 text-xs ${
                  isLatestActive
                    ? 'bg-slate-950 border-rose-900/50'
                    : isAbsentUnconfirmed
                    ? 'bg-slate-950/90 border-amber-900/50'
                    : isHistoricalUnconfirmed
                    ? 'bg-slate-950/70 border-slate-700/80'
                    : 'bg-slate-950/50 border-slate-800/80 opacity-90'
                }`}
              >
                {/* Header: Case #, Type, Feed Membership Badge & Official Stage */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20">
                        {v.caseNumber}
                      </span>
                      <span className="text-slate-200 font-semibold">
                        {v.caseType ||
                          v.violationType?.replace(/_/g, ' ') ||
                          'Housing Inspection Case'}
                      </span>
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-900 text-slate-400 border border-slate-800">
                        {a.sourceDisplayLabel}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {/* Primary Feed-Membership / Evidence Tier Badge */}
                    {isLatestActive ? (
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded border bg-rose-950 text-rose-300 border-rose-700/60">
                        {a.feedBadgeLabel}
                      </span>
                    ) : isAbsentUnconfirmed ? (
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded border bg-amber-950 text-amber-300 border-amber-700/60">
                        {a.feedBadgeLabel}
                      </span>
                    ) : isHistoricalUnconfirmed ? (
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded border bg-slate-800 text-amber-200 border-amber-700/40 inline-flex items-center gap-1">
                        <History className="w-3 h-3 text-amber-400" />
                        <span>{a.feedBadgeLabel}</span>
                      </span>
                    ) : isClosed && a.isOfficiallyUnfounded ? (
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded border bg-emerald-950 text-emerald-300 border-emerald-700/60">
                        {a.feedBadgeLabel}
                      </span>
                    ) : (
                      <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded border bg-slate-800/80 text-slate-300 border-slate-700">
                        {a.feedBadgeLabel}
                      </span>
                    )}

                    {/* Verbatim Official Enforcement Stage Pill (kept strictly separate from feed membership) */}
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-700/80">
                      {a.officialStageLabel}
                    </span>

                    {openedStr ? (
                      <span className="text-[11px] text-slate-400">Opened {openedStr}</span>
                    ) : (
                      <span className="text-[11px] text-slate-500 italic">
                        Opening date not recorded
                      </span>
                    )}
                  </div>
                </div>

                {/* Provenance Explanation Note for non-closed cases */}
                {!isClosed && (
                  <p className="text-[11px] text-slate-400 bg-slate-900/70 border border-slate-800/80 px-2.5 py-1.5 rounded leading-relaxed">
                    {a.provenanceNote}
                  </p>
                )}

                {/* Vacancy & Demolition Indicators — Strictly Provenance-Aware */}
                {(v.isVacant || v.hasDemoOrder) && (
                  <div className="flex flex-wrap gap-2 pt-0.5">
                    {v.isVacant && a.vacancyLabel && (
                      a.vacancyIndicator === 'LATEST_ACTIVE_FEED_VACANCY' ? (
                        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-amber-950/60 border border-amber-700/60 text-amber-300 text-[11px] font-medium">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>{a.vacancyLabel}</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-slate-900 border border-slate-800 text-slate-400 text-[11px]">
                          <Home className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          <span>{a.vacancyLabel}</span>
                        </div>
                      )
                    )}

                    {v.hasDemoOrder && a.demoOrderLabel && (
                      a.demoOrderIndicator === 'LATEST_ACTIVE_FEED_DEMO' ? (
                        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-rose-950/80 border border-rose-600/80 text-rose-200 text-[11px] font-bold">
                          <AlertOctagon className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                          <span>{a.demoOrderLabel}</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-slate-900 border border-slate-800 text-slate-400 text-[11px]">
                          <AlertOctagon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          <span>{a.demoOrderLabel}</span>
                        </div>
                      )
                    )}
                  </div>
                )}

                {/* Pending Inspection Disclaimer */}
                {a.isPendingInspection && (
                  <p className="text-[11px] text-amber-300/90 bg-amber-950/30 border border-amber-800/40 p-2 rounded">
                    <strong>Informational Note:</strong> Official municipal status lists an initial
                    inspection as scheduled or awaiting staff review. Non-compliance has not been
                    confirmed by a municipal inspector.
                  </p>
                )}

                {/* Inspection Dates & Timelines Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 border-t border-slate-800/60 text-[11px]">
                  <div>
                    <span className="text-slate-500 block">Initial Inspection:</span>
                    <span className="text-slate-300 font-medium">
                      {initialInspStr || 'Not recorded'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Latest Re-Inspection:</span>
                    <span className="text-slate-300 font-medium">{lastReInspStr || 'None'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Compliance Deadline:</span>
                    <span className="text-slate-300 font-medium">
                      {deadlineStr || 'None assigned'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Official City Status:</span>
                    <span className="text-slate-300 font-medium">
                      {complianceStr
                        ? `Complied ${complianceStr}`
                        : v.statusCurrent || v.statusCurrentMapped || 'Unspecified'}
                    </span>
                  </div>
                </div>

                {/* Inspector Notes / Description */}
                {v.inspectorNotes && (
                  <div className="p-2 rounded bg-slate-900 border border-slate-800 text-[11px] text-slate-400">
                    <span className="font-semibold text-slate-300">Inspector Notes: </span>
                    {v.inspectorNotes}
                  </div>
                )}

                {/* Footer: Publisher Date vs DealBeacon Observation Date & Portal Link */}
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/40 text-[11px] text-slate-500">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      City record updated:{' '}
                      <strong className="text-slate-400">
                        {sourceUpdateStr || 'Not provided'}
                      </strong>
                    </span>
                    {lastSeenStr && (
                      <span>
                        DealBeacon active-feed check:{' '}
                        <strong className="text-slate-400">{lastSeenStr}</strong>
                        {firstSeenStr && firstSeenStr !== lastSeenStr
                          ? ` (first seen ${firstSeenStr})`
                          : ''}
                      </span>
                    )}
                    {absentStr && (
                      <span className="text-amber-400/90">
                        Absent from active feed since: <strong>{absentStr}</strong>
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-slate-600">
                      Source: {a.sourceName}
                    </span>
                  </div>

                  {v.accelaUrl && (
                    <a
                      href={v.accelaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-medium text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      <span>View Official Case on Omaha Permits Portal</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
