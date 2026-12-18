import React from 'react';
import Link from 'next/link';
import {
  listEligibleProperties,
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
import { PublicExportControl } from '@/components/properties/PublicExportControl';
import { DataNoticePopover } from '@/components/ui/DataNoticePopover';
import {
  buildActiveFilterChips,
  buildDiscoveryUrl,
  DiscoveryFilterParams,
  getPaginationWindow,
} from '@/lib/properties/filter-helpers';
import { parseDiscoveryFilterParams } from '@/lib/properties/discovery-query';
import { buildMapUrlFromDiscoveryParams } from '@/lib/map/url-state';
import { buildDirectoryCodeFreshnessContext } from '@/lib/code-enforcement/freshness';
import { getOptionalSessionUser } from '@/lib/auth';
import { getSavedStatusMapForProperties } from '@/lib/repositories/investor-research-repository';
import type {
  CodeEnforcementPublisherContext,
  LeadStatus,
  PriorityLevel,
} from '@/types';
import { AlertCircle, AlertTriangle, ChevronLeft, ChevronRight, Map as MapIcon } from 'lucide-react';

export const dynamic = 'force-dynamic';

interface PropertiesPageProps {
  searchParams: Promise<DiscoveryFilterParams & { page?: string }>;
}

export default async function PropertiesPage({ searchParams }: PropertiesPageProps) {
  const params = await searchParams;

  const page = params.page ? parseInt(params.page, 10) : 1;
  const pageSize = 25;

  const { filters: repositoryFilters, rangeWarnings } = parseDiscoveryFilterParams(
    params,
    { strict: false }
  );

  let propertiesResult: {
    properties: RealPropertySummaryDTO[];
    meta: PaginationMeta;
    codeEnforcementPublisherContext?: CodeEnforcementPublisherContext | null;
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

  // Derive active-feed publisher freshness directly from authoritative IngestionRun context
  // so publisher update vs DealBeacon retrieval dates remain visible even on 0-row filtered views.
  const pageHasActiveCodeRow = properties.some(
    (p) => p.codeEnforcementSummary?.hasLatestActiveFeedCase
  );
  const freshnessContext = buildDirectoryCodeFreshnessContext(
    propertiesResult?.codeEnforcementPublisherContext ?? null
  );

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
  const mapViewUrl = buildMapUrlFromDiscoveryParams(params);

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
          <Link
            href={mapViewUrl}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold shadow-xs transition whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1"
          >
            <MapIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Map View</span>
          </Link>
          <DataNoticePopover
            label="Data Notice"
            align="right"
            activeCodeFreshness={freshnessContext}
          />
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

          {/* Public Property Discovery CSV Export Control */}
          {!fetchError && (
            <PublicExportControl
              currentFilters={params}
              isAuthenticated={Boolean(sessionUser)}
              totalRecords={meta.totalRecords}
              returnPath={currentDirectoryUrl}
              hasRangeWarnings={rangeWarnings.length > 0}
            />
          )}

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
            pageHasActiveCodeRow={pageHasActiveCodeRow}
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
