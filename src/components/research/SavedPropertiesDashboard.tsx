'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bookmark,
  BookmarkX,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileWarning,
  Landmark,
  Loader2,
  Lock,
  MessageSquare,
  RotateCcw,
  Search,
} from 'lucide-react';
import type { LeadStatus, PriorityLevel } from '@/types';
import {
  LEAD_STATUS_LABELS,
  LEAD_STATUS_VALUES,
  MAX_SAVED_EXPORT_ROWS,
  MAX_SAVED_SEARCH_QUERY_LENGTH,
  PRIORITY_LEVEL_LABELS,
  PRIORITY_LEVEL_VALUES,
  type SavedListSortOption,
} from '@/lib/research/constants';
import {
  EXCEL_PIN_IMPORT_NOTE,
  buildSavedExportUrl,
  downloadCsvFromEndpoint,
} from '@/lib/export/client-download';
import type {
  PrivateSavedPropertyRecord,
  SavedPropertiesListResult,
  SavedPropertyListItem,
} from '@/lib/repositories/investor-research-repository';
import {
  clearResearchSyncStore,
  getResearchSyncVersion,
  hasSavedListSyncDiscrepancy,
  recordSavedPropertyMutation,
  subscribeResearchSync,
  useSafeRouterRefresh,
} from '@/lib/research/sync-store';
import { formatDisplayPropertyType } from '@/lib/ui-helpers';
import { SignalScorePill } from '@/components/scoring/SignalScorePill';

export interface SavedPropertiesDashboardProps {
  initialData: SavedPropertiesListResult;
  initialFilters?: {
    status?: LeadStatus | 'ALL';
    priority?: PriorityLevel | 'ALL';
    q?: string;
    sort?: SavedListSortOption;
  };
}

const USD_WHOLE = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

function renderAssessmentSummary(assessment: SavedPropertyListItem['property']['assessment']) {
  if (assessment.valuationState === 'UNMATCHED') {
    return (
      <div className="space-y-0.5">
        <span className="text-xs italic text-slate-500 block">Unmatched</span>
        <span className="text-[10px] text-slate-500 block">Not in snapshot</span>
      </div>
    );
  }
  if (assessment.valuationState === 'ZERO_ASSESSED_OR_EXEMPT') {
    return (
      <div className="space-y-0.5">
        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-300 text-[11px] font-semibold tabular-nums whitespace-nowrap">
          $0 · Exempt
        </span>
        <span className="text-[10px] text-slate-500 block">
          {assessment.assessmentYear ? `${assessment.assessmentYear} statutory roll` : 'Statutory roll'}
        </span>
      </div>
    );
  }
  if (
    assessment.valuationState === 'UNAVAILABLE' ||
    assessment.totalAssessedValue === null
  ) {
    return (
      <div className="space-y-0.5">
        <span className="text-xs italic text-slate-500 block">Unavailable</span>
      </div>
    );
  }
  return (
    <div className="space-y-0.5">
      <div className="text-xs font-bold text-slate-900 tabular-nums whitespace-nowrap">
        {USD_WHOLE.format(assessment.totalAssessedValue)}
      </div>
      <span className="text-[10px] text-slate-500 block leading-tight">
        {assessment.assessmentYear ? `${assessment.assessmentYear} ` : ''}assessed (not market)
      </span>
    </div>
  );
}

