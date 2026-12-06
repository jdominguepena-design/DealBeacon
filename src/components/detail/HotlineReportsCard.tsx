'use client';

import React, { useState } from 'react';
import { PropertyHotlineReportDTO } from '@/lib/repositories/property-repository';
import {
  AlertTriangle,
  FileQuestion,
  ExternalLink,
  ShieldAlert,
  HelpCircle,
  Tag,
  Calendar,
  Clock,
  Info,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { ExpandableNotice } from '@/components/ui/ExpandableNotice';

interface HotlineReportsCardProps {
  hotlineReports?: PropertyHotlineReportDTO[];
  initialDisplayLimit?: number;
}

export function HotlineReportsCard({
  hotlineReports = [],
  initialDisplayLimit = 5,
}: HotlineReportsCardProps) {
  const [showAll, setShowAll] = useState(false);
  const reports = hotlineReports || [];
  const displayReports = showAll ? reports : reports.slice(0, initialDisplayLimit);
  const hasMore = reports.length > initialDisplayLimit;

  // Approved Stage 18a/18e pattern: compact expandable disclosure when 0 reports exist
  if (reports.length === 0) {
    return (
      <div id="hotline-311">
        <ExpandableNotice
          title="Omaha 311 Citizen Hotline Reports"
          summary="0 linked reports found in DealBeacon's imported dataset · Unverified citizen input (not code enforcement)"
          icon={<FileQuestion className="w-4 h-4 text-sky-700" aria-hidden="true" />}
          defaultOpen={false}
        >
          <p>
            <strong className="text-slate-900">No linked Hotline reports found in currently imported records:</strong>{' '}
            This indicates no Omaha Mayor&apos;s Hotline (311) citizen submissions matched this parcel in DealBeacon&apos;s current data batches. It does <strong>not</strong> establish that the property has no complaints, resident issues, or municipal code violations.
          </p>
          <p>
            <strong className="text-slate-900">Unverified Citizen Input Policy:</strong>{' '}
            When present, 311 submissions reflect raw citizen requests and service inquiries — never official municipal housing violations or legal findings.
          </p>
        </ExpandableNotice>
      </div>
    );
  }

  return (
    <SectionCard id="hotline-311">
      {/* Header */}
      <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-sky-50 border border-dashed border-sky-300 text-sky-800 shrink-0">
            <FileQuestion className="w-4 h-4" aria-hidden="true" />
          </span>
          <h2 className="text-base font-semibold text-slate-900 tracking-tight">
            Omaha 311 Citizen Hotline Reports
          </h2>
          <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-sky-50 text-sky-900 border border-dashed border-sky-300">
            Unverified Citizen Input — Not Code Enforcement
          </span>
        </div>

        <div className="flex items-center gap-2">
          {hasMore && (
            <span className="text-[11px] text-slate-600 tabular-nums">
              Showing {displayReports.length} of {reports.length}
            </span>
          )}
          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-800 border border-slate-200 tabular-nums">
            {reports.length} Associated Report{reports.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        {/* Mandatory Unverified Complaint Disclaimer */}
        <div className="p-3.5 rounded-lg bg-sky-50/80 border border-dashed border-sky-300 text-xs space-y-1">
          <div className="flex items-center gap-2 text-sky-950 font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0 text-sky-700" aria-hidden="true" />
            <span>UNVERIFIED CITIZEN COMPLAINT — NOT AN OFFICIAL CODE VIOLATION</span>
          </div>
          <p className="text-slate-700 text-[11px] leading-relaxed">
            Hotline submissions represent raw citizen requests recorded via Omaha Mayor&apos;s Hotline (311). They reflect citizen observations and service inquiries, not verified municipal housing citations, proven code violations, or owner legal liability.
          </p>
        </div>

        <div className="space-y-3">
          {displayReports.map((report) => {
            const reportedDate = report.reportedAt
              ? new Date(report.reportedAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  timeZone: 'UTC',
                })
              : 'Date unrecorded';

            const completedDate = report.completedAt
              ? new Date(report.completedAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  timeZone: 'UTC',
                })
              : null;

            return (
              <article
                key={report.id}
                className={`p-3.5 rounded-xl border space-y-2.5 text-xs ${
                  report.isDisputed
                    ? 'border-rose-300 bg-rose-50/40'
                    : 'border-slate-200 bg-white'
                }`}
              >
                {/* Disputed Association Alert */}
                {report.isDisputed && (
                  <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-900 flex items-start gap-2">
                    <ShieldAlert
                      className="w-4 h-4 text-rose-700 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <div>
                      <span className="font-semibold">PARCEL ASSOCIATION UNDER REVIEW: </span>
                      {report.disputeReason ||
                        'Source narrative references an off-site civic facility or municipal park. Suppressed from property distress scoring and condition signals.'}
                    </div>
                  </div>
                )}

                {/* Top Row: Request ID, Category, Relevance Badge */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-mono font-semibold text-brand-navy bg-slate-100 px-2 py-0.5 rounded border border-slate-200 whitespace-nowrap">
                      Req #{report.requestId}
                    </span>
                    <span
                      className="font-semibold text-slate-900"
                      title="Verbatim category string reported by City of Omaha Mayor's Hotline (311)"
                    >
                      {report.reportCategory || 'General Inquiry'}
                    </span>
                  </div>

                  <div>
                    {report.investorRelevance === 'POTENTIAL_PROPERTY_CONDITION' && (
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300 inline-flex items-center gap-1">
                        <Tag className="w-3 h-3 text-amber-700" aria-hidden="true" />
                        <span>Potential Property Condition</span>
                      </span>
                    )}
                    {report.investorRelevance === 'CONTEXT_ONLY' && (
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-sky-50 text-sky-900 border border-sky-200 inline-flex items-center gap-1">
                        <Info className="w-3 h-3 text-sky-700" aria-hidden="true" />
                        <span>Occupant / Context Only</span>
                      </span>
                    )}
                    {report.investorRelevance === 'PUBLIC_SERVICE_OR_INFRASTRUCTURE' && (
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-800 border border-indigo-200 inline-flex items-center gap-1">
                        <Info className="w-3 h-3 text-indigo-700" aria-hidden="true" />
                        <span>Public Service / Infrastructure</span>
                      </span>
                    )}
                    {report.investorRelevance === 'UNKNOWN' && (
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 inline-flex items-center gap-1">
                        <HelpCircle className="w-3 h-3 text-slate-500" aria-hidden="true" />
                        <span>Relevance Unclassified</span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Problem Type & Reported Location */}
                <div className="space-y-1">
                  {report.problemType && (
                    <div className="text-slate-700">
                      <span className="text-slate-500 font-medium">Problem: </span>
                      <span className="font-medium text-slate-900">{report.problemType}</span>
                    </div>
                  )}
                  {report.locationText && (
                    <div className="text-slate-600 text-[11px] break-words">
                      <span className="text-slate-500 font-medium">Reported Location: </span>
                      <span className="font-mono text-slate-700">{report.locationText}</span>
                    </div>
                  )}
                </div>

                {/* Location Match Audit Metadata */}
                <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200/80 text-[11px] grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-slate-600">
                  <div>
                    <span className="text-slate-500">Location Match Method: </span>
                    <span className="font-mono text-slate-800">
                      {report.matchMethod || 'SPATIAL_INTERSECTION'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Confidence: </span>
                    <span className="font-semibold text-emerald-700">
                      {report.matchConfidence || report.matchStatus}
                    </span>
                  </div>
                </div>

                {/* Footer: Dates, Status & Source Record */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70 text-[11px] text-slate-600">
                  <div className="flex flex-wrap items-center gap-3 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      <span>Reported: {reportedDate}</span>
                    </span>
                    {completedDate && (
                      <span className="inline-flex items-center gap-1 text-slate-600">
                        <Clock className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                        <span>Closed: {completedDate}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <span
                      className={`text-[10px] font-semibold uppercase px-2 py-0.5 rounded-md border ${
                        report.status?.toUpperCase() === 'CLOSED' ||
                        report.status?.toUpperCase() === 'COMPLETED'
                          ? 'bg-slate-100 text-slate-700 border-slate-200'
                          : 'bg-amber-50 text-amber-900 border-amber-300'
                      }`}
                    >
                      Status: {report.status || 'UNSPECIFIED'}
                    </span>

                    {report.sourceUrl ? (
                      <a
                        href={report.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-800 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                        title="View raw record query on Omaha Hotline ArcGIS REST API"
                      >
                        <span>REST Record</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    ) : report.sourceObjectId ? (
                      <span className="text-[10px] font-mono text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                        OID #{report.sourceObjectId}
                      </span>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}

          {hasMore && (
            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => setShowAll((prev) => !prev)}
                aria-expanded={showAll}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs text-brand-navy font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                {showAll ? (
                  <>
                    <span>Show Recent {initialDisplayLimit} Only</span>
                    <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                  </>
                ) : (
                  <>
                    <span>View All {reports.length} Reports</span>
                    <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </SectionCard>
  );
}
