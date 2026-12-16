'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  X,
  Clock,
  Info,
  FileQuestion,
  Landmark,
  Scale,
  CalendarClock,
  AlertTriangle,
  ExternalLink,
} from 'lucide-react';
import {
  buildActiveFilterChips,
  buildDiscoveryUrl,
  DiscoveryFilterParams,
  FilterChipTone,
} from '@/lib/properties/filter-helpers';
import {
  excludesZeroAssessedByDefault,
  parseAssessedValueBound,
  parseIsoCalendarDate,
  sanitizeTenureYears,
} from '@/lib/properties/discovery-constants';
import {
  ACTIVE_FEED_PUBLISHER_STALE_DAYS,
  type DirectoryCodeFreshnessContext,
} from '@/lib/code-enforcement/freshness';

const OMAHA_ACCELA_ENFORCEMENT_PORTAL_URL =
  'https://aca-prod.accela.com/OMAHA/Cap/CapHome.aspx?module=Enforcement&TabName=Enforcement';

interface ActiveFiltersBarProps {
  currentFilters: DiscoveryFilterParams;
  /** Authoritative active-feed publisher vs DealBeacon retrieval freshness context */
  freshnessContext?: DirectoryCodeFreshnessContext | null;
  /** True when at least one currently rendered row includes a LATEST_ACTIVE_FEED code case */
  pageHasActiveCodeRow?: boolean;
  /** True when the database does not yet have the Stage 19c parcel_assessment_snapshots table */
  assessmentMigrationPending?: boolean;
}

const CHIP_TONE_CLASSES: Record<FilterChipTone, string> = {
  navy: 'bg-blue-50 text-brand-navy border-blue-200 hover:bg-blue-100/70',
  neutral: 'bg-slate-100 text-slate-800 border-slate-300 hover:bg-slate-200/70',
  rose: 'bg-rose-50 text-rose-900 border-rose-200 hover:bg-rose-100/70',
  amber: 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100/70',
  sky: 'bg-sky-50 text-sky-900 border-dashed border-sky-300 hover:bg-sky-100/70',
};

