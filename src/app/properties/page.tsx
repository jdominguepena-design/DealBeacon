import React from 'react';
import Link from 'next/link';
import {
  listEligibleProperties,
  EligiblePropertyFilterParams,
  CodeEnforcementFilterMode,
  PaginationMeta,
  RealPropertySummaryDTO,
} from '@/lib/repositories/property-repository';
import { PropertyTable } from '@/components/properties/PropertyTable';
import {
  PropertyFilters,
  MobileDiscoveryToolbar,
  PropertySortBar,
} from '@/components/properties/PropertyFilters';
import { ActiveFiltersBar } from '@/components/properties/ActiveFiltersBar';
import { DataNoticePopover } from '@/components/ui/DataNoticePopover';
import {
  buildActiveFilterChips,
  buildDiscoveryUrl,
  DiscoveryFilterParams,
  getPaginationWindow,
} from '@/lib/properties/filter-helpers';
import {
  parseAssessedValueBound,
  parseIsoCalendarDate,
  sanitizeAuthoritativeZip,
  sanitizeOutOfStateStatus,
  sanitizeSchoolDistrictCode,
  sanitizeSortOption,
  sanitizeTenureYears,
} from '@/lib/properties/discovery-constants';
import { formatShortDate } from '@/lib/code-enforcement/freshness';
import { getOptionalSessionUser } from '@/lib/auth';
import { getSavedStatusMapForProperties } from '@/lib/repositories/investor-research-repository';
import type { LeadStatus, PriorityLevel } from '@/types';
import { AlertCircle, AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react';

export const dynamic = 'force-dynamic';

interface PropertiesPageProps {
  searchParams: Promise<DiscoveryFilterParams & { page?: string }>;
}

export default async function PropertiesPage({ searchParams }: PropertiesPageProps) {
  const params = await searchParams;

  const page = params.page ? parseInt(params.page, 10) : 1;
  const pageSize = 25;

  const repositoryFilters: EligiblePropertyFilterParams = {};

  if (params.query?.trim()) {
    repositoryFilters.query = params.query.trim();
  }

  const validZip = sanitizeAuthoritativeZip(params.zip);
  if (validZip) {
    repositoryFilters.zip = validZip;
  }

  const validSchoolDistrict = sanitizeSchoolDistrictCode(params.schoolDistrict);
  if (validSchoolDistrict) {
    repositoryFilters.schoolDistrictCode = validSchoolDistrict;
  }

  const minAssessed = parseAssessedValueBound(params.minAssessedValue);
  const maxAssessed = parseAssessedValueBound(params.maxAssessedValue);
  if (minAssessed !== undefined) {
    repositoryFilters.minAssessedValue = minAssessed;
  }
  if (maxAssessed !== undefined) {
    repositoryFilters.maxAssessedValue = maxAssessed;
  }

  const validOutOfState = sanitizeOutOfStateStatus(params.outOfStateStatus);
  if (validOutOfState) {
    repositoryFilters.outOfStateStatus = validOutOfState;
  }

  const validTransferredAfter = parseIsoCalendarDate(params.transferredAfter);
  const validTransferredBefore = parseIsoCalendarDate(params.transferredBefore);
  if (validTransferredAfter) {
    repositoryFilters.transferredAfter = validTransferredAfter;
  }
  if (validTransferredBefore) {
    repositoryFilters.transferredBefore = validTransferredBefore;
  }

  const validTenureYears = sanitizeTenureYears(params.minTransferTenureYears);
  if (validTenureYears !== undefined) {
    repositoryFilters.minTransferTenureYears = validTenureYears;
  }

  const sortBy = sanitizeSortOption(params.sortBy);
  if (sortBy !== 'pin_asc') {
    repositoryFilters.sortBy = sortBy;
  }

  if (params.propertyType && params.propertyType !== 'ALL') {
    repositoryFilters.propertyType = params.propertyType;
  }

  if (params.hasBuilding === 'true') {
    repositoryFilters.hasBuilding = true;
  } else if (params.hasBuilding === 'false') {
    repositoryFilters.hasBuilding = false;
  }

  if (params.hasAuthoritativeAddress === 'true') {
    repositoryFilters.hasAuthoritativeAddress = true;
  } else if (params.hasAuthoritativeAddress === 'false') {
    repositoryFilters.hasAuthoritativeAddress = false;
  }

  if (params.minYearBuilt) {
    const min = parseInt(params.minYearBuilt, 10);
    if (!isNaN(min)) repositoryFilters.minYearBuilt = min;
  }

  if (params.maxYearBuilt) {
    const max = parseInt(params.maxYearBuilt, 10);
    if (!isNaN(max)) repositoryFilters.maxYearBuilt = max;
  }

  if (params.corporateStatus === 'PROBABLE_CORPORATE_NAME') {
    repositoryFilters.corporateStatus = 'PROBABLE_CORPORATE_NAME';
  }

  if (
    params.absenteeStatus === 'ABSENTEE' ||
    params.absenteeStatus === 'OWNER_OCCUPIED' ||
    params.absenteeStatus === 'LIKELY_ABSENTEE_ESTIMATED' ||
    params.absenteeStatus === 'OWNER_OCCUPIED_ESTIMATED' ||
    params.absenteeStatus === 'UNKNOWN'
  ) {
    repositoryFilters.absenteeStatus = params.absenteeStatus;
  }

  if (params.hasTaxSaleRecord === 'true') {
    repositoryFilters.hasTaxSaleRecord = true;
  } else if (params.hasTaxSaleRecord === 'false') {
    repositoryFilters.hasTaxSaleRecord = false;
  }

  if (params.hasPropertyConditionComplaint === 'true') {
    repositoryFilters.hasPropertyConditionComplaint = true;
  } else if (params.hasPropertyConditionComplaint === 'false') {
    repositoryFilters.hasPropertyConditionComplaint = false;
  }

  if (
    params.codeEnforcementFilter === 'LATEST_ACTIVE_FEED' ||
    params.codeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED' ||
    params.codeEnforcementFilter === 'HISTORICAL_ONLY' ||
    params.codeEnforcementFilter === 'ANY_CODE_CASE'
  ) {
    repositoryFilters.codeEnforcementFilter =
      params.codeEnforcementFilter as CodeEnforcementFilterMode;
  }

  if (params.hasLatestActiveFeedVacancy === 'true') {
    repositoryFilters.hasLatestActiveFeedVacancy = true;
  } else if (params.hasLatestActiveFeedVacancy === 'false') {
    repositoryFilters.hasLatestActiveFeedVacancy = false;
  }

  if (params.hasLatestActiveFeedDemoOrder === 'true') {
    repositoryFilters.hasLatestActiveFeedDemoOrder = true;
  } else if (params.hasLatestActiveFeedDemoOrder === 'false') {
    repositoryFilters.hasLatestActiveFeedDemoOrder = false;
  }

  if (params.hasHistoricalOnlyVacancy === 'true') {
    repositoryFilters.hasHistoricalOnlyVacancy = true;
  }

  if (params.hasHistoricalOnlyDemoOrder === 'true') {
    repositoryFilters.hasHistoricalOnlyDemoOrder = true;
  }

  const rangeWarnings: string[] = [];
  if (
    minAssessed !== undefined &&
    maxAssessed !== undefined &&
    minAssessed > maxAssessed
  ) {
    rangeWarnings.push(
      `Minimum assessed value ($${minAssessed.toLocaleString()}) exceeds maximum assessed value ($${maxAssessed.toLocaleString()}).`
    );
  }
  if (
    validTransferredAfter &&
    validTransferredBefore &&
    validTransferredAfter > validTransferredBefore
  ) {
    rangeWarnings.push(
      `Transferred-after date (${validTransferredAfter}) is later than transferred-before date (${validTransferredBefore}).`
    );
  }

  let propertiesResult: {
    properties: RealPropertySummaryDTO[];
    meta: PaginationMeta;
    assessmentMigrationPending?: boolean;
  } | null = null;
  let fetchError: string | null = null;

  try {
    propertiesResult = await listEligibleProperties(repositoryFilters, {
      page: isNaN(page) ? 1 : page,
      pageSize,
    });
  } catch (err: unknown) {
    console.error('Failed to fetch real properties from Neon DEV repository:', err);
    fetchError =
      err instanceof Error
        ? err.message
        : 'Database connection error. Unable to load public records.';
  }

  const properties = propertiesResult?.properties ?? [];
  const meta: PaginationMeta = propertiesResult?.meta ?? {
    page: 1,
    pageSize,
    totalRecords: 0,
    totalPages: 0,
    hasPreviousPage: false,
    hasNextPage: false,
  };

  // Extract active-feed publisher freshness context from returned DTOs without additional DB queries
  const activeFeedSummary = properties.find(
    (p) => p.codeEnforcementSummary?.hasLatestActiveFeedCase
  )?.codeEnforcementSummary;

  const freshnessContext = activeFeedSummary
    ? {
        hasStaleActiveFeed: activeFeedSummary.publisherFreshnessState === 'STALE',
        publisherDateFormatted: formatShortDate(
          activeFeedSummary.publisherLayerLastEditAt ||
            activeFeedSummary.latestPublisherUpdateAt
        ),
        daysSinceUpdate: activeFeedSummary.daysSincePublisherUpdate,
      }
    : null;

  const activeChips = buildActiveFilterChips(params);
  const hasActiveFilters = activeChips.length > 0;

  // Single bounded batch lookup for authenticated users ONLY (0 DB queries for anonymous guests)
  const sessionUser = await getOptionalSessionUser();
  let savedStatusMap: Record<string, { status: LeadStatus; priority: PriorityLevel }> = {};
  if (sessionUser && properties.length > 0) {
    try {
      savedStatusMap = await getSavedStatusMapForProperties(
        sessionUser.id,
        properties.map((p) => p.id)
      );
    } catch (err) {
      console.error('Failed to batch-load saved property status map:', err);
    }
  }
  const currentDirectoryUrl = buildDiscoveryUrl(params, { page: meta.page });

  const startIdx =
    meta.totalRecords === 0 ? 0 : (meta.page - 1) * meta.pageSize + 1;
  const endIdx = Math.min(meta.totalRecords, meta.page * meta.pageSize);
  const paginationWindow = getPaginationWindow(meta.page, meta.totalPages);

  return (
    <div className="space-y-5">
      {/* Compact Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Omaha Property Directory
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            Authoritative parcels inside City of Omaha municipal limits · Douglas County GIS, Assessor &amp; NebraskaMAP
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div
            className="text-xs text-slate-600 font-medium tabular-nums"
            aria-live="polite"
          >
            {meta.totalRecords === 0 ? (
              <span>
                Showing <strong className="text-slate-900">0</strong> matching parcels
              </span>
            ) : (
              <span>
                Showing{' '}
                <strong className="text-brand-navy">
                  {startIdx.toLocaleString()}–{endIdx.toLocaleString()}
                </strong>{' '}
                of{' '}
                <strong className="text-slate-900">
                  {meta.totalRecords.toLocaleString()}
                </strong>{' '}
                parcels
              </span>
            )}
          </div>
          <DataNoticePopover label="Data Notice" align="right" />
        </div>
      </div>

      {/* Mobile & Tablet Search + Filter Drawer Trigger (<lg) */}
      <MobileDiscoveryToolbar currentFilters={params} />

      {/* Desktop Two-Column Workspace: 280px Left Filter Rail + Flexible Results Column */}
      <div className="lg:grid lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-6 items-start">
        <PropertyFilters currentFilters={params} />

        <div className="min-w-0 space-y-4">
          {/* Sort Selector Bar (URL-backed, visible on desktop & mobile) */}
          <PropertySortBar currentFilters={params} />

          {/* Inverted-range validation hint (non-breaking) */}
          {rangeWarnings.length > 0 && (
            <div
              role="status"
              className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950"
            >
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-0.5">
                {rangeWarnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
              </div>
            </div>
          )}

          {/* Active Removable Filter Chips & Contextual Freshness Warnings */}
          <ActiveFiltersBar
            currentFilters={params}
            freshnessContext={freshnessContext}
            assessmentMigrationPending={Boolean(propertiesResult?.assessmentMigrationPending)}
          />

          {/* Error State */}
          {fetchError && (
            <div
              role="alert"
              className="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center space-y-2"
            >
              <AlertCircle
                className="w-6 h-6 text-rose-700 mx-auto"
                aria-hidden="true"
              />
              <h2 className="text-sm font-semibold text-rose-900">
                Database Connection Error
              </h2>
              <p className="text-xs text-rose-800 max-w-md mx-auto">
                {fetchError}
              </p>
              <p className="text-[11px] text-slate-600">
                Real Douglas County records could not be retrieved. In accordance with data truth invariants, synthetic fallback data is disabled.
              </p>
            </div>
          )}

          {/* Property Table (md+) & Mobile Property Cards (<md) */}
          {!fetchError && (
            <PropertyTable
              properties={properties}
              activeCodeEnforcementFilter={params.codeEnforcementFilter}
              hasActiveFilters={hasActiveFilters}
              isAuthenticated={Boolean(sessionUser)}
              savedStatusMap={savedStatusMap}
              returnPath={currentDirectoryUrl}
            />
          )}

          {/* Pagination Controls */}
          {!fetchError && meta.totalPages > 1 && (
            <nav
              aria-label="Property directory pagination"
              className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1 bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
            >
              <div className="text-xs text-slate-600 tabular-nums">
                Page <strong className="text-slate-900">{meta.page}</strong> of{' '}
                <strong className="text-slate-900">
                  {meta.totalPages.toLocaleString()}
                </strong>{' '}
                <span className="text-slate-500">(25 per page)</span>
              </div>

              <div className="flex items-center gap-1.5">
                {meta.hasPreviousPage ? (
                  <Link
                    href={buildDiscoveryUrl(params, { page: meta.page - 1 })}
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 hover:text-slate-900 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Previous</span>
                  </Link>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-400 cursor-not-allowed"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Previous</span>
                  </span>
                )}

                {/* Numbered Page Buttons on sm+ */}
                <div className="hidden sm:flex items-center gap-1">
                  {paginationWindow.map((entry, idx) =>
                    entry === 'ellipsis' ? (
                      <span
                        key={`ellipsis-${idx}`}
                        className="px-2 text-xs text-slate-500 select-none"
                        aria-hidden="true"
                      >
                        …
                      </span>
                    ) : entry === meta.page ? (
                      <span
                        key={entry}
                        aria-current="page"
                        className="inline-flex items-center justify-center min-w-[34px] h-9 px-2 rounded-lg bg-brand-navy text-white text-xs font-semibold tabular-nums"
                      >
                        {entry}
                      </span>
                    ) : (
                      <Link
                        key={entry}
                        href={buildDiscoveryUrl(params, { page: entry })}
                        className="inline-flex items-center justify-center min-w-[34px] h-9 px-2 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-xs font-medium text-slate-700 hover:text-slate-900 tabular-nums transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                      >
                        {entry}
                      </Link>
                    )
                  )}
                </div>

                {meta.hasNextPage ? (
                  <Link
                    href={buildDiscoveryUrl(params, { page: meta.page + 1 })}
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 hover:text-slate-900 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Link>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-400 cursor-not-allowed"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </span>
                )}
              </div>
            </nav>
          )}
        </div>
      </div>
    </div>
  );
}
