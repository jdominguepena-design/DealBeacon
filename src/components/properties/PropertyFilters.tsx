'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Filter,
  RotateCcw,
  Search,
  Landmark,
  FileQuestion,
  FileWarning,
  History,
  Home,
  AlertOctagon,
} from 'lucide-react';
import { normalizeSearchQuery, SEARCH_DEBOUNCE_MS } from '@/lib/ui-helpers';

interface PropertyFiltersProps {
  currentFilters: {
    query?: string;
    propertyType?: string;
    hasBuilding?: string;
    minYearBuilt?: string;
    maxYearBuilt?: string;
    corporateStatus?: string;
    absenteeStatus?: string;
    hasAuthoritativeAddress?: string;
    hasTaxSaleRecord?: string;
    hasPropertyConditionComplaint?: string;
    codeEnforcementFilter?: string;
    hasLatestActiveFeedVacancy?: string;
    hasLatestActiveFeedDemoOrder?: string;
    hasHistoricalOnlyVacancy?: string;
    hasHistoricalOnlyDemoOrder?: string;
  };
}

export function PropertyFilters({ currentFilters }: PropertyFiltersProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [searchInput, setSearchInput] = useState(currentFilters.query ?? '');
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync local search input when URL filter resets or changes externally
  useEffect(() => {
    setSearchInput(currentFilters.query ?? '');
  }, [currentFilters.query]);

  const updateParam = (key: string, value: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete('page'); // Reset to page 1 on filter modification
    if (value === null || value === '' || value === 'ALL') {
      params.delete(key);
    } else {
      params.set(key, value);
    }
    router.push(`/properties?${params.toString()}`);
  };

  // Debounced search update (380ms) to avoid triggering a DB query on every keystroke
  useEffect(() => {
    const normalizedInput = normalizeSearchQuery(searchInput);
    const normalizedCurrent = normalizeSearchQuery(currentFilters.query);
    if (normalizedInput === normalizedCurrent) return;

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      updateParam('query', normalizedInput);
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput, currentFilters.query]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    updateParam('query', normalizeSearchQuery(searchInput));
  };

  const handleReset = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setSearchInput('');
    router.push('/properties');
  };

  const propertyTypes = [
    'ALL',
    'RESIDENTIAL',
    'COMMERCIAL',
    'TAX_EXEMPT',
    'UTILITY',
    'INDUSTRIAL',
    'MULTI_FAMILY',
    'AGRICULTURAL',
    'CONDOMINIUM',
  ];

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-lg space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Debounced Search bar with explicit Search/Enter submission */}
        <form onSubmit={handleSearchSubmit} className="relative flex items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Search address, Douglas County PIN, or owner name..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="Search address, Douglas County PIN, or owner name"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-4 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 transition"
            />
          </div>
          <button
            type="submit"
            className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition shrink-0"
          >
            Search
          </button>
        </form>

        {/* Quick Filters */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Property Type */}
          <select
            value={currentFilters.propertyType || 'ALL'}
            onChange={(e) => updateParam('propertyType', e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500"
          >
            <option value="ALL">All Property Types</option>
            {propertyTypes.filter((t) => t !== 'ALL').map((t) => (
              <option key={t} value={t}>
                {t.replace('_', ' ')}
              </option>
            ))}
          </select>

          {/* Building Presence */}
          <select
            value={currentFilters.hasBuilding || 'ALL'}
            onChange={(e) => updateParam('hasBuilding', e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500"
          >
            <option value="ALL">All Land & Improvements</option>
            <option value="true">With Improvement / Building</option>
            <option value="false">No building recorded</option>
          </select>

          {/* Absentee Selector */}
          <select
            value={currentFilters.absenteeStatus || 'ALL'}
            onChange={(e) => updateParam('absenteeStatus', e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500"
          >
            <option value="ALL">All Absentee Classifications</option>
            <option value="ABSENTEE">Likely absentee — based on mailing records</option>
            <option value="OWNER_OCCUPIED">Mailing address matches property</option>
            <option value="UNKNOWN">Unconfirmed / Unknown</option>
          </select>

          <button
            onClick={handleReset}
            className="flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
            title="Reset Filters"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Secondary Toggles and Year Range */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-400 mr-1 flex items-center gap-1">
            <Filter className="w-3.5 h-3.5" />
            <span>Ownership Filter:</span>
          </span>

          <button
            onClick={() =>
              updateParam(
                'corporateStatus',
                currentFilters.corporateStatus === 'PROBABLE_CORPORATE_NAME' ? null : 'PROBABLE_CORPORATE_NAME'
              )
            }
            className={`px-3 py-1 rounded-md text-xs font-semibold border transition ${
              currentFilters.corporateStatus === 'PROBABLE_CORPORATE_NAME'
                ? 'bg-amber-950 text-amber-300 border-amber-600'
                : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700'
            }`}
          >
            {currentFilters.corporateStatus === 'PROBABLE_CORPORATE_NAME'
              ? '✓ Probable Corporate / Entity'
              : '+ Probable Corporate / Entity'}
          </button>
        </div>

        {/* Year Built Filter */}
        <div className="flex items-center gap-2 text-slate-400">
          <span className="text-[11px] font-medium">Year Built:</span>
          <input
            type="number"
            placeholder="Min"
            value={currentFilters.minYearBuilt ?? ''}
            onChange={(e) => updateParam('minYearBuilt', e.target.value.trim() ? e.target.value : null)}
            className="w-16 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
          />
          <span>–</span>
          <input
            type="number"
            placeholder="Max"
            value={currentFilters.maxYearBuilt ?? ''}
            onChange={(e) => updateParam('maxYearBuilt', e.target.value.trim() ? e.target.value : null)}
            className="w-16 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
          />
        </div>
      </div>

      {/* Public Record Signal Filters (Tax Sale & 311 Condition Complaints) */}
      <div className="pt-3 border-t border-slate-800/80 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-400 mr-1 flex items-center gap-1">
              <Filter className="w-3.5 h-3.5" />
              <span>Public-Record Signals:</span>
            </span>

            {/* Filter A: Tax-Sale Snapshot */}
            <button
              onClick={() =>
                updateParam(
                  'hasTaxSaleRecord',
                  currentFilters.hasTaxSaleRecord === 'true' ? null : 'true'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.hasTaxSaleRecord === 'true'
                  ? 'bg-amber-950 text-amber-300 border-amber-600 shadow-sm shadow-amber-950/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <Landmark className="w-3.5 h-3.5 text-amber-400" />
              <span>
                {currentFilters.hasTaxSaleRecord === 'true' ? '✓ ' : '+ '}
                Tax-Sale Snapshot
              </span>
            </button>

            {/* Filter B: 311 Property-Condition Complaint (Unverified) */}
            <button
              onClick={() =>
                updateParam(
                  'hasPropertyConditionComplaint',
                  currentFilters.hasPropertyConditionComplaint === 'true' ? null : 'true'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.hasPropertyConditionComplaint === 'true'
                  ? 'bg-sky-950 text-sky-300 border-sky-600 shadow-sm shadow-sky-950/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <FileQuestion className="w-3.5 h-3.5 text-sky-400" />
              <span>
                {currentFilters.hasPropertyConditionComplaint === 'true' ? '✓ ' : '+ '}
                311 Unverified Complaint
              </span>
            </button>

            {/* Filter C: Official Code Enforcement — Latest Active Feed */}
            <button
              onClick={() =>
                updateParam(
                  'codeEnforcementFilter',
                  currentFilters.codeEnforcementFilter === 'LATEST_ACTIVE_FEED'
                    ? null
                    : 'LATEST_ACTIVE_FEED'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.codeEnforcementFilter === 'LATEST_ACTIVE_FEED'
                  ? 'bg-rose-950 text-rose-300 border-rose-600 shadow-sm shadow-rose-950/40'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <FileWarning className="w-3.5 h-3.5 text-rose-400" />
              <span>
                {currentFilters.codeEnforcementFilter === 'LATEST_ACTIVE_FEED' ? '✓ ' : '+ '}
                Code Case (Latest Active Feed)
              </span>
            </button>

            {/* Filter D: Official Code Enforcement — Absent From Latest Active Feed */}
            <button
              onClick={() =>
                updateParam(
                  'codeEnforcementFilter',
                  currentFilters.codeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED'
                    ? null
                    : 'ABSENT_FROM_ACTIVE_FEED'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.codeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED'
                  ? 'bg-amber-950 text-amber-200 border-amber-600'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <History className="w-3.5 h-3.5 text-amber-400" />
              <span>
                {currentFilters.codeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED' ? '✓ ' : '+ '}
                Absent From Active Feed
              </span>
            </button>

            {/* Filter E: Official Code Enforcement — Historical 2024 Extract Only */}
            <button
              onClick={() =>
                updateParam(
                  'codeEnforcementFilter',
                  currentFilters.codeEnforcementFilter === 'HISTORICAL_ONLY'
                    ? null
                    : 'HISTORICAL_ONLY'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.codeEnforcementFilter === 'HISTORICAL_ONLY'
                  ? 'bg-slate-800 text-amber-200 border-amber-600/60'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <History className="w-3.5 h-3.5 text-slate-400" />
              <span>
                {currentFilters.codeEnforcementFilter === 'HISTORICAL_ONLY' ? '✓ ' : '+ '}
                Historical Code Only (2024)
              </span>
            </button>

            {/* Filter F: Active-Feed Vacancy Flag (strictly excludes historical-only vacancy) */}
            <button
              onClick={() =>
                updateParam(
                  'hasLatestActiveFeedVacancy',
                  currentFilters.hasLatestActiveFeedVacancy === 'true' ? null : 'true'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.hasLatestActiveFeedVacancy === 'true'
                  ? 'bg-amber-950 text-amber-300 border-amber-600'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <Home className="w-3.5 h-3.5 text-amber-400" />
              <span>
                {currentFilters.hasLatestActiveFeedVacancy === 'true' ? '✓ ' : '+ '}
                Vacancy Flag (Active Feed)
              </span>
            </button>

            {/* Filter G: Active-Feed Demolition Order (strictly excludes historical-only demo orders) */}
            <button
              onClick={() =>
                updateParam(
                  'hasLatestActiveFeedDemoOrder',
                  currentFilters.hasLatestActiveFeedDemoOrder === 'true' ? null : 'true'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.hasLatestActiveFeedDemoOrder === 'true'
                  ? 'bg-rose-950 text-rose-200 border-rose-500'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <AlertOctagon className="w-3.5 h-3.5 text-rose-400" />
              <span>
                {currentFilters.hasLatestActiveFeedDemoOrder === 'true' ? '✓ ' : '+ '}
                Demo Order (Active Feed)
              </span>
            </button>

            {/* Filter H: Historical-Only Vacancy Evidence (2024 extract only) */}
            <button
              onClick={() =>
                updateParam(
                  'hasHistoricalOnlyVacancy',
                  currentFilters.hasHistoricalOnlyVacancy === 'true' ? null : 'true'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.hasHistoricalOnlyVacancy === 'true'
                  ? 'bg-slate-800 text-slate-100 border-slate-500'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <Home className="w-3.5 h-3.5 text-slate-400" />
              <span>
                {currentFilters.hasHistoricalOnlyVacancy === 'true' ? '✓ ' : '+ '}
                Historical Vacancy (2024 Only)
              </span>
            </button>

            {/* Filter I: Historical-Only Demolition Order Evidence (2024 extract only) */}
            <button
              onClick={() =>
                updateParam(
                  'hasHistoricalOnlyDemoOrder',
                  currentFilters.hasHistoricalOnlyDemoOrder === 'true' ? null : 'true'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border transition ${
                currentFilters.hasHistoricalOnlyDemoOrder === 'true'
                  ? 'bg-slate-800 text-slate-100 border-slate-500'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <AlertOctagon className="w-3.5 h-3.5 text-slate-400" />
              <span>
                {currentFilters.hasHistoricalOnlyDemoOrder === 'true' ? '✓ ' : '+ '}
                Historical Demo Order (2024 Only)
              </span>
            </button>
          </div>

          {/* Active Filter Clear Helper */}
          {(currentFilters.hasTaxSaleRecord === 'true' ||
            currentFilters.hasPropertyConditionComplaint === 'true' ||
            Boolean(currentFilters.codeEnforcementFilter) ||
            currentFilters.hasLatestActiveFeedVacancy === 'true' ||
            currentFilters.hasLatestActiveFeedDemoOrder === 'true' ||
            currentFilters.hasHistoricalOnlyVacancy === 'true' ||
            currentFilters.hasHistoricalOnlyDemoOrder === 'true') && (
            <div className="flex items-center gap-2 text-[11px] text-amber-400">
              <span className="font-semibold">Signal filter(s) active (AND logic)</span>
              <button
                onClick={() => {
                  const params = new URLSearchParams(searchParams.toString());
                  params.delete('hasTaxSaleRecord');
                  params.delete('hasPropertyConditionComplaint');
                  params.delete('codeEnforcementFilter');
                  params.delete('hasLatestActiveFeedVacancy');
                  params.delete('hasLatestActiveFeedDemoOrder');
                  params.delete('hasHistoricalOnlyVacancy');
                  params.delete('hasHistoricalOnlyDemoOrder');
                  params.delete('page');
                  router.push(`/properties?${params.toString()}`);
                }}
                className="text-slate-400 hover:text-white underline transition"
              >
                Clear signals
              </button>
            </div>
          )}
        </div>

        {/* Short Explanatory Notices */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] text-slate-500 pt-1">
          <div>
            <strong className="text-slate-400">Official Code Enforcement:</strong> Separates cases
            in Omaha&apos;s latest imported active snapshot (not verified today) from static 2024
            historical-only records. Active-feed vacancy and demo filters exclude historical-only flags.
          </div>
          <div>
            <strong className="text-slate-400">311 Unverified Complaint:</strong> Citizen request
            classified as potential physical condition — NOT an official municipal code violation.
            Context-only and disputed civic reports are excluded.
          </div>
          <div>
            <strong className="text-slate-400">Tax-Sale Snapshot:</strong> Sourced from Douglas
            County Treasurer annual tax-sale roll. Does not prove current unpaid balance or active
            foreclosure.
          </div>
        </div>
      </div>
    </div>
  );
}
