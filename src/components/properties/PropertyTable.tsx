import React from 'react';
import Link from 'next/link';
import {
  PropertyAssessmentSummaryDTO,
  RealPropertySummaryDTO,
} from '@/lib/repositories/property-repository';
import {
  Building2,
  ExternalLink,
  History,
  RotateCcw,
  ArrowRight,
} from 'lucide-react';
import {
  AbsenteeStatusBadge,
  ActiveDemoOrderBadge,
  ActiveVacancyFlagBadge,
  CodeEnforcementProvenanceBadge,
  OwnerClassificationBadge,
  TaxSaleSnapshotBadge,
  UnverifiedHotlineBadge,
} from '@/components/ui/ProvenanceBadge';
import { formatDisplayPropertyType } from '@/lib/ui-helpers';
import {
  getSchoolDistrictOption,
  sanitizeAuthoritativeZip,
} from '@/lib/properties/discovery-constants';
import { QuickSaveButton } from '@/components/research/QuickSaveButton';
import { SignalScorePill } from '@/components/scoring/SignalScorePill';
import type { LeadStatus, PriorityLevel } from '@/types';

interface PropertyTableProps {
  properties: RealPropertySummaryDTO[];
  activeCodeEnforcementFilter?: string;
  hasActiveFilters?: boolean;
  isAuthenticated?: boolean;
  savedStatusMap?: Record<string, { status: LeadStatus; priority: PriorityLevel }>;
  returnPath?: string;
}

const USD_WHOLE = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

function formatWholeUsd(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return 'Unavailable';
  }
  return USD_WHOLE.format(amount);
}

