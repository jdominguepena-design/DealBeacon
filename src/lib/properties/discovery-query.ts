/**
 * Shared parser converting URL query parameters into `EligiblePropertyFilterParams`.
 *
 * Used in two modes:
 * - Lenient (`strict: false`, default): preserves `/properties` directory behavior where
 *   unknown/invalid query fragments are ignored safely and inverted ranges surface banners.
 * - Strict (`strict: true`): used by `GET /api/properties/export` to fail closed with
 *   HTTP 400 `VALIDATION_ERROR` on malformed values, invalid enums, out-of-range numbers,
 *   control characters, or inverted ranges.
 */

import type {
  CodeEnforcementFilterMode,
  EligiblePropertyFilterParams,
} from '@/lib/repositories/property-repository';
import type { DiscoveryFilterParams } from '@/lib/properties/filter-helpers';
import {
  DISCOVERY_SORT_OPTIONS,
  MAX_ASSESSED_FILTER_DOLLARS,
  OMAHA_SCHOOL_DISTRICTS,
  SCORE_TIER_FILTER_OPTIONS,
  TRANSFER_TENURE_PRESETS,
  parseAssessedValueBound,
  parseIsoCalendarDate,
  sanitizeAuthoritativeZip,
  sanitizeOutOfStateStatus,
  sanitizeSchoolDistrictCode,
  sanitizeScoreTierFilter,
  sanitizeSortOption,
  sanitizeTenureYears,
} from '@/lib/properties/discovery-constants';
import {
  MAX_SAVED_SEARCH_QUERY_LENGTH,
  ResearchValidationError,
} from '@/lib/research/constants';

const VALID_SORT_VALUES = new Set<string>(DISCOVERY_SORT_OPTIONS.map((o) => o.value));
const VALID_PROPERTY_TYPES = new Set<string>([
  'ALL',
  'RESIDENTIAL',
  'COMMERCIAL',
  'TAX_EXEMPT',
  'UTILITY',
  'INDUSTRIAL',
  'MULTI_FAMILY',
  'AGRICULTURAL',
  'CONDOMINIUM',
  'SINGLE_FAMILY',
  'VACANT_LOT',
  'OTHER',
  'UNKNOWN',
]);
const VALID_ABSENTEE_STATUSES = new Set<string>([
  'ABSENTEE',
  'OWNER_OCCUPIED',
  'LIKELY_ABSENTEE_ESTIMATED',
  'OWNER_OCCUPIED_ESTIMATED',
  'UNKNOWN',
]);
const VALID_CODE_ENFORCEMENT_MODES = new Set<string>([
  'LATEST_ACTIVE_FEED',
  'ABSENT_FROM_ACTIVE_FEED',
  'HISTORICAL_ONLY',
  'ANY_CODE_CASE',
]);
const VALID_CORPORATE_STATUSES = new Set<string>([
  'PROBABLE_CORPORATE_NAME',
  'INDIVIDUAL',
]);

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const STRICT_INT_RE = /^\d+$/;

function parseBooleanFlag(
  raw: string | undefined,
  paramName: string,
  strict: boolean
): boolean | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (strict) {
    throw new ResearchValidationError(
      `Invalid ${paramName} value. Expected "true" or "false".`
    );
  }
  return undefined;
}

