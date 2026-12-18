'use client';

import React, { useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import type { LeadStatus, PriorityLevel } from '@/types';
import type { PaginationMeta } from '@/lib/repositories/property-repository';
import type { MapListItemDTO } from '@/lib/map/types';
import { SCORE_MARKER_SPECS } from '@/lib/map/marker-styles';
import { formatDisplayPropertyType } from '@/lib/ui-helpers';
import { QuickSaveButton } from '@/components/research/QuickSaveButton';
import { PropertyImageFrame } from '@/components/imagery/PropertyImageFrame';

export interface MapResultsSidebarProps {
  items: MapListItemDTO[];
  meta: PaginationMeta;
  totalMatching: number;
  unmappableCount: number;
  loading: boolean;
  listLoading: boolean;
  error: string | null;
  selectedPropertyId: string | null;
  isAuthenticated: boolean;
  savedStatusMap: Record<string, { status: LeadStatus; priority: PriorityLevel }>;
  returnPath: string;
  onSelectCard: (item: MapListItemDTO) => void;
  onHoverCard: (item: MapListItemDTO | null) => void;
  onPageChange: (nextPage: number) => void;
  onRetry: () => void;
  onResetFilters: () => void;
}

export function MapResultsSidebar({
  items,
  meta,
  totalMatching,
  unmappableCount,
  loading,
  listLoading,
  error,
  selectedPropertyId,
  isAuthenticated,
  savedStatusMap,
  returnPath,
  onSelectCard,
  onHoverCard,
  onPageChange,
  onRetry,
  onResetFilters,
}: MapResultsSidebarProps) {
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  // Scroll selected card into view when user clicks a map marker
  useEffect(() => {
    if (!selectedPropertyId) return;
    const el = cardRefs.current.get(selectedPropertyId);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedPropertyId]);

  const startIdx =
    meta.totalRecords === 0 ? 0 : (meta.page - 1) * meta.pageSize + 1;
  const endIdx = Math.min(meta.totalRecords, meta.page * meta.pageSize);

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-slate-50">
      {/* Accurate Result Summary Header */}
      <div className="px-3 py-2 bg-white border-b border-slate-200 flex items-center justify-between gap-2 text-xs shrink-0">
        <div className="text-slate-600 tabular-nums" aria-live="polite">
          {totalMatching === 0 ? (
            <span>
              <strong className="text-slate-900">0</strong> matching Omaha parcels
            </span>
          ) : (
            <span>
              Showing{' '}
              <strong className="text-brand-navy">
                {startIdx.toLocaleString()}–{endIdx.toLocaleString()}
              </strong>{' '}
              of{' '}
              <strong className="text-slate-900">
                {totalMatching.toLocaleString()}
              </strong>
            </span>
          )}
          {unmappableCount > 0 && (
            <span className="ml-1.5 text-[11px] text-amber-700">
              ({unmappableCount.toLocaleString()} unmappable)
            </span>
          )}
        </div>
        {(loading || listLoading) && (
          <Loader2
            className="w-3.5 h-3.5 animate-spin text-brand-navy shrink-0"
            aria-label="Updating results"
          />
        )}
      </div>

      {/* Scrollable Cards List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {error && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-center space-y-2"
          >
            <AlertCircle className="w-5 h-5 text-rose-600 mx-auto" aria-hidden="true" />
            <p className="text-xs font-semibold text-rose-900">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-rose-300 text-xs font-semibold text-rose-800 hover:bg-rose-100 transition"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {!error && loading && items.length === 0 && (
          <div className="space-y-2" aria-label="Loading property cards">
            {[1, 2, 3, 4, 5].map((n) => (
              <div
                key={n}
                className="h-24 rounded-xl bg-white border border-slate-200 animate-pulse p-3"
              />
            ))}
          </div>
        )}

        {!error && !loading && items.length === 0 && (
          <div className="p-6 rounded-xl bg-white border border-slate-200 text-center space-y-2">
            <MapPin className="w-6 h-6 text-slate-400 mx-auto" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-900">
              No matching Omaha parcels in this area
            </p>
            <p className="text-xs text-slate-600">
              Try zooming out, panning across Omaha, or clearing active filters.
            </p>
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-navy text-white text-xs font-semibold hover:bg-brand-navy-hover transition"
            >
              Reset Filters
            </button>
          </div>
        )}

        {items.map((item) => {
          const isSelected = selectedPropertyId === item.id;
          const spec = SCORE_MARKER_SPECS[item.scoreState];
          const savedEntry = savedStatusMap[item.id];
          const assessed = item.assessmentSummary?.totalAssessedValue;

          return (
            <article
              key={item.id}
              ref={(node) => {
                if (node) cardRefs.current.set(item.id, node);
                else cardRefs.current.delete(item.id);
              }}
              onMouseEnter={() => onHoverCard(item)}
              onMouseLeave={() => onHoverCard(null)}
              data-testid={`map-sidebar-card-${item.parcelId}`}
              className={`rounded-xl bg-white border transition shadow-2xs overflow-hidden ${
                isSelected
                  ? 'border-blue-600 ring-2 ring-blue-600/20 bg-blue-50/20'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              {/* Zillow-Style Lazy Parcel-Centered County Aerial Thumbnail */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => onSelectCard(item)}
                  aria-label={`Preview ${item.address} (PIN ${item.parcelId})`}
                  className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                >
                  <PropertyImageFrame
                    imagery={item.imagery}
                    address={item.address}
                    variant="card"
                    lazy={true}
                  />
                </button>
                <span
                  title={`${spec.label}: ${spec.description}`}
                  className={`absolute top-2 right-2 z-20 inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border shadow-xs tabular-nums ${spec.badgeClass}`}
                >
                  {item.opportunityScoreSummary.status === 'SCORED'
                    ? `${item.opportunityScoreSummary.score}`
                    : spec.shortLabel}
                </span>
              </div>

              <div className="p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectCard(item)}
                    className="text-left min-w-0 flex-1 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-md"
                  >
                    <h3 className="text-xs font-bold text-slate-900 group-hover:text-brand-navy truncate">
                      {item.address}
                    </h3>
                    <p className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
                      PIN {item.parcelId}
                      {item.zip ? ` · ${item.zip}` : ''}
                    </p>
                  </button>
                </div>

                {/* Compact Facts Row */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                  <span>{formatDisplayPropertyType(item.propertyType)}</span>
                  <span className="font-semibold text-slate-800 tabular-nums">
                    {assessed !== null && assessed !== undefined
                      ? `$${assessed.toLocaleString()} assessed`
                      : 'Assessed N/A'}
                  </span>
                  {item.yearBuilt && <span>Built {item.yearBuilt}</span>}
                </div>

                {/* Signal Chips */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.codeEnforcementSummary.hasLatestActiveFeedCase && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[10px] font-semibold">
                      Active Code
                    </span>
                  )}
                  {item.hasTaxSaleRecord && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-semibold">
                      Tax Sale{' '}
                      {item.taxSaleYears.length > 0 ? item.taxSaleYears[0] : ''}
                    </span>
                  )}
                  {item.hasPropertyConditionComplaint && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-medium">
                      311 Report (0 pts)
                    </span>
                  )}
                </div>

                {/* Footer Action Row */}
                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectCard(item)}
                      className="text-[11px] font-semibold text-brand-navy hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
                    >
                      Preview
                    </button>
                    <Link
                      href={`/properties/${encodeURIComponent(item.id)}`}
                      className="inline-flex items-center gap-0.5 text-[11px] font-medium text-slate-600 hover:text-brand-navy"
                    >
                      <span>Profile</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </Link>
                  </div>

                  <QuickSaveButton
                    propertyId={item.id}
                    isAuthenticated={isAuthenticated}
                    initialSaved={Boolean(savedEntry)}
                    initialStatus={savedEntry?.status}
                    returnPath={returnPath}
                    size="compact"
                  />
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {/* Independent Server-Side Pagination Footer */}
      {meta.totalPages > 1 && (
        <nav
          aria-label="Map results pagination"
          className="px-3 py-2 bg-white border-t border-slate-200 flex items-center justify-between gap-2 text-xs shrink-0"
        >
          <button
            type="button"
            disabled={!meta.hasPreviousPage || listLoading}
            onClick={() => onPageChange(meta.page - 1)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold disabled:opacity-40 hover:bg-slate-50 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Prev</span>
          </button>

          <span className="text-[11px] font-medium text-slate-600 tabular-nums">
            Page <strong className="text-slate-900">{meta.page}</strong> of{' '}
            {meta.totalPages.toLocaleString()}
          </span>

          <button
            type="button"
            disabled={!meta.hasNextPage || listLoading}
            onClick={() => onPageChange(meta.page + 1)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold disabled:opacity-40 hover:bg-slate-50 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </nav>
      )}
    </div>
  );
}
