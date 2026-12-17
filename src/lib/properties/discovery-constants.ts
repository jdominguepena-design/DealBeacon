/**
 * Shared Stage 20a discovery constants, allowlists, and strict input sanitizers.
 * Pure TypeScript (no Prisma / DB runtime imports) so both Server and Client components
 * share a single source of truth for valid Omaha ZIPs, NebraskaMAP school districts,
 * sort enums, tenure presets, and $0-assessed exclusion semantics.
 */

export interface SchoolDistrictOption {
  code: string;
  officialName: string;
  shortLabel: string;
}

/**
 * Official NebraskaMAP Douglas County school district identifiers present across
 * all 163,049 matched eligible Omaha parcels.
 */
export const OMAHA_SCHOOL_DISTRICTS: ReadonlyArray<SchoolDistrictOption> = [
  { code: '280001', officialName: 'OMAHA PUBLIC SCHOOL DISTRICT', shortLabel: 'OPS' },
  { code: '280017', officialName: 'MILLARD PUBLIC SCHOOL DISTRICT', shortLabel: 'Millard' },
  { code: '280066', officialName: 'WESTSIDE COMM. SCHOOL DISTRICT', shortLabel: 'Westside' },
  { code: '280010', officialName: 'ELKHORN PUBLIC SCHOOL DISTRICT', shortLabel: 'Elkhorn' },
  { code: '280054', officialName: 'RALSTON PUBLIC SCHOOL DISTRICT', shortLabel: 'Ralston' },
] as const;

const SCHOOL_DISTRICT_BY_CODE = new Map<string, SchoolDistrictOption>(
  OMAHA_SCHOOL_DISTRICTS.map((d) => [d.code, d])
);

export function getSchoolDistrictOption(
  code: string | null | undefined
): SchoolDistrictOption | null {
  if (!code) return null;
  return SCHOOL_DISTRICT_BY_CODE.get(code.trim()) ?? null;
}

export function sanitizeSchoolDistrictCode(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return SCHOOL_DISTRICT_BY_CODE.has(trimmed) ? trimmed : undefined;
}

/**
 * Valid authoritative 5-digit Omaha-area ZIP codes observed on eligible INSIDE_OMAHA parcels.
 * Explicitly excludes blank/null values and upstream sentinel placeholders ("0", "00000", "68000").
 */
export const VALID_OMAHA_ZIP_CODES: ReadonlyArray<string> = [
  '68018',
  '68022',
  '68102',
  '68104',
  '68105',
  '68106',
  '68107',
  '68108',
  '68110',
  '68111',
  '68112',
  '68114',
  '68116',
  '68117',
  '68118',
  '68122',
  '68124',
  '68127',
  '68130',
  '68131',
  '68132',
  '68134',
  '68135',
  '68136',
  '68137',
  '68138',
  '68144',
  '68147',
  '68152',
  '68154',
  '68157',
  '68164',
] as const;

const SENTINEL_INVALID_ZIPS = new Set(['00000', '68000', '99999']);
const FIVE_DIGIT_ZIP_RE = /^\d{5}$/;

/**
 * Validates and cleans a 5-digit ZIP code.
 * Rejects blank strings, non-5-digit values ("0"), and sentinel placeholders ("00000", "68000").
 */
export function sanitizeAuthoritativeZip(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!FIVE_DIGIT_ZIP_RE.test(trimmed)) return undefined;
  if (SENTINEL_INVALID_ZIPS.has(trimmed)) return undefined;
  return trimmed;
}

export type OutOfStateFilterValue = 'OUT_OF_STATE' | 'IN_STATE' | 'UNKNOWN';

const VALID_OUT_OF_STATE_VALUES = new Set<OutOfStateFilterValue>([
  'OUT_OF_STATE',
  'IN_STATE',
  'UNKNOWN',
]);

export function sanitizeOutOfStateStatus(
  raw: string | null | undefined
): OutOfStateFilterValue | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim() as OutOfStateFilterValue;
  return VALID_OUT_OF_STATE_VALUES.has(trimmed) ? trimmed : undefined;
}

export type ScoreTierFilterValue = 'HIGH' | 'MODERATE_PLUS' | 'MILD_PLUS';

/**
 * Calibrated Stage 20b.4 Phase 2B score-tier minimums (v2.0.0).
 * Kept in sync with SCORING_CONFIG_V2.tiers (verified by offline regression tests).
 */