export function ActiveFiltersBar({
  currentFilters,
  freshnessContext,
  pageHasActiveCodeRow = false,
  assessmentMigrationPending = false,
}: ActiveFiltersBarProps) {
  const router = useRouter();
  const chips = buildActiveFilterChips(currentFilters);

  const minAssessed = parseAssessedValueBound(currentFilters.minAssessedValue);
  const maxAssessed = parseAssessedValueBound(currentFilters.maxAssessedValue);
  const showAssessedNotice =
    minAssessed !== undefined || maxAssessed !== undefined;
  const excludesZeroDefault = excludesZeroAssessedByDefault({
    minAssessedValue: minAssessed,
    maxAssessedValue: maxAssessed,
  });

  const showTransferNotice = Boolean(
    sanitizeTenureYears(currentFilters.minTransferTenureYears) !== undefined ||
      parseIsoCalendarDate(currentFilters.transferredAfter) ||
      parseIsoCalendarDate(currentFilters.transferredBefore)
  );

  const hasActiveCodeFilterSelected =
    currentFilters.codeEnforcementFilter === 'LATEST_ACTIVE_FEED' ||
    currentFilters.codeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED' ||
    currentFilters.hasLatestActiveFeedVacancy === 'true' ||
    currentFilters.hasLatestActiveFeedDemoOrder === 'true';

  const showActiveFeedNotice =
    hasActiveCodeFilterSelected ||
    Boolean(pageHasActiveCodeRow && freshnessContext?.hasStaleActiveFeed);

  const showHistoricalNotice =
    currentFilters.codeEnforcementFilter === 'HISTORICAL_ONLY' ||
    currentFilters.hasHistoricalOnlyVacancy === 'true' ||
    currentFilters.hasHistoricalOnlyDemoOrder === 'true';

  const showAbsentNotice =
    currentFilters.codeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED';

  const showHotlineNotice =
    currentFilters.hasPropertyConditionComplaint === 'true';

  const showTaxSaleNotice = currentFilters.hasTaxSaleRecord === 'true';

  const hasContextualNotice =
    assessmentMigrationPending ||
    showAssessedNotice ||
    showTransferNotice ||
    showActiveFeedNotice ||
    showHistoricalNotice ||
    showAbsentNotice ||
    showHotlineNotice ||
    showTaxSaleNotice;

  if (chips.length === 0 && !hasContextualNotice) {
    return null;
  }

  const removeChip = (paramKeys: Array<keyof DiscoveryFilterParams>) => {
    const overrides: Partial<Record<keyof DiscoveryFilterParams, string | null>> =
      {};
    for (const key of paramKeys) {
      overrides[key] = null;
    }
    router.push(buildDiscoveryUrl(currentFilters, overrides));
  };

  return (
    <div className="space-y-2.5">
      {/* Applied Filter Chips */}
      {chips.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
          role="region"
          aria-label="Active filters"
        >
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mr-0.5">
            Active:
          </span>
          {chips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => removeChip(chip.paramKeys)}
              aria-label={`Remove filter ${chip.label}`}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${CHIP_TONE_CLASSES[chip.tone]}`}
            >
              <span className="truncate max-w-[220px]">{chip.label}</span>
              <X className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
            </button>
          ))}
          <Link
            href="/properties"
            className="text-xs font-medium text-blue-700 hover:text-blue-800 hover:underline ml-auto px-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            Clear all
          </Link>
        </div>
      )}

      {/* Contextual Provenance & Source Freshness Warnings */}
      {hasContextualNotice && (
        <div className="space-y-2" role="status" aria-live="polite">
          {assessmentMigrationPending && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 border-l-4 border-l-amber-500 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                <strong className="font-semibold">
                  NebraskaMAP Assessment Snapshot Pending Migration:
                </strong>{' '}
                This environment does not yet have the statewide assessment snapshot table migrated. Standard Omaha directory search and filters remain available.
              </p>
            </div>
          )}

          {showAssessedNotice && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-blue-50/70 border border-blue-200 border-l-4 border-l-brand-navy text-xs text-slate-800">
              <Scale className="w-4 h-4 text-brand-navy shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                <strong className="font-semibold text-slate-900">
                  Statutory Assessed Roll (Not Market Value):
                </strong>{' '}
                Assessed value filtering uses the latest NebraskaMAP statutory roll and excludes parcels without a matched statewide snapshot.
                {excludesZeroDefault && (
                  <>
                    {' '}
                    <strong className="font-semibold text-slate-900">
                      $0 / tax-exempt parcels are excluded by default
                    </strong>{' '}
                    when only a maximum assessed value is entered — set Minimum Assessed Value to{' '}
                    <span className="font-mono font-semibold">0</span> to include them.
                  </>
                )}
              </p>
            </div>
          )}

          {showTransferNotice && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-100 border border-slate-200 border-l-4 border-l-slate-500 text-xs text-slate-800">
              <CalendarClock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                <strong className="font-semibold text-slate-900">
                  Recorded Transfer Date &amp; Estimated Tenure Limitation:
                </strong>{' '}
                Filtering uses only valid NebraskaMAP recorded transfer dates and strictly excludes parcels with missing, quarantined, or unmatched transfer dates. A recorded transfer date is{' '}
                <strong>not proof of current ownership duration</strong> — non-monetary family, trust, estate, or LLC deeds can update the date without changing beneficial ownership.
              </p>
            </div>
          )}

          {showActiveFeedNotice && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 border-l-4 border-l-amber-500 text-xs text-amber-950">
              <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1 leading-relaxed">
                <p>
                  <strong className="font-semibold">
                    Active Code Feed Freshness (Publisher vs. Retrieval):
                  </strong>{' '}
                  {freshnessContext?.publisherDateFormatted ? (
                    <>
                      City publisher last updated active feed:{' '}
                      <strong>{freshnessContext.publisherDateFormatted}</strong>
                      {freshnessContext.hasStaleActiveFeed &&
                      freshnessContext.daysSinceUpdate !== null
                        ? ` (stale: ${Math.round(freshnessContext.daysSinceUpdate)} days > ${ACTIVE_FEED_PUBLISHER_STALE_DAYS}d)`
                        : ''}
                      .{' '}
                    </>
                  ) : (
                    <>City publisher update date unavailable. </>
                  )}
                  {freshnessContext?.retrievedDateFormatted && (
                    <>
                      DealBeacon last checked feed:{' '}
                      <strong>{freshnessContext.retrievedDateFormatted}</strong>.{' '}
                    </>
                  )}
                </p>
                <p className="text-[11px] text-amber-900/90">
                  A recent DealBeacon check does not mean the City has published newer code-enforcement data. Active-feed membership, vacancy flags, and demolition orders reflect the latest imported city snapshot and do not verify current on-site status —{' '}
                  <a
                    href={OMAHA_ACCELA_ENFORCEMENT_PORTAL_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 font-semibold text-brand-navy hover:text-blue-700 underline underline-offset-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    <span>verify live cases on Omaha Permits Portal</span>
                    <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                  </a>
                  .
                </p>
              </div>
            </div>
          )}

          {showHistoricalNotice && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-100 border border-slate-200 border-l-4 border-l-slate-500 text-xs text-slate-800">
              <Info className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                <strong className="font-semibold">Historical 2024 Baseline Only:</strong>{' '}
                Showing properties whose code cases appear solely in the static 2024 municipal extract and were never observed in Omaha&apos;s active feed. Historical records do not indicate current vacancy, active distress, or active demolition status.
              </p>
            </div>
          )}

          {showAbsentNotice && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-50/80 border border-amber-200 text-xs text-amber-950">
              <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                <strong className="font-semibold">Absent From Latest Active Feed:</strong>{' '}
                Cases previously observed in Omaha&apos;s active feed that no longer appear in the latest snapshot. Absence from the active feed does not confirm official municipal closure.
              </p>
            </div>
          )}

          {showHotlineNotice && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-sky-50 border border-dashed border-sky-300 text-xs text-sky-950">
              <FileQuestion className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                <strong className="font-semibold">Unverified 311 Citizen Complaints:</strong>{' '}
                Matched Omaha Mayor&apos;s Hotline property-condition requests represent citizen observations — NOT official municipal code violations. Context-only and disputed civic reports are excluded.
              </p>
            </div>
          )}

          {showTaxSaleNotice && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-50/70 border border-amber-200 text-xs text-amber-950">
              <Landmark className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                <strong className="font-semibold">Annual Tax-Sale Snapshot (Roll Year Shown on Badge):</strong>{' '}
                Sourced from the Douglas County Treasurer annual delinquent tax-sale roll (each badge displays the observed tax-sale roll year, distinct from DealBeacon&apos;s retrieval date). A historical tax-sale listing does not prove a current unpaid balance or active judicial foreclosure.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