function formatMonthYear(isoDate: string | null | undefined): string | null {
  if (!isoDate) return null;
  const parts = isoDate.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

function renderAssessmentSummaryCell(snap: PropertyAssessmentSummaryDTO | null) {
  if (!snap) {
    return (
      <div className="space-y-0.5">
        <span className="text-xs italic text-slate-500 block">Unmatched</span>
        <span className="text-[10px] text-slate-500 block">Not in snapshot</span>
      </div>
    );
  }

  if (snap.valuationState === 'ZERO_ASSESSED_OR_EXEMPT') {
    return (
      <div className="space-y-1">
        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-300 text-[11px] font-semibold tabular-nums whitespace-nowrap">
          $0 · Exempt
        </span>
        <span className="text-[10px] text-slate-500 block leading-tight">
          {snap.assessmentYear} statutory roll
        </span>
      </div>
    );
  }

  if (snap.valuationState === 'UNAVAILABLE' || snap.totalAssessedValue === null) {
    return (
      <div className="space-y-0.5">
        <span className="text-xs italic text-slate-500 block">Unavailable</span>
        <span className="text-[10px] text-slate-500 block leading-tight">
          {snap.assessmentYear} roll
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-0.5">
      <div className="text-xs font-bold text-slate-900 tabular-nums whitespace-nowrap">
        {formatWholeUsd(snap.totalAssessedValue)}
      </div>
      <span className="text-[10px] text-slate-500 block leading-tight">
        {snap.assessmentYear} assessed (not market)
      </span>
    </div>
  );
}

function renderTransferSummaryCell(snap: PropertyAssessmentSummaryDTO | null) {
  if (!snap) {
    return (
      <div className="space-y-0.5">
        <span className="text-xs italic text-slate-500 block">Unavailable</span>
        <span className="text-[10px] text-slate-500 block">Unmatched parcel</span>
      </div>
    );
  }

  const validDateLabel =
    snap.transferDateStatus === 'VALID'
      ? formatMonthYear(snap.recordedTransferDate)
      : null;

  const isQuarantined = snap.transferDateStatus.startsWith('QUARANTINED_');

  let considerationNode: React.ReactNode = null;
  if (snap.considerationStatus === 'MULTI_PARCEL_COMBINED_UNALLOCATED') {
    considerationNode = (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-medium leading-tight">
        Multi-parcel (price suppressed)
      </span>
    );
  } else if (
    snap.considerationStatus === 'POSITIVE_SINGLE_PARCEL' &&
    snap.recordedConsideration !== null
  ) {
    considerationNode = (
      <div className="leading-tight">
        <span className="text-[11px] font-medium text-slate-700 tabular-nums block whitespace-nowrap">
          {formatWholeUsd(snap.recordedConsideration)}
        </span>
        <span className="text-[10px] text-slate-500 block">(rec. unverified)</span>
      </div>
    );
  } else if (
    snap.considerationStatus === 'NOMINAL_UNDER_100' &&
    snap.recordedConsideration !== null
  ) {
    considerationNode = (
      <div className="leading-tight">
        <span className="text-[11px] font-medium text-amber-900 tabular-nums block whitespace-nowrap">
          {formatWholeUsd(snap.recordedConsideration)}{' '}
          <span className="text-[10px]">(nominal)</span>
        </span>
      </div>
    );
  } else if (snap.considerationStatus === 'ZERO_OR_NON_MONETARY') {
    considerationNode = (
      <span className="text-[10px] text-slate-500 block leading-tight">
        $0 / Non-monetary
      </span>
    );
  }

  return (
    <div className="space-y-0.5">
      {validDateLabel ? (
        <div className="text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
          {validDateLabel}
        </div>
      ) : isQuarantined ? (
        <div className="text-[11px] font-medium text-amber-900 whitespace-nowrap">
          Date quarantined
        </div>
      ) : (
        <div className="text-[11px] italic text-slate-500 whitespace-nowrap">
          No date recorded
        </div>
      )}
      {considerationNode}
    </div>
  );
}

export function PropertyTable({
  properties,
  activeCodeEnforcementFilter,
  hasActiveFilters = false,
  isAuthenticated = false,
  savedStatusMap = {},
  returnPath = '/properties',
}: PropertyTableProps) {
  if (properties.length === 0) {
    if (activeCodeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED') {
      return (
        <div
          className="bg-white border border-slate-200 rounded-xl p-8 sm:p-10 text-center max-w-2xl mx-auto shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-3"
          role="status"
        >
          <div className="w-11 h-11 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto text-amber-700">
            <History className="w-5 h-5" aria-hidden="true" />
          </div>
          <h3 className="text-base font-semibold text-slate-900">
            No properties currently have cases absent from the latest active feed
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            Every code-enforcement case previously observed in Omaha&apos;s active feed is still present in DealBeacon&apos;s latest imported snapshot.
          </p>
          <p className="text-xs text-slate-500 leading-relaxed">
            Properties appear here only after a future complete city active snapshot drops a previously observed case without officially confirming closure. Absence from these results reflects the currently available dataset and does not prove that no real-world enforcement issue exists.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
            <Link
              href="/properties?codeEnforcementFilter=HISTORICAL_ONLY"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <History className="w-3.5 h-3.5" aria-hidden="true" />
              <span>View Historical Code Only (2024)</span>
            </Link>
            <Link
              href="/properties"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset All Filters</span>
            </Link>
          </div>
        </div>
      );
    }

    return (
      <div
        className="bg-white border border-slate-200 rounded-xl p-8 sm:p-10 text-center max-w-2xl mx-auto shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-3"
        role="status"
      >
        <div className="w-11 h-11 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto text-slate-500">
          <Building2 className="w-5 h-5" aria-hidden="true" />
        </div>
        <h3 className="text-base font-semibold text-slate-900">
          No matching Omaha properties found in the available dataset
        </h3>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          No verified Omaha parcels matched your current search and filter criteria. Absence from these results reflects the available public-record dataset and active filters — it does not prove that no real-world condition, tax, or code issue exists.
        </p>
        {hasActiveFilters && (
          <div className="pt-1">
            <Link
              href="/properties"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset All Filters</span>
            </Link>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Desktop & Tablet Data Table (md+) */}
      <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="overflow-x-auto" data-testid="desktop-property-table-scroll">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[11px] font-semibold uppercase tracking-wider">
                <th scope="col" className="py-3 px-2.5">
                  Property &amp; Signals
                </th>
                <th scope="col" className="py-3 px-2.5">
                  Assessed (Not Market)
                </th>
                <th scope="col" className="py-3 px-2.5">
                  Last Transfer (Unverified)
                </th>
                <th scope="col" className="py-3 px-2.5">
                  Type &amp; Specs
                </th>
                <th scope="col" className="py-3 px-2.5">
                  Owner &amp; Mailing (Est.)
                </th>
                <th scope="col" className="py-3 px-2.5 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 text-slate-700">
              {properties.map((prop) => {
                const owner = prop.owner;
                const snap = prop.assessmentSummary ?? null;
                const hasAddress = prop.hasAuthoritativeAddress;
                const displayAddress = hasAddress
                  ? prop.address
                  : 'Address not assigned';
                const cleanZip = sanitizeAuthoritativeZip(prop.zip);
                const schoolOpt = getSchoolDistrictOption(snap?.schoolDistrictCode);
                const isUnimprovedLot =
                  !(prop.squareFeet && prop.squareFeet > 0) &&
                  !(prop.yearBuilt && prop.yearBuilt > 0) &&
                  prop.propertyType !== 'CONDOMINIUM';

                const hasAnySignal =
                  Boolean(prop.codeEnforcementSummary?.primaryBadge) ||
                  Boolean(
                    prop.codeEnforcementSummary?.hasLatestActiveFeedDemoOrder
                  ) ||
                  Boolean(
                    prop.codeEnforcementSummary?.hasLatestActiveFeedVacancy
                  ) ||
                  prop.hasTaxSaleRecord ||
                  prop.hasPropertyConditionComplaint;

                return (
                  <tr
                    key={prop.id}
                    className="bg-white hover:bg-slate-50/80 transition-colors"
                  >
                    {/* Property & Signals */}
                    <td className="py-3 px-2.5 align-top space-y-1.5">
                      <div>
                        <Link
                          href={`/properties/${prop.id}`}
                          className={`text-sm font-semibold tracking-tight leading-snug transition rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                            hasAddress
                              ? 'text-brand-navy hover:text-blue-700 hover:underline'
                              : 'text-slate-600 italic hover:text-brand-navy hover:underline'
                          }`}
                        >
                          {displayAddress}
                        </Link>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                        <span className="font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded border border-slate-200 font-medium whitespace-nowrap">
                          PIN {prop.parcelId}
                        </span>
                        <span className="text-slate-500">
                          {prop.city}, {prop.state}
                          {cleanZip ? ` ${cleanZip}` : ''}
                        </span>
                        {schoolOpt && (
                          <span
                            title={`${schoolOpt.officialName} (Code ${schoolOpt.code})`}
                            className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-50 text-slate-700 border border-slate-200 text-[10px] font-semibold whitespace-nowrap"
                          >
                            {schoolOpt.shortLabel}
                          </span>
                        )}
                      </div>

                      <div className="pt-0.5">
                        <SignalScorePill
                          summary={prop.opportunityScoreSummary}
                          compact
                        />
                      </div>

                      {hasAnySignal && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {prop.codeEnforcementSummary?.primaryBadge && (
                            <CodeEnforcementProvenanceBadge
                              badge={prop.codeEnforcementSummary.primaryBadge}
                            />
                          )}
                          {prop.codeEnforcementSummary
                            ?.hasLatestActiveFeedDemoOrder && (
                            <ActiveDemoOrderBadge />
                          )}
                          {prop.codeEnforcementSummary
                            ?.hasLatestActiveFeedVacancy && (
                            <ActiveVacancyFlagBadge />
                          )}
                          {prop.hasTaxSaleRecord && (
                            <TaxSaleSnapshotBadge taxYears={prop.taxSaleYears} />
                          )}
                          {prop.hasPropertyConditionComplaint && (
                            <UnverifiedHotlineBadge />
                          )}
                        </div>
                      )}
                    </td>

                    {/* Assessed Value (Statutory Roll — Not Market Value) */}
                    <td className="py-3 px-2.5 align-top">
                      {renderAssessmentSummaryCell(snap)}
                    </td>

                    {/* Last Recorded Transfer (Unverified) */}
                    <td className="py-3 px-2.5 align-top">
                      {renderTransferSummaryCell(snap)}
                    </td>

                    {/* Type & Physical Specs */}
                    <td className="py-3 px-2.5 align-top space-y-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200 text-[11px] font-medium whitespace-nowrap">
                          {formatDisplayPropertyType(prop.propertyType)}
                        </span>
                        {isUnimprovedLot && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 border border-stone-200 text-[10px] font-medium whitespace-nowrap">
                            Unimproved Lot
                          </span>
                        )}
                        {prop.countyClass && (
                          <span className="text-[11px] text-slate-500 font-mono whitespace-nowrap">
                            Class {prop.countyClass}
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-slate-800 tabular-nums">
                        {prop.squareFeet ? (
                          <span className="whitespace-nowrap">
                            <strong className="font-semibold text-slate-900">
                              {prop.squareFeet.toLocaleString()}
                            </strong>{' '}
                            sq ft
                          </span>
                        ) : (
                          <span className="text-slate-500">
                            No building recorded
                          </span>
                        )}
                      </div>

                      <div className="text-[11px] text-slate-600 tabular-nums leading-snug space-y-0.5">
                        <div>
                          {prop.yearBuilt ? (
                            <span>Built {prop.yearBuilt}</span>
                          ) : (
                            <span className="text-slate-500">Year unlisted</span>
                          )}
                        </div>
                        {prop.lotSizeSqFt ? (
                          <div className="text-slate-500">
                            Lot {prop.lotSizeSqFt.toLocaleString()} sq ft
                          </div>
                        ) : null}
                      </div>
                    </td>

                    {/* Owner, Entity & Mailing / Absentee Status */}
                    <td className="py-3 px-2.5 align-top space-y-1.5">
                      <div className="text-xs font-medium text-slate-900 leading-snug">
                        {owner?.ownerName || 'Public Record Unspecified'}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <OwnerClassificationBadge
                          classification={owner?.ownerClassification}
                        />
                        <AbsenteeStatusBadge
                          absenteeStatus={owner?.absenteeStatus}
                          outOfStateStatus={owner?.outOfStateStatus}
                        />
                      </div>
                      {owner?.hasSeparateMailingAddress && (
                        <div className="text-[11px] text-slate-500 leading-tight">
                          Separate mailing on file
                        </div>
                      )}
                    </td>

                    {/* Actions & Official County Links */}
                    <td className="py-3 px-2.5 align-top text-right whitespace-nowrap">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        <Link
                          href={`/properties/${prop.id}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-brand-navy border border-slate-300 text-xs font-semibold transition shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1"
                        >
                          <span>View Profile</span>
                        </Link>
                        <QuickSaveButton
                          propertyId={prop.id}
                          isAuthenticated={isAuthenticated}
                          initialSaved={Boolean(savedStatusMap[prop.id])}
                          initialStatus={savedStatusMap[prop.id]?.status}
                          returnPath={returnPath}
                          size="compact"
                        />
                        <div className="flex items-center gap-1.5 text-[11px]">
                          {prop.assessorUrl && (
                            <a
                              href={prop.assessorUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-slate-600 hover:text-blue-700 hover:underline transition rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                              title="Official Douglas County Assessor Beacon"
                            >
                              <span>Assessor</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                          {prop.treasurerUrl && (
                            <a
                              href={prop.treasurerUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-slate-600 hover:text-blue-700 hover:underline transition rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                              title="Official Douglas County Treasurer Tax Information"
                            >
                              <span>Treasurer</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Responsive Mobile Property Cards (<md) — zero horizontal scroll from 320px upwards */}
      <div className="md:hidden space-y-3" aria-label="Omaha Property Results">
        {properties.map((prop) => {
          const owner = prop.owner;
          const snap = prop.assessmentSummary ?? null;
          const hasAddress = prop.hasAuthoritativeAddress;
          const displayAddress = hasAddress
            ? prop.address
            : 'Address not assigned';
          const cleanZip = sanitizeAuthoritativeZip(prop.zip);
          const schoolOpt = getSchoolDistrictOption(snap?.schoolDistrictCode);
          const isUnimprovedLot =
            !(prop.squareFeet && prop.squareFeet > 0) &&
            !(prop.yearBuilt && prop.yearBuilt > 0) &&
            prop.propertyType !== 'CONDOMINIUM';

          const hasAnySignal =
            Boolean(prop.codeEnforcementSummary?.primaryBadge) ||
            Boolean(prop.codeEnforcementSummary?.hasLatestActiveFeedDemoOrder) ||
            Boolean(prop.codeEnforcementSummary?.hasLatestActiveFeedVacancy) ||
            prop.hasTaxSaleRecord ||
            prop.hasPropertyConditionComplaint;

          return (
            <article
              key={prop.id}
              className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-3"
            >
              {/* Card Header: Address, PIN, ZIP, School District & Type */}
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <Link
                    href={`/properties/${prop.id}`}
                    className={`text-sm font-semibold tracking-tight leading-snug break-words min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded ${
                      hasAddress
                        ? 'text-brand-navy hover:text-blue-700 hover:underline'
                        : 'text-slate-600 italic hover:text-brand-navy hover:underline'
                    }`}
                  >
                    {displayAddress}
                  </Link>
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200 text-[11px] font-medium shrink-0">
                    {formatDisplayPropertyType(prop.propertyType)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                  <span className="font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded border border-slate-200 font-medium">
                    PIN {prop.parcelId}
                  </span>
                  <span className="text-slate-500">
                    {prop.city}, {prop.state}
                    {cleanZip ? ` ${cleanZip}` : ''}
                  </span>
                  {schoolOpt && (
                    <span
                      title={`${schoolOpt.officialName} (Code ${schoolOpt.code})`}
                      className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-50 text-slate-700 border border-slate-200 text-[10px] font-semibold"
                    >
                      {schoolOpt.shortLabel}
                    </span>
                  )}
                </div>

                <div className="pt-0.5">
                  <SignalScorePill
                    summary={prop.opportunityScoreSummary}
                    compact
                  />
                </div>

                {hasAnySignal && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {prop.codeEnforcementSummary?.primaryBadge && (
                      <CodeEnforcementProvenanceBadge
                        badge={prop.codeEnforcementSummary.primaryBadge}
                      />
                    )}
                    {prop.codeEnforcementSummary?.hasLatestActiveFeedDemoOrder && (
                      <ActiveDemoOrderBadge />
                    )}
                    {prop.codeEnforcementSummary?.hasLatestActiveFeedVacancy && (
                      <ActiveVacancyFlagBadge />
                    )}
                    {prop.hasTaxSaleRecord && (
                      <TaxSaleSnapshotBadge taxYears={prop.taxSaleYears} />
                    )}
                    {prop.hasPropertyConditionComplaint && (
                      <UnverifiedHotlineBadge />
                    )}
                  </div>
                )}
              </div>

              {/* Condensed Assessment & Transfer Strip */}
              <div className="grid grid-cols-2 gap-2.5 bg-blue-50/40 border border-slate-200/80 rounded-lg p-2.5 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                    Assessed (Not Market)
                  </span>
                  {renderAssessmentSummaryCell(snap)}
                </div>
                <div className="space-y-0.5 min-w-0">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                    Last Transfer (Unv.)
                  </span>
                  {renderTransferSummaryCell(snap)}
                </div>
              </div>

              {/* Compact Owner & Specs Grid */}
              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5 bg-slate-50 border border-slate-200/70 rounded-lg p-2.5 text-xs">
                <div className="space-y-1 min-w-0">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                    Owner (Est.)
                  </span>
                  <p className="font-medium text-slate-900 leading-snug break-words">
                    {owner?.ownerName || 'Public Record Unspecified'}
                  </p>
                  <OwnerClassificationBadge
                    classification={owner?.ownerClassification}
                  />
                </div>

                <div className="space-y-1 min-w-0">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                    Specs &amp; Mailing
                  </span>
                  <p className="text-slate-800 tabular-nums leading-snug">
                    {prop.squareFeet ? (
                      <span className="font-semibold">
                        {prop.squareFeet.toLocaleString()}&nbsp;sq&nbsp;ft
                      </span>
                    ) : (
                      <span className="text-slate-500">
                        {isUnimprovedLot ? 'Unimproved lot (no building)' : 'No building'}
                      </span>
                    )}
                    {prop.yearBuilt ? (
                      <span className="text-slate-600"> · {prop.yearBuilt}</span>
                    ) : null}
                  </p>
                  <AbsenteeStatusBadge
                    absenteeStatus={owner?.absenteeStatus}
                    outOfStateStatus={owner?.outOfStateStatus}
                  />
                </div>
              </div>

              {/* Card Action Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80">
                <div className="flex items-center gap-2">
                  <Link
                    href={`/properties/${prop.id}`}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                  >
                    <span>View Profile</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Link>
                  <QuickSaveButton
                    propertyId={prop.id}
                    isAuthenticated={isAuthenticated}
                    initialSaved={Boolean(savedStatusMap[prop.id])}
                    initialStatus={savedStatusMap[prop.id]?.status}
                    returnPath={returnPath}
                    size="mobile"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {prop.assessorUrl && (
                    <a
                      href={prop.assessorUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                      title="Official Douglas County Assessor Beacon"
                    >
                      <span>Assessor</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                  {prop.treasurerUrl && (
                    <a
                      href={prop.treasurerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                      title="Official Douglas County Treasurer Tax Information"
                    >
                      <span>Treasurer</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