export const SCORE_TIER_MIN_SCORES: Readonly<Record<ScoreTierFilterValue, number>> = {
  HIGH: 50,
  MODERATE_PLUS: 30,
  MILD_PLUS: 15,
} as const;

export const SCORE_TIER_FILTER_OPTIONS: ReadonlyArray<{
  value: ScoreTierFilterValue;
  label: string;
  shortLabel: string;
  minScore: number;
}> = [
  { value: 'HIGH', label: 'High Signals (50+)', shortLabel: 'High (50+)', minScore: 50 },
  {
    value: 'MODERATE_PLUS',
    label: 'Moderate or Higher (30+)',
    shortLabel: 'Moderate+ (30+)',
    minScore: 30,
  },
  {
    value: 'MILD_PLUS',
    label: 'Mild or Higher (15+)',
    shortLabel: 'Mild+ (15+)',
    minScore: 15,
  },
] as const;

const VALID_SCORE_TIER_VALUES = new Set<ScoreTierFilterValue>([
  'HIGH',
  'MODERATE_PLUS',
  'MILD_PLUS',
]);

export function sanitizeScoreTierFilter(
  raw: string | null | undefined
): ScoreTierFilterValue | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toUpperCase() as ScoreTierFilterValue;
  return VALID_SCORE_TIER_VALUES.has(trimmed) ? trimmed : undefined;
}

export function getScoreTierMinScore(tier: ScoreTierFilterValue): number {
  return SCORE_TIER_MIN_SCORES[tier];
}

export function getScoreTierFilterOption(tier: ScoreTierFilterValue) {
  return SCORE_TIER_FILTER_OPTIONS.find((o) => o.value === tier) ?? null;
}

export type PropertySortOption =
  | 'pin_asc'
  | 'score_desc'
  | 'assessed_desc'
  | 'assessed_asc'
  | 'transfer_desc'
  | 'transfer_asc'
  | 'year_built_desc'
  | 'year_built_asc'
  | 'address_asc'
  | 'address_desc';

/**
 * User-selectable directory sort options for /properties.
 */
export const DISCOVERY_SORT_OPTIONS: ReadonlyArray<{
  value: PropertySortOption;
  label: string;
}> = [
  { value: 'pin_asc', label: 'Parcel PIN (Default)' },
  { value: 'score_desc', label: 'Highest Signal Score' },
  { value: 'assessed_desc', label: 'Assessed Value: High to Low' },
  { value: 'assessed_asc', label: 'Assessed Value: Low to High' },
  { value: 'transfer_desc', label: 'Last Recorded Transfer: Newest' },
  { value: 'transfer_asc', label: 'Last Recorded Transfer: Oldest' },
  { value: 'year_built_desc', label: 'Year Built: Newest' },
  { value: 'year_built_asc', label: 'Year Built: Oldest' },
  { value: 'address_asc', label: 'Address: A to Z' },
  { value: 'address_desc', label: 'Address: Z to A' },
] as const;

const VALID_SORT_SET = new Set<PropertySortOption>(
  DISCOVERY_SORT_OPTIONS.map((o) => o.value)
);

export function sanitizeSortOption(raw: string | null | undefined): PropertySortOption {
  if (!raw || typeof raw !== 'string') return 'pin_asc';
  const trimmed = raw.trim() as PropertySortOption;
  return VALID_SORT_SET.has(trimmed) ? trimmed : 'pin_asc';
}

export function isSnapshotBackedSort(sortBy: PropertySortOption): boolean {
  return (
    sortBy === 'assessed_desc' ||
    sortBy === 'assessed_asc' ||
    sortBy === 'transfer_desc' ||
    sortBy === 'transfer_asc'
  );
}

export function isScoreBackedSort(sortBy: PropertySortOption): boolean {
  return sortBy === 'score_desc';
}

export const TRANSFER_TENURE_PRESETS: ReadonlyArray<{
  years: number;
  label: string;
}> = [
  { years: 5, label: '5+ years since last transfer (Est.)' },
  { years: 10, label: '10+ years since last transfer (Est.)' },
  { years: 15, label: '15+ years since last transfer (Est.)' },
  { years: 20, label: '20+ years since last transfer (Est.)' },
  { years: 30, label: '30+ years since last transfer (Est.)' },
] as const;

const VALID_TENURE_SET = new Set<number>(TRANSFER_TENURE_PRESETS.map((p) => p.years));

