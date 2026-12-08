import React from 'react';
import {
  FileText,
  Scale,
  AlertTriangle,
  Info,
  ExternalLink,
  GraduationCap,
  Calendar,
} from 'lucide-react';
import { SectionCard, SectionCardHeader } from '@/components/ui/SectionCard';
import { CopyReferenceButton } from '@/components/detail/CopyReferenceButton';
import { buildOfficialInstrumentLookup } from '@/lib/ingestion/nebraskamap-parcels/normalize';
import type { PropertyAssessmentTransferDTO } from '@/lib/ingestion/nebraskamap-parcels/types';
import type { AssessmentSnapshotAvailability } from '@/lib/repositories/property-repository';

interface AssessmentTransferCardProps {
  assessmentTransfer: PropertyAssessmentTransferDTO | null;
  availability: AssessmentSnapshotAvailability;
  countyClass?: string | null;
  assessorUrl?: string | null;
  treasurerUrl?: string | null;
  /** Optional deterministic reference date (ISO YYYY-MM-DD) for stale-snapshot evaluation */
  referenceDateIso?: string;
}

const USD_WHOLE_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

const USD_EXACT_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatCurrency(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'Unavailable';
  return Number.isInteger(value)
    ? USD_WHOLE_FORMATTER.format(value)
    : USD_EXACT_FORMATTER.format(value);
}

