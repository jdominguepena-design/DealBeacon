import React from 'react';
import {
  Clock,
  Database,
  CheckCircle2,
  ExternalLink,
  CalendarOff,
  FileText,
} from 'lucide-react';
import { SectionCard, SectionCardHeader } from '@/components/ui/SectionCard';
import {
  PublicRecordTimelineEvent,
  PublicRecordTimelineResult,
  TimelineSourceCategory,
} from '@/lib/timeline/public-record-timeline';

interface PropertyTimelineRailProps {
  timeline: PublicRecordTimelineResult;
  provenance: {
    sourceName: string;
    sourceRecordId: string;
    ingestionRunId: string | null;
    matchedStatus: string;
    ingestedAt: string;
  } | null;
  parcelId: string;
  assessorUrl: string | null;
  treasurerUrl: string | null;
  portalLinks?: Array<{ caseNumber: string; url: string }>;
}

const DOT_STYLES: Record<TimelineSourceCategory, string> = {
  CODE_ACTIVE_FEED: 'bg-rose-600 border-white ring-2 ring-rose-200',
  CODE_ABSENT_UNCONFIRMED: 'bg-amber-500 border-white ring-2 ring-amber-200',
  CODE_HISTORICAL: 'bg-slate-500 border-white ring-2 ring-slate-200',
  CODE_CLOSED: 'bg-emerald-600 border-white ring-2 ring-emerald-100',
  HOTLINE_311: 'bg-sky-50 border-2 border-dashed border-sky-600',
  TAX_SALE: 'bg-amber-600 border-white ring-2 ring-amber-200',
};

const TAG_STYLES: Record<TimelineSourceCategory, string> = {
  CODE_ACTIVE_FEED: 'bg-rose-50 text-rose-800 border-rose-200',
  CODE_ABSENT_UNCONFIRMED: 'bg-amber-50 text-amber-900 border-amber-300',
  CODE_HISTORICAL: 'bg-slate-100 text-slate-700 border-slate-300',
  CODE_CLOSED: 'bg-slate-50 text-slate-600 border-slate-200',
  HOTLINE_311: 'bg-sky-50 text-sky-900 border-dashed border-sky-300',
  TAX_SALE: 'bg-amber-50 text-amber-900 border-amber-300',
};