export function SavedPropertiesDashboard({
  initialData,
  initialFilters,
}: SavedPropertiesDashboardProps) {
  const [data, setData] = useState<SavedPropertiesListResult>(initialData);
  const [statusFilter, setStatusFilter] = useState<LeadStatus | 'ALL'>(
    initialFilters?.status ?? 'ALL'
  );
  const [priorityFilter, setPriorityFilter] = useState<PriorityLevel | 'ALL'>(
    initialFilters?.priority ?? 'ALL'
  );
  const [searchInput, setSearchInput] = useState(initialFilters?.q ?? '');
  const [appliedSearch, setAppliedSearch] = useState(initialFilters?.q ?? '');
  const [sortBy, setSortBy] = useState<SavedListSortOption>(
    initialFilters?.sort ?? 'updated_desc'
  );
  const [page, setPage] = useState(initialData.meta.page);

  const [loading, setLoading] = useState(false);
  const [mutatingPropertyId, setMutatingPropertyId] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{
    kind: 'success' | 'warning' | 'error';
    text: string;
    authExpired?: boolean;
  } | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
    authExpired?: boolean;
  } | null>(null);

  const safeRefresh = useSafeRouterRefresh();
  const fetchSeqRef = useRef(0);
  const inFlightMutationRef = useRef(false);
  const exportInFlightRef = useRef(false);
  const lastSyncedVersionRef = useRef<number>(getResearchSyncVersion());
  const latestQueryRef = useRef({
    status: initialFilters?.status ?? ('ALL' as LeadStatus | 'ALL'),
    priority: initialFilters?.priority ?? ('ALL' as PriorityLevel | 'ALL'),
    q: initialFilters?.q ?? '',
    sort: initialFilters?.sort ?? ('updated_desc' as SavedListSortOption),
    page: initialData.meta.page,
  });

  useEffect(() => {
    latestQueryRef.current = {
      status: statusFilter,
      priority: priorityFilter,
      q: appliedSearch,
      sort: sortBy,
      page,
    };
  }, [statusFilter, priorityFilter, appliedSearch, sortBy, page]);

  const fetchSavedList = useCallback(
    async (
      opts: {
        status: LeadStatus | 'ALL';
        priority: PriorityLevel | 'ALL';
        q: string;
        sort: SavedListSortOption;
        page: number;
      },
      fetchOptions?: { syncBrowserUrl?: boolean }
    ): Promise<boolean> => {
      const seq = ++fetchSeqRef.current;
      const syncBrowserUrl = fetchOptions?.syncBrowserUrl ?? true;
      setLoading(true);
      try {
        const qs = new URLSearchParams();
        if (opts.status !== 'ALL') qs.set('status', opts.status);
        if (opts.priority !== 'ALL') qs.set('priority', opts.priority);
        if (opts.q.trim()) qs.set('q', opts.q.trim());
        if (opts.sort !== 'updated_desc') qs.set('sort', opts.sort);
        if (opts.page > 1) qs.set('page', String(opts.page));

        const queryStr = qs.toString();
        const url = queryStr ? `/api/saved?${queryStr}` : '/api/saved';
        const res = await fetch(url, { cache: 'no-store' });

        if (seq !== fetchSeqRef.current) return false;

        if (res.status === 401) {
          clearResearchSyncStore();
          setFeedback({
            kind: 'error',
            text: 'Your session expired. Please sign in again to view your saved properties.',
            authExpired: true,
          });
          return false;
        }
        if (res.status === 429) {
          const retryAfter = res.headers.get('retry-after');
          setFeedback({
            kind: 'error',
            text: retryAfter
              ? `Too many requests. Please wait ${retryAfter} seconds and try again.`
              : 'Too many requests. Please wait a moment and try again.',
          });
          return false;
        }
        if (!res.ok) {
          let msg = 'Could not refresh saved properties.';
          try {
            const errJson = (await res.json()) as { error?: string };
            if (errJson.error) msg = errJson.error;
          } catch {
            // fallback
          }
          setFeedback({ kind: 'error', text: msg });
          return false;
        }

        const nextData = (await res.json()) as SavedPropertiesListResult;
        if (seq !== fetchSeqRef.current) return false;

        setData(nextData);
        setPage(nextData.meta.page);
        lastSyncedVersionRef.current = getResearchSyncVersion();

        // Keep browser URL cleanly synced without full page reload
        if (syncBrowserUrl && typeof window !== 'undefined') {
          const nextBrowserUrl = queryStr ? `/saved?${queryStr}` : '/saved';
          window.history.replaceState(null, '', nextBrowserUrl);
        }
        return true;
      } catch {
        if (seq === fetchSeqRef.current) {
          setFeedback({ kind: 'error', text: 'Network error loading saved properties.' });
        }
        return false;
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  // Reconcile fresh server props without clobbering active client mutations or overwriting
  // newer in-tab mutations; re-fetch once only if a cached snapshot contradicts the sync store.
  useEffect(() => {
    if (inFlightMutationRef.current) return;

    const currentQuery = latestQueryRef.current;
    if (
      hasSavedListSyncDiscrepancy(initialData.items, {
        status: currentQuery.status,
        priority: currentQuery.priority,
        q: currentQuery.q,
        page: initialData.meta.page,
      })
    ) {
      lastSyncedVersionRef.current = getResearchSyncVersion();
      void fetchSavedList(currentQuery, { syncBrowserUrl: false });
      return;
    }

    setData(initialData);
    setPage(initialData.meta.page);
    lastSyncedVersionRef.current = getResearchSyncVersion();
  }, [initialData, fetchSavedList]);

  // Listen to cross-component mutations, bfcache pageshow, and browser Back/Forward popstate.
  useEffect(() => {
    const revalidateIfStale = () => {
      if (inFlightMutationRef.current) return;
      const currentVersion = getResearchSyncVersion();
      if (currentVersion > lastSyncedVersionRef.current) {
        lastSyncedVersionRef.current = currentVersion;
        void fetchSavedList(latestQueryRef.current, { syncBrowserUrl: false });
      }
    };

    const unsubscribe = subscribeResearchSync(revalidateIfStale);

    const handlePageShow = (event: PageTransitionEvent) => {
      if (inFlightMutationRef.current) return;
      if (event.persisted || getResearchSyncVersion() > lastSyncedVersionRef.current) {
        lastSyncedVersionRef.current = getResearchSyncVersion();
        void fetchSavedList(latestQueryRef.current, { syncBrowserUrl: false });
      }
    };

    const handlePopState = () => {
      revalidateIfStale();
    };

    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('popstate', handlePopState);
    return () => {
      unsubscribe();
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [fetchSavedList]);

  const handleStatusTab = (nextStatus: LeadStatus | 'ALL') => {
    setStatusFilter(nextStatus);
    setFeedback(null);
    void fetchSavedList({
      status: nextStatus,
      priority: priorityFilter,
      q: appliedSearch,
      sort: sortBy,
      page: 1,
    });
  };

  const handlePriorityChange = (nextPriority: PriorityLevel | 'ALL') => {
    setPriorityFilter(nextPriority);
    setFeedback(null);
    void fetchSavedList({
      status: statusFilter,
      priority: nextPriority,
      q: appliedSearch,
      sort: sortBy,
      page: 1,
    });
  };

  const handleSortChange = (nextSort: SavedListSortOption) => {
    setSortBy(nextSort);
    setFeedback(null);
    void fetchSavedList({
      status: statusFilter,
      priority: priorityFilter,
      q: appliedSearch,
      sort: nextSort,
      page: 1,
    });
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchInput.trim();
    if (trimmed.length > MAX_SAVED_SEARCH_QUERY_LENGTH) {
      setFeedback({
        kind: 'error',
        text: `Search query must be ${MAX_SAVED_SEARCH_QUERY_LENGTH} characters or fewer.`,
      });
      return;
    }
    setAppliedSearch(trimmed);
    setFeedback(null);
    void fetchSavedList({
      status: statusFilter,
      priority: priorityFilter,
      q: trimmed,
      sort: sortBy,
      page: 1,
    });
  };

  const handleClearFilters = () => {
    setStatusFilter('ALL');
    setPriorityFilter('ALL');
    setSearchInput('');
    setAppliedSearch('');
    setSortBy('updated_desc');
    setFeedback(null);
    void fetchSavedList({
      status: 'ALL',
      priority: 'ALL',
      q: '',
      sort: 'updated_desc',
      page: 1,
    });
  };

  const handleInlineUpdate = async (
    propertyId: string,
    field: 'status' | 'priority',
    value: LeadStatus | PriorityLevel
  ) => {
    if (inFlightMutationRef.current || mutatingPropertyId) return;
    inFlightMutationRef.current = true;
    setMutatingPropertyId(propertyId);
    setFeedback(null);

    try {
      const payload = field === 'status' ? { status: value } : { priority: value };
      const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/save`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        clearResearchSyncStore();
        setFeedback({
          kind: 'error',
          text: 'Your session expired. Sign in again to update saved properties.',
          authExpired: true,
        });
        return;
      }
      if (res.status === 429) {
        const retryAfter = res.headers.get('retry-after');
        setFeedback({
          kind: 'error',
          text: retryAfter
            ? `Too many updates. Please wait ${retryAfter} seconds.`
            : 'Too many updates. Please wait a moment.',
        });
        return;
      }
      if (!res.ok) {
        setFeedback({ kind: 'error', text: `Could not update ${field}.` });
        return;
      }

      const json = (await res.json()) as { saved?: PrivateSavedPropertyRecord };
      if (json.saved) {
        lastSyncedVersionRef.current = recordSavedPropertyMutation(propertyId, {
          isSaved: true,
          savedRecord: json.saved,
        });
      }
      safeRefresh();

      const refreshed = await fetchSavedList(
        {
          status: statusFilter,
          priority: priorityFilter,
          q: appliedSearch,
          sort: sortBy,
          page,
        },
        { syncBrowserUrl: false }
      );
      if (refreshed) {
        setFeedback({
          kind: 'success',
          text: field === 'status' ? 'Lead status updated.' : 'Priority updated.',
        });
      }
    } catch {
      setFeedback({ kind: 'error', text: `Network error updating ${field}.` });
    } finally {
      inFlightMutationRef.current = false;
      setMutatingPropertyId(null);
    }
  };

  const handleUnsave = async (item: SavedPropertyListItem) => {
    if (inFlightMutationRef.current || mutatingPropertyId) return;
    inFlightMutationRef.current = true;
    setMutatingPropertyId(item.propertyId);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/properties/${encodeURIComponent(item.propertyId)}/save`,
        { method: 'DELETE' }
      );
      if (res.status === 401) {
        clearResearchSyncStore();
        setFeedback({
          kind: 'error',
          text: 'Your session expired. Sign in again to manage saved properties.',
          authExpired: true,
        });
        return;
      }
      if (res.status === 429) {
        const retryAfter = res.headers.get('retry-after');
        setFeedback({
          kind: 'error',
          text: retryAfter
            ? `Too many requests. Please wait ${retryAfter} seconds.`
            : 'Too many requests. Please wait a moment.',
        });
        return;
      }
      if (!res.ok) {
        setFeedback({ kind: 'error', text: 'Could not remove property from saved list.' });
        return;
      }

      lastSyncedVersionRef.current = recordSavedPropertyMutation(item.propertyId, {
        isSaved: false,
        savedRecord: null,
      });
      safeRefresh();

      const nextPage = data.items.length === 1 && page > 1 ? page - 1 : page;
      const refreshed = await fetchSavedList({
        status: statusFilter,
        priority: priorityFilter,
        q: appliedSearch,
        sort: sortBy,
        page: nextPage,
      });
      if (refreshed) {
        setFeedback({
          kind: 'success',
          text:
            item.noteCount > 0
              ? 'Property removed from saved list. Your private notes remain preserved on the property profile.'
              : 'Property removed from saved list.',
        });
      }
    } catch {
      setFeedback({ kind: 'error', text: 'Network error removing saved property.' });
    } finally {
      inFlightMutationRef.current = false;
      setMutatingPropertyId(null);
    }
  };

  const savedExportUrl = buildSavedExportUrl({
    status: statusFilter,
    priority: priorityFilter,
    q: appliedSearch,
    sort: sortBy,
  });

  const handleExportSavedCsv = async () => {
    if (exportInFlightRef.current || exportingCsv || data.meta.totalRecords === 0) {
      return;
    }

    exportInFlightRef.current = true;
    setExportingCsv(true);
    setExportFeedback(null);

    try {
      const result = await downloadCsvFromEndpoint(savedExportUrl, {
        fallbackFilename: 'dealbeacon-saved-properties.csv',
      });

      if (!result.ok) {
        if (result.kind === 'auth_expired') {
          clearResearchSyncStore();
          setExportFeedback({
            kind: 'error',
            text: result.message,
            authExpired: true,
          });
          return;
        }
        setExportFeedback({
          kind: 'error',
          text: result.message,
        });
        return;
      }

      const { rowCount, totalMatches, truncated, filename } = result.meta;
      const exportedDisplay =
        rowCount !== null ? rowCount.toLocaleString() : data.meta.totalRecords.toLocaleString();
      const totalDisplay =
        totalMatches !== null
          ? totalMatches.toLocaleString()
          : data.meta.totalRecords.toLocaleString();

      if (truncated) {
        setExportFeedback({
          kind: 'warning',
          text: `Exported ${exportedDisplay} of ${totalDisplay} matching saved properties to ${filename} (capped at ${MAX_SAVED_EXPORT_ROWS.toLocaleString()} rows). Private note content is excluded.`,
        });
      } else {
        setExportFeedback({
          kind: 'success',
          text: `Exported ${exportedDisplay} saved ${
            rowCount === 1 ? 'property' : 'properties'
          } to ${filename} (private note content excluded; note counts included).`,
        });
      }
    } finally {
      exportInFlightRef.current = false;
      setExportingCsv(false);
    }
  };

  const hasActiveFilters =
    statusFilter !== 'ALL' ||
    priorityFilter !== 'ALL' ||
    appliedSearch.length > 0 ||
    sortBy !== 'updated_desc';

  return (
    <div className="space-y-5">
      {/* Private Workspace Separation Banner & Saved CSV Export Control */}
      <div className="rounded-xl bg-white border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.03)] divide-y divide-slate-200/80">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-start sm:items-center gap-2 text-xs text-slate-700">
            <Lock className="w-4 h-4 text-brand-navy shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
            <span>
              <strong className="text-slate-900">Private Investor Workspace</strong> — Lead statuses, priorities, and notes are visible only to your account and are separate from official Douglas County public records.
            </span>
          </div>
          <Link
            href="/properties"
            className="inline-flex items-center gap-1 text-xs font-semibold text-brand-navy hover:underline whitespace-nowrap shrink-0"
          >
            <span>Browse Directory</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </div>

        <div className="px-4 py-3 space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs font-semibold text-slate-900">
                Export Saved Properties{' '}
                <span className="font-normal text-slate-500">
                  (up to {MAX_SAVED_EXPORT_ROWS.toLocaleString()} saved properties)
                </span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Exports your current filtered and sorted saved list with lead status, priority, and note counts.{' '}
                <strong className="font-medium text-slate-800">
                  Private note content is excluded.
                </strong>
              </p>
            </div>

            <button
              type="button"
              disabled={exportingCsv || data.meta.totalRecords === 0}
              data-export-url={savedExportUrl}
              onClick={handleExportSavedCsv}
              className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-brand-navy border border-slate-300 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 self-start sm:self-center"
            >
              {exportingCsv ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                  <span>Exporting CSV...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Export CSV</span>
                </>
              )}
            </button>
          </div>

          <p className="text-[11px] text-slate-500 leading-snug">
            {EXCEL_PIN_IMPORT_NOTE}
          </p>

          {exportFeedback && (
            <div
              role={exportFeedback.kind === 'error' ? 'alert' : 'status'}
              aria-live={exportFeedback.kind === 'error' ? 'assertive' : 'polite'}
              className={`flex items-start gap-2 px-3 py-2 rounded-lg border text-xs ${
                exportFeedback.kind === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : exportFeedback.kind === 'warning'
                  ? 'bg-amber-50 border-amber-200 text-amber-950'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              {exportFeedback.kind === 'error' ? (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
              ) : exportFeedback.kind === 'warning' ? (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
              )}
              <div className="space-y-1 min-w-0">
                <p className="leading-snug">{exportFeedback.text}</p>
                {exportFeedback.authExpired && (
                  <Link
                    href="/login?next=/saved"
                    className="inline-flex items-center font-semibold text-brand-navy underline"
                  >
                    Sign in again
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Lead Status Funnel Filter Strip */}
      <div
        role="group"
        aria-label="Filter saved properties by lead status"
        className="flex flex-wrap items-center gap-1.5"
      >
        <button
          type="button"
          aria-pressed={statusFilter === 'ALL'}
          onClick={() => handleStatusTab('ALL')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
            statusFilter === 'ALL'
              ? 'bg-brand-navy text-white border-brand-navy shadow-2xs'
              : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
          }`}
        >
          <span>All Saved</span>
          <span
            className={`px-1.5 py-0.2 rounded-full text-[10px] tabular-nums ${
              statusFilter === 'ALL'
                ? 'bg-white/20 text-white'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            {data.totalSavedCount}
          </span>
        </button>

        {LEAD_STATUS_VALUES.map((st) => {
          const count = data.statusCounts[st] ?? 0;
          const active = statusFilter === st;
          return (
            <button
              key={st}
              type="button"
              aria-pressed={active}
              onClick={() => handleStatusTab(st)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                active
                  ? 'bg-brand-navy text-white border-brand-navy font-semibold shadow-2xs'
                  : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
              }`}
            >
              <span>{LEAD_STATUS_LABELS[st]}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] tabular-nums ${
                  active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Search, Priority & Sort Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 flex-1 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Search saved properties by address or PIN"
              maxLength={MAX_SAVED_SEARCH_QUERY_LENGTH}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search saved address or 10-digit PIN..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center min-h-[38px] px-3.5 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition shrink-0 disabled:opacity-60"
          >
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <span className="font-medium">Priority:</span>
            <select
              aria-label="Filter by priority"
              value={priorityFilter}
              onChange={(e) =>
                handlePriorityChange(e.target.value as PriorityLevel | 'ALL')
              }
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="ALL">All Priorities</option>
              {PRIORITY_LEVEL_VALUES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LEVEL_LABELS[p]}
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <span className="font-medium">Sort:</span>
            <select
              aria-label="Sort saved properties"
              value={sortBy}
              onChange={(e) => handleSortChange(e.target.value as SavedListSortOption)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="updated_desc">Recently Updated</option>
              <option value="created_desc">Recently Saved</option>
              <option value="assessed_desc">Assessed Value (High → Low)</option>
            </select>
          </label>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleClearFilters}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs ${
            feedback.kind === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          {feedback.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
          )}
          <div className="space-y-1">
            <p>{feedback.text}</p>
            {feedback.authExpired && (
              <Link
                href="/login?next=/saved"
                className="inline-flex items-center font-semibold text-brand-navy underline"
              >
                Sign in again
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Loading Indicator */}
      {loading && (
        <div className="flex items-center gap-2 text-xs text-slate-600 px-1" aria-live="polite">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-navy" aria-hidden="true" />
          <span>Updating saved list...</span>
        </div>
      )}

      {/* Empty States */}
      {data.items.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 sm:p-10 text-center space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto text-brand-navy">
            <Bookmark className="w-5 h-5" aria-hidden="true" />
          </div>
          {data.totalSavedCount === 0 ? (
            <>
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                  No Saved Properties Yet
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 max-w-md mx-auto leading-relaxed">
                  Bookmark Omaha parcels directly from the property directory or any property profile to track lead status, priority, and private research notes here.
                </p>
              </div>
              <div className="flex flex-col items-center gap-3 pt-1">
                <Link
                  href="/properties"
                  className="inline-flex items-center justify-center gap-2 min-h-[42px] px-5 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-xs sm:text-sm transition shadow-xs"
                >
                  <span>Explore Omaha Property Directory</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </Link>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href="/properties?codeEnforcementFilter=LATEST_ACTIVE_FEED"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50/70 hover:bg-rose-50 text-rose-800 border border-rose-200 text-xs font-medium transition"
                  >
                    <FileWarning className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Code Cases (Latest Active Feed)</span>
                  </Link>
                  <Link
                    href="/properties?hasTaxSaleRecord=true"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50/80 hover:bg-amber-50 text-amber-900 border border-amber-200 text-xs font-medium transition"
                  >
                    <Landmark className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Annual Tax-Sale Snapshots</span>
                  </Link>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                  No Saved Properties Match Your Current Filters
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 max-w-md mx-auto">
                  You have {data.totalSavedCount.toLocaleString()} saved{' '}
                  {data.totalSavedCount === 1 ? 'property' : 'properties'} overall. Clear or adjust your filters to see them.
                </p>
              </div>
              <button
                type="button"
                onClick={handleClearFilters}
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Clear all filters</span>
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          {/* Desktop Table (md+) */}
          <div className="hidden md:block bg-white border border-slate-200 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    <th className="py-3 px-3.5">Property</th>
                    <th className="py-3 px-3">Assessment &amp; Owner</th>
                    <th className="py-3 px-3">Lead Stage &amp; Priority</th>
                    <th className="py-3 px-3">Private Notes</th>
                    <th className="py-3 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80 text-xs">
                  {data.items.map((item) => {
                    const busy = mutatingPropertyId === item.propertyId;
                    const p = item.property;
                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-slate-50/70 transition-colors"
                      >
                        <td className="py-3 px-3.5 align-top max-w-[260px]">
                          <div className="space-y-1">
                            <Link
                              href={`/properties/${p.id}`}
                              className={`font-semibold text-sm leading-snug block break-words hover:underline ${
                                p.hasAuthoritativeAddress
                                  ? 'text-brand-navy hover:text-blue-700'
                                  : 'text-slate-600 italic'
                              }`}
                            >
                              {p.hasAuthoritativeAddress ? p.address : 'Address not assigned'}
                            </Link>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                              <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200 text-slate-700">
                                PIN {p.parcelId}
                              </span>
                              <span>
                                {p.city}, {p.state} {p.zip || ''}
                              </span>
                            </div>
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-medium">
                              {formatDisplayPropertyType(p.propertyType)}
                            </span>
                            {p.opportunityScoreSummary && (
                              <div className="pt-1 border-t border-slate-100 space-y-0.5">
                                <span className="text-[10px] uppercase font-semibold tracking-wider text-slate-400 block">
                                  Public Signal Score
                                </span>
                                <SignalScorePill
                                  summary={p.opportunityScoreSummary}
                                  compact
                                />
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3 align-top max-w-[210px]">
                          <div className="space-y-1.5">
                            {renderAssessmentSummary(p.assessment)}
                            <p className="text-[11px] text-slate-600 break-words leading-snug">
                              {p.ownerName || 'Owner unlisted'}
                            </p>
                          </div>
                        </td>

                        <td className="py-3 px-3 align-top">
                          <div className="flex flex-col gap-1.5 max-w-[160px]">
                            <select
                              aria-label={`Lead status for ${p.address}`}
                              value={item.status}
                              disabled={busy}
                              onChange={(e) =>
                                handleInlineUpdate(
                                  item.propertyId,
                                  'status',
                                  e.target.value as LeadStatus
                                )
                              }
                              className="px-2 py-1 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-60"
                            >
                              {LEAD_STATUS_VALUES.map((st) => (
                                <option key={st} value={st}>
                                  {LEAD_STATUS_LABELS[st]}
                                </option>
                              ))}
                            </select>

                            <select
                              aria-label={`Priority for ${p.address}`}
                              value={item.priority}
                              disabled={busy}
                              onChange={(e) =>
                                handleInlineUpdate(
                                  item.propertyId,
                                  'priority',
                                  e.target.value as PriorityLevel
                                )
                              }
                              className="px-2 py-1 rounded-md border border-slate-300 bg-white text-[11px] font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-60"
                            >
                              {PRIORITY_LEVEL_VALUES.map((pr) => (
                                <option key={pr} value={pr}>
                                  Priority: {PRIORITY_LEVEL_LABELS[pr]}
                                </option>
                              ))}
                            </select>
                          </div>
                        </td>

                        <td className="py-3 px-3 align-top max-w-[240px]">
                          <div className="space-y-1">
                            <Link
                              href={`/properties/${p.id}#private-research`}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-navy hover:underline"
                            >
                              <MessageSquare className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>
                                {item.noteCount}{' '}
                                {item.noteCount === 1 ? 'note' : 'notes'}
                              </span>
                            </Link>
                            {item.latestNotePreview ? (
                              <p className="text-[11px] text-slate-600 line-clamp-2 whitespace-pre-wrap break-words">
                                {item.latestNotePreview}
                              </p>
                            ) : (
                              <p className="text-[11px] text-slate-400 italic">No notes yet</p>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3.5 align-top text-right whitespace-nowrap">
                          <div className="inline-flex flex-col items-end gap-1.5">
                            <Link
                              href={`/properties/${p.id}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-brand-navy border border-slate-300 text-xs font-semibold transition"
                            >
                              <span>View Profile</span>
                            </Link>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleUnsave(item)}
                              title="Remove from saved list (private notes remain preserved)"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-slate-600 hover:text-rose-700 hover:bg-rose-50 transition disabled:opacity-50"
                            >
                              <BookmarkX className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Unsave</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Saved Cards (<md) */}
          <div className="md:hidden space-y-3" aria-label="Saved Properties List">
            {data.items.map((item) => {
              const busy = mutatingPropertyId === item.propertyId;
              const p = item.property;
              return (
                <article
                  key={item.id}
                  className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        href={`/properties/${p.id}`}
                        className={`text-sm font-semibold leading-snug break-words min-w-0 hover:underline ${
                          p.hasAuthoritativeAddress
                            ? 'text-brand-navy'
                            : 'text-slate-600 italic'
                        }`}
                      >
                        {p.hasAuthoritativeAddress ? p.address : 'Address not assigned'}
                      </Link>
                      <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-medium shrink-0">
                        {formatDisplayPropertyType(p.propertyType)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                      <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                        PIN {p.parcelId}
                      </span>
                      <span>
                        {p.city}, {p.state} {p.zip || ''}
                      </span>
                    </div>
                    {p.opportunityScoreSummary && (
                      <div className="pt-1 space-y-0.5">
                        <span className="text-[10px] uppercase font-semibold tracking-wider text-slate-400 block">
                          Public Signal Score
                        </span>
                        <SignalScorePill
                          summary={p.opportunityScoreSummary}
                          compact
                        />
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs">
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                        Assessed (Not Market)
                      </span>
                      {renderAssessmentSummary(p.assessment)}
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                        County Owner
                      </span>
                      <p className="text-xs font-medium text-slate-800 break-words leading-snug mt-0.5">
                        {p.ownerName || 'Unlisted'}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label
                        htmlFor={`saved-mobile-status-${item.id}`}
                        className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500"
                      >
                        Lead Status
                      </label>
                      <select
                        id={`saved-mobile-status-${item.id}`}
                        aria-label={`Lead status for ${p.address}`}
                        value={item.status}
                        disabled={busy}
                        onChange={(e) =>
                          handleInlineUpdate(
                            item.propertyId,
                            'status',
                            e.target.value as LeadStatus
                          )
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        {LEAD_STATUS_VALUES.map((st) => (
                          <option key={st} value={st}>
                            {LEAD_STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor={`saved-mobile-priority-${item.id}`}
                        className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500"
                      >
                        Priority
                      </label>
                      <select
                        id={`saved-mobile-priority-${item.id}`}
                        aria-label={`Priority for ${p.address}`}
                        value={item.priority}
                        disabled={busy}
                        onChange={(e) =>
                          handleInlineUpdate(
                            item.propertyId,
                            'priority',
                            e.target.value as PriorityLevel
                          )
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        {PRIORITY_LEVEL_VALUES.map((pr) => (
                          <option key={pr} value={pr}>
                            {PRIORITY_LEVEL_LABELS[pr]}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="p-2.5 rounded-lg bg-blue-50/40 border border-slate-200/80 space-y-1">
                    <Link
                      href={`/properties/${p.id}#private-research`}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-navy hover:underline"
                    >
                      <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {item.noteCount} private {item.noteCount === 1 ? 'note' : 'notes'}
                      </span>
                    </Link>
                    {item.latestNotePreview && (
                      <p className="text-[11px] text-slate-700 whitespace-pre-wrap break-words line-clamp-2">
                        {item.latestNotePreview}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/80">
                    <Link
                      href={`/properties/${p.id}`}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition"
                    >
                      <span>View Profile</span>
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </Link>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleUnsave(item)}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg bg-white hover:bg-rose-50 text-slate-700 hover:text-rose-700 border border-slate-300 text-xs font-semibold transition disabled:opacity-50"
                    >
                      <BookmarkX className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Unsave</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Pagination */}
          {data.meta.totalPages > 1 && (
            <nav
              aria-label="Saved properties pagination"
              className="flex items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3 text-xs"
            >
              <span className="text-slate-600 tabular-nums">
                Page <strong className="text-slate-900">{data.meta.page}</strong> of{' '}
                <strong className="text-slate-900">{data.meta.totalPages}</strong> (
                {data.meta.totalRecords.toLocaleString()} matching)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!data.meta.hasPreviousPage || loading}
                  onClick={() =>
                    void fetchSavedList({
                      status: statusFilter,
                      priority: priorityFilter,
                      q: appliedSearch,
                      sort: sortBy,
                      page: data.meta.page - 1,
                    })
                  }
                  className="inline-flex items-center gap-1 min-h-[34px] px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 font-semibold disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={!data.meta.hasNextPage || loading}
                  onClick={() =>
                    void fetchSavedList({
                      status: statusFilter,
                      priority: priorityFilter,
                      q: appliedSearch,
                      sort: sortBy,
                      page: data.meta.page + 1,
                    })
                  }
                  className="inline-flex items-center gap-1 min-h-[34px] px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 font-semibold disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