function formatCalendarDate(isoDate: string | null): string {
  if (!isoDate) return 'Unavailable';
  const dateOnly = isoDate.slice(0, 10);
  const parts = dateOnly.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return isoDate;
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

function isSnapshotStale(effectiveDateIso: string, referenceDateIso?: string): boolean {
  const effMs = Date.parse(`${effectiveDateIso.slice(0, 10)}T00:00:00.000Z`);
  const refMs = referenceDateIso
    ? Date.parse(`${referenceDateIso.slice(0, 10)}T00:00:00.000Z`)
    : Date.now();
  if (Number.isNaN(effMs) || Number.isNaN(refMs)) return false;
  const daysElapsed = (refMs - effMs) / (1000 * 60 * 60 * 24);
  return daysElapsed > 400; // More than ~13 months past statutory Jan 1 effective date
}

export function AssessmentTransferCard({
  assessmentTransfer,
  availability,
  countyClass = null,
  assessorUrl = null,
  treasurerUrl = null,
  referenceDateIso,
}: AssessmentTransferCardProps) {
  // Honest missing-data / unmatched / pending-migration state — NEVER fabricate $0 or market values
  if (!assessmentTransfer || availability !== 'AVAILABLE') {
    const isUnmatched = availability === 'UNMATCHED_IN_SNAPSHOT';
    return (
      <SectionCard id="assessments-transfers">
        <SectionCardHeader
          title="Property Assessment & Transfer Records"
          subtitle="Statewide statutory assessments, school district, and recorded instrument references."
          icon={<Scale className="w-4 h-4" aria-hidden="true" />}
          headingAs="h2"
          action={
            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
              {isUnmatched ? 'Unmatched in Statewide Snapshot' : 'Snapshot Pending Import'}
            </span>
          }
        />

        <div className="p-4 sm:p-5 space-y-3 text-xs text-slate-600">
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900 font-semibold">
              <Info className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
              <span>
                {isUnmatched
                  ? 'No exact Douglas County PIN match in NebraskaMAP Statewide Parcels snapshot'
                  : 'NebraskaMAP assessment & transfer enrichment not yet imported'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              {isUnmatched
                ? 'This parcel PIN did not match a unique record in the imported NebraskaMAP Statewide Parcels snapshot (which commonly occurs for recently split, re-platted, or newly assigned Douglas County parcels). Assessed values and recorded transfer references are shown as unavailable rather than estimated or zero.'
                : 'DealBeacon has not yet executed the NebraskaMAP Statewide Parcels migration/import on this environment. Use the official Douglas County Assessor and Treasurer portals below for live valuation and transfer records.'}
            </p>
          </div>

          {(assessorUrl || treasurerUrl) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {assessorUrl && (
                <a
                  href={assessorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-brand-navy border border-slate-300 font-semibold text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <span>Douglas County Assessor Portal</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
              {treasurerUrl && (
                <a
                  href={treasurerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-medium text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <span>Douglas County Treasurer Portal</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
          )}
        </div>
      </SectionCard>
    );
  }

  const snap = assessmentTransfer;
  const stale = isSnapshotStale(snap.assessmentEffectiveDate, referenceDateIso);
  const instrumentLookup = buildOfficialInstrumentLookup(
    snap.instrumentReference,
    snap.instrumentReferenceFormat
  );
  const isZeroAssessed = snap.valuationState === 'ZERO_ASSESSED_OR_EXEMPT';
  const isTaxExemptE =
    snap.dataQualityFlags.includes('TAX_EXEMPT_COUNTY_CLASS_E') ||
    countyClass?.toUpperCase() === 'E';

  return (
    <SectionCard id="assessments-transfers">
      <SectionCardHeader
        title="Property Assessment & Transfer Records"
        subtitle="Assessed valuations (not market value), school district, and recorded transfer references."
        icon={<Scale className="w-4 h-4" aria-hidden="true" />}
        headingAs="h2"
        action={
          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-blue-50 text-brand-navy border border-blue-200 tabular-nums">
            {snap.assessmentYear} Assessed Snapshot
          </span>
        }
      />

      <div className="p-4 sm:p-5 space-y-5">
        {/* Source Attribution & Effective vs Retrieval Dates */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-[11px] text-slate-600">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold text-slate-800">{snap.sourceLabel}</span>
            <span className="inline-flex items-center gap-1">
              <Calendar className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
              Effective: <strong className="text-slate-800">{formatCalendarDate(snap.assessmentEffectiveDate)}</strong>
            </span>
            {snap.sourcePublishedAt && (
              <span>
                Published: <strong className="text-slate-800">{formatCalendarDate(snap.sourcePublishedAt)}</strong>
              </span>
            )}
            <span>
              Retrieved by DealBeacon:{' '}
              <strong className="text-slate-800">{formatCalendarDate(snap.extractedAt)}</strong>
            </span>
          </div>
          {snap.snapshotRevision > 1 && (
            <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-slate-200/70 text-slate-700">
              Rev {snap.snapshotRevision}
            </span>
          )}
        </div>

        {/* Stale Snapshot Notice */}
        {stale && (
          <div className="p-3 rounded-lg bg-amber-50/70 border border-amber-200 border-l-4 border-l-amber-500 text-xs flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="text-slate-700 text-[11px] leading-relaxed">
              <strong className="text-amber-950">Older statutory snapshot:</strong> This NebraskaMAP
              assessment snapshot reflects effective date {formatCalendarDate(snap.assessmentEffectiveDate)}.
              Verify newer county valuation adjustments directly on the Douglas County Assessor portal.
            </p>
          </div>
        )}

        {/* Assessed Valuation Block (Explicitly Assessed Values — Never Market Value) */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Assessed Valuation ({snap.assessmentYear} Statutory Roll — Not Market Value)
            </h3>
            {isZeroAssessed && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-300">
                {isTaxExemptE
                  ? '$0 Assessed · Tax-Exempt Class E'
                  : '$0 Assessed · Exempt or Non-Taxable'}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 min-w-0">
              <span className="text-[11px] text-slate-500 font-medium block">
                Total Assessed Value
              </span>
              <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5 break-words">
                {snap.valuationState === 'UNAVAILABLE'
                  ? 'Unavailable'
                  : formatCurrency(snap.totalAssessedValue)}
              </div>
              <span className="text-[10px] text-slate-500 block mt-0.5">
                {isZeroAssessed ? 'Zero assessed roll value' : 'Assessed (not market)'}
              </span>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 min-w-0">
              <span className="text-[11px] text-slate-500 font-medium block">
                Land Assessed
              </span>
              <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5 break-words">
                {snap.valuationState === 'UNAVAILABLE'
                  ? 'Unavailable'
                  : formatCurrency(snap.landAssessedValue)}
              </div>
              <span className="text-[10px] text-slate-500 block mt-0.5">
                {snap.agLandValue !== null && snap.agLandValue > 0
                  ? `Incl. Ag Land ${formatCurrency(snap.agLandValue)}`
                  : 'Assessor land roll'}
              </span>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 min-w-0">
              <span className="text-[11px] text-slate-500 font-medium block">
                Improvements Assessed
              </span>
              <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5 break-words">
                {snap.valuationState === 'UNAVAILABLE'
                  ? 'Unavailable'
                  : formatCurrency(snap.improvementsAssessedValue)}
              </div>
              <span className="text-[10px] text-slate-500 block mt-0.5">
                {snap.otherImprovementsValue !== null && snap.otherImprovementsValue > 0
                  ? `Other impr. ${formatCurrency(snap.otherImprovementsValue)}`
                  : 'Structures & improvements'}
              </span>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 min-w-0">
              <span className="text-[11px] text-slate-500 font-medium block">
                Replacement Cost New
              </span>
              <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5 break-words">
                {snap.replacementCostNew !== null
                  ? formatCurrency(snap.replacementCostNew)
                  : 'Unavailable'}
              </div>
              <span className="text-[10px] text-slate-500 block mt-0.5">
                CAMA RCN (cost approach)
              </span>
            </div>
          </div>

          {snap.valuationSumMatches === false && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-1.5">
              Source validation note: Reported Total Assessed Value differs from Land + Improvements in this snapshot.
            </p>
          )}

          {snap.historicalSnapshotCount <= 1 && (
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Showing the single imported {snap.assessmentYear} statutory snapshot — multi-year assessment history is not invented from a single snapshot.
            </p>
          )}
        </div>

        {/* School District Provenance Row */}
        <div className="pt-4 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 shrink-0 mt-0.5">
              <GraduationCap className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <span className="text-[11px] text-slate-500 font-medium block">
                School District (NebraskaMAP CAMA Roll)
              </span>
              <div className="text-xs font-semibold text-slate-900 break-words mt-0.5">
                {snap.schoolDistrictName ? (
                  <>
                    {snap.schoolDistrictName}
                    {snap.schoolDistrictCode && (
                      <span className="ml-1.5 font-mono text-[11px] font-normal text-slate-500">
                        (Code {snap.schoolDistrictCode})
                      </span>
                    )}
                  </>
                ) : (
                  <span className="italic font-normal text-slate-500">Unavailable</span>
                )}
              </div>
            </div>
          </div>
          {snap.taxDistrictCode && (
            <span className="text-[11px] text-slate-600 font-mono bg-slate-50 border border-slate-200 px-2.5 py-1 rounded-md">
              Tax Dist. {snap.taxDistrictCode}
            </span>
          )}
        </div>

        {/* Recorded Transfer & Tier 1 Recorded Instrument Reference */}
        <div className="pt-4 border-t border-slate-200/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Recorded Transfer &amp; Instrument Reference
            </h3>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
              Arm&apos;s-Length Status Unverified
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Recorded Transfer Date */}
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1 min-w-0">
              <span className="text-[11px] text-slate-500 font-medium block">
                Recorded Transfer Date
              </span>
              {snap.transferDateStatus === 'VALID' && snap.recordedTransferDate ? (
                <div className="text-sm font-bold text-slate-900 tabular-nums">
                  {formatCalendarDate(snap.recordedTransferDate)}
                </div>
              ) : snap.transferDateStatus.startsWith('QUARANTINED_') ? (
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-amber-900">
                    Unavailable (Source date quarantined)
                  </div>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Upstream CAMA listed <span className="font-mono">{snap.rawRecordedTransferDate}</span>,
                    which is inconsistent with the {formatCalendarDate(snap.assessmentEffectiveDate)} snapshot chronology.
                  </p>
                </div>
              ) : (
                <div className="text-xs italic text-slate-500">
                  No transfer date recorded in snapshot
                </div>
              )}
            </div>

            {/* Recorded Consideration (Strictly Qualified; Multi-Parcel Per-Parcel Suppressed) */}
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1 min-w-0">
              <span className="text-[11px] text-slate-500 font-medium block">
                Recorded Consideration
              </span>
              {snap.considerationStatus === 'MULTI_PARCEL_COMBINED_UNALLOCATED' ? (
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-amber-900">
                    Per-parcel price suppressed (Multi-parcel instrument)
                  </div>
                  <p className="text-[11px] text-slate-700 leading-relaxed">
                    Instrument shared across{' '}
                    <strong>{snap.sharedInstrumentParcelCount ?? 'multiple'}</strong> Douglas County parcels.
                    {snap.sharedInstrumentConsideration !== null && (
                      <>
                        {' '}Combined unallocated instrument consideration:{' '}
                        <strong className="tabular-nums">
                          {formatCurrency(snap.sharedInstrumentConsideration)}
                        </strong>{' '}
                        — not attributable to this parcel alone.
                      </>
                    )}
                  </p>
                </div>
              ) : snap.considerationStatus === 'POSITIVE_SINGLE_PARCEL' &&
                snap.recordedConsideration !== null ? (
                <div className="space-y-0.5">
                  <div className="text-sm font-bold text-slate-900 tabular-nums">
                    {formatCurrency(snap.recordedConsideration)}
                  </div>
                  <span className="text-[10px] text-slate-500 block">
                    Recorded transfer consideration (not verified arm&apos;s-length market sale)
                  </span>
                </div>
              ) : snap.considerationStatus === 'NOMINAL_UNDER_100' &&
                snap.recordedConsideration !== null ? (
                <div className="space-y-0.5">
                  <div className="text-sm font-bold text-amber-900 tabular-nums">
                    {formatCurrency(snap.recordedConsideration)}{' '}
                    <span className="text-[11px] font-semibold">(Nominal)</span>
                  </div>
                  <span className="text-[10px] text-slate-600 block">
                    Nominal consideration under $100 — typically non-market or intra-party transfer
                  </span>
                </div>
              ) : snap.considerationStatus === 'ZERO_OR_NON_MONETARY' ? (
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-slate-800">
                    Non-monetary / $0 recorded transfer
                  </div>
                  <span className="text-[10px] text-slate-500 block">
                    Common for family, trust, estate, quitclaim, or corrective instruments — not a verified $0 market sale
                  </span>
                </div>
              ) : (
                <div className="text-xs italic text-slate-500">Unavailable</div>
              )}
            </div>
          </div>

          {/* Tier 1 Recorded Instrument Reference Box */}
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-brand-navy shrink-0" aria-hidden="true" />
                <span className="text-xs font-semibold text-slate-900">
                  Recorded Instrument Reference
                </span>
              </div>
              {instrumentLookup ? (
                <CopyReferenceButton reference={instrumentLookup.instrumentReference} />
              ) : (
                <span className="text-xs italic text-slate-500">None listed in snapshot</span>
              )}
            </div>

            {instrumentLookup && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={instrumentLookup.portalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-brand-navy border border-slate-300 font-semibold text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <span>{instrumentLookup.portalLabel}</span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  </a>
                  {instrumentLookup.secondaryPortalUrl && instrumentLookup.secondaryPortalLabel && (
                    <a
                      href={instrumentLookup.secondaryPortalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-medium text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                    >
                      <span>{instrumentLookup.secondaryPortalLabel}</span>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </a>
                  )}
                </div>

                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {instrumentLookup.accessDisclosure} An instrument reference alone does{' '}
                  <strong>not</strong> establish whether the recorded filing is a warranty deed,
                  quitclaim deed, trust transfer, or other instrument type. Copy the reference above
                  to search on the official Douglas County portal.
                </p>
              </>
            )}
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Transfer usability (<span className="font-mono">Sale_Useability</span>) is not populated
            for Douglas County in NebraskaMAP; DealBeacon does not classify recorded transfers as
            verified arm&apos;s-length market sales.
          </p>
        </div>
      </div>
    </SectionCard>
  );
}