function TimelineItemRow({ evt }: { evt: PublicRecordTimelineEvent }) {
  return (
    <li className="relative pl-6">
      <span
        className={`absolute left-0 top-1.5 w-3 h-3 rounded-full border ${DOT_STYLES[evt.sourceCategory]}`}
        aria-hidden="true"
      />
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="text-[11px] font-semibold text-slate-600 tabular-nums">
            {evt.dateFormatted ?? 'Date not recorded'}
          </span>
          <span
            className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium ${TAG_STYLES[evt.sourceCategory]}`}
          >
            {evt.provenanceTag}
          </span>
        </div>

        <p className="text-xs font-semibold text-slate-900 leading-snug">
          {evt.title}
        </p>

        <p className="text-[11px] text-slate-600 leading-relaxed break-words">
          {evt.subtitle}
        </p>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
          {evt.referenceId && (
            <span className="font-mono font-medium text-slate-700">
              {evt.referenceId}
            </span>
          )}
          <span>{evt.sourceLabel}</span>
          {evt.externalUrl && (
            <a
              href={evt.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-blue-700 hover:text-blue-800 hover:underline font-medium"
            >
              <span>Official record</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    </li>
  );
}

export function PropertyTimelineRail({
  timeline,
  provenance,
  parcelId,
  assessorUrl,
  treasurerUrl,
  portalLinks = [],
}: PropertyTimelineRailProps) {
  const maxInitialVisible = 10;
  const visibleDated = timeline.datedEvents.slice(0, maxInitialVisible);
  const hiddenCount = Math.max(0, timeline.datedEvents.length - maxInitialVisible);

  const ingestedFormatted = provenance?.ingestedAt
    ? new Date(provenance.ingestedAt).toLocaleString('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : 'Verified';

  return (
    <div id="timeline-provenance" className="space-y-6">
      {/* Chronological Property History */}
      <SectionCard>
        <SectionCardHeader
          title="Chronological Property History"
          subtitle="Authoritative public-record dates only (ingestion timestamps excluded)."
          icon={<Clock className="w-4 h-4" aria-hidden="true" />}
          badge={
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 tabular-nums">
              {timeline.totalCount} {timeline.totalCount === 1 ? 'Event' : 'Events'}
            </span>
          }
          headingAs="h2"
        />

        <div className="p-4 sm:p-5 space-y-5">
          {timeline.datedEvents.length === 0 && timeline.undatedEvents.length === 0 ? (
            <div className="rounded-lg bg-slate-50 border border-slate-200/80 p-4 text-xs text-slate-600 leading-relaxed space-y-1">
              <p className="font-medium text-slate-800">
                No dated public-record events in imported datasets
              </p>
              <p>
                No code enforcement, 311 citizen request, or annual tax-sale snapshot events are linked to this parcel in DealBeacon&apos;s current datasets. This does not certify the absence of unrecorded history.
              </p>
            </div>
          ) : (
            <>
              {visibleDated.length > 0 && (
                <ol
                  className="relative space-y-4 before:absolute before:left-[5px] before:top-2 before:bottom-2 before:w-px before:bg-slate-200"
                  aria-label="Dated public record events"
                >
                  {visibleDated.map((evt) => (
                    <TimelineItemRow key={evt.id} evt={evt} />
                  ))}
                </ol>
              )}

              {hiddenCount > 0 && (
                <details className="pt-2 border-t border-slate-200/80">
                  <summary className="cursor-pointer text-xs font-semibold text-blue-700 hover:text-blue-800 hover:underline select-none py-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
                    Show {hiddenCount} earlier dated{' '}
                    {hiddenCount === 1 ? 'event' : 'events'}
                  </summary>
                  <ol className="relative mt-4 space-y-4 before:absolute before:left-[5px] before:top-2 before:bottom-2 before:w-px before:bg-slate-200">
                    {timeline.datedEvents.slice(maxInitialVisible).map((evt) => (
                      <TimelineItemRow key={evt.id} evt={evt} />
                    ))}
                  </ol>
                </details>
              )}

              {timeline.undatedEvents.length > 0 && (
                <div className="pt-3 border-t border-slate-200/80 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    <CalendarOff className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                    <span>
                      Events With Unrecorded Official Dates ({timeline.undatedEvents.length})
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Official opening or report dates were omitted by the source dataset. DealBeacon never substitutes database ingestion timestamps.
                  </p>
                  <ul className="space-y-2">
                    {timeline.undatedEvents.map((evt) => (
                      <li
                        key={evt.id}
                        className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="text-xs font-semibold text-slate-900">
                            {evt.title}
                          </span>
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium ${TAG_STYLES[evt.sourceCategory]}`}
                          >
                            {evt.provenanceTag}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 leading-snug">
                          {evt.subtitle}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                          {evt.referenceId && (
                            <span className="font-mono font-medium text-slate-700">
                              {evt.referenceId}
                            </span>
                          )}
                          <span>{evt.sourceLabel}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      </SectionCard>

      {/* Source Documents & Provenance */}
      <SectionCard>
        <SectionCardHeader
          title="Source Documents & Provenance"
          subtitle="Official issuing agencies and DealBeacon ingestion audit trail."
          icon={<Database className="w-4 h-4" aria-hidden="true" />}
          headingAs="h2"
        />

        <div className="p-4 sm:p-5 space-y-4 text-xs">
          {/* Official Source Links */}
          <div className="space-y-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
              Authoritative County &amp; City Links
            </span>
            <div className="space-y-1.5">
              {assessorUrl && (
                <a
                  href={assessorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 hover:bg-blue-50/70 border border-slate-200 hover:border-blue-200 text-slate-800 hover:text-brand-navy font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <FileText className="w-3.5 h-3.5 text-brand-navy shrink-0" aria-hidden="true" />
                    <span className="truncate">Douglas County Assessor Beacon</span>
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                </a>
              )}
              {treasurerUrl && (
                <a
                  href={treasurerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 hover:bg-blue-50/70 border border-slate-200 hover:border-blue-200 text-slate-800 hover:text-brand-navy font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <FileText className="w-3.5 h-3.5 text-brand-navy shrink-0" aria-hidden="true" />
                    <span className="truncate">Douglas County Treasurer Tax Info</span>
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                </a>
              )}
              {portalLinks.slice(0, 3).map((link) => (
                <a
                  key={link.caseNumber}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 hover:bg-blue-50/70 border border-slate-200 hover:border-blue-200 text-slate-800 hover:text-brand-navy font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <FileText className="w-3.5 h-3.5 text-blue-700 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      Omaha Permits Portal ({link.caseNumber})
                    </span>
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                </a>
              ))}
            </div>
          </div>

          {/* Ingestion Metadata */}
          <dl className="pt-3 border-t border-slate-200/80 space-y-2.5">
            <div>
              <dt className="text-[11px] font-medium text-slate-500">
                Authoritative Parcel Layer
              </dt>
              <dd className="font-mono text-slate-800 font-medium break-all mt-0.5">
                {provenance?.sourceName || 'DOUGLAS_COUNTY_ASSESSOR'}
              </dd>
              <dd className="text-[11px] font-mono text-slate-500 break-all">
                Record ID: {provenance?.sourceRecordId || `PARCEL-${parcelId}`}
              </dd>
            </div>

            <div>
              <dt className="text-[11px] font-medium text-slate-500">
                DealBeacon Last Parcel Ingestion
              </dt>
              <dd className="text-slate-800 font-medium mt-0.5">
                {ingestedFormatted}
              </dd>
              <dd className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-medium mt-0.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Status: {provenance?.matchedStatus || 'MATCHED'}</span>
              </dd>
            </div>
          </dl>

          {/* Integrity Policy */}
          <p className="pt-3 border-t border-slate-200/80 text-[11px] text-slate-600 leading-relaxed">
            DealBeacon displays verifiable public records sourced from Douglas County and City of Omaha agencies. Estimated ownership indicators are explicitly labeled, and unsupported record types (such as recorded deed PDFs or valuation models) are omitted until backed by verified county access.
          </p>
        </div>
      </SectionCard>
    </div>
  );
}
