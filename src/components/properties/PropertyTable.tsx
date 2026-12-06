import React from 'react';
import Link from 'next/link';
import { RealPropertySummaryDTO } from '@/lib/repositories/property-repository';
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

interface PropertyTableProps {
  properties: RealPropertySummaryDTO[];
  activeCodeEnforcementFilter?: string;
  hasActiveFilters?: boolean;
}

export function PropertyTable({
  properties,
  activeCodeEnforcementFilter,
  hasActiveFilters = false,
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
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[11px] font-semibold uppercase tracking-wider">
                <th scope="col" className="py-3 px-3.5">
                  Property &amp; Signals
                </th>
                <th scope="col" className="py-3 px-3">
                  Type &amp; Specs
                </th>
                <th scope="col" className="py-3 px-3">
                  Ownership (Est.)
                </th>
                <th scope="col" className="py-3 px-3">
                  Mailing / Absentee
                </th>
                <th scope="col" className="py-3 px-3.5 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 text-slate-700">
              {properties.map((prop) => {
                const owner = prop.owner;
                const hasAddress = prop.hasAuthoritativeAddress;
                const displayAddress = hasAddress
                  ? prop.address
                  : 'Address not assigned';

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
                    <td className="py-3.5 px-3.5 align-top space-y-1.5">
                      <div>
                        <Link
                          href={`/properties/${prop.id}`}
                          className={`text-sm font-semibold tracking-tight transition rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                            hasAddress
                              ? 'text-brand-navy hover:text-blue-700 hover:underline'
                              : 'text-slate-600 italic hover:text-brand-navy hover:underline'
                          }`}
                        >
                          {displayAddress}
                        </Link>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                        <span className="font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded border border-slate-200 font-medium whitespace-nowrap">
                          PIN {prop.parcelId}
                        </span>
                        <span className="text-slate-500">
                          {prop.city}, {prop.state}
                        </span>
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
                          {prop.hasTaxSaleRecord && <TaxSaleSnapshotBadge />}
                          {prop.hasPropertyConditionComplaint && (
                            <UnverifiedHotlineBadge />
                          )}
                        </div>
                      )}
                    </td>

                    {/* Type & Physical Specs */}
                    <td className="py-3.5 px-3 align-top space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200 text-[11px] font-medium whitespace-nowrap">
                          {formatDisplayPropertyType(prop.propertyType)}
                        </span>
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

                      <div className="text-[11px] text-slate-600 tabular-nums space-y-0.5">
                        <div>
                          {prop.yearBuilt ? (
                            <span>Built {prop.yearBuilt}</span>
                          ) : (
                            <span className="text-slate-500">Year unlisted</span>
                          )}
                          {prop.lotSizeSqFt ? (
                            <span className="whitespace-nowrap">
                              {' '}
                              · Lot {prop.lotSizeSqFt.toLocaleString()}&nbsp;sq&nbsp;ft
                            </span>
                          ) : null}
                        </div>
                        {(prop.condition || prop.quality) && (
                          <div className="text-[11px] text-slate-500">
                            {prop.condition && <span>Cond: {prop.condition}</span>}
                            {prop.condition && prop.quality && <span> · </span>}
                            {prop.quality && <span>Qual: {prop.quality}</span>}
                          </div>
                        )}
                      </div>
                    </td>

                    {/* Ownership & Derived Category */}
                    <td className="py-3.5 px-3 align-top space-y-1.5">
                      <div className="text-xs font-medium text-slate-900 leading-snug">
                        {owner?.ownerName || 'Public Record Unspecified'}
                      </div>
                      <OwnerClassificationBadge
                        classification={owner?.ownerClassification}
                      />
                    </td>

                    {/* Mailing / Absentee Status */}
                    <td className="py-3.5 px-3 align-top space-y-1">
                      <AbsenteeStatusBadge
                        absenteeStatus={owner?.absenteeStatus}
                        outOfStateStatus={owner?.outOfStateStatus}
                      />
                      {owner?.hasSeparateMailingAddress && (
                        <div className="text-[11px] text-slate-500">
                          Separate mailing on file
                        </div>
                      )}
                    </td>

                    {/* Actions & Official County Links */}
                    <td className="py-3.5 px-3.5 align-top text-right whitespace-nowrap">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        <Link
                          href={`/properties/${prop.id}`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-brand-navy border border-slate-300 text-xs font-semibold transition shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1"
                        >
                          <span>View Profile</span>
                        </Link>
                        <div className="flex items-center gap-2 text-[11px]">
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
          const hasAddress = prop.hasAuthoritativeAddress;
          const displayAddress = hasAddress
            ? prop.address
            : 'Address not assigned';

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
              {/* Card Header: Address, PIN & Type */}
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

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                  <span className="font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded border border-slate-200 font-medium">
                    PIN {prop.parcelId}
                  </span>
                  <span className="text-slate-500">
                    {prop.city}, {prop.state}
                  </span>
                  {prop.countyClass && (
                    <span className="text-slate-500 font-mono">
                      · Class {prop.countyClass}
                    </span>
                  )}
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
                    {prop.hasTaxSaleRecord && <TaxSaleSnapshotBadge />}
                    {prop.hasPropertyConditionComplaint && (
                      <UnverifiedHotlineBadge />
                    )}
                  </div>
                )}
              </div>

              {/* Compact Metadata Grid */}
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
                      <span className="text-slate-500">No building</span>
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
                <Link
                  href={`/properties/${prop.id}`}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                >
                  <span>View Profile</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </Link>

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
