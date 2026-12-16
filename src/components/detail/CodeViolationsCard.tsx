import React from 'react';
import { CodeEnforcementPublisherContext, CodeViolationDTO } from '@/types';
import {
  ACTIVE_FEED_PUBLISHER_STALE_DAYS,
  assessCodeViolation,
  buildDirectoryCodeFreshnessContext,
  CodeViolationEvidenceTier,
  filterNonQuarantinedCodeViolations,
  formatShortDate,
  resolveActiveFeedPublisherDates,
  summarizePropertyCodeEnforcement,
} from '@/lib/code-enforcement/freshness';
import {
  FileWarning,
  CheckCircle2,
  AlertOctagon,
  ExternalLink,
  Home,
  AlertTriangle,
  Info,
  History,
  Clock,
} from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';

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

const OMAHA_ACCELA_ENFORCEMENT_PORTAL_URL =
  'https://aca-prod.accela.com/OMAHA/Cap/CapHome.aspx?module=Enforcement&TabName=Enforcement';

export function CodeViolationsCard({
  violations,
  publisherContext,
}: CodeViolationsCardProps) {
  const records = filterNonQuarantinedCodeViolations(violations);
  const summary = summarizePropertyCodeEnforcement(records, { publisherContext });
  const feedFreshness = buildDirectoryCodeFreshnessContext(publisherContext);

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

  const isStaleActive =
    summary.inLatestActiveFeedCount > 0 && summary.publisherFreshnessState === 'STALE';

  return (
    <SectionCard id="code-enforcement">
      {/* Header & Reconciled Provenance Summary Pills */}
      <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-slate-100 text-brand-navy shrink-0">
                <FileWarning className="w-4 h-4" aria-hidden="true" />
              </span>
              <h2 className="text-base font-semibold text-slate-900 tracking-tight">
                City of Omaha — Official Code Enforcement Cases
              </h2>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
                Official Municipal Records
              </span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Official Accela Planning housing inspection records (strictly separate from unverified 311 citizen Hotline complaints).
            </p>
          </div>
        </div>

        {/* Reconciled category summary pills — every case accounted for, never counts historical-only as active */}
        <div className="flex flex-wrap items-center gap-1.5">
          {summary.inLatestActiveFeedCount > 0 && (
            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-md bg-rose-50 text-rose-800 border border-rose-200 tabular-nums">
              {summary.inLatestActiveFeedCount} In Latest Active Feed
            </span>
          )}
          {summary.absentFromLatestActiveCount > 0 && (
            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300 tabular-nums">
              {summary.absentFromLatestActiveCount} Absent (Closure Unconfirmed)
            </span>
          )}
          {summary.historicalUnconfirmedStageCount > 0 && (
            <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-800 border border-slate-300 tabular-nums">
              {summary.historicalUnconfirmedStageCount} Historical Open/Pending (2024)
            </span>
          )}
          {summary.officiallyClosedCount > 0 && (
            <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-md bg-slate-50 text-slate-700 border border-slate-200 tabular-nums">
              {summary.officiallyClosedCount} Officially Closed
            </span>
          )}
          {summary.otherHistoricalCount > 0 && (
            <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 tabular-nums">
              {summary.otherHistoricalCount} Historical Other / Unspecified Stage
            </span>
          )}
          <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-md bg-white text-slate-600 border border-slate-200 tabular-nums">
            {records.length} Total
          </span>
        </div>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        {/* Freshness & Provenance Context Banner (flattened single left-border callout) */}
        {records.length > 0 && (
          <div
            className={`p-3.5 rounded-lg border border-l-4 text-xs space-y-2 ${
              isStaleActive
                ? 'bg-amber-50/90 border-amber-200 border-l-amber-500 text-amber-950'
                : 'bg-slate-50 border-slate-200 border-l-slate-400 text-slate-700'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1.5 text-slate-900">
                <Info
                  className={`w-4 h-4 shrink-0 ${
                    isStaleActive ? 'text-amber-700' : 'text-brand-navy'
                  }`}
                  aria-hidden="true"
                />
                <span>Feed Membership vs. Official Status &amp; Publisher Freshness</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-700">
              {layerModifiedDate ? (
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                  <span>
                    City Publisher Last Updated:{' '}
                    <strong className="text-slate-900">{layerModifiedDate}</strong>
                    {summary.publisherFreshnessState === 'STALE' &&
                    summary.daysSincePublisherUpdate !== null
                      ? ` (Stale: ${Math.round(summary.daysSincePublisherUpdate)}d > ${ACTIVE_FEED_PUBLISHER_STALE_DAYS}d)`
                      : ''}
                  </span>
                </span>
              ) : canonicalPubDate ? (
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                  <span>
                    City Publisher Last Updated:{' '}
                    <strong className="text-slate-900">{canonicalPubDate}</strong>
                    {summary.publisherFreshnessState === 'STALE' &&
                    summary.daysSincePublisherUpdate !== null
                      ? ` (Stale: ${Math.round(summary.daysSincePublisherUpdate)}d > ${ACTIVE_FEED_PUBLISHER_STALE_DAYS}d)`
                      : ''}
                  </span>
                </span>
              ) : null}

              {maxCaseUpdatedDate && maxCaseUpdatedDate !== layerModifiedDate && (
                <span>
                  Latest City Case Update:{' '}
                  <strong className="text-slate-900">{maxCaseUpdatedDate}</strong>
                </span>
              )}

              {activeFeedObservedDate && (
                <span>
                  DealBeacon Last Retrieved:{' '}
                  <strong className="text-slate-900">{activeFeedObservedDate}</strong>
                </span>
              )}
            </div>

            <p className="text-[11px] text-slate-600 leading-relaxed">
              <strong className="text-slate-800">In Latest Active Feed</strong> indicates membership in DealBeacon&apos;s latest imported Omaha active snapshot, not independent proof that a violation remains open today. A recent DealBeacon retrieval date does not mean the City has published newer updates.{' '}
              <strong className="text-slate-800">Historical 2024 Baseline</strong> records were never observed in the active feed and are preserved for audit history without asserting current enforcement status. Absence from the active feed does not confirm official closure.{' '}
              <a
                href={OMAHA_ACCELA_ENFORCEMENT_PORTAL_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 font-semibold text-brand-navy hover:text-blue-700 underline underline-offset-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <span>Verify live status on Omaha Permits Portal</span>
                <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
              </a>
            </p>
          </div>
        )}

        {assessed.length === 0 ? (
          <div className="p-5 rounded-lg bg-slate-50 border border-slate-200/90 text-center space-y-1.5">
            <CheckCircle2
              className="w-6 h-6 text-emerald-700 mx-auto"
              aria-hidden="true"
            />
            <p className="text-xs sm:text-sm text-slate-900 font-semibold">
              No municipal code enforcement cases found in imported datasets
            </p>
            <p className="text-xs text-slate-600 max-w-xl mx-auto leading-relaxed">
              No matched housing inspection cases or citations appear in Omaha&apos;s imported active or 2024 historical Accela datasets for this parcel. This does not certify the absence of unrecorded, newer, or unlinked cases.
            </p>
            {(feedFreshness?.publisherDateFormatted || feedFreshness?.retrievedDateFormatted) && (
              <p className="text-[11px] text-slate-600 max-w-xl mx-auto pt-1 leading-relaxed">
                {feedFreshness.publisherDateFormatted && (
                  <>
                    City publisher last updated active feed:{' '}
                    <strong className="text-slate-800">
                      {feedFreshness.publisherDateFormatted}
                    </strong>
                    {feedFreshness.hasStaleActiveFeed &&
                    feedFreshness.daysSinceUpdate !== null
                      ? ` (stale: ${Math.round(feedFreshness.daysSinceUpdate)}d > ${ACTIVE_FEED_PUBLISHER_STALE_DAYS}d)`
                      : ''}
                    .{' '}
                  </>
                )}
                {feedFreshness.retrievedDateFormatted && (
                  <>
                    DealBeacon last retrieved:{' '}
                    <strong className="text-slate-800">
                      {feedFreshness.retrievedDateFormatted}
                    </strong>
                    .{' '}
                  </>
                )}
                <a
                  href={OMAHA_ACCELA_ENFORCEMENT_PORTAL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 font-semibold text-blue-700 hover:text-blue-800 underline underline-offset-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <span>Check Omaha Permits Portal</span>
                  <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                </a>
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-3.5">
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
                <article
                  key={v.id || v.caseNumber}
                  className={`p-4 rounded-xl border space-y-3 text-xs ${
                    isLatestActive
                      ? 'bg-white border-rose-200 shadow-[0_1px_2px_rgba(190,18,60,0.05)]'
                      : isAbsentUnconfirmed
                      ? 'bg-white border-amber-300'
                      : isHistoricalUnconfirmed
                      ? 'bg-slate-50/70 border-slate-200'
                      : 'bg-slate-50/40 border-slate-200/80'
                  }`}
                >
                  {/* Case Header: Case #, Type, Source + Separated Feed & Official Stage Badges */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="font-mono font-semibold text-brand-navy bg-slate-100 px-2 py-0.5 rounded border border-slate-200 whitespace-nowrap">
                        {v.caseNumber}
                      </span>
                      <span className="text-slate-900 font-semibold">
                        {v.caseType ||
                          v.violationType?.replace(/_/g, ' ') ||
                          'Housing Inspection Case'}
                      </span>
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                        {a.sourceDisplayLabel}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Primary Feed-Membership / Evidence Tier Badge */}
                      {isLatestActive ? (
                        <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded-md border bg-rose-50 text-rose-800 border-rose-200">
                          {a.feedBadgeLabel}
                        </span>
                      ) : isAbsentUnconfirmed ? (
                        <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded-md border bg-amber-50 text-amber-900 border-amber-300">
                          {a.feedBadgeLabel}
                        </span>
                      ) : isHistoricalUnconfirmed ? (
                        <span className="text-[11px] font-medium uppercase px-2 py-0.5 rounded-md border bg-slate-100 text-slate-800 border-slate-300 inline-flex items-center gap-1">
                          <History className="w-3 h-3 text-slate-600" aria-hidden="true" />
                          <span>{a.feedBadgeLabel}</span>
                        </span>
                      ) : isClosed && a.isOfficiallyUnfounded ? (
                        <span className="text-[11px] font-medium uppercase px-2 py-0.5 rounded-md border bg-emerald-50 text-emerald-800 border-emerald-200">
                          {a.feedBadgeLabel}
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium uppercase px-2 py-0.5 rounded-md border bg-slate-100 text-slate-700 border-slate-200">
                          {a.feedBadgeLabel}
                        </span>
                      )}

                      {/* Verbatim Official Municipal Stage Pill (kept strictly separate from feed membership) */}
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-white text-slate-700 border border-slate-300">
                        {a.officialStageLabel}
                      </span>

                      {openedStr ? (
                        <span className="text-[11px] text-slate-600 font-medium tabular-nums">
                          Opened {openedStr}
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-500 italic">
                          Opening date not recorded
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Provenance Explanation Note for non-closed cases */}
                  {!isClosed && (
                    <p className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200/80 px-3 py-2 rounded-lg leading-relaxed">
                      {a.provenanceNote}
                    </p>
                  )}

                  {/* Provenance-Aware Vacancy & Demolition Indicators */}
                  {(v.isVacant || v.hasDemoOrder) && (
                    <div className="flex flex-wrap gap-2">
                      {v.isVacant &&
                        a.vacancyLabel &&
                        (a.vacancyIndicator === 'LATEST_ACTIVE_FEED_VACANCY' ? (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-50 border border-amber-300 text-amber-950 text-[11px] font-medium">
                            <AlertTriangle
                              className="w-3.5 h-3.5 text-amber-700 shrink-0"
                              aria-hidden="true"
                            />
                            <span>{a.vacancyLabel}</span>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 border border-slate-200 text-slate-700 text-[11px]">
                            <Home
                              className="w-3.5 h-3.5 text-slate-500 shrink-0"
                              aria-hidden="true"
                            />
                            <span>{a.vacancyLabel}</span>
                          </div>
                        ))}

                      {v.hasDemoOrder &&
                        a.demoOrderLabel &&
                        (a.demoOrderIndicator === 'LATEST_ACTIVE_FEED_DEMO' ? (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-100 border border-rose-300 text-rose-950 text-[11px] font-semibold">
                            <AlertOctagon
                              className="w-3.5 h-3.5 text-rose-700 shrink-0"
                              aria-hidden="true"
                            />
                            <span>{a.demoOrderLabel}</span>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 border border-slate-200 text-slate-700 text-[11px]">
                            <AlertOctagon
                              className="w-3.5 h-3.5 text-slate-500 shrink-0"
                              aria-hidden="true"
                            />
                            <span>{a.demoOrderLabel}</span>
                          </div>
                        ))}
                    </div>
                  )}

                  {/* Pending Inspection Disclaimer */}
                  {a.isPendingInspection && (
                    <p className="text-[11px] text-amber-950 bg-amber-50/70 border border-amber-200 px-3 py-2 rounded-lg">
                      <strong>Informational Note:</strong> Official municipal status lists an initial inspection as scheduled or awaiting staff review. Non-compliance has not been confirmed by a municipal inspector.
                    </p>
                  )}

                  {/* Inspection Dates & Timelines Bar */}
                  <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2.5 border-t border-slate-200/80 text-[11px]">
                    <div>
                      <dt className="text-slate-500 font-medium">Initial Inspection</dt>
                      <dd className="text-slate-900 font-medium tabular-nums mt-0.5">
                        {initialInspStr || 'Not recorded'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 font-medium">Latest Re-Inspection</dt>
                      <dd className="text-slate-900 font-medium tabular-nums mt-0.5">
                        {lastReInspStr || 'None'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 font-medium">Compliance Deadline</dt>
                      <dd className="text-slate-900 font-medium tabular-nums mt-0.5">
                        {deadlineStr || 'None assigned'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 font-medium">Official City Status</dt>
                      <dd className="text-slate-900 font-medium mt-0.5">
                        {complianceStr
                          ? `Complied ${complianceStr}`
                          : v.statusCurrent || v.statusCurrentMapped || 'Unspecified'}
                      </dd>
                    </div>
                  </dl>

                  {/* Inspector Notes */}
                  {v.inspectorNotes && (
                    <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700 leading-relaxed">
                      <span className="font-semibold text-slate-900">Inspector Notes: </span>
                      {v.inspectorNotes}
                    </div>
                  )}

                  {/* Footer: City Publisher Date vs DealBeacon Sync Date & Official Portal Link */}
                  <div className="pt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 text-[11px] text-slate-600">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>
                        City case last updated:{' '}
                        <strong className="text-slate-800">
                          {sourceUpdateStr || 'Not provided'}
                        </strong>
                      </span>
                      {lastSeenStr && (
                        <span>
                          DealBeacon last retrieved:{' '}
                          <strong className="text-slate-800">{lastSeenStr}</strong>
                          {firstSeenStr && firstSeenStr !== lastSeenStr
                            ? ` (first seen ${firstSeenStr})`
                            : ''}
                        </span>
                      )}
                      {absentStr && (
                        <span className="text-amber-800 font-medium">
                          Absent from active feed since: <strong>{absentStr}</strong>
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-slate-500">
                        Source: {a.sourceName}
                      </span>
                    </div>

                    {v.accelaUrl && (
                      <a
                        href={v.accelaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 font-semibold text-blue-700 hover:text-blue-800 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                      >
                        <span>View Official Case on Omaha Permits Portal</span>
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </SectionCard>
  );
}
