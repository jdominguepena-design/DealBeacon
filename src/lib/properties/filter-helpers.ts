/**
 * Pure URL-filter, active-chip, and pagination helpers for /properties discovery.
 * Strictly preserves all 15 pre-existing repository query parameters and adds
 * Stage 20a investor discovery filters + sorting without breaking backward compatibility.
 */

import { formatDisplayPropertyType, normalizeSearchQuery } from '@/lib/ui-helpers';
import {
  excludesZeroAssessedByDefault,
  getSchoolDistrictOption,
  getScoreTierFilterOption,
  parseAssessedValueBound,
  parseIsoCalendarDate,
  sanitizeAuthoritativeZip,
  sanitizeOutOfStateStatus,
  sanitizeSchoolDistrictCode,
  sanitizeScoreTierFilter,
  sanitizeSortOption,
  sanitizeTenureYears,
} from '@/lib/properties/discovery-constants';

export interface DiscoveryFilterParams {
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
  // Stage 20a Investor Discovery URL params
  zip?: string;
  schoolDistrict?: string;
  minAssessedValue?: string;
  maxAssessedValue?: string;
  outOfStateStatus?: string;
  transferredAfter?: string;
  transferredBefore?: string;
  minTransferTenureYears?: string;
  scoreTier?: string;
  sortBy?: string;
}

export type FilterChipTone = 'navy' | 'neutral' | 'rose' | 'amber' | 'sky';

export interface ActiveFilterChip {
  id: string;
  label: string;
  paramKeys: Array<keyof DiscoveryFilterParams>;
  tone: FilterChipTone;
}

export const ALL_DISCOVERY_FILTER_KEYS: ReadonlyArray<keyof DiscoveryFilterParams> = [
  'query',
  'zip',
  'schoolDistrict',
  'minAssessedValue',
  'maxAssessedValue',
  'outOfStateStatus',
  'transferredAfter',
  'transferredBefore',
  'minTransferTenureYears',
  'propertyType',
  'hasBuilding',
  'minYearBuilt',
  'maxYearBuilt',
  'corporateStatus',
  'absenteeStatus',
  'hasAuthoritativeAddress',
  'hasTaxSaleRecord',
  'hasPropertyConditionComplaint',
  'codeEnforcementFilter',
  'hasLatestActiveFeedVacancy',
  'hasLatestActiveFeedDemoOrder',
  'hasHistoricalOnlyVacancy',
  'hasHistoricalOnlyDemoOrder',
  'scoreTier',
  'sortBy',
];

const CODE_FILTER_LABELS: Record<string, { label: string; tone: FilterChipTone }> = {
  LATEST_ACTIVE_FEED: {
    label: 'Code: Latest Active Feed',
    tone: 'rose',
  },
  ABSENT_FROM_ACTIVE_FEED: {
    label: 'Code: Absent From Active Feed',
    tone: 'amber',
  },
  HISTORICAL_ONLY: {
    label: 'Code: Historical Only (2024)',
    tone: 'neutral',
  },
  ANY_CODE_CASE: {
    label: 'Code: Any Official Case',
    tone: 'neutral',
  },
};

const ABSENTEE_LABELS: Record<string, string> = {
  ABSENTEE: 'Likely Absentee (Est.)',
  LIKELY_ABSENTEE_ESTIMATED: 'Likely Absentee (Est.)',
  OWNER_OCCUPIED: 'Owner-Occupied (Est.)',
  OWNER_OCCUPIED_ESTIMATED: 'Owner-Occupied (Est.)',
  UNKNOWN: 'Absentee Unconfirmed',
};

const OUT_OF_STATE_LABELS: Record<string, { label: string; tone: FilterChipTone }> = {
  OUT_OF_STATE: {
    label: 'Out-of-State Mailing (Est.)',
    tone: 'amber',
  },
  IN_STATE: {
    label: 'In-State Mailing (Est.)',
    tone: 'neutral',
  },
  UNKNOWN: {
    label: 'Mailing State Unconfirmed',
    tone: 'neutral',
  },
};

