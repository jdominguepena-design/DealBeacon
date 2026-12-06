'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search,
  RotateCcw,
  SlidersHorizontal,
  X,
  ChevronDown,
  ChevronUp,
  FileWarning,
  History,
  Clock,
  Landmark,
  FileQuestion,
} from 'lucide-react';
import {
  formatDisplayPropertyType,
  normalizeSearchQuery,
  SEARCH_DEBOUNCE_MS,
} from '@/lib/ui-helpers';
import {
  buildDiscoveryUrl,
  countActiveDrawerFilters,
  DiscoveryFilterParams,
} from '@/lib/properties/filter-helpers';

interface PropertyFiltersProps {
  currentFilters: DiscoveryFilterParams;
}

const PROPERTY_TYPES = [
  'RESIDENTIAL',
  'COMMERCIAL',
  'TAX_EXEMPT',
  'UTILITY',
  'INDUSTRIAL',
  'MULTI_FAMILY',
  'AGRICULTURAL',
  'CONDOMINIUM',
] as const;

interface CollapsibleFilterGroupProps {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}

function CollapsibleFilterGroup({
  title,
  defaultOpen = true,
  children,
}: CollapsibleFilterGroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = useId();

  return (
    <div className="border-t border-slate-200/80 pt-3.5 first:border-t-0 first:pt-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2 text-left text-xs font-semibold text-slate-900 hover:text-brand-navy py-0.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <span>{title}</span>
        {open ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
        )}
      </button>
      {open && (
        <div id={contentId} className="mt-3 space-y-3">
          {children}
        </div>
      )}
    </div>
  );
}

interface FilterFieldsProps {
  values: DiscoveryFilterParams;
  onChange: (
    updates: Partial<Record<keyof DiscoveryFilterParams, string | null>>
  ) => void;
  idPrefix: string;
  /** When true, year inputs commit via local state + debounce instead of immediate router pushes */
  debounceYears?: boolean;
}