export function sanitizeTenureYears(
  raw: string | number | null | undefined
): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(n) || !VALID_TENURE_SET.has(n)) return undefined;
  return n;
}

export const MAX_ASSESSED_FILTER_DOLLARS = 500_000_000;

/**
 * Parses a non-negative integer dollar bound for assessed-value filtering.
 * Explicitly preserves 0 so users can pass minAssessedValue=0 to include $0/exempt rolls.
 */
export function parseAssessedValueBound(
  raw: string | number | null | undefined
): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > MAX_ASSESSED_FILTER_DOLLARS) {
      return undefined;
    }
    return Math.floor(raw);
  }
  const cleaned = raw.replace(/[$,\s]/g, '').trim();
  if (!cleaned || !/^\d+$/.test(cleaned)) return undefined;
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_ASSESSED_FILTER_DOLLARS) {
    return undefined;
  }
  return parsed;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Validates a strict calendar ISO date (YYYY-MM-DD) within [1900-01-01, referenceToday].
 * Rejects impossible calendar dates such as 2024-02-31.
 */
export function parseIsoCalendarDate(
  raw: string | null | undefined,
  referenceDateIso?: string
): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) return undefined;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return undefined;

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return undefined;
  }

  const maxIso = referenceDateIso ?? new Date().toISOString().slice(0, 10);
  if (trimmed > maxIso) return undefined;

  return trimmed;
}

/**
 * Computes the UTC calendar cutoff date (YYYY-MM-DD) N years before referenceDateIso.
 * Handles leap-day rollover cleanly (e.g., Feb 29 -> Feb 28 on non-leap years).
 */
export function computeTenureCutoffDateIso(
  years: number,
  referenceDateIso?: string
): string {
  const refIso = referenceDateIso ?? new Date().toISOString().slice(0, 10);
  const [y, m, d] = refIso.split('-').map(Number);
  const targetYear = y - years;
  const candidate = new Date(Date.UTC(targetYear, m - 1, d));
  if (candidate.getUTCMonth() !== m - 1) {
    // Leap-day clamp to Feb 28
    return new Date(Date.UTC(targetYear, m - 1, 28)).toISOString().slice(0, 10);
  }
  return candidate.toISOString().slice(0, 10);
}

/**
 * Resolves effective transfer date bounds by combining explicit date range inputs
 * with an optional estimated tenure preset (always keeping the stricter upper bound).
 */
export function resolveEffectiveTransferBounds(params: {
  transferredAfter?: string;
  transferredBefore?: string;
  minTransferTenureYears?: number;
  referenceDateIso?: string;
}): {
  effectiveTransferredAfter?: string;
  effectiveTransferredBefore?: string;
  appliedTenureCutoffIso?: string;
} {
  const after = parseIsoCalendarDate(params.transferredAfter, params.referenceDateIso);
  const before = parseIsoCalendarDate(params.transferredBefore, params.referenceDateIso);
  const tenureYears = sanitizeTenureYears(params.minTransferTenureYears);

  let effectiveBefore = before;
  let appliedTenureCutoffIso: string | undefined;

  if (tenureYears !== undefined) {
    appliedTenureCutoffIso = computeTenureCutoffDateIso(
      tenureYears,
      params.referenceDateIso
    );
    if (!effectiveBefore || appliedTenureCutoffIso < effectiveBefore) {
      effectiveBefore = appliedTenureCutoffIso;
    }
  }

  return {
    effectiveTransferredAfter: after,
    effectiveTransferredBefore: effectiveBefore,
    appliedTenureCutoffIso,
  };
}

/**
 * Single source of truth for Stage 20a's $0-assessed exclusion policy:
 * When a maximum assessed value is supplied WITHOUT an explicit minimum assessed value
 * (including min=0), $0/tax-exempt rolls are excluded by default so investor price-ceiling
 * searches are not flooded by tax-exempt civic/religious parcels.
 * Setting minAssessedValue=0 explicitly includes $0 assessed records.
 */
export function excludesZeroAssessedByDefault(params: {
  minAssessedValue?: number | string | null;
  maxAssessedValue?: number | string | null;
}): boolean {
  const minVal = parseAssessedValueBound(params.minAssessedValue);
  const maxVal = parseAssessedValueBound(params.maxAssessedValue);
  return maxVal !== undefined && minVal === undefined;
}
