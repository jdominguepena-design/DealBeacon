'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  RotateCcw,
  Search,
  SlidersHorizontal,
  Table as TableIcon,
  X,
} from 'lucide-react';
import {
  DISCOVERY_SORT_OPTIONS,
  OMAHA_SCHOOL_DISTRICTS,
  SCORE_TIER_FILTER_OPTIONS,
  TRANSFER_TENURE_PRESETS,
  VALID_OMAHA_ZIP_CODES,
} from '@/lib/properties/discovery-constants';
import {
  buildTableUrlFromMapState,
  countActiveMapFilters,
  type MapExplorerUrlState,
} from '@/lib/map/url-state';
import {
  getOmahaNeighborhoodBySlug,
  OMAHA_NEIGHBORHOOD_OPTIONS,
} from '@/lib/map/neighborhoods';

export interface MapFilterBarProps {
  state: MapExplorerUrlState;
  onUpdateFilters: (patch: Partial<MapExplorerUrlState>) => void;
  onSelectNeighborhood?: (slug: string | undefined) => void;
  onResetFilters: () => void;
}

export function MapFilterBar({
  state,
  onUpdateFilters,
  onSelectNeighborhood,
  onResetFilters,
}: MapFilterBarProps) {
  const [searchText, setSearchText] = useState(state.query ?? '');
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Sync local search input only when external URL state resets or changes externally
  useEffect(() => {
    setSearchText(state.query ?? '');
  }, [state.query]);

  const activeFilterCount = countActiveMapFilters(state);
  const tableViewHref = buildTableUrlFromMapState(state);
  const activeNeighborhood = getOmahaNeighborhoodBySlug(state.neighborhood);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateFilters({ query: searchText.trim() || undefined, page: '1' });
  };

  return (
    <div className="bg-white border-b border-slate-200 px-3 py-2.5 space-y-2 shrink-0">
      {/* Search + View Switcher Row */}
      <div className="flex items-center gap-1.5 min-w-0">
        <form onSubmit={handleSearchSubmit} className="relative flex-1 min-w-0">
          <Search
            className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Address, PIN, or owner…"
            aria-label="Search Omaha properties by address, PIN, or owner"
            className="w-full pl-8 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
          />
          {searchText && (
            <button
              type="button"
              onClick={() => {
                setSearchText('');
                onUpdateFilters({ query: undefined, page: '1' });
              }}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </form>

        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          aria-expanded={drawerOpen}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
            drawerOpen || activeFilterCount > 0
              ? 'bg-blue-50 text-brand-navy border-blue-300'
              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Filters</span>
          {activeFilterCount > 0 && (
            <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-brand-navy text-white text-[10px] font-bold">
              {activeFilterCount}
            </span>
          )}
        </button>

        <Link
          href={tableViewHref}
          title="Switch to full Omaha Property Directory table with active filters preserved"
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white hover:bg-slate-50 text-slate-700 hover:text-brand-navy border border-slate-300 transition whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <TableIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Table</span>
        </Link>
      </div>

      {/* Quick Filters & Sort Row */}
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label="Filter by Opportunity Score tier"
          value={state.scoreTier ?? ''}
          onChange={(e) =>
            onUpdateFilters({ scoreTier: e.target.value || undefined, page: '1' })
          }
          className="px-2 py-1 text-[11px] font-medium rounded-md border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
        >
          <option value="">All Signal Tiers</option>
          {SCORE_TIER_FILTER_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.shortLabel}
            </option>
          ))}
        </select>

        <select
          aria-label="Sort Omaha properties"
          value={state.sortBy || 'score_desc'}
          onChange={(e) =>
            onUpdateFilters({ sortBy: e.target.value || 'score_desc', page: '1' })
          }
          className="flex-1 min-w-[140px] px-2 py-1 text-[11px] font-medium rounded-md border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
        >
          {DISCOVERY_SORT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              Sort: {opt.label}
            </option>
          ))}
        </select>

        {activeFilterCount > 0 && (
          <button
            type="button"
            onClick={() => {
              setSearchText('');
              onResetFilters();
            }}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:text-rose-800 hover:bg-rose-50 rounded-md transition"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            <span>Reset</span>
          </button>
        )}
      </div>

      {/* Expandable Full Filter Panel */}
      {drawerOpen && (
        <div
          className="pt-2.5 mt-1 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs max-h-[45vh] overflow-y-auto pr-0.5"
          aria-label="Advanced Map Filters"
        >
          {/* Code Enforcement */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Code Enforcement
            </label>
            <select
              value={state.codeEnforcementFilter ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  codeEnforcementFilter: e.target.value || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">Any Code Status</option>
              <option value="LATEST_ACTIVE_FEED">Latest Active Feed</option>
              <option value="HISTORICAL_ONLY">Historical Baseline Only</option>
              <option value="ANY_CODE_CASE">Any Verified Code Case</option>
            </select>
          </div>

          {/* Historical Tax Sales */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Historical Tax Sales
            </label>
            <select
              value={state.hasTaxSaleRecord ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  hasTaxSaleRecord: e.target.value || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">Any Tax-Sale History</option>
              <option value="true">Has Tax-Sale Snapshot Record</option>
              <option value="false">No Tax-Sale Record</option>
            </select>
          </div>

          {/* Absentee Ownership */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Absentee Ownership
            </label>
            <select
              value={state.absenteeStatus ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  absenteeStatus: e.target.value || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">Any Occupancy</option>
              <option value="ABSENTEE">Likely Absentee</option>
              <option value="OWNER_OCCUPIED">Likely Owner-Occupied</option>
              <option value="UNKNOWN">Unknown</option>
            </select>
          </div>

          {/* Out-of-State Mailing */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Owner Mailing State
            </label>
            <select
              value={state.outOfStateStatus ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  outOfStateStatus: e.target.value || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">Any State</option>
              <option value="OUT_OF_STATE">Out-of-State Owner</option>
              <option value="IN_STATE">In-State (NE)</option>
              <option value="UNKNOWN">Unknown</option>
            </select>
          </div>

          {/* Authoritative Omaha ZIP */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Omaha ZIP Code
            </label>
            <select
              value={state.zip ?? ''}
              onChange={(e) =>
                onUpdateFilters({ zip: e.target.value || undefined, page: '1' })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">All Omaha ZIPs</option>
              {VALID_OMAHA_ZIP_CODES.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </div>

          {/* Verified City of Omaha Registered Neighborhood Association */}
          <div className="space-y-1 sm:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-700">
              Omaha Neighborhood Association ({OMAHA_NEIGHBORHOOD_OPTIONS.length} Official)
            </label>
            <select
              aria-label="Filter by verified City of Omaha neighborhood association"
              data-testid="neighborhood-filter-select"
              value={state.neighborhood ?? ''}
              onChange={(e) => {
                const nextSlug = e.target.value || undefined;
                if (onSelectNeighborhood) {
                  onSelectNeighborhood(nextSlug);
                } else {
                  onUpdateFilters({ neighborhood: nextSlug, page: '1' });
                }
              }}
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">All Omaha Areas</option>
              {OMAHA_NEIGHBORHOOD_OPTIONS.map((nb) => (
                <option key={nb.slug} value={nb.slug}>
                  {nb.name}
                </option>
              ))}
            </select>
            <p className="text-[10px] text-slate-500">
              Exact polygon containment from City of Omaha Planning / DOGIS active neighborhood registry.
              {activeNeighborhood ? ` Active: ${activeNeighborhood.properties.name}.` : ''}
            </p>
          </div>

          {/* Official School District */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              School District
            </label>
            <select
              value={state.schoolDistrict ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  schoolDistrict: e.target.value || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">All Districts</option>
              {OMAHA_SCHOOL_DISTRICTS.map((d) => (
                <option key={d.code} value={d.code}>
                  {d.shortLabel} ({d.code})
                </option>
              ))}
            </select>
          </div>

          {/* Property Type */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Property Type
            </label>
            <select
              value={state.propertyType ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  propertyType: e.target.value || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">All Types</option>
              <option value="RESIDENTIAL">Residential</option>
              <option value="MULTI_FAMILY">Multi-Family</option>
              <option value="CONDOMINIUM">Condominium</option>
              <option value="COMMERCIAL">Commercial</option>
              <option value="INDUSTRIAL">Industrial</option>
              <option value="TAX_EXEMPT">Tax Exempt</option>
            </select>
          </div>

          {/* Est. Ownership Tenure */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Est. Transfer Tenure
            </label>
            <select
              value={state.minTransferTenureYears ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  minTransferTenureYears: e.target.value || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            >
              <option value="">Any Tenure</option>
              {TRANSFER_TENURE_PRESETS.map((t) => (
                <option key={t.years} value={String(t.years)}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          {/* Assessed Value Min / Max */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Min Assessed Value ($)
            </label>
            <input
              type="number"
              min={0}
              step={10000}
              placeholder="e.g. 50000"
              value={state.minAssessedValue ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  minAssessedValue: e.target.value.trim() || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-700">
              Max Assessed Value ($)
            </label>
            <input
              type="number"
              min={0}
              step={10000}
              placeholder="e.g. 250000"
              value={state.maxAssessedValue ?? ''}
              onChange={(e) =>
                onUpdateFilters({
                  maxAssessedValue: e.target.value.trim() || undefined,
                  page: '1',
                })
              }
              className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-800"
            />
          </div>

          {/* Active Vacancy / Demo / Unverified 311 Toggles */}
          <div className="sm:col-span-2 flex flex-wrap items-center gap-3 pt-1">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={state.hasLatestActiveFeedVacancy === 'true'}
                onChange={(e) =>
                  onUpdateFilters({
                    hasLatestActiveFeedVacancy: e.target.checked ? 'true' : undefined,
                    page: '1',
                  })
                }
                className="rounded border-slate-300 text-brand-navy"
              />
              <span>Active Vacancy</span>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={state.hasLatestActiveFeedDemoOrder === 'true'}
                onChange={(e) =>
                  onUpdateFilters({
                    hasLatestActiveFeedDemoOrder: e.target.checked ? 'true' : undefined,
                    page: '1',
                  })
                }
                className="rounded border-slate-300 text-brand-navy"
              />
              <span>Active Demo Order</span>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={state.hasPropertyConditionComplaint === 'true'}
                onChange={(e) =>
                  onUpdateFilters({
                    hasPropertyConditionComplaint: e.target.checked ? 'true' : undefined,
                    page: '1',
                  })
                }
                className="rounded border-slate-300 text-brand-navy"
              />
              <span>Unverified 311 Condition (0 pts)</span>
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