function FilterFields({
  values,
  onChange,
  idPrefix,
  debounceYears = false,
}: FilterFieldsProps) {
  const [minYear, setMinYear] = useState(values.minYearBuilt ?? '');
  const [maxYear, setMaxYear] = useState(values.maxYearBuilt ?? '');
  const yearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setMinYear(values.minYearBuilt ?? '');
  }, [values.minYearBuilt]);

  useEffect(() => {
    setMaxYear(values.maxYearBuilt ?? '');
  }, [values.maxYearBuilt]);

  useEffect(() => {
    if (!debounceYears) return;
    const normMin = minYear.trim() || null;
    const normMax = maxYear.trim() || null;
    const currMin = values.minYearBuilt?.trim() || null;
    const currMax = values.maxYearBuilt?.trim() || null;
    if (normMin === currMin && normMax === currMax) return;

    if (yearTimerRef.current) clearTimeout(yearTimerRef.current);
    yearTimerRef.current = setTimeout(() => {
      onChange({ minYearBuilt: normMin, maxYearBuilt: normMax });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      if (yearTimerRef.current) clearTimeout(yearTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minYear, maxYear, debounceYears]);

  const handleYearChange = (field: 'minYearBuilt' | 'maxYearBuilt', val: string) => {
    if (field === 'minYearBuilt') setMinYear(val);
    else setMaxYear(val);
    if (!debounceYears) {
      onChange({ [field]: val.trim() ? val.trim() : null });
    }
  };

  const codeFilter = values.codeEnforcementFilter || '';

  return (
    <div className="space-y-4">
      {/* Group 1: Property Characteristics */}
      <CollapsibleFilterGroup title="Property Characteristics" defaultOpen>
        {/* Property Type */}
        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-property-type`}
            className="block text-[11px] font-medium text-slate-600"
          >
            Property Type
          </label>
          <select
            id={`${idPrefix}-property-type`}
            value={values.propertyType || 'ALL'}
            onChange={(e) =>
              onChange({
                propertyType: e.target.value === 'ALL' ? null : e.target.value,
              })
            }
            className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="ALL">All Property Types</option>
            {PROPERTY_TYPES.map((t) => (
              <option key={t} value={t}>
                {formatDisplayPropertyType(t)}
              </option>
            ))}
          </select>
        </div>

        {/* Structure Presence */}
        <div className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-600">
            Structure
          </span>
          <div
            className="grid grid-cols-3 gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200"
            role="group"
            aria-label="Structure presence filter"
          >
            {[
              { value: null, label: 'Any' },
              { value: 'true', label: 'Building' },
              { value: 'false', label: 'No Bldg' },
            ].map((opt) => {
              const active = (values.hasBuilding ?? null) === opt.value;
              return (
                <button
                  key={opt.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange({ hasBuilding: opt.value })}
                  className={`py-1.5 px-1.5 rounded-md text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    active
                      ? 'bg-brand-navy text-white shadow-xs'
                      : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Address Assignment */}
        <div className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-600">
            Street Address
          </span>
          <div
            className="grid grid-cols-3 gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200"
            role="group"
            aria-label="Street address assignment filter"
          >
            {[
              { value: null, label: 'Any' },
              { value: 'true', label: 'Assigned' },
              { value: 'false', label: 'PIN Only' },
            ].map((opt) => {
              const active = (values.hasAuthoritativeAddress ?? null) === opt.value;
              return (
                <button
                  key={opt.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange({ hasAuthoritativeAddress: opt.value })}
                  className={`py-1.5 px-1.5 rounded-md text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    active
                      ? 'bg-brand-navy text-white shadow-xs'
                      : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Year Built Range */}
        <div className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-600">
            Year Built
          </span>
          <div className="grid grid-cols-2 gap-2">
            <input
              id={`${idPrefix}-min-year`}
              type="number"
              inputMode="numeric"
              placeholder="Min yr"
              aria-label="Minimum year built"
              value={minYear}
              onChange={(e) => handleYearChange('minYearBuilt', e.target.value)}
              className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
            />
            <input
              id={`${idPrefix}-max-year`}
              type="number"
              inputMode="numeric"
              placeholder="Max yr"
              aria-label="Maximum year built"
              value={maxYear}
              onChange={(e) => handleYearChange('maxYearBuilt', e.target.value)}
              className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
            />
          </div>
        </div>
      </CollapsibleFilterGroup>

      {/* Group 2: Ownership Indicators (Estimated) */}
      <CollapsibleFilterGroup title="Ownership Indicators (Est.)" defaultOpen>
        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-absentee`}
            className="block text-[11px] font-medium text-slate-600"
          >
            Absentee Status
          </label>
          <select
            id={`${idPrefix}-absentee`}
            value={values.absenteeStatus || 'ALL'}
            onChange={(e) =>
              onChange({
                absenteeStatus: e.target.value === 'ALL' ? null : e.target.value,
              })
            }
            className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="ALL">All Absentee Classifications</option>
            <option value="ABSENTEE">Likely absentee (mailing differs)</option>
            <option value="OWNER_OCCUPIED">Mailing address matches property</option>
            <option value="UNKNOWN">Unconfirmed / Unknown</option>
          </select>
        </div>

        <label className="flex items-start gap-2.5 cursor-pointer py-1">
          <input
            type="checkbox"
            checked={values.corporateStatus === 'PROBABLE_CORPORATE_NAME'}
            onChange={(e) =>
              onChange({
                corporateStatus: e.target.checked
                  ? 'PROBABLE_CORPORATE_NAME'
                  : null,
              })
            }
            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
          />
          <span className="text-xs text-slate-700 leading-snug">
            <span className="font-medium text-slate-900 block">
              Probable Business / Entity
            </span>
            <span className="text-[11px] text-slate-500">
              Conservative estimate from county deed grantee name
            </span>
          </span>
        </label>
      </CollapsibleFilterGroup>

      {/* Group 3: Official Code Enforcement */}
      <CollapsibleFilterGroup title="Official Code Enforcement" defaultOpen>
        <fieldset className="space-y-1.5">
          <legend className="sr-only">Official Code Enforcement Feed Filter</legend>
          {[
            {
              value: '',
              label: 'Any (no code filter)',
              desc: null,
              icon: null,
              activeClass: 'bg-slate-100 border-slate-300 text-slate-900',
            },
            {
              value: 'LATEST_ACTIVE_FEED',
              label: 'In Latest Active Feed',
              desc: 'Latest imported Omaha snapshot (not verified today)',
              icon: FileWarning,
              activeClass: 'bg-rose-50 border-rose-300 text-rose-900',
            },
            {
              value: 'HISTORICAL_ONLY',
              label: 'Historical Code Only (2024)',
              desc: 'Static 2024 extract; never in active feed',
              icon: History,
              activeClass: 'bg-slate-100 border-slate-400 text-slate-900',
            },
            {
              value: 'ABSENT_FROM_ACTIVE_FEED',
              label: 'Absent From Active Feed',
              desc: 'Previously active; closure unconfirmed',
              icon: Clock,
              activeClass: 'bg-amber-50 border-amber-300 text-amber-900',
            },
          ].map((opt) => {
            const isSelected = codeFilter === opt.value;
            const Icon = opt.icon;
            return (
              <label
                key={opt.value || 'NONE'}
                className={`flex items-start gap-2.5 px-2.5 py-2 rounded-lg border cursor-pointer transition ${
                  isSelected
                    ? opt.activeClass
                    : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-700'
                }`}
              >
                <input
                  type="radio"
                  name={`${idPrefix}-code-enforcement`}
                  checked={isSelected}
                  onChange={() =>
                    onChange({
                      codeEnforcementFilter: opt.value || null,
                    })
                  }
                  className="mt-0.5 h-3.5 w-3.5 border-slate-300 text-brand-navy focus:ring-blue-600"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    {Icon && <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                    <span>{opt.label}</span>
                  </span>
                  {opt.desc && (
                    <span className="block text-[11px] text-slate-500 mt-0.5 leading-snug">
                      {opt.desc}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </fieldset>

        {/* Active-Feed Specific Flags */}
        <div className="pt-2 border-t border-slate-200/70 space-y-2">
          <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Active-Feed Snapshot Flags
          </span>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={values.hasLatestActiveFeedVacancy === 'true'}
              onChange={(e) =>
                onChange({
                  hasLatestActiveFeedVacancy: e.target.checked ? 'true' : null,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
            />
            <span className="text-xs text-slate-800 leading-snug">
              Vacancy Flag (Active Feed)
              <span className="block text-[11px] text-slate-500">
                Excludes historical-only 2024 vacancy flags
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={values.hasLatestActiveFeedDemoOrder === 'true'}
              onChange={(e) =>
                onChange({
                  hasLatestActiveFeedDemoOrder: e.target.checked ? 'true' : null,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
            />
            <span className="text-xs text-slate-800 leading-snug">
              Demo Order (Active Feed)
              <span className="block text-[11px] text-slate-500">
                Excludes historical-only 2024 demolition orders
              </span>
            </span>
          </label>
        </div>

        {/* Historical-Only Specific Flags */}
        <div className="pt-2 border-t border-slate-200/70 space-y-2">
          <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Historical-Only Flags (2024)
          </span>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={values.hasHistoricalOnlyVacancy === 'true'}
              onChange={(e) =>
                onChange({
                  hasHistoricalOnlyVacancy: e.target.checked ? 'true' : null,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
            />
            <span className="text-xs text-slate-700 leading-snug">
              Historical Vacancy (2024 Only)
            </span>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={values.hasHistoricalOnlyDemoOrder === 'true'}
              onChange={(e) =>
                onChange({
                  hasHistoricalOnlyDemoOrder: e.target.checked ? 'true' : null,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
            />
            <span className="text-xs text-slate-700 leading-snug">
              Historical Demo Order (2024 Only)
            </span>
          </label>
        </div>
      </CollapsibleFilterGroup>

      {/* Group 4: Other Public Records */}
      <CollapsibleFilterGroup title="Other Public Records" defaultOpen>
        <label className="flex items-start gap-2.5 cursor-pointer p-2 rounded-lg border border-slate-200 hover:bg-slate-50 transition">
          <input
            type="checkbox"
            checked={values.hasTaxSaleRecord === 'true'}
            onChange={(e) =>
              onChange({
                hasTaxSaleRecord: e.target.checked ? 'true' : null,
              })
            }
            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-900">
              <Landmark className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
              <span>Tax-Sale Snapshot</span>
            </span>
            <span className="block text-[11px] text-slate-500 mt-0.5 leading-snug">
              Annual Treasurer roll listing; not active foreclosure
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2.5 cursor-pointer p-2 rounded-lg border border-dashed border-sky-300 bg-sky-50/40 hover:bg-sky-50/80 transition">
          <input
            type="checkbox"
            checked={values.hasPropertyConditionComplaint === 'true'}
            onChange={(e) =>
              onChange({
                hasPropertyConditionComplaint: e.target.checked ? 'true' : null,
              })
            }
            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-xs font-medium text-sky-950">
              <FileQuestion className="w-3.5 h-3.5 text-sky-700 shrink-0" aria-hidden="true" />
              <span>311 Unverified Complaint</span>
            </span>
            <span className="block text-[11px] text-slate-600 mt-0.5 leading-snug">
              Citizen report only — NOT an official municipal code violation
            </span>
          </span>
        </label>
      </CollapsibleFilterGroup>
    </div>
  );
}

/**
 * Desktop 280px sticky left-side faceted filter rail (visible at lg+ breakpoints).
 */
export function PropertyFilters({ currentFilters }: PropertyFiltersProps) {
  const router = useRouter();
  const [searchInput, setSearchInput] = useState(currentFilters.query ?? '');
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setSearchInput(currentFilters.query ?? '');
  }, [currentFilters.query]);

  const applyUpdates = (
    updates: Partial<Record<keyof DiscoveryFilterParams, string | null>>
  ) => {
    router.push(buildDiscoveryUrl(currentFilters, updates));
  };

  // Debounced search update (380ms) to avoid per-keystroke DB queries
  useEffect(() => {
    const normalizedInput = normalizeSearchQuery(searchInput);
    const normalizedCurrent = normalizeSearchQuery(currentFilters.query);
    if (normalizedInput === normalizedCurrent) return;

    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      applyUpdates({ query: normalizedInput });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput, currentFilters.query]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    applyUpdates({ query: normalizeSearchQuery(searchInput) });
  };

  const handleReset = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setSearchInput('');
    router.push('/properties');
  };

  const activeCount =
    countActiveDrawerFilters(currentFilters) +
    (normalizeSearchQuery(currentFilters.query) ? 1 : 0);

  return (
    <aside
      aria-label="Property Directory Filters"
      className="hidden lg:block lg:sticky lg:top-20"
    >
      <div className="bg-white border border-slate-200 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden flex flex-col max-h-[calc(100vh-6rem)]">
        {/* Rail Header */}
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-brand-navy" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900">Filters</h2>
            {activeCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-brand-navy text-white text-[11px] font-semibold tabular-nums">
                {activeCount}
              </span>
            )}
          </div>
          {activeCount > 0 && (
            <button
              type="button"
              onClick={handleReset}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Reset all
            </button>
          )}
        </div>

        {/* Scrollable Filter Groups */}
        <div className="p-4 overflow-y-auto space-y-4">
          {/* Prominent Search Input */}
          <form
            onSubmit={handleSearchSubmit}
            role="search"
            aria-label="Search Omaha parcels"
            className="space-y-2"
          >
            <label
              htmlFor="desktop-property-search"
              className="block text-xs font-semibold text-slate-900"
            >
              Search Records
            </label>
            <div className="relative">
              <Search
                className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="desktop-property-search"
                type="search"
                placeholder="Address, PIN, or owner..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="w-full h-9 bg-white border border-slate-300 rounded-lg pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
            <button
              type="submit"
              className="w-full h-9 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-xs transition shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              Search
            </button>
          </form>

          <FilterFields
            values={currentFilters}
            onChange={applyUpdates}
            idPrefix="desktop"
            debounceYears
          />
        </div>

        {/* Sticky Rail Footer */}
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            disabled={activeCount === 0}
            className="w-full h-9 inline-flex items-center justify-center gap-1.5 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 border border-slate-300 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Reset All Filters</span>
          </button>
        </div>
      </div>
    </aside>
  );
}

/**
 * Always-visible mobile/tablet search bar + accessible slide-over Filter Drawer (<lg).
 * Supports draft selection with Apply, Reset, and Close controls and cleanly handles 320px–1023px widths.
 */
export function MobileDiscoveryToolbar({
  currentFilters,
}: PropertyFiltersProps) {
  const router = useRouter();
  const [searchInput, setSearchInput] = useState(currentFilters.query ?? '');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draft, setDraft] = useState<DiscoveryFilterParams>(currentFilters);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setSearchInput(currentFilters.query ?? '');
  }, [currentFilters.query]);

  // Sync draft state whenever drawer opens
  useEffect(() => {
    if (drawerOpen) {
      setDraft(currentFilters);
    }
  }, [drawerOpen, currentFilters]);

  // Debounced mobile search (always accessible without opening drawer)
  useEffect(() => {
    const normalizedInput = normalizeSearchQuery(searchInput);
    const normalizedCurrent = normalizeSearchQuery(currentFilters.query);
    if (normalizedInput === normalizedCurrent) return;

    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      router.push(buildDiscoveryUrl(currentFilters, { query: normalizedInput }));
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput, currentFilters.query]);

  // Accessible focus management, ESC close, and body scroll lock for mobile drawer
  useEffect(() => {
    if (!drawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        triggerBtnRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [drawerOpen]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    router.push(
      buildDiscoveryUrl(currentFilters, {
        query: normalizeSearchQuery(searchInput),
      })
    );
  };

  const handleClose = () => {
    setDrawerOpen(false);
    triggerBtnRef.current?.focus();
  };

  const handleApply = () => {
    const nextUrl = buildDiscoveryUrl({
      ...draft,
      query: normalizeSearchQuery(searchInput) ?? undefined,
    });
    setDrawerOpen(false);
    router.push(nextUrl);
  };

  const handleDraftReset = () => {
    setDraft({ query: currentFilters.query });
  };

  const handleFullReset = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setSearchInput('');
    setDraft({});
    setDrawerOpen(false);
    router.push('/properties');
  };

  const activeDrawerCount = countActiveDrawerFilters(currentFilters);
  const draftDrawerCount = countActiveDrawerFilters(draft);
  const hasAnyActive =
    activeDrawerCount > 0 || Boolean(normalizeSearchQuery(currentFilters.query));

  return (
    <div className="lg:hidden space-y-2.5">
      {/* Always-accessible search form */}
      <form
        onSubmit={handleSearchSubmit}
        role="search"
        aria-label="Search Omaha parcels"
        className="flex items-center gap-2"
      >
        <div className="relative flex-1 min-w-0">
          <Search
            className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            placeholder="Address, PIN, owner"
            aria-label="Search Omaha address, Douglas County PIN, or owner name"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="w-full h-11 bg-white border border-slate-300 rounded-lg pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          />
        </div>
        <button
          type="submit"
          className="h-11 px-3.5 sm:px-4 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-xs sm:text-sm transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
        >
          Search
        </button>
      </form>

      {/* Filter Drawer Trigger + Quick Reset */}
      <div className="flex items-center justify-between gap-2">
        <button
          ref={triggerBtnRef}
          type="button"
          aria-expanded={drawerOpen}
          aria-controls="mobile-filter-drawer"
          onClick={() => setDrawerOpen(true)}
          className="inline-flex items-center gap-2 min-h-[42px] px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 text-brand-navy border border-slate-300 text-xs font-semibold shadow-2xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
        >
          <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Filters</span>
          {activeDrawerCount > 0 && (
            <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-brand-navy text-white text-[11px] font-semibold tabular-nums">
              {activeDrawerCount}
            </span>
          )}
        </button>

        {hasAnyActive && (
          <button
            type="button"
            onClick={handleFullReset}
            className="inline-flex items-center gap-1 min-h-[42px] px-2.5 text-xs font-medium text-blue-700 hover:text-blue-800 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Reset all</span>
          </button>
        )}
      </div>

      {/* Accessible Slide-Over Filter Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            aria-hidden="true"
            onClick={handleClose}
          />

          {/* Drawer Panel */}
          <div
            id="mobile-filter-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-filter-drawer-title"
            className="relative z-10 w-full max-w-[360px] h-full bg-white shadow-2xl flex flex-col"
          >
            {/* Drawer Header */}
            <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <SlidersHorizontal className="w-4 h-4 text-brand-navy shrink-0" aria-hidden="true" />
                <h2
                  id="mobile-filter-drawer-title"
                  className="text-sm font-semibold text-slate-900 truncate"
                >
                  Filter Omaha Properties
                </h2>
                {draftDrawerCount > 0 && (
                  <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-brand-navy text-white text-[11px] font-semibold tabular-nums shrink-0">
                    {draftDrawerCount}
                  </span>
                )}
              </div>

              <button
                ref={closeBtnRef}
                type="button"
                onClick={handleClose}
                aria-label="Close filters"
                className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {/* Scrollable Filter Fields */}
            <div className="flex-1 overflow-y-auto p-4">
              <FilterFields
                values={draft}
                onChange={(updates) =>
                  setDraft((prev) => {
                    const next: DiscoveryFilterParams = { ...prev };
                    for (const [k, v] of Object.entries(updates)) {
                      const key = k as keyof DiscoveryFilterParams;
                      if (v === null || v === undefined || v === '') {
                        delete next[key];
                      } else {
                        next[key] = v;
                      }
                    }
                    return next;
                  })
                }
                idPrefix="mobile"
              />
            </div>

            {/* Sticky Footer Controls: Reset, Close, Apply */}
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDraftReset}
                className="min-h-[44px] px-3 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="min-h-[44px] px-3 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleApply}
                className="flex-1 min-h-[44px] px-3 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                Apply Filters{draftDrawerCount > 0 ? ` (${draftDrawerCount})` : ''}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