function formatCompactDollar(amount: number): string {
  if (amount >= 1_000_000 && amount % 100_000 === 0) {
    return `$${(amount / 1_000_000).toFixed(amount % 1_000_000 === 0 ? 0 : 1)}M`;
  }
  if (amount >= 1_000 && amount % 1_000 === 0) {
    return `$${Math.round(amount / 1_000)}k`;
  }
  return `$${amount.toLocaleString('en-US')}`;
}

/**
 * Produces human-readable, provenance-accurate removable chips for every active filter.
 * Note: `sortBy` is controlled via the Sort selector and is intentionally not shown as a filter chip.
 */
export function buildActiveFilterChips(
  filters: DiscoveryFilterParams
): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];

  const normalizedQuery = normalizeSearchQuery(filters.query);
  if (normalizedQuery) {
    chips.push({
      id: 'query',
      label: `Search: "${normalizedQuery}"`,
      paramKeys: ['query'],
      tone: 'navy',
    });
  }

  const validScoreTier = sanitizeScoreTierFilter(filters.scoreTier);
  if (validScoreTier) {
    const opt = getScoreTierFilterOption(validScoreTier);
    chips.push({
      id: 'scoreTier',
      label: `Signal Tier: ${opt ? opt.label : validScoreTier}`,
      paramKeys: ['scoreTier'],
      tone: 'navy',
    });
  }

  const validZip = sanitizeAuthoritativeZip(filters.zip);
  if (validZip) {
    chips.push({
      id: 'zip',
      label: `ZIP: ${validZip}`,
      paramKeys: ['zip'],
      tone: 'navy',
    });
  }

  const validDistrict = sanitizeSchoolDistrictCode(filters.schoolDistrict);
  if (validDistrict) {
    const distOpt = getSchoolDistrictOption(validDistrict);
    chips.push({
      id: 'schoolDistrict',
      label: `School: ${distOpt ? distOpt.shortLabel : validDistrict}`,
      paramKeys: ['schoolDistrict'],
      tone: 'navy',
    });
  }

  const minAssessed = parseAssessedValueBound(filters.minAssessedValue);
  const maxAssessed = parseAssessedValueBound(filters.maxAssessedValue);
  if (minAssessed !== undefined || maxAssessed !== undefined) {
    const exclZero = excludesZeroAssessedByDefault({
      minAssessedValue: minAssessed,
      maxAssessedValue: maxAssessed,
    });
    const rangeLabel =
      minAssessed !== undefined && maxAssessed !== undefined
        ? `Assessed: ${formatCompactDollar(minAssessed)}–${formatCompactDollar(maxAssessed)}${
            minAssessed === 0 ? ' (incl. $0)' : ''
          }`
        : minAssessed !== undefined
        ? `Assessed: ${formatCompactDollar(minAssessed)}+${
            minAssessed === 0 ? ' (incl. $0)' : ''
          }`
        : `Assessed: ≤${formatCompactDollar(maxAssessed!)}${
            exclZero ? ' (excl. $0)' : ''
          }`;

    chips.push({
      id: 'assessedValue',
      label: rangeLabel,
      paramKeys: ['minAssessedValue', 'maxAssessedValue'],
      tone: 'navy',
    });
  }

  const validTenure = sanitizeTenureYears(filters.minTransferTenureYears);
  if (validTenure !== undefined) {
    chips.push({
      id: 'minTransferTenureYears',
      label: `Last Transfer: ${validTenure}+ yrs ago (Est.)`,
      paramKeys: ['minTransferTenureYears'],
      tone: 'neutral',
    });
  }

  const afterDate = parseIsoCalendarDate(filters.transferredAfter);
  const beforeDate = parseIsoCalendarDate(filters.transferredBefore);
  if (afterDate || beforeDate) {
    const dateLabel =
      afterDate && beforeDate
        ? `Transferred: ${afterDate}–${beforeDate}`
        : afterDate
        ? `Transferred: ≥${afterDate}`
        : `Transferred: ≤${beforeDate}`;
    chips.push({
      id: 'transferDate',
      label: dateLabel,
      paramKeys: ['transferredAfter', 'transferredBefore'],
      tone: 'neutral',
    });
  }

  if (filters.propertyType && filters.propertyType !== 'ALL') {
    chips.push({
      id: 'propertyType',
      label: `Type: ${formatDisplayPropertyType(filters.propertyType)}`,
      paramKeys: ['propertyType'],
      tone: 'neutral',
    });
  }

  if (filters.hasBuilding === 'true') {
    chips.push({
      id: 'hasBuilding',
      label: 'Structure: With Building',
      paramKeys: ['hasBuilding'],
      tone: 'neutral',
    });
  } else if (filters.hasBuilding === 'false') {
    chips.push({
      id: 'hasBuilding',
      label: 'Structure: No Building Recorded',
      paramKeys: ['hasBuilding'],
      tone: 'neutral',
    });
  }

  if (filters.hasAuthoritativeAddress === 'true') {
    chips.push({
      id: 'hasAuthoritativeAddress',
      label: 'Address: Assigned Situs',
      paramKeys: ['hasAuthoritativeAddress'],
      tone: 'neutral',
    });
  } else if (filters.hasAuthoritativeAddress === 'false') {
    chips.push({
      id: 'hasAuthoritativeAddress',
      label: 'Address: Unassigned Situs (PIN Only)',
      paramKeys: ['hasAuthoritativeAddress'],
      tone: 'neutral',
    });
  }

  if (filters.minYearBuilt || filters.maxYearBuilt) {
    const rangeLabel =
      filters.minYearBuilt && filters.maxYearBuilt
        ? `Built: ${filters.minYearBuilt}–${filters.maxYearBuilt}`
        : filters.minYearBuilt
        ? `Built: ${filters.minYearBuilt}+`
        : `Built: ≤${filters.maxYearBuilt}`;
    chips.push({
      id: 'yearBuilt',
      label: rangeLabel,
      paramKeys: ['minYearBuilt', 'maxYearBuilt'],
      tone: 'neutral',
    });
  }

  if (filters.corporateStatus === 'PROBABLE_CORPORATE_NAME') {
    chips.push({
      id: 'corporateStatus',
      label: 'Probable Business / Entity (Est.)',
      paramKeys: ['corporateStatus'],
      tone: 'neutral',
    });
  }

  if (filters.absenteeStatus && ABSENTEE_LABELS[filters.absenteeStatus]) {
    chips.push({
      id: 'absenteeStatus',
      label: ABSENTEE_LABELS[filters.absenteeStatus],
      paramKeys: ['absenteeStatus'],
      tone: 'neutral',
    });
  }

  const validOutOfState = sanitizeOutOfStateStatus(filters.outOfStateStatus);
  if (validOutOfState && OUT_OF_STATE_LABELS[validOutOfState]) {
    const cfg = OUT_OF_STATE_LABELS[validOutOfState];
    chips.push({
      id: 'outOfStateStatus',
      label: cfg.label,
      paramKeys: ['outOfStateStatus'],
      tone: cfg.tone,
    });
  }

  if (
    filters.codeEnforcementFilter &&
    CODE_FILTER_LABELS[filters.codeEnforcementFilter]
  ) {
    const cfg = CODE_FILTER_LABELS[filters.codeEnforcementFilter];
    chips.push({
      id: 'codeEnforcementFilter',
      label: cfg.label,
      paramKeys: ['codeEnforcementFilter'],
      tone: cfg.tone,
    });
  }

  if (filters.hasLatestActiveFeedVacancy === 'true') {
    chips.push({
      id: 'hasLatestActiveFeedVacancy',
      label: 'Vacancy Flag (Active Feed)',
      paramKeys: ['hasLatestActiveFeedVacancy'],
      tone: 'amber',
    });
  }

  if (filters.hasLatestActiveFeedDemoOrder === 'true') {
    chips.push({
      id: 'hasLatestActiveFeedDemoOrder',
      label: 'Demo Order (Active Feed)',
      paramKeys: ['hasLatestActiveFeedDemoOrder'],
      tone: 'rose',
    });
  }

  if (filters.hasHistoricalOnlyVacancy === 'true') {
    chips.push({
      id: 'hasHistoricalOnlyVacancy',
      label: 'Historical Vacancy (2024 Only)',
      paramKeys: ['hasHistoricalOnlyVacancy'],
      tone: 'neutral',
    });
  }

  if (filters.hasHistoricalOnlyDemoOrder === 'true') {
    chips.push({
      id: 'hasHistoricalOnlyDemoOrder',
      label: 'Historical Demo Order (2024 Only)',
      paramKeys: ['hasHistoricalOnlyDemoOrder'],
      tone: 'neutral',
    });
  }

  if (filters.hasTaxSaleRecord === 'true') {
    chips.push({
      id: 'hasTaxSaleRecord',
      label: 'Tax-Sale Snapshot',
      paramKeys: ['hasTaxSaleRecord'],
      tone: 'amber',
    });
  }

  if (filters.hasPropertyConditionComplaint === 'true') {
    chips.push({
      id: 'hasPropertyConditionComplaint',
      label: '311 Unverified Complaint',
      paramKeys: ['hasPropertyConditionComplaint'],
      tone: 'sky',
    });
  }

  return chips;
}