function parseYearBound(
  raw: string | undefined,
  paramName: string,
  strict: boolean
): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (strict) {
    if (!STRICT_INT_RE.test(trimmed)) {
      throw new ResearchValidationError(`Invalid ${paramName}. Expected a 4-digit year.`);
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1800 || parsed > 2100) {
      throw new ResearchValidationError(
        `${paramName} must be between 1800 and 2100.`
      );
    }
    return parsed;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export interface ParsedDiscoveryQueryResult {
  filters: EligiblePropertyFilterParams;
  rangeWarnings: string[];
}

export function extractDiscoveryParamsFromSearchParams(
  searchParams: URLSearchParams
): DiscoveryFilterParams {
  const get = (key: keyof DiscoveryFilterParams): string | undefined => {
    const val = searchParams.get(key);
    return val === null ? undefined : val;
  };

  return {
    query: get('query'),
    propertyType: get('propertyType'),
    hasBuilding: get('hasBuilding'),
    minYearBuilt: get('minYearBuilt'),
    maxYearBuilt: get('maxYearBuilt'),
    corporateStatus: get('corporateStatus'),
    absenteeStatus: get('absenteeStatus'),
    hasAuthoritativeAddress: get('hasAuthoritativeAddress'),
    hasTaxSaleRecord: get('hasTaxSaleRecord'),
    hasPropertyConditionComplaint: get('hasPropertyConditionComplaint'),
    codeEnforcementFilter: get('codeEnforcementFilter'),
    hasLatestActiveFeedVacancy: get('hasLatestActiveFeedVacancy'),
    hasLatestActiveFeedDemoOrder: get('hasLatestActiveFeedDemoOrder'),
    hasHistoricalOnlyVacancy: get('hasHistoricalOnlyVacancy'),
    hasHistoricalOnlyDemoOrder: get('hasHistoricalOnlyDemoOrder'),
    zip: get('zip'),
    schoolDistrict: get('schoolDistrict'),
    minAssessedValue: get('minAssessedValue'),
    maxAssessedValue: get('maxAssessedValue'),
    outOfStateStatus: get('outOfStateStatus'),
    transferredAfter: get('transferredAfter'),
    transferredBefore: get('transferredBefore'),
    minTransferTenureYears: get('minTransferTenureYears'),
    scoreTier: get('scoreTier'),
    sortBy: get('sortBy'),
  };
}

export function parseDiscoveryFilterParams(
  params: DiscoveryFilterParams,
  options?: { strict?: boolean; referenceDateIso?: string }
): ParsedDiscoveryQueryResult {
  const strict = options?.strict === true;
  const referenceDateIso = options?.referenceDateIso;
  const filters: EligiblePropertyFilterParams = {};

  if (referenceDateIso) {
    filters.referenceDateIso = referenceDateIso;
  }

  // Search query
  if (params.query !== undefined) {
    if (strict && CONTROL_CHAR_RE.test(params.query)) {
      throw new ResearchValidationError('Search query contains invalid control characters.');
    }
    const trimmed = params.query.trim();
    if (trimmed.length > 0) {
      if (strict && trimmed.length > MAX_SAVED_SEARCH_QUERY_LENGTH) {
        throw new ResearchValidationError(
          `Search query must be ${MAX_SAVED_SEARCH_QUERY_LENGTH} characters or fewer.`
        );
      }
      filters.query = trimmed;
    }
  }

  // Authoritative 5-digit ZIP
  if (params.zip !== undefined && params.zip.trim() !== '') {
    const validZip = sanitizeAuthoritativeZip(params.zip);
    if (validZip) {
      filters.zip = validZip;
    } else if (strict) {
      throw new ResearchValidationError(
        'Invalid zip code. Expected a valid 5-digit Omaha ZIP code.'
      );
    }
  }

  // Official NebraskaMAP school district code
  if (params.schoolDistrict !== undefined && params.schoolDistrict.trim() !== '') {
    const validSchool = sanitizeSchoolDistrictCode(params.schoolDistrict);
    if (validSchool) {
      filters.schoolDistrictCode = validSchool;
    } else if (strict) {
      const codes = OMAHA_SCHOOL_DISTRICTS.map((d) => d.code).join(', ');
      throw new ResearchValidationError(
        `Invalid schoolDistrict. Allowed official district codes: ${codes}.`
      );
    }
  }

  // Assessed value bounds (0 explicitly preserves $0/exempt rolls)
  let minAssessed: number | undefined;
  let maxAssessed: number | undefined;

  if (params.minAssessedValue !== undefined && params.minAssessedValue.trim() !== '') {
    minAssessed = parseAssessedValueBound(params.minAssessedValue);
    if (minAssessed !== undefined) {
      filters.minAssessedValue = minAssessed;
    } else if (strict) {
      throw new ResearchValidationError(
        `Invalid minAssessedValue. Expected an integer between 0 and ${MAX_ASSESSED_FILTER_DOLLARS}.`
      );
    }
  }

  if (params.maxAssessedValue !== undefined && params.maxAssessedValue.trim() !== '') {
    maxAssessed = parseAssessedValueBound(params.maxAssessedValue);
    if (maxAssessed !== undefined) {
      filters.maxAssessedValue = maxAssessed;
    } else if (strict) {
      throw new ResearchValidationError(
        `Invalid maxAssessedValue. Expected an integer between 0 and ${MAX_ASSESSED_FILTER_DOLLARS}.`
      );
    }
  }

  // Out-of-state owner mailing status
  if (params.outOfStateStatus !== undefined && params.outOfStateStatus.trim() !== '') {
    const validOutOfState = sanitizeOutOfStateStatus(params.outOfStateStatus);
    if (validOutOfState) {
      filters.outOfStateStatus = validOutOfState;
    } else if (strict) {
      throw new ResearchValidationError(
        'Invalid outOfStateStatus. Allowed values: OUT_OF_STATE, IN_STATE, UNKNOWN.'
      );
    }
  }

  // Recorded transfer date bounds (strict ISO calendar date <= today)
  let validTransferredAfter: string | undefined;
  let validTransferredBefore: string | undefined;

  if (params.transferredAfter !== undefined && params.transferredAfter.trim() !== '') {
    validTransferredAfter = parseIsoCalendarDate(params.transferredAfter, referenceDateIso);
    if (validTransferredAfter) {
      filters.transferredAfter = validTransferredAfter;
    } else if (strict) {
      throw new ResearchValidationError(
        'Invalid transferredAfter date. Expected YYYY-MM-DD (1900-01-01 through today).'
      );
    }
  }

  if (params.transferredBefore !== undefined && params.transferredBefore.trim() !== '') {
    validTransferredBefore = parseIsoCalendarDate(params.transferredBefore, referenceDateIso);
    if (validTransferredBefore) {
      filters.transferredBefore = validTransferredBefore;
    } else if (strict) {
      throw new ResearchValidationError(
        'Invalid transferredBefore date. Expected YYYY-MM-DD (1900-01-01 through today).'
      );
    }
  }

  // Estimated transfer tenure presets
  if (
    params.minTransferTenureYears !== undefined &&
    params.minTransferTenureYears.trim() !== ''
  ) {
    const validTenure = sanitizeTenureYears(params.minTransferTenureYears);
    if (validTenure !== undefined) {
      filters.minTransferTenureYears = validTenure;
    } else if (strict) {
      const presets = TRANSFER_TENURE_PRESETS.map((p) => p.years).join(', ');
      throw new ResearchValidationError(
        `Invalid minTransferTenureYears. Allowed presets: ${presets}.`
      );
    }
  }

  // Signal score tier filter (excludes non-investable/unscored parcels when active)
  if (params.scoreTier !== undefined && params.scoreTier.trim() !== '') {
    const validScoreTier = sanitizeScoreTierFilter(params.scoreTier);
    if (validScoreTier) {
      filters.scoreTier = validScoreTier;
    } else if (strict) {
      const allowed = SCORE_TIER_FILTER_OPTIONS.map((o) => o.value).join(', ');
      throw new ResearchValidationError(
        `Invalid scoreTier. Allowed values: ${allowed}.`
      );
    }
  }

  // Sort option
  if (params.sortBy !== undefined && params.sortBy.trim() !== '') {
    const trimmedSort = params.sortBy.trim();
    if (strict && !VALID_SORT_VALUES.has(trimmedSort)) {
      throw new ResearchValidationError(
        `Invalid sortBy. Allowed values: ${Array.from(VALID_SORT_VALUES).join(', ')}.`
      );
    }
    const sortBy = sanitizeSortOption(trimmedSort);
    if (sortBy !== 'pin_asc') {
      filters.sortBy = sortBy;
    }
  }

  // Property type
  if (params.propertyType !== undefined && params.propertyType.trim() !== '') {
    const pt = params.propertyType.trim();
    if (strict && !VALID_PROPERTY_TYPES.has(pt)) {
      throw new ResearchValidationError(
        `Invalid propertyType. Allowed values: ${Array.from(VALID_PROPERTY_TYPES).join(', ')}.`
      );
    }
    if (pt !== 'ALL') {
      filters.propertyType = pt;
    }
  }

  // Boolean structure/address/signal flags
  const hasBuilding = parseBooleanFlag(params.hasBuilding, 'hasBuilding', strict);
  if (hasBuilding !== undefined) filters.hasBuilding = hasBuilding;

  const hasAuthoritativeAddress = parseBooleanFlag(
    params.hasAuthoritativeAddress,
    'hasAuthoritativeAddress',
    strict
  );
  if (hasAuthoritativeAddress !== undefined) {
    filters.hasAuthoritativeAddress = hasAuthoritativeAddress;
  }

  const minYearBuilt = parseYearBound(params.minYearBuilt, 'minYearBuilt', strict);
  if (minYearBuilt !== undefined) filters.minYearBuilt = minYearBuilt;

  const maxYearBuilt = parseYearBound(params.maxYearBuilt, 'maxYearBuilt', strict);
  if (maxYearBuilt !== undefined) filters.maxYearBuilt = maxYearBuilt;

  // Corporate status
  if (params.corporateStatus !== undefined && params.corporateStatus.trim() !== '') {
    const corp = params.corporateStatus.trim();
    if (corp === 'PROBABLE_CORPORATE_NAME') {
      filters.corporateStatus = 'PROBABLE_CORPORATE_NAME';
    } else if (strict && corp === 'INDIVIDUAL') {
      filters.corporateStatus = 'INDIVIDUAL';
    } else if (strict && !VALID_CORPORATE_STATUSES.has(corp)) {
      throw new ResearchValidationError(
        'Invalid corporateStatus. Allowed values: PROBABLE_CORPORATE_NAME, INDIVIDUAL.'
      );
    }
  }

  // Absentee status
  if (params.absenteeStatus !== undefined && params.absenteeStatus.trim() !== '') {
    const abs = params.absenteeStatus.trim();
    if (VALID_ABSENTEE_STATUSES.has(abs)) {
      filters.absenteeStatus = abs as EligiblePropertyFilterParams['absenteeStatus'];
    } else if (strict) {
      throw new ResearchValidationError(
        `Invalid absenteeStatus. Allowed values: ${Array.from(VALID_ABSENTEE_STATUSES).join(', ')}.`
      );
    }
  }

  const hasTaxSaleRecord = parseBooleanFlag(
    params.hasTaxSaleRecord,
    'hasTaxSaleRecord',
    strict
  );
  if (hasTaxSaleRecord !== undefined) filters.hasTaxSaleRecord = hasTaxSaleRecord;

  const hasPropertyConditionComplaint = parseBooleanFlag(
    params.hasPropertyConditionComplaint,
    'hasPropertyConditionComplaint',
    strict
  );
  if (hasPropertyConditionComplaint !== undefined) {
    filters.hasPropertyConditionComplaint = hasPropertyConditionComplaint;
  }

  // Code enforcement filter
  if (
    params.codeEnforcementFilter !== undefined &&
    params.codeEnforcementFilter.trim() !== ''
  ) {
    const ce = params.codeEnforcementFilter.trim();
    if (VALID_CODE_ENFORCEMENT_MODES.has(ce)) {
      filters.codeEnforcementFilter = ce as CodeEnforcementFilterMode;
    } else if (strict) {
      throw new ResearchValidationError(
        `Invalid codeEnforcementFilter. Allowed values: ${Array.from(VALID_CODE_ENFORCEMENT_MODES).join(', ')}.`
      );
    }
  }

  const hasLatestActiveFeedVacancy = parseBooleanFlag(
    params.hasLatestActiveFeedVacancy,
    'hasLatestActiveFeedVacancy',
    strict
  );
  if (hasLatestActiveFeedVacancy !== undefined) {
    filters.hasLatestActiveFeedVacancy = hasLatestActiveFeedVacancy;
  }

  const hasLatestActiveFeedDemoOrder = parseBooleanFlag(
    params.hasLatestActiveFeedDemoOrder,
    'hasLatestActiveFeedDemoOrder',
    strict
  );
  if (hasLatestActiveFeedDemoOrder !== undefined) {
    filters.hasLatestActiveFeedDemoOrder = hasLatestActiveFeedDemoOrder;
  }

  const hasHistoricalOnlyVacancy = parseBooleanFlag(
    params.hasHistoricalOnlyVacancy,
    'hasHistoricalOnlyVacancy',
    strict
  );
  if (hasHistoricalOnlyVacancy === true) {
    filters.hasHistoricalOnlyVacancy = true;
  } else if (strict && hasHistoricalOnlyVacancy === false) {
    throw new ResearchValidationError(
      'Invalid hasHistoricalOnlyVacancy value. Only "true" is supported.'
    );
  }

  const hasHistoricalOnlyDemoOrder = parseBooleanFlag(
    params.hasHistoricalOnlyDemoOrder,
    'hasHistoricalOnlyDemoOrder',
    strict
  );
  if (hasHistoricalOnlyDemoOrder === true) {
    filters.hasHistoricalOnlyDemoOrder = true;
  } else if (strict && hasHistoricalOnlyDemoOrder === false) {
    throw new ResearchValidationError(
      'Invalid hasHistoricalOnlyDemoOrder value. Only "true" is supported.'
    );
  }

  // Range inversion checks
  const rangeWarnings: string[] = [];
  if (
    minAssessed !== undefined &&
    maxAssessed !== undefined &&
    minAssessed > maxAssessed
  ) {
    const msg = `Minimum assessed value ($${minAssessed.toLocaleString()}) exceeds maximum assessed value ($${maxAssessed.toLocaleString()}).`;
    if (strict) throw new ResearchValidationError(msg);
    rangeWarnings.push(msg);
  }
  if (
    validTransferredAfter &&
    validTransferredBefore &&
    validTransferredAfter > validTransferredBefore
  ) {
    const msg = `Transferred-after date (${validTransferredAfter}) is later than transferred-before date (${validTransferredBefore}).`;
    if (strict) throw new ResearchValidationError(msg);
    rangeWarnings.push(msg);
  }
  if (
    strict &&
    minYearBuilt !== undefined &&
    maxYearBuilt !== undefined &&
    minYearBuilt > maxYearBuilt
  ) {
    throw new ResearchValidationError(
      `Minimum year built (${minYearBuilt}) exceeds maximum year built (${maxYearBuilt}).`
    );
  }

  return { filters, rangeWarnings };
}
