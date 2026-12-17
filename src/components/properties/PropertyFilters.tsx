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
  ArrowUpDown,
} from 'lucide-react';
import {
  formatDisplayPropertyType,
  normalizeSearchQuery,
  SEARCH_DEBOUNCE_MS,
} from '@/lib/ui-helpers';
import {
  DISCOVERY_SORT_OPTIONS,
  OMAHA_SCHOOL_DISTRICTS,
  SCORE_TIER_FILTER_OPTIONS,
  TRANSFER_TENURE_PRESETS,
  VALID_OMAHA_ZIP_CODES,
  sanitizeSortOption,
} from '@/lib/properties/discovery-constants';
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
  const [minAssessed, setMinAssessed] = useState(values.minAssessedValue ?? '');
  const [maxAssessed, setMaxAssessed] = useState(values.maxAssessedValue ?? '');
  const focusedFieldRef = useRef<string | null>(null);
  const yearDraftRef = useRef({ min: values.minYearBuilt ?? '', max: values.maxYearBuilt ?? '' });
  const assessedDraftRef = useRef({
    min: values.minAssessedValue ?? '',
    max: values.maxAssessedValue ?? '',
  });
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const yearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const assessedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (focusedFieldRef.current !== 'minYearBuilt') {
      const next = values.minYearBuilt ?? '';
      setMinYear(next);
      yearDraftRef.current.min = next;
    }
  }, [values.minYearBuilt]);

  useEffect(() => {
    if (focusedFieldRef.current !== 'maxYearBuilt') {
      const next = values.maxYearBuilt ?? '';
      setMaxYear(next);
      yearDraftRef.current.max = next;
    }
  }, [values.maxYearBuilt]);

  useEffect(() => {
    if (focusedFieldRef.current !== 'minAssessedValue') {
      const next = values.minAssessedValue ?? '';
      setMinAssessed(next);
      assessedDraftRef.current.min = next;
    }
  }, [values.minAssessedValue]);

  useEffect(() => {
    if (focusedFieldRef.current !== 'maxAssessedValue') {
      const next = values.maxAssessedValue ?? '';
      setMaxAssessed(next);
      assessedDraftRef.current.max = next;
    }
  }, [values.maxAssessedValue]);

  useEffect(() => {
    return () => {
      if (yearTimerRef.current) clearTimeout(yearTimerRef.current);
      if (assessedTimerRef.current) clearTimeout(assessedTimerRef.current);
    };
  }, []);

  const handleYearChange = (field: 'minYearBuilt' | 'maxYearBuilt', val: string) => {
    if (field === 'minYearBuilt') {
      setMinYear(val);
      yearDraftRef.current.min = val;
    } else {
      setMaxYear(val);
      yearDraftRef.current.max = val;
    }
    if (!debounceYears) {
      onChangeRef.current({ [field]: val.trim() ? val.trim() : null });
      return;
    }
    if (yearTimerRef.current) clearTimeout(yearTimerRef.current);
    yearTimerRef.current = setTimeout(() => {
      const normMin = yearDraftRef.current.min.trim() || null;
      const normMax = yearDraftRef.current.max.trim() || null;
      onChangeRef.current({ minYearBuilt: normMin, maxYearBuilt: normMax });
    }, SEARCH_DEBOUNCE_MS);
  };

  const handleAssessedChange = (
    field: 'minAssessedValue' | 'maxAssessedValue',
    val: string
  ) => {
    if (field === 'minAssessedValue') {
      setMinAssessed(val);
      assessedDraftRef.current.min = val;
    } else {
      setMaxAssessed(val);
      assessedDraftRef.current.max = val;
    }
    if (!debounceYears) {
      onChangeRef.current({ [field]: val.trim() ? val.trim() : null });
      return;
    }
    if (assessedTimerRef.current) clearTimeout(assessedTimerRef.current);
    assessedTimerRef.current = setTimeout(() => {
      const normMin = assessedDraftRef.current.min.trim() || null;
      const normMax = assessedDraftRef.current.max.trim() || null;
      onChangeRef.current({ minAssessedValue: normMin, maxAssessedValue: normMax });
    }, SEARCH_DEBOUNCE_MS);
  };

  const codeFilter = values.codeEnforcementFilter || '';
  const hasActiveTransferFilter = Boolean(
    values.minTransferTenureYears ||
      values.transferredAfter ||
      values.transferredBefore
  );

  return (
    <div className="space-y-4">
      {/* Group 00: Opportunity Signal Tier (Explainable Scoring v2) */}
      <CollapsibleFilterGroup title="Opportunity Signal Tier" defaultOpen>
        <div className="space-y-1.5">
          <label
            htmlFor={`${idPrefix}-score-tier`}
            className="block text-[11px] font-medium text-slate-600"
          >
            Signal Score Threshold
          </label>
          <select
            id={`${idPrefix}-score-tier`}
            value={values.scoreTier || 'ALL'}
            onChange={(e) =>
              onChange({
                scoreTier: e.target.value === 'ALL' ? null : e.target.value,
              })
            }
            className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="ALL">All Signal Tiers (incl. Not Ranked)</option>
            {SCORE_TIER_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <p className="text-[11px] text-slate-500 leading-snug">
            Filters eligible parcels by public-record signal score. Public, tax-exempt, and utility parcels are excluded from tier filters but remain searchable in normal browsing.
          </p>
        </div>
      </CollapsibleFilterGroup>

      {/* Group 0: Location & School District */}
      <CollapsibleFilterGroup title="Location & School District" defaultOpen>
        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-zip`}
            className="block text-[11px] font-medium text-slate-600"
          >
            Omaha ZIP Code
          </label>
          <select
            id={`${idPrefix}-zip`}
            value={values.zip || 'ALL'}
            onChange={(e) =>
              onChange({
                zip: e.target.value === 'ALL' ? null : e.target.value,
              })
            }
            className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="ALL">All Omaha ZIP Codes</option>
            {VALID_OMAHA_ZIP_CODES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-school-district`}
            className="block text-[11px] font-medium text-slate-600"
          >
            School District (NebraskaMAP)
          </label>
          <select
            id={`${idPrefix}-school-district`}
            value={values.schoolDistrict || 'ALL'}
            onChange={(e) =>
              onChange({
                schoolDistrict: e.target.value === 'ALL' ? null : e.target.value,
              })
            }
            className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="ALL">All School Districts</option>
            {OMAHA_SCHOOL_DISTRICTS.map((d) => (
              <option key={d.code} value={d.code}>
                {d.shortLabel} — {d.officialName}
              </option>
            ))}
          </select>
        </div>
      </CollapsibleFilterGroup>

      {/* Group 0b: Assessed Valuation (Statutory Roll — Not Market Value) */}
      <CollapsibleFilterGroup title="Assessed Value (Not Market)" defaultOpen>
        <div className="space-y-1.5">
          <div className="grid grid-cols-2 gap-2">
            <input
              id={`${idPrefix}-min-assessed`}
              type="number"
              min={0}
              step={5000}
              inputMode="numeric"
              placeholder="Min $"
              aria-label="Minimum total assessed value in dollars"
              value={minAssessed}
              onFocus={() => {
                focusedFieldRef.current = 'minAssessedValue';
              }}
              onBlur={() => {
                if (focusedFieldRef.current === 'minAssessedValue') {
                  focusedFieldRef.current = null;
                }
              }}
              onChange={(e) => handleAssessedChange('minAssessedValue', e.target.value)}
              className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
            />
            <input
              id={`${idPrefix}-max-assessed`}
              type="number"
              min={0}
              step={5000}
              inputMode="numeric"
              placeholder="Max $"
              aria-label="Maximum total assessed value in dollars"
              value={maxAssessed}
              onFocus={() => {
                focusedFieldRef.current = 'maxAssessedValue';
              }}
              onBlur={() => {
                if (focusedFieldRef.current === 'maxAssessedValue') {
                  focusedFieldRef.current = null;
                }
              }}
              onChange={(e) => handleAssessedChange('maxAssessedValue', e.target.value)}
              className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
            />
          </div>
          <p className="text-[11px] text-slate-500 leading-snug">
            Statutory NebraskaMAP assessed roll (not market value). Max alone excludes $0/exempt parcels — enter Min <span className="font-mono">0</span> to include them.
          </p>
        </div>
      </CollapsibleFilterGroup>

      {/* Group 0c: Recorded Transfer & Est. Tenure */}
      <CollapsibleFilterGroup
        title="Recorded Transfer & Est. Tenure"
        defaultOpen={hasActiveTransferFilter}
      >
        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-tenure`}
            className="block text-[11px] font-medium text-slate-600"
          >
            Est. Time Since Last Transfer
          </label>
          <select
            id={`${idPrefix}-tenure`}
            value={values.minTransferTenureYears || 'ALL'}
            onChange={(e) =>
              onChange({
                minTransferTenureYears: e.target.value === 'ALL' ? null : e.target.value,
              })
            }
            className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="ALL">Any Recorded Transfer Age</option>
            {TRANSFER_TENURE_PRESETS.map((p) => (
              <option key={p.years} value={String(p.years)}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-600">
            Last Recorded Transfer Date
          </span>
          <div className="grid grid-cols-1 gap-1.5">
            <label className="block">
              <span className="text-[10px] text-slate-500 block mb-0.5">Transferred On or After</span>
              <input
                id={`${idPrefix}-transferred-after`}
                type="date"
                value={values.transferredAfter ?? ''}
                onChange={(e) =>
                  onChange({
                    transferredAfter: e.target.value ? e.target.value : null,
                  })
                }
                className="w-full h-8 bg-white border border-slate-300 rounded-lg px-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
              />
            </label>
            <label className="block">
              <span className="text-[10px] text-slate-500 block mb-0.5">Transferred On or Before</span>
              <input
                id={`${idPrefix}-transferred-before`}
                type="date"
                value={values.transferredBefore ?? ''}
                onChange={(e) =>
                  onChange({
                    transferredBefore: e.target.value ? e.target.value : null,
                  })
                }
                className="w-full h-8 bg-white border border-slate-300 rounded-lg px-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
              />
            </label>
          </div>
        </div>

        <p className="text-[11px] text-slate-500 leading-snug">
          Uses valid NebraskaMAP transfer dates only (excludes missing, quarantined, and unmatched records). Recorded transfer date is not proof of current ownership duration.
        </p>
      </CollapsibleFilterGroup>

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
              onFocus={() => {
                focusedFieldRef.current = 'minYearBuilt';
              }}
              onBlur={() => {
                if (focusedFieldRef.current === 'minYearBuilt') {
                  focusedFieldRef.current = null;
                }
              }}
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
              onFocus={() => {
                focusedFieldRef.current = 'maxYearBuilt';
              }}
              onBlur={() => {
                if (focusedFieldRef.current === 'maxYearBuilt') {
                  focusedFieldRef.current = null;
                }
              }}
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
            <option value="ABSENTEE">Likely Absentee (Est.)</option>
            <option value="OWNER_OCCUPIED">Owner-Occupied (Est.)</option>
            <option value="UNKNOWN">Unconfirmed / Unknown</option>
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-out-of-state`}
            className="block text-[11px] font-medium text-slate-600"
          >
            Owner Mailing State (Est.)
          </label>
          <select
            id={`${idPrefix}-out-of-state`}
            value={values.outOfStateStatus || 'ALL'}
            onChange={(e) =>
              onChange({
                outOfStateStatus: e.target.value === 'ALL' ? null : e.target.value,
              })
            }
            className="w-full h-9 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="ALL">All Mailing States</option>
            <option value="OUT_OF_STATE">Out-of-State Mailing (Est.)</option>
            <option value="IN_STATE">In-State (Nebraska)</option>
            <option value="UNKNOWN">Mailing State Unconfirmed</option>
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
              Annual Treasurer roll (year shown on badge); not current delinquency or foreclosure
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
  const isSearchFocusedRef = useRef(false);
  const pendingQueriesRef = useRef<Set<string>>(new Set());
  const latestFiltersRef = useRef(currentFilters);
  latestFiltersRef.current = currentFilters;
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const incoming = currentFilters.query ?? '';
    // Ignore echoes of our own in-flight debounced/submitted queries so slow server
    // round-trips never clobber spaces or letters typed since the request started.
    if (pendingQueriesRef.current.has(incoming)) {
      pendingQueriesRef.current.delete(incoming);
      return;
    }
    if (isSearchFocusedRef.current) {
      return;
    }
    setSearchInput(incoming);
  }, [currentFilters.query]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, []);

  const applyUpdates = (
    updates: Partial<Record<keyof DiscoveryFilterParams, string | null>>
  ) => {
    router.push(buildDiscoveryUrl(latestFiltersRef.current, updates));
  };

  const commitQuery = (rawValue: string) => {
    const normalizedInput = normalizeSearchQuery(rawValue);
    const normalizedCurrent = normalizeSearchQuery(latestFiltersRef.current.query);
    if (normalizedInput === normalizedCurrent) return;
    pendingQueriesRef.current.add(normalizedInput ?? '');
    applyUpdates({ query: normalizedInput });
  };

  // Schedule debounced search strictly from user onChange so CSS-hidden desktop/mobile
  // siblings never race each other and trailing spaces remain intact while typing.
  const handleSearchInputChange = (nextValue: string) => {
    setSearchInput(nextValue);
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      commitQuery(nextValue);
    }, SEARCH_DEBOUNCE_MS);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    commitQuery(searchInput);
  };

  const handleReset = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingQueriesRef.current.clear();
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
                onFocus={() => {
                  isSearchFocusedRef.current = true;
                }}
                onBlur={() => {
                  isSearchFocusedRef.current = false;
                }}
                onChange={(e) => handleSearchInputChange(e.target.value)}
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

  const isSearchFocusedRef = useRef(false);
  const pendingQueriesRef = useRef<Set<string>>(new Set());
  const latestFiltersRef = useRef(currentFilters);
  latestFiltersRef.current = currentFilters;
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const incoming = currentFilters.query ?? '';
    // Ignore echoes of our own in-flight debounced/submitted queries so slow server
    // round-trips never erase spaces or characters typed mid-query.
    if (pendingQueriesRef.current.has(incoming)) {
      pendingQueriesRef.current.delete(incoming);
      return;
    }
    if (isSearchFocusedRef.current) {
      return;
    }
    setSearchInput(incoming);
  }, [currentFilters.query]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, []);

  // Sync draft state whenever drawer opens
  useEffect(() => {
    if (drawerOpen) {
      setDraft(currentFilters);
    }
  }, [drawerOpen, currentFilters]);

  const commitQuery = (rawValue: string) => {
    const normalizedInput = normalizeSearchQuery(rawValue);
    const normalizedCurrent = normalizeSearchQuery(latestFiltersRef.current.query);
    if (normalizedInput === normalizedCurrent) return;
    pendingQueriesRef.current.add(normalizedInput ?? '');
    router.push(
      buildDiscoveryUrl(latestFiltersRef.current, { query: normalizedInput })
    );
  };

  // Schedule debounced mobile search strictly from user onChange so desktop/mobile
  // siblings never race each other and spaces remain intact while typing.
  const handleSearchInputChange = (nextValue: string) => {
    setSearchInput(nextValue);
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      commitQuery(nextValue);
    }, SEARCH_DEBOUNCE_MS);
  };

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
    commitQuery(searchInput);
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
    setDraft({ query: currentFilters.query, sortBy: currentFilters.sortBy });
  };

  const handleFullReset = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingQueriesRef.current.clear();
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
            onFocus={() => {
              isSearchFocusedRef.current = true;
            }}
            onBlur={() => {
              isSearchFocusedRef.current = false;
            }}
            onChange={(e) => handleSearchInputChange(e.target.value)}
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

/**
 * URL-backed deterministic Sort selector bar visible across both desktop and mobile viewports.
 * Preserves all active filters and resets pagination cleanly to page 1 on sort change.
 */
export function PropertySortBar({ currentFilters }: PropertyFiltersProps) {
  const router = useRouter();
  const activeSort = sanitizeSortOption(currentFilters.sortBy);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex items-center gap-1.5 text-xs text-slate-600">
        <ArrowUpDown className="w-3.5 h-3.5 text-brand-navy shrink-0" aria-hidden="true" />
        <label htmlFor="directory-sort-select" className="font-semibold text-slate-800 whitespace-nowrap">
          Sort parcels
        </label>
      </div>
      <select
        id="directory-sort-select"
        aria-label="Sort Omaha property results"
        value={activeSort}
        onChange={(e) => {
          const nextSort = sanitizeSortOption(e.target.value);
          router.push(
            buildDiscoveryUrl(currentFilters, {
              sortBy: nextSort === 'pin_asc' ? null : nextSort,
            })
          );
        }}
        className="h-9 min-w-[210px] max-w-full flex-1 sm:flex-initial bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
      >
        {DISCOVERY_SORT_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