/**
 * Counts active non-search filters so the mobile Filter Drawer badge reflects
 * filters managed inside the drawer (distinct from the always-visible search bar).
 */
export function countActiveDrawerFilters(filters: DiscoveryFilterParams): number {
  return buildActiveFilterChips(filters).filter((chip) => chip.id !== 'query').length;
}

/**
 * Builds a clean /properties URL from a DiscoveryFilterParams object and optional overrides.
 * Always resets `page` unless explicitly supplied via `page`.
 * Preserves active `sortBy` across pagination and filter edits (omitting default `pin_asc`).
 */
export function buildDiscoveryUrl(
  base: DiscoveryFilterParams,
  overrides?: Partial<Record<keyof DiscoveryFilterParams, string | null>> & {
    page?: number | null;
  }
): string {
  const merged: Record<string, string | undefined | null> = { ...base };
  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (k === 'page') continue;
      merged[k] = typeof v === 'string' ? v : null;
    }
  }

  const params = new URLSearchParams();
  for (const key of ALL_DISCOVERY_FILTER_KEYS) {
    const raw = merged[key];
    if (!raw || raw === 'ALL') continue;
    if (key === 'sortBy') {
      const cleanSort = sanitizeSortOption(raw);
      if (cleanSort !== 'pin_asc') {
        params.set(key, cleanSort);
      }
      continue;
    }
    const trimmed = key === 'query' ? normalizeSearchQuery(raw) : raw.trim();
    if (trimmed) {
      params.set(key, trimmed);
    }
  }

  if (overrides?.page && overrides.page > 1) {
    params.set('page', String(overrides.page));
  }

  const qs = params.toString();
  return qs ? `/properties?${qs}` : '/properties';
}

/**
 * Computes a compact, accessible page number sequence (e.g., [1, 'ellipsis', 4, 5, 6, 'ellipsis', 47]).
 */
export function getPaginationWindow(
  currentPage: number,
  totalPages: number
): Array<number | 'ellipsis'> {
  if (totalPages <= 1) return [1];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const pages: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);

  if (start > 2) pages.push('ellipsis');
  for (let p = start; p <= end; p++) {
    pages.push(p);
  }
  if (end < totalPages - 1) pages.push('ellipsis');
  pages.push(totalPages);

  return pages;
}
