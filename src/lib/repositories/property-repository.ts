if (typeof window !== 'undefined') {
  throw new Error('This module can only be executed on the server.');
}
import { PrismaClient, Prisma } from '@prisma/client';
import { prisma as defaultPrisma } from '../db';
import { INVESTOR_ELIGIBLE_WHERE } from '../geo/eligibility';
import {
  DISPUTED_HOTLINE_REQUEST_IDS,
  HotlineInvestorRelevance,
  classifyHotlineInvestorRelevance,
  buildConditionComplaintPrismaWhere,
} from '../relevance-policy';
import { CodeViolationDTO, CodeEnforcementPublisherContext } from '@/types';
import { extractAuthoritativeGisAttributes } from '../ingestion/douglas-parcel/normalize';
import type { AuthoritativeGisAttributes } from '../ingestion/douglas-parcel/types';
import {
  resolvePropertyImagery,
  type PropertyImageryAsset,
} from '../imagery';
import { NEBRASKAMAP_PARCEL_CONFIG } from '../ingestion/nebraskamap-parcels/config';
import type {
  ConsiderationStatus,
  InstrumentReferenceFormat,
  PropertyAssessmentTransferDTO,
  TransferDateStatus,
  ValuationState,
} from '../ingestion/nebraskamap-parcels/types';
import {
  OFFICIALLY_CLOSED_STAGES,
  QUARANTINED_CODE_VIOLATION_MATCH_STATUSES,
  PropertyCodeEnforcementSummary,
  filterNonQuarantinedCodeViolations,
  summarizePropertyCodeEnforcement,
} from '../code-enforcement/freshness';
import {
  OutOfStateFilterValue,
  PropertySortOption,
  ScoreTierFilterValue,
  excludesZeroAssessedByDefault,
  getScoreTierMinScore,
  isScoreBackedSort,
  isSnapshotBackedSort,
  parseAssessedValueBound,
  resolveEffectiveTransferBounds,
  sanitizeAuthoritativeZip,
  sanitizeOutOfStateStatus,
  sanitizeSchoolDistrictCode,
  sanitizeScoreTierFilter,
  sanitizeSortOption,
  sanitizeTenureYears,
} from '../properties/discovery-constants';
import {
  hydratePersistedScoreV2,
  PERSISTED_SCORE_SCHEMA_VERSION_V2,
  SCORING_CONFIG_V2,
  toCompactPropertyScoreSummaryV2,
  type CompactPropertyScoreSummaryV2,
  type HydratedPropertyScoreV2,
} from '../scoring/v2';

export { DISPUTED_HOTLINE_REQUEST_IDS, type HotlineInvestorRelevance };
export type {
  PropertyCodeEnforcementSummary,
  PropertyAssessmentTransferDTO,
  PropertySortOption,
  OutOfStateFilterValue,
  ScoreTierFilterValue,
  CompactPropertyScoreSummaryV2,
  HydratedPropertyScoreV2,
};

export type AssessmentSnapshotAvailability =
  | 'AVAILABLE'
  | 'UNMATCHED_IN_SNAPSHOT'
  | 'MIGRATION_PENDING';

export type CodeEnforcementFilterMode =
  | 'LATEST_ACTIVE_FEED'
  | 'ABSENT_FROM_ACTIVE_FEED'
  | 'HISTORICAL_ONLY'
  | 'ANY_CODE_CASE';

/**
 * Filter parameters for querying eligible Omaha properties.
 */
export interface EligiblePropertyFilterParams {
  query?: string;           // Case-insensitive search across PIN, Address, or Owner Name
  propertyType?: string;    // e.g. RESIDENTIAL, COMMERCIAL, MULTI_FAMILY, INDUSTRIAL
  countyClass?: string;     // Raw Douglas County CLASS ('R', 'C', 'M', 'I', etc.)
  hasBuilding?: boolean;    // true: squareFeet > 0 OR yearBuilt > 0; false: squareFeet IS NULL AND yearBuilt IS NULL
  minYearBuilt?: number;
  maxYearBuilt?: number;
  isAbsentee?: boolean;     // Filter by ownershipRecords.some(isAbsentee === true)
  isCorporate?: boolean;    // Filter by ownershipRecords.some(isCorporate === true)
  corporateStatus?: 'PROBABLE_CORPORATE_NAME' | 'INDIVIDUAL';
  absenteeStatus?:
    | 'ABSENTEE'
    | 'OWNER_OCCUPIED'
    | 'LIKELY_ABSENTEE_ESTIMATED'
    | 'OWNER_OCCUPIED_ESTIMATED'
    | 'UNKNOWN';
  hasAuthoritativeAddress?: boolean; // Filter by whether parcel has assigned street situs
  hasTaxSaleRecord?: boolean;        // Filter properties with linked tax sale snapshot record
  hasPropertyConditionComplaint?: boolean; // Filter properties with potential condition complaint
  codeEnforcementFilter?: CodeEnforcementFilterMode; // Provenance-aware code enforcement filter
  hasLatestActiveFeedVacancy?: boolean;    // Strictly PRESENT_IN_ACTIVE_FEED & isVacant & non-closed
  hasLatestActiveFeedDemoOrder?: boolean;  // Strictly PRESENT_IN_ACTIVE_FEED & hasDemoOrder & non-closed
  hasHistoricalOnlyVacancy?: boolean;      // Strictly HISTORICAL_BASELINE_ONLY & isVacant, excluding active-feed vacancy
  hasHistoricalOnlyDemoOrder?: boolean;    // Strictly HISTORICAL_BASELINE_ONLY & hasDemoOrder, excluding active-feed demo
  // Stage 20a: Investor Discovery filters & sorting
  zip?: string;                            // Validated 5-digit Omaha ZIP code
  outOfStateStatus?: OutOfStateFilterValue; // Stage 19b corrected owner mailing status (OUT_OF_STATE | IN_STATE | UNKNOWN)
  minAssessedValue?: number;               // Latest NebraskaMAP totalAssessedValue >= min (0 explicitly includes $0/exempt)
  maxAssessedValue?: number;               // Latest NebraskaMAP totalAssessedValue <= max (excludes $0 unless min === 0)
  schoolDistrictCode?: string;             // Official NebraskaMAP Douglas County school district code
  transferredAfter?: string;               // ISO YYYY-MM-DD lower bound (transferDateStatus === 'VALID' only)
  transferredBefore?: string;              // ISO YYYY-MM-DD upper bound (transferDateStatus === 'VALID' only)
  minTransferTenureYears?: number;         // Est. years since last valid recorded transfer (5 | 10 | 15 | 20 | 30)
  scoreTier?: ScoreTierFilterValue;        // Stage 20b.4 Phase 2C.1: HIGH (50+) | MODERATE_PLUS (30+) | MILD_PLUS (15+)
  sortBy?: PropertySortOption;             // User-selectable deterministic ordering
  /** Optional deterministic UTC YYYY-MM-DD reference date for tenure cutoff evaluation */
  referenceDateIso?: string;
}

/**
 * Bounded pagination parameters.
 */
export interface PaginationParams {
  page?: number;     // 1-based page index, defaults to 1
  pageSize?: number; // Records per page, defaults to 25, clamped to [1, 100]
}

/**
 * Pagination metadata returned with list queries.
 */
export interface PaginationMeta {
  page: number;
  pageSize: number;
  totalRecords: number;
  totalPages: number;
  hasPreviousPage: boolean;
  hasNextPage: boolean;
}

export type DisplayOwnerClassification =
  | 'PROBABLE_INDIVIDUAL'
  | 'PROBABLE_BUSINESS'
  | 'GOVERNMENT_OR_PUBLIC'
  | 'UNKNOWN';

/**
 * Strong tokens indicating government or public jurisdiction entities.
 */
const GOVERNMENT_ENTITY_REGEX =
  /\b(UNITED STATES|USA|CITY OF|COUNTY OF|STATE OF|OMAHA HOUSING AUTHORITY|HOUSING AUTHORITY|HOUSING AUTHOR|SCHOOL DISTRICT|SCH DIST|BOARD OF REGENTS|UNIVERSITY OF|DEPARTMENT OF|PUBLIC POWER|DISTRICT \d+|METROPOLITAN UTILITIES|AIRPORT AUTHORITY|SANITARY & IMPROVEMENT|NAT RES|NATURAL RESOURCES|CORPS OF ENGINEERS|POSTAL SERVICE|INTERNAL REVENUE|FEDERAL|COMMUNITY COLLEGE)\b/i;

/**
 * Strong tokens indicating business, institutional, or legal entities.
 */
const BUSINESS_ENTITY_REGEX =
  /\b(LLC|L\.L\.C\.|INC|INCORPORATED|CORP|CORPORATION|LP|L\.P\.|LLP|L\.L\.P\.|LTD|COMPANY|CO|BANK|FEDERAL CREDIT UNION|N\.A\.|NATIONAL ASSOCIATION|CHURCH|PARISH|MINISTRY|TEMPLE|SYNAGOGUE|MOSQUE|CONGREGATION|BAPTIST|LUTHERAN|METHODIST|PRESBYTERIAN|CATHOLIC|EPISCOPAL|DIOCESE|SOCIETY|ASSOCIATION|ASSN|FOUNDATION|TRUST|ESTATE|HOLDINGS|PROPERTIES|ENTERPRISES|INVESTMENTS|PARTNERS|ACADEMY|HOSPITAL|COMMUNITY PLAYHOUSE)\b/i;

/**
 * Derives a conservative, read-only display classification for owner records.
 * Distinguishes:
 *  - PROBABLE_INDIVIDUAL
 *  - PROBABLE_BUSINESS
 *  - GOVERNMENT_OR_PUBLIC
 *  - UNKNOWN
 *
 * This never alters the underlying database corporateStatus enum or county owner names.
 */
export function deriveDisplayOwnerClassification(
  ownerName: string | null | undefined,
  dcaAccountType?: string | null,
  storedCorporateStatus?: string | null
): DisplayOwnerClassification {
  if (!ownerName || typeof ownerName !== 'string') {
    return 'UNKNOWN';
  }

  const clean = ownerName.trim().toUpperCase();
  if (!clean || clean === 'CONFIDENTIAL' || clean === 'UNKNOWN') {
    return 'UNKNOWN';
  }

  // 1. Government / Public entity checks
  if (dcaAccountType === 'Ex Government' || GOVERNMENT_ENTITY_REGEX.test(clean)) {
    return 'GOVERNMENT_OR_PUBLIC';
  }

  // 2. Business / Entity checks
  if (storedCorporateStatus === 'PROBABLE_CORPORATE_NAME' || BUSINESS_ENTITY_REGEX.test(clean)) {
    return 'PROBABLE_BUSINESS';
  }

  // 3. Fallback: Probable natural person / individual
  return 'PROBABLE_INDIVIDUAL';
}

export interface PropertyAssessmentSummaryDTO {
  assessmentYear: number;
  totalAssessedValue: number | null;
  valuationState: ValuationState;
  schoolDistrictCode: string | null;
  schoolDistrictName: string | null;
  recordedTransferDate: string | null;
  transferDateStatus: TransferDateStatus;
  recordedConsideration: number | null;
  considerationStatus: ConsiderationStatus;
  isMultiParcelInstrument: boolean;
}

/**
 * Clean, safe DTO for real property summary in lists.
 * Strictly excludes unverified synthetic fields (scores, fake debt, fake violations).
 */
export interface RealPropertySummaryDTO {
  id: string;
  parcelId: string; // Preserves leading zeros (e.g. "0235720000")
  address: string;
  hasAuthoritativeAddress: boolean;
  city: string;
  state: string;
  zip: string | null;
  propertyType: string;
  countyClass: string | null;
  yearBuilt: number | null;
  squareFeet: number | null;
  lotSizeSqFt: number | null;
  condition: string | null;
  quality: string | null;
  latitude: number | null;
  longitude: number | null;
  municipalJurisdiction: 'INSIDE_OMAHA';
  assessorUrl: string | null;
  treasurerUrl: string | null;
  hasTaxSaleRecord: boolean;
  /** Distinct observed tax-sale roll years sorted descending (e.g. ['2024']); empty if unavailable */
  taxSaleYears?: string[];
  /** Latest DealBeacon retrieval date across matched tax-sale rows (distinct from tax-sale roll year) */
  latestTaxSaleObservedAt?: string | null;
  hasPropertyConditionComplaint: boolean;
  codeEnforcementSummary: PropertyCodeEnforcementSummary;
  assessmentSummary: PropertyAssessmentSummaryDTO | null;
  /** Compact fail-closed v2 opportunity score summary for directory & list views (omits full evidence breakdown) */
  opportunityScoreSummary?: CompactPropertyScoreSummaryV2;
  owner: {
    ownerName: string | null;
    ownerClassification: DisplayOwnerClassification;
    isAbsentee: boolean | null; // null when absenteeStatus is UNKNOWN or unverified
    isCorporate: boolean;
    absenteeStatus: string | null;
    corporateStatus: string | null;
    outOfStateStatus: string | null;
    hasSeparateMailingAddress: boolean;
  } | null;
  provenance: {
    sourceName: string;
    sourceRecordId: string;
    ingestedAt: string;
  } | null;
}

export interface PropertyHotlineReportDTO {
  id: string;
  requestId: string | null;
  reportCategory: string | null;
  problemType: string | null;
  locationText: string | null;
  status: string | null;
  recordKind: string;
  reportedAt: string | null;
  completedAt: string | null;
  sourceUrl: string | null;
  sourceObjectId: number | null;
  matchStatus: string;
  matchConfidence: string | null;
  matchMethod: string | null;
  locationAssociation: string;
  investorRelevance: HotlineInvestorRelevance;
  investorRationale: string | null;
  isDisputed: boolean;
  disputeNotes: string | null;
  disputeReason: string | null;
}

export interface PropertyTaxLienDTO {
  id: string;
  sourceName: string;
  sourceObjectId: number;
  sourcePin: string;
  taxYear: string | null;
  amountCents: number;
  amountFormatted: string;
  observationStatus: string;
  matchStatus: string;
  firstObservedAt: string;
  lastObservedAt: string;
}

/**
 * Clean, safe DTO for real property detail view.
 */
export interface RealPropertyDetailDTO
  extends Omit<RealPropertySummaryDTO, 'opportunityScoreSummary'> {
  /** Full fail-closed hydrated v2 opportunity score with itemized evidence and excluded records */
  opportunityScoreSummary?: HydratedPropertyScoreV2;
  legalDescription: string | null;
  dcaAccountType: string | null;
  geometryGeoJson: any | null;
  imagery: PropertyImageryAsset;
  gisAttributes?: AuthoritativeGisAttributes | null;
  ownerDetail: {
    ownerName: string | null;
    ownerClassification: DisplayOwnerClassification;
    mailingAddress: string | null; // Raw mailing address or null if unassigned/blank
    mailingCity: string | null;
    mailingState: string | null;
    mailingZip: string | null;
    isAbsentee: boolean | null; // null when absenteeStatus is UNKNOWN or unverified
    isOutOfState: boolean | null; // null when outOfStateStatus is UNKNOWN
    isCorporate: boolean;
    absenteeStatus: string | null;
    outOfStateStatus: string | null;
    corporateStatus: string | null;
    rawStoredCorporateStatus: string | null;
    rawStoredAbsenteeStatus: string | null;
  } | null;
  provenanceDetail: {
    sourceName: string;
    sourceRecordId: string;
    ingestionRunId: string | null;
    matchedStatus: string;
    ingestedAt: string;
  } | null;
  hotlineReports: PropertyHotlineReportDTO[];
  taxLiens: PropertyTaxLienDTO[];
  codeViolations: CodeViolationDTO[];
  codeEnforcementPublisherContext: CodeEnforcementPublisherContext | null;
  assessmentTransfer: PropertyAssessmentTransferDTO | null;
  assessmentSnapshotStatus: AssessmentSnapshotAvailability;
}

const MAX_PAGINATION_PAGE = 10000;

/**
 * Clamps pagination options to safe bounds.
 */
export function sanitizePagination(pagination?: PaginationParams): { page: number; pageSize: number; skip: number } {
  const rawPage = Math.floor(pagination?.page ?? 1);
  const page = Math.max(1, Math.min(Number.isFinite(rawPage) ? rawPage : 1, MAX_PAGINATION_PAGE));
  const rawSize = Math.floor(pagination?.pageSize ?? 25);
  const pageSize = Math.max(1, Math.min(Number.isFinite(rawSize) ? rawSize : 25, 100)); // Enforce max 100
  const skip = (page - 1) * pageSize;
  return { page, pageSize, skip };
}

const CLOSED_STAGES_ARRAY = Array.from(OFFICIALLY_CLOSED_STAGES);
const QUARANTINED_MATCH_STATUSES_ARRAY = Array.from(
  QUARANTINED_CODE_VIOLATION_MATCH_STATUSES
);

/**
 * Extracts matched tax-sale roll years (descending, deduplicated) and latest DealBeacon
 * retrieval timestamp without fabricating missing years.
 */
export function extractObservedTaxSaleSummary(
  records?: Array<{
    matchStatus?: string | null;
    taxYear?: string | null;
    lastObservedAt?: Date | string | null;
  }> | null
): {
  hasTaxSaleRecord: boolean;
  taxSaleYears: string[];
  latestTaxSaleObservedAt: string | null;
} {
  if (!records || records.length === 0) {
    return {
      hasTaxSaleRecord: false,
      taxSaleYears: [],
      latestTaxSaleObservedAt: null,
    };
  }

  const matched = records.filter(
    (t) => t.matchStatus === 'MATCHED_TO_CANONICAL_PROPERTY'
  );
  if (matched.length === 0) {
    return {
      hasTaxSaleRecord: false,
      taxSaleYears: [],
      latestTaxSaleObservedAt: null,
    };
  }

  const yearSet = new Set<string>();
  let latestObservedMs: number | null = null;

  for (const row of matched) {
    const cleanYear = typeof row.taxYear === 'string' ? row.taxYear.trim() : '';
    if (cleanYear) {
      yearSet.add(cleanYear);
    }
    if (row.lastObservedAt) {
      const dt =
        row.lastObservedAt instanceof Date
          ? row.lastObservedAt
          : new Date(row.lastObservedAt);
      const ms = dt.getTime();
      if (!Number.isNaN(ms) && (latestObservedMs === null || ms > latestObservedMs)) {
        latestObservedMs = ms;
      }
    }
  }

  const taxSaleYears = Array.from(yearSet).sort((a, b) => {
    const numA = Number(a);
    const numB = Number(b);
    if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
      return numB - numA;
    }
    return b.localeCompare(a);
  });

  return {
    hasTaxSaleRecord: true,
    taxSaleYears,
    latestTaxSaleObservedAt:
      latestObservedMs !== null ? new Date(latestObservedMs).toISOString() : null,
  };
}

/**
 * Builds provenance-aware Prisma WHERE conditions for code-enforcement filters.
 * Strictly separates latest-active-feed cases from historical-only 2024 baseline records,
 * ensures vacancy/demolition filters never match historical-only flags, and excludes
 * quarantined PIN-conflict / unverified PIN-transition records from all filters.
 */
export function buildCodeEnforcementPrismaConditions(
  filters?: Pick<
    EligiblePropertyFilterParams,
    | 'codeEnforcementFilter'
    | 'hasLatestActiveFeedVacancy'
    | 'hasLatestActiveFeedDemoOrder'
    | 'hasHistoricalOnlyVacancy'
    | 'hasHistoricalOnlyDemoOrder'
  >
): Prisma.PropertyWhereInput[] {
  if (!filters) return [];
  const conditions: Prisma.PropertyWhereInput[] = [];
  const nonQuarantined = { matchStatus: { notIn: QUARANTINED_MATCH_STATUSES_ARRAY } };

  if (filters.codeEnforcementFilter === 'LATEST_ACTIVE_FEED') {
    conditions.push({
      codeViolations: {
        some: {
          ...nonQuarantined,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  } else if (filters.codeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED') {
    conditions.push({
      codeViolations: {
        some: {
          ...nonQuarantined,
          activeFeedStatus: 'ABSENT_FROM_LATEST_ACTIVE',
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  } else if (filters.codeEnforcementFilter === 'HISTORICAL_ONLY') {
    conditions.push({
      codeViolations: {
        some: {
          ...nonQuarantined,
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
        },
      },
    });
    conditions.push({
      codeViolations: {
        none: {
          ...nonQuarantined,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  } else if (filters.codeEnforcementFilter === 'ANY_CODE_CASE') {
    conditions.push({
      codeViolations: {
        some: {
          ...nonQuarantined,
        },
      },
    });
  }

  if (filters.hasLatestActiveFeedVacancy === true) {
    conditions.push({
      codeViolations: {
        some: {
          ...nonQuarantined,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          isVacant: true,
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  } else if (filters.hasLatestActiveFeedVacancy === false) {
    conditions.push({
      codeViolations: {
        none: {
          ...nonQuarantined,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          isVacant: true,
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  }

  if (filters.hasLatestActiveFeedDemoOrder === true) {
    conditions.push({
      codeViolations: {
        some: {
          ...nonQuarantined,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          hasDemoOrder: true,
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  } else if (filters.hasLatestActiveFeedDemoOrder === false) {
    conditions.push({
      codeViolations: {
        none: {
          ...nonQuarantined,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          hasDemoOrder: true,
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  }

  if (filters.hasHistoricalOnlyVacancy === true) {
    conditions.push({
      codeViolations: {
        some: {
          ...nonQuarantined,
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          isVacant: true,
        },
      },
    });
    conditions.push({
      codeViolations: {
        none: {
          ...nonQuarantined,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          isVacant: true,
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  }

  if (filters.hasHistoricalOnlyDemoOrder === true) {
    conditions.push({
      codeViolations: {
        some: {
          ...nonQuarantined,
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          hasDemoOrder: true,
        },
      },
    });
    conditions.push({
      codeViolations: {
        none: {
          ...nonQuarantined,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          hasDemoOrder: true,
          enforcementStage: { notIn: CLOSED_STAGES_ARRAY },
        },
      },
    });
  }

  return conditions;
}

/**
 * Fetches authoritative publisher-freshness metadata from the latest successful
 * OMAHA_CODE_VIOLATIONS_ACTIVE IngestionRun. Never invents timestamps.
 */
export async function getActiveCodeFeedPublisherContext(
  db: PrismaClient = defaultPrisma
): Promise<CodeEnforcementPublisherContext | null> {
  try {
    const latestRun = await db.ingestionRun.findFirst({
      where: {
        sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
        status: 'SUCCESS',
      },
      orderBy: [{ completedAt: 'desc' }, { startedAt: 'desc' }],
      select: {
        id: true,
        sourceName: true,
        completedAt: true,
        statsJson: true,
      },
    });

    if (!latestRun) return null;

    const stats = (latestRun.statsJson as Record<string, any>) || {};
    return {
      sourceName: latestRun.sourceName,
      latestRunId: latestRun.id,
      lastObservedAt: latestRun.completedAt ? latestRun.completedAt.toISOString() : null,
      upstreamLayerLastEditAt:
        typeof stats.upstreamLayerLastEditAt === 'string'
          ? stats.upstreamLayerLastEditAt
          : null,
      upstreamMaxCaseUpdatedAt:
        typeof stats.upstreamMaxCaseUpdatedAt === 'string'
          ? stats.upstreamMaxCaseUpdatedAt
          : null,
    };
  } catch {
    return null;
  }
}

/**
 * Strict missing-table detector for unmigrated environments (e.g. TEST/production prior to
 * `20261207172000_add_parcel_assessment_snapshots`).
 * Matches ONLY explicit Prisma P2021 (typed queries) or P2010 + PostgreSQL SQLSTATE 42P01
 * (parameterized raw queries). Never matches by error-message substrings so unrelated
 * operational, timeout, permission, or column-drift errors always propagate.
 */
export function isPrismaMissingTableError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = 'code' in err ? (err as { code?: unknown }).code : undefined;
  if (code === 'P2021') return true;
  if (code === 'P2010' && 'meta' in err) {
    const meta = (err as { meta?: unknown }).meta;
    if (typeof meta === 'object' && meta !== null && 'code' in meta) {
      return (meta as { code?: unknown }).code === '42P01';
    }
  }
  return false;
}

/**
 * Returns true if any NebraskaMAP ParcelAssessmentSnapshot filter is active.
 */
export function hasActiveSnapshotFilters(filters?: EligiblePropertyFilterParams): boolean {
  if (!filters) return false;
  const minAssessed = parseAssessedValueBound(filters.minAssessedValue);
  const maxAssessed = parseAssessedValueBound(filters.maxAssessedValue);
  const school = sanitizeSchoolDistrictCode(filters.schoolDistrictCode);
  const { effectiveTransferredAfter, effectiveTransferredBefore } = resolveEffectiveTransferBounds({
    transferredAfter: filters.transferredAfter,
    transferredBefore: filters.transferredBefore,
    minTransferTenureYears: sanitizeTenureYears(filters.minTransferTenureYears),
    referenceDateIso: filters.referenceDateIso,
  });
  return (
    minAssessed !== undefined ||
    maxAssessed !== undefined ||
    school !== undefined ||
    effectiveTransferredAfter !== undefined ||
    effectiveTransferredBefore !== undefined
  );
}

/**
 * Builds the strict Prisma WHERE clause enforcing INVESTOR_ELIGIBLE_WHERE.
 * All disjunctive groups (`query`, `hasBuilding=true`) are pushed into `where.AND`
 * so multiple filters always compose with logical AND.
 */
export function buildPrismaWhere(filters?: EligiblePropertyFilterParams): Prisma.PropertyWhereInput {
  const where: Prisma.PropertyWhereInput = {
    ...INVESTOR_ELIGIBLE_WHERE, // Absolute fail-closed predicate: municipalJurisdiction: 'INSIDE_OMAHA'
  };

  if (!filters) return where;

  const andConditions: Prisma.PropertyWhereInput[] = [];

  // Search filter across PIN, Address, or Owner Name (isolated inside AND so it composes safely with hasBuilding)
  if (filters.query) {
    const q = filters.query.trim();
    if (q) {
      andConditions.push({
        OR: [
          { parcelId: { contains: q, mode: 'insensitive' } },
          { address: { contains: q, mode: 'insensitive' } },
          {
            ownershipRecords: {
              some: {
                ownerName: { contains: q, mode: 'insensitive' },
              },
            },
          },
        ],
      });
    }
  }

  if (filters.propertyType && filters.propertyType !== 'ALL') {
    where.propertyType = filters.propertyType;
  }

  if (filters.countyClass && filters.countyClass !== 'ALL') {
    where.countyClass = filters.countyClass;
  }

  const validZip = sanitizeAuthoritativeZip(filters.zip);
  if (validZip) {
    where.zip = validZip;
  }

  if (filters.hasAuthoritativeAddress !== undefined) {
    where.hasAuthoritativeAddress = filters.hasAuthoritativeAddress;
  }

  if (filters.hasBuilding === true) {
    andConditions.push({
      OR: [{ squareFeet: { gt: 0 } }, { yearBuilt: { gt: 0 } }],
    });
  } else if (filters.hasBuilding === false) {
    andConditions.push({ squareFeet: null }, { yearBuilt: null });
  }

  if (filters.minYearBuilt !== undefined || filters.maxYearBuilt !== undefined) {
    where.yearBuilt = {
      ...(where.yearBuilt as Prisma.IntNullableFilter ?? {}),
      ...(filters.minYearBuilt !== undefined ? { gte: filters.minYearBuilt } : {}),
      ...(filters.maxYearBuilt !== undefined ? { lte: filters.maxYearBuilt } : {}),
    };
  }

  // Ownership filters (including Stage 19b corrected outOfStateStatus)
  const ownershipConditions: Prisma.OwnershipRecordWhereInput = {};
  let hasOwnershipFilter = false;

  if (filters.isAbsentee !== undefined) {
    ownershipConditions.isAbsentee = filters.isAbsentee;
    hasOwnershipFilter = true;
  }

  if (filters.isCorporate !== undefined) {
    ownershipConditions.isCorporate = filters.isCorporate;
    hasOwnershipFilter = true;
  }

  if (filters.corporateStatus) {
    ownershipConditions.corporateStatus = filters.corporateStatus;
    hasOwnershipFilter = true;
  }

  const outOfState = sanitizeOutOfStateStatus(filters.outOfStateStatus);
  if (outOfState) {
    ownershipConditions.outOfStateStatus = outOfState;
    hasOwnershipFilter = true;
  }

  if (filters.absenteeStatus) {
    if (
      filters.absenteeStatus === 'ABSENTEE' ||
      filters.absenteeStatus === 'LIKELY_ABSENTEE_ESTIMATED'
    ) {
      ownershipConditions.absenteeStatus = {
        in: ['LIKELY_ABSENTEE_ESTIMATED', 'ABSENTEE'],
      };
    } else if (
      filters.absenteeStatus === 'OWNER_OCCUPIED' ||
      filters.absenteeStatus === 'OWNER_OCCUPIED_ESTIMATED'
    ) {
      ownershipConditions.absenteeStatus = {
        in: ['OWNER_OCCUPIED_ESTIMATED', 'OWNER_OCCUPIED'],
      };
    } else {
      ownershipConditions.absenteeStatus = filters.absenteeStatus;
    }
    hasOwnershipFilter = true;
  }

  if (hasOwnershipFilter) {
    where.ownershipRecords = {
      some: ownershipConditions,
    };
  }

  // Stage 20a: Latest valid NebraskaMAP Assessment & Transfer snapshot filters
  const minAssessed = parseAssessedValueBound(filters.minAssessedValue);
  const maxAssessed = parseAssessedValueBound(filters.maxAssessedValue);
  const schoolDistrict = sanitizeSchoolDistrictCode(filters.schoolDistrictCode);
  const { effectiveTransferredAfter, effectiveTransferredBefore } = resolveEffectiveTransferBounds({
    transferredAfter: filters.transferredAfter,
    transferredBefore: filters.transferredBefore,
    minTransferTenureYears: sanitizeTenureYears(filters.minTransferTenureYears),
    referenceDateIso: filters.referenceDateIso,
  });

  if (
    minAssessed !== undefined ||
    maxAssessed !== undefined ||
    schoolDistrict !== undefined ||
    effectiveTransferredAfter !== undefined ||
    effectiveTransferredBefore !== undefined
  ) {
    const snapshotWhere: Prisma.ParcelAssessmentSnapshotWhereInput = {
      isLatest: true,
    };

    if (minAssessed !== undefined || maxAssessed !== undefined) {
      const valFilter: Prisma.DecimalNullableFilter = { not: null };
      if (minAssessed !== undefined) {
        valFilter.gte = minAssessed;
      } else if (excludesZeroAssessedByDefault({ minAssessedValue: minAssessed, maxAssessedValue: maxAssessed })) {
        // Max assessed without explicit min excludes $0/tax-exempt rolls by default
        valFilter.gt = 0;
      }
      if (maxAssessed !== undefined) {
        valFilter.lte = maxAssessed;
      }
      snapshotWhere.totalAssessedValue = valFilter;
    }

    if (schoolDistrict !== undefined) {
      snapshotWhere.schoolDistrictCode = schoolDistrict;
    }

    if (effectiveTransferredAfter !== undefined || effectiveTransferredBefore !== undefined) {
      // Strictly require valid source transfer date — never infer tenure on missing/quarantined dates
      snapshotWhere.transferDateStatus = 'VALID';
      const dateFilter: Prisma.DateTimeNullableFilter = { not: null };
      if (effectiveTransferredAfter !== undefined) {
        dateFilter.gte = new Date(`${effectiveTransferredAfter}T00:00:00.000Z`);
      }
      if (effectiveTransferredBefore !== undefined) {
        dateFilter.lte = new Date(`${effectiveTransferredBefore}T23:59:59.999Z`);
      }
      snapshotWhere.recordedTransferDate = dateFilter;
    }

    andConditions.push({
      parcelAssessmentSnapshots: {
        some: snapshotWhere,
      },
    });
  }

  // Public record filter: Tax-Sale Snapshot Record
  if (filters.hasTaxSaleRecord === true) {
    where.taxLienRecords = {
      some: {
        matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
      },
    };
  } else if (filters.hasTaxSaleRecord === false) {
    where.taxLienRecords = {
      none: {
        matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
      },
    };
  }

  // Public record filter: Potential Property-Condition Complaint
  // Excludes disputed IDs, context-only, civic/infrastructure, and unknown
  if (filters.hasPropertyConditionComplaint === true) {
    where.hotlineReports = {
      some: buildConditionComplaintPrismaWhere(),
    };
  } else if (filters.hasPropertyConditionComplaint === false) {
    where.hotlineReports = {
      none: buildConditionComplaintPrismaWhere(),
    };
  }

  // Provenance-aware Code Enforcement filters
  const codeConditions = buildCodeEnforcementPrismaConditions(filters);
  if (codeConditions.length > 0) {
    andConditions.push(...codeConditions);
  }

  // Stage 20b.4 Phase 2C.1: Fail-closed v2 score-tier filter
  // Strictly requires valid v2 persisted breakdown and ELIGIBLE ranking status so unscored,
  // legacy, version-mismatched, and non-investable parcels never match investor score tiers.
  const validScoreTier = sanitizeScoreTierFilter(filters.scoreTier);
  if (validScoreTier) {
    const minScore = getScoreTierMinScore(validScoreTier);
    andConditions.push(
      { opportunityScore: { gte: minScore } },
      { lastScoredAt: { not: null } },
      {
        scoreBreakdownJson: {
          path: ['schemaVersion'],
          equals: PERSISTED_SCORE_SCHEMA_VERSION_V2,
        },
      },
      {
        scoreBreakdownJson: {
          path: ['scoreVersion'],
          equals: SCORING_CONFIG_V2.scoreVersion,
        },
      },
      {
        scoreBreakdownJson: {
          path: ['eligibilityStatus'],
          equals: 'ELIGIBLE',
        },
      }
    );
  }

  if (andConditions.length > 0) {
    where.AND = andConditions;
  }

  return where;
}

/**
 * Maps a raw Prisma Property record to RealPropertySummaryDTO.
 */
function mapToSummaryDTO(
  record: any,
  publisherContext?: CodeEnforcementPublisherContext | null,
  assessmentSummary: PropertyAssessmentSummaryDTO | null = null
): RealPropertySummaryDTO {
  const primaryOwner = record.ownershipRecords?.[0] ?? null;
  const primarySource = record.sourceRecords?.[0] ?? null;

  const hasSeparateMailing = Boolean(
    primaryOwner?.mailingAddress &&
    primaryOwner.mailingAddress.trim() !== '' &&
    primaryOwner.mailingAddress !== record.address
  );

  let isAbsentee: boolean | null = null;
  if (
    primaryOwner?.absenteeStatus === 'ABSENTEE' ||
    primaryOwner?.absenteeStatus === 'LIKELY_ABSENTEE_ESTIMATED'
  ) {
    isAbsentee = true;
  } else if (
    primaryOwner?.absenteeStatus === 'OWNER_OCCUPIED' ||
    primaryOwner?.absenteeStatus === 'OWNER_OCCUPIED_ESTIMATED'
  ) {
    isAbsentee = false;
  }

  const ownerClassification = deriveDisplayOwnerClassification(
    primaryOwner?.ownerName,
    record.dcaAccountType,
    primaryOwner?.corporateStatus
  );

  const { hasTaxSaleRecord, taxSaleYears, latestTaxSaleObservedAt } =
    extractObservedTaxSaleSummary(record.taxLienRecords);

  const hasPropertyConditionComplaint = Boolean(
    record.hotlineReports &&
    record.hotlineReports.length > 0 &&
    record.hotlineReports.some(
      (r: any) => classifyHotlineInvestorRelevance(r) === 'POTENTIAL_PROPERTY_CONDITION'
    )
  );

  const codeEnforcementSummary = summarizePropertyCodeEnforcement(
    record.codeViolations ? mapCodeViolations(record.codeViolations) : [],
    { publisherContext }
  );

  const opportunityScoreSummary = toCompactPropertyScoreSummaryV2(
    hydratePersistedScoreV2({
      opportunityScore: record.opportunityScore,
      dataConfidence: record.dataConfidence,
      scoreBreakdownJson: record.scoreBreakdownJson,
      lastScoredAt: record.lastScoredAt,
    })
  );

  return {
    id: record.id,
    parcelId: record.parcelId, // Strict preservation of leading zeros
    address: record.address,
    hasAuthoritativeAddress: record.hasAuthoritativeAddress,
    city: record.city,
    state: record.state,
    zip: sanitizeAuthoritativeZip(record.zip) ?? null,
    propertyType: record.propertyType,
    countyClass: record.countyClass ?? null,
    yearBuilt: record.yearBuilt ?? null,
    squareFeet: record.squareFeet ?? null,
    lotSizeSqFt:
      record.lotSizeSqFt !== null && record.lotSizeSqFt !== undefined
        ? Number.isSafeInteger(Number(record.lotSizeSqFt))
          ? Number(record.lotSizeSqFt)
          : null
        : null,
    condition: record.condition ?? null,
    quality: record.quality ?? null,
    latitude: record.latitude ?? null,
    longitude: record.longitude ?? null,
    municipalJurisdiction: 'INSIDE_OMAHA',
    assessorUrl: record.assessorUrl ?? null,
    treasurerUrl: record.treasurerUrl ?? null,
    hasTaxSaleRecord,
    taxSaleYears,
    latestTaxSaleObservedAt,
    hasPropertyConditionComplaint,
    codeEnforcementSummary,
    assessmentSummary,
    opportunityScoreSummary,
    owner: primaryOwner
      ? {
          ownerName: primaryOwner.ownerName ?? null,
          ownerClassification,
          isAbsentee,
          isCorporate: primaryOwner.isCorporate ?? false,
          absenteeStatus: primaryOwner.absenteeStatus ?? null,
          corporateStatus: primaryOwner.corporateStatus ?? null,
          outOfStateStatus: primaryOwner.outOfStateStatus ?? null,
          hasSeparateMailingAddress: hasSeparateMailing,
        }
      : null,
    provenance: primarySource
      ? {
          sourceName: primarySource.sourceName,
          sourceRecordId: primarySource.sourceRecordId,
          ingestedAt: primarySource.ingestedAt.toISOString(),
        }
      : null,
  };
}

/**
 * Counts eligible Omaha properties matching criteria.
 */
export async function countEligibleProperties(
  filters?: EligiblePropertyFilterParams,
  db: PrismaClient = defaultPrisma
): Promise<number> {
  const where = buildPrismaWhere(filters);
  return db.property.count({ where });
}

const CODE_VIOLATION_SUMMARY_SELECT = {
  caseNumber: true,
  sourceName: true,
  matchStatus: true,
  enforcementStage: true,
  statusCurrent: true,
  statusCurrentMapped: true,
  status: true,
  isVacant: true,
  hasDemoOrder: true,
  lastUpdatedSource: true,
  activeFeedStatus: true,
  lastSeenInActiveFeedAt: true,
  absentFromActiveFeedAt: true,
} as const;

function buildPropertySummarySelect() {
  return {
    id: true,
    parcelId: true,
    address: true,
    hasAuthoritativeAddress: true,
    city: true,
    state: true,
    zip: true,
    propertyType: true,
    countyClass: true,
    dcaAccountType: true,
    yearBuilt: true,
    squareFeet: true,
    lotSizeSqFt: true,
    condition: true,
    quality: true,
    latitude: true,
    longitude: true,
    municipalJurisdiction: true,
    assessorUrl: true,
    treasurerUrl: true,
    opportunityScore: true,
    dataConfidence: true,
    scoreBreakdownJson: true,
    lastScoredAt: true,
    taxLienRecords: {
      where: { matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY' },
      orderBy: [
        { taxYear: 'desc' },
        { lastObservedAt: 'desc' },
      ] as Prisma.TaxLienRecordOrderByWithRelationInput[],
      take: 5,
      select: {
        matchStatus: true,
        taxYear: true,
        lastObservedAt: true,
      },
    },
    hotlineReports: {
      where: buildConditionComplaintPrismaWhere(),
      take: 1,
      select: {
        id: true,
        requestId: true,
        reportCategory: true,
        problemType: true,
        matchAuditJson: true,
      },
    },
    codeViolations: {
      where: {
        matchStatus: { notIn: QUARANTINED_MATCH_STATUSES_ARRAY },
      },
      select: CODE_VIOLATION_SUMMARY_SELECT,
    },
    ownershipRecords: {
      take: 1,
      select: {
        ownerName: true,
        mailingAddress: true,
        isAbsentee: true,
        isCorporate: true,
        absenteeStatus: true,
        corporateStatus: true,
        outOfStateStatus: true,
      },
    },
    sourceRecords: {
      take: 1,
      select: {
        sourceName: true,
        sourceRecordId: true,
        ingestedAt: true,
      },
    },
  } as const;
}

/**
 * Deterministic Prisma orderBy for Property-native sort modes.
 * Always ends with (parcelId ASC, id ASC) tie-breakers for stable pagination.
 */
export function buildPropertyNativeOrderBy(
  sortBy: PropertySortOption
): Prisma.PropertyOrderByWithRelationInput[] {
  switch (sortBy) {
    case 'score_desc':
      return [{ opportunityScore: 'desc' }, { parcelId: 'asc' }, { id: 'asc' }];
    case 'year_built_desc':
      return [{ yearBuilt: { sort: 'desc', nulls: 'last' } }, { parcelId: 'asc' }, { id: 'asc' }];
    case 'year_built_asc':
      return [{ yearBuilt: { sort: 'asc', nulls: 'last' } }, { parcelId: 'asc' }, { id: 'asc' }];
    case 'address_asc':
      return [{ hasAuthoritativeAddress: 'desc' }, { address: 'asc' }, { parcelId: 'asc' }, { id: 'asc' }];
    case 'address_desc':
      return [{ hasAuthoritativeAddress: 'desc' }, { address: 'desc' }, { parcelId: 'asc' }, { id: 'asc' }];
    case 'pin_asc':
    default:
      return [{ parcelId: 'asc' }, { id: 'asc' }];
  }
}

/**
 * Batch-hydrates latest NebraskaMAP ParcelAssessmentSnapshot summaries for a single page of property IDs.
 * Executes at most ONE query per directory page (zero N+1 queries) and fails closed strictly on
 * Prisma P2021 for unmigrated environments while propagating all other database errors.
 */
export async function loadLatestAssessmentSnapshotsForIdsSafe(
  db: PrismaClient,
  propertyIds: string[]
): Promise<{
  byPropertyId: Map<string, PropertyAssessmentSummaryDTO>;
  migrationPending: boolean;
}> {
  const byPropertyId = new Map<string, PropertyAssessmentSummaryDTO>();
  if (propertyIds.length === 0) {
    return { byPropertyId, migrationPending: false };
  }
  if (!db.parcelAssessmentSnapshot || typeof db.parcelAssessmentSnapshot.findMany !== 'function') {
    return { byPropertyId, migrationPending: true };
  }

  try {
    const snapshots = await db.parcelAssessmentSnapshot.findMany({
      where: {
        propertyId: { in: propertyIds },
        isLatest: true,
      },
      select: {
        propertyId: true,
        assessmentYear: true,
        totalAssessedValue: true,
        valuationState: true,
        schoolDistrictCode: true,
        schoolDistrictName: true,
        recordedTransferDate: true,
        transferDateStatus: true,
        recordedConsideration: true,
        considerationStatus: true,
        isMultiParcelInstrument: true,
      },
    });

    for (const s of snapshots) {
      byPropertyId.set(s.propertyId, {
        assessmentYear: s.assessmentYear,
        totalAssessedValue: toNumberOrNull(s.totalAssessedValue),
        valuationState: (s.valuationState as ValuationState) || 'UNAVAILABLE',
        schoolDistrictCode: s.schoolDistrictCode ?? null,
        schoolDistrictName: s.schoolDistrictName ?? null,
        recordedTransferDate: s.recordedTransferDate
          ? s.recordedTransferDate.toISOString().slice(0, 10)
          : null,
        transferDateStatus: (s.transferDateStatus as TransferDateStatus) || 'MISSING',
        recordedConsideration: toNumberOrNull(s.recordedConsideration),
        considerationStatus: (s.considerationStatus as ConsiderationStatus) || 'UNAVAILABLE',
        isMultiParcelInstrument: Boolean(s.isMultiParcelInstrument),
      });
    }

    return { byPropertyId, migrationPending: false };
  } catch (err: unknown) {
    if (isPrismaMissingTableError(err)) {
      return { byPropertyId, migrationPending: true };
    }
    throw err;
  }
}

/**
 * Parameterized SQL EXISTS fragment mirroring buildConditionComplaintPrismaWhere() 1:1.
 * Used strictly in snapshot-backed cross-relation sorting when combining 311 filters.
 */
export function buildConditionComplaintSqlCondition(): Prisma.Sql {
  const disputedIds = Array.from(DISPUTED_HOTLINE_REQUEST_IDS);
  return Prisma.sql`(
    (hr."requestId" IS NULL OR hr."requestId" NOT IN (${Prisma.join(disputedIds)}))
    AND (
      hr."matchAuditJson"->>'investorRelevance' = 'POTENTIAL_PROPERTY_CONDITION'
      OR hr."reportCategory" IN ('Litter_Waste_Recycling', 'Graffiti', 'Code/Housing Violati')
      OR (
        hr."reportCategory" = 'Parks_Trees_Weeds'
        AND NOT (
          COALESCE(hr."problemType", '') ILIKE '%park%'
          OR COALESCE(hr."problemType", '') ILIKE '%community center%'
        )
      )
    )
    AND COALESCE(hr."reportCategory", '') NOT IN ('Animal Control', 'Public_Health')
  )`;
}

/**
 * Builds strictly parameterized `Prisma.sql` COUNT and ID-page queries for snapshot-backed sorting
 * (`assessed_desc`, `assessed_asc`, `transfer_desc`, `transfer_asc`).
 *
 * Security & Correctness Guarantees:
 * - Zero raw string interpolation of user inputs: every dynamic value is bound via Prisma.sql.
 * - Unconditionally enforces `p."municipalJurisdiction" = 'INSIDE_OMAHA'`.
 * - Uses `LEFT JOIN` when no snapshot filter is active so all 931 unmatched Omaha parcels remain
 *   accessible and sink deterministically to the end via `NULLS LAST`.
 * - Upgrades to `INNER JOIN` when snapshot filters are active so PostgreSQL can leverage snapshot indexes.
 */
export function buildSnapshotSortSqlQueries(
  filters: EligiblePropertyFilterParams | undefined,
  sortBy: PropertySortOption,
  pagination: { skip: number; pageSize: number }
): {
  countSql: Prisma.Sql;
  idsSql: Prisma.Sql;
  joinClause: Prisma.Sql;
  whereSql: Prisma.Sql;
} {
  const snapshotFiltersActive = hasActiveSnapshotFilters(filters);
  const whereClauses: Prisma.Sql[] = [
    Prisma.sql`p."municipalJurisdiction" = 'INSIDE_OMAHA'`,
  ];

  if (filters) {
    if (filters.query) {
      const q = filters.query.trim();
      if (q) {
        const pattern = `%${q}%`;
        whereClauses.push(
          Prisma.sql`(
            p."parcelId" ILIKE ${pattern}
            OR p."address" ILIKE ${pattern}
            OR EXISTS (
              SELECT 1 FROM "ownership_records" oq
              WHERE oq."propertyId" = p."id" AND oq."ownerName" ILIKE ${pattern}
            )
          )`
        );
      }
    }

    if (filters.propertyType && filters.propertyType !== 'ALL') {
      whereClauses.push(Prisma.sql`p."propertyType" = ${filters.propertyType}`);
    }

    if (filters.countyClass && filters.countyClass !== 'ALL') {
      whereClauses.push(Prisma.sql`p."countyClass" = ${filters.countyClass}`);
    }

    const validZip = sanitizeAuthoritativeZip(filters.zip);
    if (validZip) {
      whereClauses.push(Prisma.sql`p."zip" = ${validZip}`);
    }

    if (filters.hasAuthoritativeAddress !== undefined) {
      whereClauses.push(
        Prisma.sql`p."hasAuthoritativeAddress" = ${filters.hasAuthoritativeAddress}`
      );
    }

    if (filters.hasBuilding === true) {
      whereClauses.push(Prisma.sql`(p."squareFeet" > 0 OR p."yearBuilt" > 0)`);
    } else if (filters.hasBuilding === false) {
      whereClauses.push(Prisma.sql`(p."squareFeet" IS NULL AND p."yearBuilt" IS NULL)`);
    }

    if (filters.minYearBuilt !== undefined) {
      whereClauses.push(Prisma.sql`p."yearBuilt" >= ${filters.minYearBuilt}`);
    }
    if (filters.maxYearBuilt !== undefined) {
      whereClauses.push(Prisma.sql`p."yearBuilt" <= ${filters.maxYearBuilt}`);
    }

    // Ownership predicates composed inside a single EXISTS subquery (mirrors ownershipRecords.some)
    const ownerClauses: Prisma.Sql[] = [Prisma.sql`o."propertyId" = p."id"`];
    let hasOwnerClause = false;

    if (filters.isAbsentee !== undefined) {
      ownerClauses.push(Prisma.sql`o."isAbsentee" = ${filters.isAbsentee}`);
      hasOwnerClause = true;
    }
    if (filters.isCorporate !== undefined) {
      ownerClauses.push(Prisma.sql`o."isCorporate" = ${filters.isCorporate}`);
      hasOwnerClause = true;
    }
    if (filters.corporateStatus) {
      ownerClauses.push(Prisma.sql`o."corporateStatus" = ${filters.corporateStatus}`);
      hasOwnerClause = true;
    }
    const outOfState = sanitizeOutOfStateStatus(filters.outOfStateStatus);
    if (outOfState) {
      ownerClauses.push(Prisma.sql`o."outOfStateStatus" = ${outOfState}`);
      hasOwnerClause = true;
    }
    if (filters.absenteeStatus) {
      if (
        filters.absenteeStatus === 'ABSENTEE' ||
        filters.absenteeStatus === 'LIKELY_ABSENTEE_ESTIMATED'
      ) {
        ownerClauses.push(
          Prisma.sql`o."absenteeStatus" IN ('LIKELY_ABSENTEE_ESTIMATED', 'ABSENTEE')`
        );
      } else if (
        filters.absenteeStatus === 'OWNER_OCCUPIED' ||
        filters.absenteeStatus === 'OWNER_OCCUPIED_ESTIMATED'
      ) {
        ownerClauses.push(
          Prisma.sql`o."absenteeStatus" IN ('OWNER_OCCUPIED_ESTIMATED', 'OWNER_OCCUPIED')`
        );
      } else {
        ownerClauses.push(Prisma.sql`o."absenteeStatus" = ${filters.absenteeStatus}`);
      }
      hasOwnerClause = true;
    }

    if (hasOwnerClause) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "ownership_records" o WHERE ${Prisma.join(ownerClauses, ' AND ')})`
      );
    }

    // Snapshot predicates (evaluated directly against joined latest snapshot `s`)
    const minAssessed = parseAssessedValueBound(filters.minAssessedValue);
    const maxAssessed = parseAssessedValueBound(filters.maxAssessedValue);
    if (minAssessed !== undefined || maxAssessed !== undefined) {
      whereClauses.push(Prisma.sql`s."totalAssessedValue" IS NOT NULL`);
      if (minAssessed !== undefined) {
        whereClauses.push(Prisma.sql`s."totalAssessedValue" >= ${minAssessed}`);
      } else if (
        excludesZeroAssessedByDefault({
          minAssessedValue: minAssessed,
          maxAssessedValue: maxAssessed,
        })
      ) {
        whereClauses.push(Prisma.sql`s."totalAssessedValue" > 0`);
      }
      if (maxAssessed !== undefined) {
        whereClauses.push(Prisma.sql`s."totalAssessedValue" <= ${maxAssessed}`);
      }
    }

    const schoolDistrict = sanitizeSchoolDistrictCode(filters.schoolDistrictCode);
    if (schoolDistrict !== undefined) {
      whereClauses.push(Prisma.sql`s."schoolDistrictCode" = ${schoolDistrict}`);
    }

    const { effectiveTransferredAfter, effectiveTransferredBefore } =
      resolveEffectiveTransferBounds({
        transferredAfter: filters.transferredAfter,
        transferredBefore: filters.transferredBefore,
        minTransferTenureYears: sanitizeTenureYears(filters.minTransferTenureYears),
        referenceDateIso: filters.referenceDateIso,
      });

    if (effectiveTransferredAfter !== undefined || effectiveTransferredBefore !== undefined) {
      whereClauses.push(Prisma.sql`s."transferDateStatus" = 'VALID'`);
      whereClauses.push(Prisma.sql`s."recordedTransferDate" IS NOT NULL`);
      if (effectiveTransferredAfter !== undefined) {
        whereClauses.push(
          Prisma.sql`s."recordedTransferDate" >= ${new Date(`${effectiveTransferredAfter}T00:00:00.000Z`)}`
        );
      }
      if (effectiveTransferredBefore !== undefined) {
        whereClauses.push(
          Prisma.sql`s."recordedTransferDate" <= ${new Date(`${effectiveTransferredBefore}T23:59:59.999Z`)}`
        );
      }
    }

    // Tax-Sale Snapshot predicate
    if (filters.hasTaxSaleRecord === true) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "tax_lien_records" tl WHERE tl."propertyId" = p."id" AND tl."matchStatus" = 'MATCHED_TO_CANONICAL_PROPERTY')`
      );
    } else if (filters.hasTaxSaleRecord === false) {
      whereClauses.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "tax_lien_records" tl WHERE tl."propertyId" = p."id" AND tl."matchStatus" = 'MATCHED_TO_CANONICAL_PROPERTY')`
      );
    }

    // 311 Property-Condition Complaint predicate
    if (filters.hasPropertyConditionComplaint === true) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "hotline_reports" hr WHERE hr."propertyId" = p."id" AND ${buildConditionComplaintSqlCondition()})`
      );
    } else if (filters.hasPropertyConditionComplaint === false) {
      whereClauses.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "hotline_reports" hr WHERE hr."propertyId" = p."id" AND ${buildConditionComplaintSqlCondition()})`
      );
    }

    // Provenance-aware Code Enforcement predicates (exact parity with buildCodeEnforcementPrismaConditions)
    const closedStagesSql = Prisma.join(CLOSED_STAGES_ARRAY);
    const quarantinedMatchStatusesSql = Prisma.join(QUARANTINED_MATCH_STATUSES_ARRAY);
    if (filters.codeEnforcementFilter === 'LATEST_ACTIVE_FEED') {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED' AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    } else if (filters.codeEnforcementFilter === 'ABSENT_FROM_ACTIVE_FEED') {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'ABSENT_FROM_LATEST_ACTIVE' AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    } else if (filters.codeEnforcementFilter === 'HISTORICAL_ONLY') {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'HISTORICAL_BASELINE_ONLY')`
      );
      whereClauses.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED' AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    } else if (filters.codeEnforcementFilter === 'ANY_CODE_CASE') {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}))`
      );
    }

    if (filters.hasLatestActiveFeedVacancy === true) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED' AND cv."isVacant" = true AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    } else if (filters.hasLatestActiveFeedVacancy === false) {
      whereClauses.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED' AND cv."isVacant" = true AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    }

    if (filters.hasLatestActiveFeedDemoOrder === true) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED' AND cv."hasDemoOrder" = true AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    } else if (filters.hasLatestActiveFeedDemoOrder === false) {
      whereClauses.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED' AND cv."hasDemoOrder" = true AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    }

    if (filters.hasHistoricalOnlyVacancy === true) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'HISTORICAL_BASELINE_ONLY' AND cv."isVacant" = true)`
      );
      whereClauses.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED' AND cv."isVacant" = true AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    }

    if (filters.hasHistoricalOnlyDemoOrder === true) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'HISTORICAL_BASELINE_ONLY' AND cv."hasDemoOrder" = true)`
      );
      whereClauses.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "code_violations" cv WHERE cv."propertyId" = p."id" AND cv."matchStatus" NOT IN (${quarantinedMatchStatusesSql}) AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED' AND cv."hasDemoOrder" = true AND cv."enforcementStage" NOT IN (${closedStagesSql}))`
      );
    }

    // Stage 20b.4 Phase 2C.2: Fail-closed v2 score-tier filter using JSONB containment
    // (enables Index Scan Backward on properties_opportunityScore_idx without full-table detoasting
    //  while verifying schemaVersion, scoreVersion, eligibilityStatus, and scalar/JSON score parity).
    const validScoreTier = sanitizeScoreTierFilter(filters.scoreTier);
    if (validScoreTier) {
      const minScore = getScoreTierMinScore(validScoreTier);
      whereClauses.push(Prisma.sql`p."opportunityScore" >= ${minScore}`);
      whereClauses.push(buildValidScoredV2SqlCondition());
    }
  }

  const needsSnapshotJoin = snapshotFiltersActive || isSnapshotBackedSort(sortBy);
  const joinClause = !needsSnapshotJoin
    ? Prisma.empty
    : snapshotFiltersActive
    ? Prisma.sql`INNER JOIN "parcel_assessment_snapshots" s ON s."propertyId" = p."id" AND s."isLatest" = true`
    : Prisma.sql`LEFT JOIN "parcel_assessment_snapshots" s ON s."propertyId" = p."id" AND s."isLatest" = true`;

  const whereSql = Prisma.join(whereClauses, ' AND ');
  const hasScoreTierFilter = Boolean(sanitizeScoreTierFilter(filters?.scoreTier));

  let orderBySql: Prisma.Sql;
  switch (sortBy) {
    case 'score_desc':
      orderBySql = hasScoreTierFilter
        ? Prisma.sql`p."opportunityScore" DESC, p."parcelId" ASC, p."id" ASC`
        : Prisma.sql`CASE WHEN ${buildValidScoredV2SqlCondition()} THEN p."opportunityScore" ELSE -1 END DESC, p."parcelId" ASC, p."id" ASC`;
      break;
    case 'assessed_desc':
      orderBySql = Prisma.sql`s."totalAssessedValue" DESC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
      break;
    case 'assessed_asc':
      orderBySql = Prisma.sql`s."totalAssessedValue" ASC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
      break;
    case 'transfer_desc':
      orderBySql = Prisma.sql`CASE WHEN s."transferDateStatus" = 'VALID' THEN s."recordedTransferDate" ELSE NULL END DESC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
      break;
    case 'transfer_asc':
      orderBySql = Prisma.sql`CASE WHEN s."transferDateStatus" = 'VALID' THEN s."recordedTransferDate" ELSE NULL END ASC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
      break;
    default:
      orderBySql = Prisma.sql`p."parcelId" ASC, p."id" ASC`;
      break;
  }

  const countSql = Prisma.sql`
    SELECT COUNT(*)::bigint AS total
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
  `;

  const idsSql = Prisma.sql`
    SELECT p."id"
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
    ORDER BY ${orderBySql}
    LIMIT ${pagination.pageSize}
    OFFSET ${pagination.skip}
  `;

  return { countSql, idsSql, joinClause, whereSql };
}

/**
 * Parameterized JSONB containment predicate verifying a row is a valid, version-current,
 * ranking-eligible v2 score whose scalar `opportunityScore` matches its JSON breakdown.
 * Never throws a cast error on corrupted JSON payloads and preserves PostgreSQL index-order scans.
 */
export function buildValidScoredV2SqlCondition(): Prisma.Sql {
  return Prisma.sql`(
    p."lastScoredAt" IS NOT NULL
    AND p."opportunityScore" >= 0
    AND p."opportunityScore" <= ${SCORING_CONFIG_V2.maxScore}
    AND p."scoreBreakdownJson" @> jsonb_build_object(
      'schemaVersion', ${PERSISTED_SCORE_SCHEMA_VERSION_V2}::int,
      'scoreVersion', ${SCORING_CONFIG_V2.scoreVersion}::text,
      'eligibilityStatus', 'ELIGIBLE'::text,
      'score', p."opportunityScore"
    )
  )`;
}

/**
 * Exact NULL-safe complement of `buildValidScoredV2SqlCondition()` capturing unscored,
 * excluded/non-investable, corrupted, or version-mismatched properties.
 */
export function buildInvalidOrExcludedScoreSqlCondition(): Prisma.Sql {
  return Prisma.sql`NOT COALESCE(${buildValidScoredV2SqlCondition()}, false)`;
}

/**
 * Bucketed index-driven SQL query builder for unfiltered `score_desc` sorting.
 *
 * Partitions matching `INSIDE_OMAHA` rows into three mutually exclusive, exhaustive buckets:
 *   - Bucket 0: Valid v2 eligible rows with `opportunityScore > 0` (`opportunityScore DESC, parcelId ASC, id ASC`)
 *               -> uses `Index Scan Backward using properties_opportunityScore_idx` (~0.55 ms on Page 1).
 *   - Bucket 1: Valid v2 eligible rows with genuine `opportunityScore = 0` (`parcelId ASC, id ASC`).
 *   - Bucket 2: Excluded (`EXCLUDED_NON_INVESTABLE`), unscored, corrupted, or version-mismatched rows
 *               (`parcelId ASC, id ASC`), strictly ordered after all valid scored eligible rows.
 *
 * Avoids detoasting all 163,980 `scoreBreakdownJson` payloads while preserving 100% fail-closed semantics.
 */
export function buildBucketedScoreSortSqlQueries(
  filters: EligiblePropertyFilterParams | undefined,
  pagination: { skip: number; pageSize: number }
) {
  const { countSql, joinClause, whereSql } = buildSnapshotSortSqlQueries(
    filters,
    'score_desc',
    pagination
  );

  const validV2 = buildValidScoredV2SqlCondition();
  const invalidOrExcluded = buildInvalidOrExcludedScoreSqlCondition();

  const bucket0IdsSql = Prisma.sql`
    SELECT p."id"
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND p."opportunityScore" > 0
      AND ${validV2}
    ORDER BY p."opportunityScore" DESC, p."parcelId" ASC, p."id" ASC
    LIMIT ${pagination.pageSize}
    OFFSET ${pagination.skip}
  `;

  const bucket0CountSql = Prisma.sql`
    SELECT COUNT(*)::bigint AS total
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND p."opportunityScore" > 0
      AND ${validV2}
  `;

  const buildBucket1IdsSql = (b1Skip: number, b1Take: number) => Prisma.sql`
    SELECT p."id"
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND p."opportunityScore" = 0
      AND ${validV2}
    ORDER BY p."parcelId" ASC, p."id" ASC
    LIMIT ${b1Take}
    OFFSET ${b1Skip}
  `;

  const bucket1CountSql = Prisma.sql`
    SELECT COUNT(*)::bigint AS total
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND p."opportunityScore" = 0
      AND ${validV2}
  `;

  const buildBucket2IdsSql = (b2Skip: number, b2Take: number) => Prisma.sql`
    SELECT p."id"
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND ${invalidOrExcluded}
    ORDER BY p."parcelId" ASC, p."id" ASC
    LIMIT ${b2Take}
    OFFSET ${b2Skip}
  `;

  return {
    countSql,
    bucket0IdsSql,
    bucket0CountSql,
    buildBucket1IdsSql,
    bucket1CountSql,
    buildBucket2IdsSql,
  };
}

/**
 * Executes index-driven bucketed pagination for `score_desc` sorting.
 * On typical pages where Bucket 0 fills `pageSize`, executes ONLY `countSql` + `bucket0IdsSql`.
 * Falls cleanly into Bucket 1 (valid 0/100 eligible) and Bucket 2 (excluded/unscored/invalid)
 * only when needed for tail pages, small filtered subsets, or unscored environments.
 */
async function executeScoreDescPageQueries(
  db: PrismaClient,
  filters: EligiblePropertyFilterParams | undefined,
  pagination: { skip: number; pageSize: number }
): Promise<{
  totalRecords: number;
  pageIds: string[];
  publisherContext: CodeEnforcementPublisherContext | null;
}> {
  // When a scoreTier filter (HIGH 50+, MODERATE_PLUS 30+, MILD_PLUS 15+) is active,
  // WHERE already restricts to valid v2 eligible rows with opportunityScore >= 15 (> 0),
  // so single-query index scan is already optimal (~0.8-1.1 ms).
  if (sanitizeScoreTierFilter(filters?.scoreTier)) {
    const { countSql, idsSql } = buildSnapshotSortSqlQueries(filters, 'score_desc', pagination);
    const [countRows, idRows, publisherContext] = await Promise.all([
      db.$queryRaw<Array<{ total: bigint | number }>>(countSql),
      db.$queryRaw<Array<{ id: string }>>(idsSql),
      getActiveCodeFeedPublisherContext(db),
    ]);
    return {
      totalRecords: Number(countRows[0]?.total ?? 0),
      pageIds: idRows.map((r) => r.id),
      publisherContext,
    };
  }

  const queries = buildBucketedScoreSortSqlQueries(filters, pagination);
  const [countRows, bucket0Rows, publisherContext] = await Promise.all([
    db.$queryRaw<Array<{ total: bigint | number }>>(queries.countSql),
    db.$queryRaw<Array<{ id: string }>>(queries.bucket0IdsSql),
    getActiveCodeFeedPublisherContext(db),
  ]);

  const totalRecords = Number(countRows[0]?.total ?? 0);
  const pageIds = bucket0Rows.map((r) => r.id);
  const remainingAfterB0 = pagination.pageSize - pageIds.length;

  if (remainingAfterB0 <= 0 || pagination.skip + pageIds.length >= totalRecords) {
    return { totalRecords, pageIds, publisherContext };
  }

  // Bucket 0 did not fill the requested page; compute exact offset into Bucket 1 (valid score = 0)
  const b0CountRows = await db.$queryRaw<Array<{ total: bigint | number }>>(
    queries.bucket0CountSql
  );
  const bucket0Total = Number(b0CountRows[0]?.total ?? 0);
  const b1Skip = Math.max(0, pagination.skip - bucket0Total);

  const b1Rows = await db.$queryRaw<Array<{ id: string }>>(
    queries.buildBucket1IdsSql(b1Skip, remainingAfterB0)
  );
  for (const r of b1Rows) pageIds.push(r.id);

  const remainingAfterB1 = pagination.pageSize - pageIds.length;
  if (remainingAfterB1 <= 0 || pagination.skip + pageIds.length >= totalRecords) {
    return { totalRecords, pageIds, publisherContext };
  }

  // Bucket 1 did not fill the remainder; slice from Bucket 2 (excluded / unscored / invalid)
  const b1CountRows = await db.$queryRaw<Array<{ total: bigint | number }>>(
    queries.bucket1CountSql
  );
  const bucket1Total = Number(b1CountRows[0]?.total ?? 0);
  const b2Skip = Math.max(0, pagination.skip - bucket0Total - bucket1Total);

  const b2Rows = await db.$queryRaw<Array<{ id: string }>>(
    queries.buildBucket2IdsSql(b2Skip, remainingAfterB1)
  );
  for (const r of b2Rows) pageIds.push(r.id);

  return { totalRecords, pageIds, publisherContext };
}

/**
 * Lists eligible Omaha properties with bounded pagination, deterministic user-selectable ordering,
 * relational links, and batched NebraskaMAP assessment/transfer summaries (zero N+1 queries).
 */
export async function listEligibleProperties(
  filters?: EligiblePropertyFilterParams,
  pagination?: PaginationParams,
  db: PrismaClient = defaultPrisma
): Promise<{
  properties: RealPropertySummaryDTO[];
  meta: PaginationMeta;
  codeEnforcementPublisherContext: CodeEnforcementPublisherContext | null;
  assessmentMigrationPending?: boolean;
}> {
  const { page, pageSize, skip } = sanitizePagination(pagination);
  const sortBy = sanitizeSortOption(filters?.sortBy);
  const summarySelect = buildPropertySummarySelect();

  // Path A: Snapshot-backed or score-backed sorting via parameterized two-step ID-page + hydration
  if ((isSnapshotBackedSort(sortBy) || isScoreBackedSort(sortBy)) && typeof db.$queryRaw === 'function') {
    try {
      let totalRecords: number;
      let pageIds: string[];
      let publisherContext: CodeEnforcementPublisherContext | null;

      if (isScoreBackedSort(sortBy)) {
        const res = await executeScoreDescPageQueries(db, filters, { skip, pageSize });
        totalRecords = res.totalRecords;
        pageIds = res.pageIds;
        publisherContext = res.publisherContext;
      } else {
        const { countSql, idsSql } = buildSnapshotSortSqlQueries(filters, sortBy, {
          skip,
          pageSize,
        });
        const [countRows, idRows, pubCtx] = await Promise.all([
          db.$queryRaw<Array<{ total: bigint | number }>>(countSql),
          db.$queryRaw<Array<{ id: string }>>(idsSql),
          getActiveCodeFeedPublisherContext(db),
        ]);
        totalRecords = Number(countRows[0]?.total ?? 0);
        pageIds = idRows.map((r) => r.id);
        publisherContext = pubCtx;
      }

      let orderedRecords: any[] = [];
      let assessmentByProp = new Map<string, PropertyAssessmentSummaryDTO>();
      let migrationPending = false;

      if (pageIds.length > 0) {
        const [hydratedRecords, snapshotLoad] = await Promise.all([
          db.property.findMany({
            where: { id: { in: pageIds }, ...INVESTOR_ELIGIBLE_WHERE },
            select: summarySelect,
          }),
          loadLatestAssessmentSnapshotsForIdsSafe(db, pageIds),
        ]);

        const byId = new Map(hydratedRecords.map((r) => [r.id, r]));
        orderedRecords = pageIds
          .map((id) => byId.get(id))
          .filter((r): r is NonNullable<typeof r> => Boolean(r));
        assessmentByProp = snapshotLoad.byPropertyId;
        migrationPending = snapshotLoad.migrationPending;
      }

      const totalPages = Math.ceil(totalRecords / pageSize);
      return {
        properties: orderedRecords.map((r) =>
          mapToSummaryDTO(r, publisherContext, assessmentByProp.get(r.id) ?? null)
        ),
        meta: {
          page,
          pageSize,
          totalRecords,
          totalPages,
          hasPreviousPage: page > 1,
          hasNextPage: page < totalPages,
        },
        codeEnforcementPublisherContext: publisherContext,
        assessmentMigrationPending: migrationPending,
      };
    } catch (err: unknown) {
      if (isPrismaMissingTableError(err)) {
        // Unmigrated environment (e.g. TEST/prod before Stage 19c migration):
        // If snapshot filters were requested, return honest 0 results; otherwise degrade sort cleanly to PIN order.
        if (hasActiveSnapshotFilters(filters)) {
          const publisherContext = await getActiveCodeFeedPublisherContext(db);
          return {
            properties: [],
            meta: {
              page,
              pageSize,
              totalRecords: 0,
              totalPages: 0,
              hasPreviousPage: false,
              hasNextPage: false,
            },
            codeEnforcementPublisherContext: publisherContext,
            assessmentMigrationPending: true,
          };
        }
        const fallback = await listEligibleProperties(
          { ...filters, sortBy: 'pin_asc' },
          pagination,
          db
        );
        return { ...fallback, assessmentMigrationPending: true };
      }
      throw err;
    }
  }

  // Path B: Property-native sorting via typed Prisma query + single batched snapshot hydration
  const where = buildPrismaWhere(filters);
  const orderBy = buildPropertyNativeOrderBy(sortBy);

  try {
    const [totalRecords, records, publisherContext] = await Promise.all([
      db.property.count({ where }),
      db.property.findMany({
        where,
        skip,
        take: pageSize,
        orderBy,
        select: summarySelect,
      }),
      getActiveCodeFeedPublisherContext(db),
    ]);

    const pageIds = records.map((r) => r.id);
    const { byPropertyId, migrationPending } =
      await loadLatestAssessmentSnapshotsForIdsSafe(db, pageIds);

    const totalPages = Math.ceil(totalRecords / pageSize);

    const meta: PaginationMeta = {
      page,
      pageSize,
      totalRecords,
      totalPages,
      hasPreviousPage: page > 1,
      hasNextPage: page < totalPages,
    };

    return {
      properties: records.map((r) =>
        mapToSummaryDTO(r, publisherContext, byPropertyId.get(r.id) ?? null)
      ),
      meta,
      codeEnforcementPublisherContext: publisherContext,
      assessmentMigrationPending: migrationPending,
    };
  } catch (err: unknown) {
    if (isPrismaMissingTableError(err)) {
      const publisherContext = await getActiveCodeFeedPublisherContext(db);
      return {
        properties: [],
        meta: {
          page,
          pageSize,
          totalRecords: 0,
          totalPages: 0,
          hasPreviousPage: false,
          hasNextPage: false,
        },
        codeEnforcementPublisherContext: publisherContext,
        assessmentMigrationPending: true,
      };
    }
    throw err;
  }
}

export const MAX_PUBLIC_EXPORT_LIMIT = 1_000;

export interface EligiblePropertiesExportResult {
  properties: RealPropertySummaryDTO[];
  totalMatches: number;
  exportedCount: number;
  limit: number;
  truncated: boolean;
  assessmentMigrationPending?: boolean;
}

/**
 * Bounded export query reusing the exact same Omaha-only eligibility, Stage 20a filter
 * composition, snapshot-backed sorting, and zero-N+1 hydration semantics as `listEligibleProperties`.
 *
 * Always starts at offset 0 (no arbitrary page/offset sweeping) and caps output at `limit <= 1,000`.
 */
export async function listEligiblePropertiesForExport(
  filters?: EligiblePropertyFilterParams,
  options?: { limit?: number },
  db: PrismaClient = defaultPrisma
): Promise<EligiblePropertiesExportResult> {
  const rawLimit = options?.limit ?? MAX_PUBLIC_EXPORT_LIMIT;
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_PUBLIC_EXPORT_LIMIT) {
    throw new Error(
      `Export limit must be an integer between 1 and ${MAX_PUBLIC_EXPORT_LIMIT}.`
    );
  }
  const limit = rawLimit;
  const sortBy = sanitizeSortOption(filters?.sortBy);
  const summarySelect = buildPropertySummarySelect();

  // Path A: Snapshot-backed or score-backed sorting via parameterized two-step ID query + hydration
  if ((isSnapshotBackedSort(sortBy) || isScoreBackedSort(sortBy)) && typeof db.$queryRaw === 'function') {
    try {
      let totalMatches: number;
      let exportIds: string[];
      let publisherContext: CodeEnforcementPublisherContext | null;

      if (isScoreBackedSort(sortBy)) {
        const res = await executeScoreDescPageQueries(db, filters, {
          skip: 0,
          pageSize: limit,
        });
        totalMatches = res.totalRecords;
        exportIds = res.pageIds;
        publisherContext = res.publisherContext;
      } else {
        const { countSql, idsSql } = buildSnapshotSortSqlQueries(filters, sortBy, {
          skip: 0,
          pageSize: limit,
        });
        const [countRows, idRows, pubCtx] = await Promise.all([
          db.$queryRaw<Array<{ total: bigint | number }>>(countSql),
          db.$queryRaw<Array<{ id: string }>>(idsSql),
          getActiveCodeFeedPublisherContext(db),
        ]);
        totalMatches = Number(countRows[0]?.total ?? 0);
        exportIds = idRows.map((r) => r.id);
        publisherContext = pubCtx;
      }

      let orderedRecords: any[] = [];
      let assessmentByProp = new Map<string, PropertyAssessmentSummaryDTO>();
      let migrationPending = false;

      if (exportIds.length > 0) {
        const [hydratedRecords, snapshotLoad] = await Promise.all([
          db.property.findMany({
            where: { id: { in: exportIds }, ...INVESTOR_ELIGIBLE_WHERE },
            select: summarySelect,
          }),
          loadLatestAssessmentSnapshotsForIdsSafe(db, exportIds),
        ]);

        const byId = new Map(hydratedRecords.map((r) => [r.id, r]));
        orderedRecords = exportIds
          .map((id) => byId.get(id))
          .filter((r): r is NonNullable<typeof r> => Boolean(r));
        assessmentByProp = snapshotLoad.byPropertyId;
        migrationPending = snapshotLoad.migrationPending;
      }

      const properties = orderedRecords.map((r) =>
        mapToSummaryDTO(r, publisherContext, assessmentByProp.get(r.id) ?? null)
      );
      return {
        properties,
        totalMatches,
        exportedCount: properties.length,
        limit,
        truncated: totalMatches > properties.length,
        assessmentMigrationPending: migrationPending,
      };
    } catch (err: unknown) {
      if (isPrismaMissingTableError(err)) {
        if (hasActiveSnapshotFilters(filters)) {
          return {
            properties: [],
            totalMatches: 0,
            exportedCount: 0,
            limit,
            truncated: false,
            assessmentMigrationPending: true,
          };
        }
        const fallback = await listEligiblePropertiesForExport(
          { ...filters, sortBy: 'pin_asc' },
          { limit },
          db
        );
        return { ...fallback, assessmentMigrationPending: true };
      }
      throw err;
    }
  }

  // Path B: Property-native sorting via typed Prisma query + single batched snapshot hydration
  const where = buildPrismaWhere(filters);
  const orderBy = buildPropertyNativeOrderBy(sortBy);

  try {
    const [totalMatches, records, publisherContext] = await Promise.all([
      db.property.count({ where }),
      db.property.findMany({
        where,
        skip: 0,
        take: limit,
        orderBy,
        select: summarySelect,
      }),
      getActiveCodeFeedPublisherContext(db),
    ]);

    const exportIds = records.map((r) => r.id);
    const { byPropertyId, migrationPending } =
      await loadLatestAssessmentSnapshotsForIdsSafe(db, exportIds);

    const properties = records.map((r) =>
      mapToSummaryDTO(r, publisherContext, byPropertyId.get(r.id) ?? null)
    );
    return {
      properties,
      totalMatches,
      exportedCount: properties.length,
      limit,
      truncated: totalMatches > properties.length,
      assessmentMigrationPending: migrationPending,
    };
  } catch (err: unknown) {
    if (isPrismaMissingTableError(err)) {
      return {
        properties: [],
        totalMatches: 0,
        exportedCount: 0,
        limit,
        truncated: false,
        assessmentMigrationPending: true,
      };
    }
    throw err;
  }
}

/**
 * Maps database HotlineReport records into safe, read-only DTOs.
 * Preserves source complaint details, timestamps, and classifications.
 * Disputed associations are explicitly flagged and decoupled from condition signals.
 */
export function mapHotlineReports(records?: any[] | null): PropertyHotlineReportDTO[] {
  if (!records || records.length === 0) return [];
  return records.map((r) => {
    const isDisputed = Boolean(r.requestId && DISPUTED_HOTLINE_REQUEST_IDS.has(r.requestId));
    const audit = (r.matchAuditJson as Record<string, any>) || {};
    const investorRelevance = classifyHotlineInvestorRelevance(r);

    const locationAssociation = isDisputed
      ? 'AMBIGUOUS_LOCATION'
      : (audit.locationAssociation || (r.matchStatus === 'CONFIRMED' ? 'CONFIRMED_LOCATION_ASSOCIATION' : 'UNMATCHED_LOCATION'));

    const disputeNotes = isDisputed
      ? 'Disputed Location Association: Citizen reported off-site City Park / Community Center issue with residential address. Parcel relationship is under review and excluded from investor condition signals.'
      : null;

    return {
      id: r.id,
      requestId: r.requestId ?? null,
      reportCategory: r.reportCategory ?? null,
      problemType: r.problemType ?? null,
      locationText: r.locationText ?? null,
      status: r.status ?? null,
      recordKind: r.recordKind ?? 'UNVERIFIED_COMPLAINT',
      reportedAt: r.reportedAt ? (typeof r.reportedAt === 'string' ? r.reportedAt : r.reportedAt.toISOString()) : null,
      completedAt: r.completedAt ? (typeof r.completedAt === 'string' ? r.completedAt : r.completedAt.toISOString()) : null,
      sourceUrl: r.sourceUrl ?? null,
      sourceObjectId: r.sourceObjectId ?? null,
      matchStatus: r.matchStatus,
      matchConfidence: r.matchConfidence ?? null,
      matchMethod: r.matchMethod ?? null,
      locationAssociation,
      investorRelevance,
      investorRationale: isDisputed
        ? 'Suppressed from investor condition summaries: Off-site civic facility reported using residential home address.'
        : audit.rationale || audit.investorRationale || null,
      isDisputed,
      disputeNotes,
      disputeReason: disputeNotes,
    };
  });
}

/**
 * Maps database TaxLienRecord records into safe, read-only DTOs.
 */
export function mapTaxLiens(records?: any[] | null): PropertyTaxLienDTO[] {
  if (!records || records.length === 0) return [];
  return records.map((t) => ({
    id: t.id,
    sourceName: t.sourceName,
    sourceObjectId: t.sourceObjectId,
    sourcePin: t.sourcePin,
    taxYear: t.taxYear ?? null,
    amountCents: t.amountCents,
    amountFormatted: t.amountFormatted,
    observationStatus: t.observationStatus,
    matchStatus: t.matchStatus,
    firstObservedAt: typeof t.firstObservedAt === 'string' ? t.firstObservedAt : t.firstObservedAt.toISOString(),
    lastObservedAt: typeof t.lastObservedAt === 'string' ? t.lastObservedAt : t.lastObservedAt.toISOString(),
  }));
}

/**
 * Maps database CodeViolation records into safe, read-only DTOs.
 */
export function mapCodeViolations(records?: any[] | null): CodeViolationDTO[] {
  const safeRecords = filterNonQuarantinedCodeViolations(records);
  if (safeRecords.length === 0) return [];
  return safeRecords.map((v) => {
    const isMunicipalAccelaSource =
      v.sourceName === 'OMAHA_ACCELA_CODE_ENFORCEMENT' ||
      v.sourceName === 'OMAHA_CODE_VIOLATIONS_ACTIVE';

    const openedIso = v.openedDate
      ? (typeof v.openedDate === 'string' ? v.openedDate : v.openedDate.toISOString())
      : null;

    // For Omaha Accela / Active records, openedDate is the sole authoritative opening date.
    // Legacy rows where openedDate was null had the backward-compat violationDate column filled
    // with ingestion-time `new Date()` (~createdAt) by older importers — never expose that as an opening date.
    const rawViolationIso = v.violationDate
      ? (typeof v.violationDate === 'string' ? v.violationDate : v.violationDate.toISOString())
      : null;
    const violationDate = isMunicipalAccelaSource ? openedIso : (rawViolationIso ?? openedIso);

    return {
    id: v.id ?? v.caseNumber ?? '',
    propertyId: v.propertyId ?? null,
    caseNumber: v.caseNumber,
    violationDate,
    violationType: v.violationType || v.caseType || 'HOUSING_CODE_INSPECTION',
    severity: v.severity ?? 'MEDIUM',
    status: v.statusCurrentMapped || v.status || 'OPEN',
    description: v.description || v.statusCurrent || '',
    inspectorNotes: v.inspectorNotes ?? null,
    complianceDate: v.complianceDate
      ? (typeof v.complianceDate === 'string' ? v.complianceDate : v.complianceDate.toISOString())
      : null,
    createdAt: v.createdAt
      ? (typeof v.createdAt === 'string' ? v.createdAt : v.createdAt.toISOString())
      : '',
    sourceName: v.sourceName,
    sourceObjectId: v.sourceObjectId ?? null,
    sourceGlobalId: v.sourceGlobalId ?? null,
    sourcePin: v.sourcePin,
    matchStatus: v.matchStatus,
    caseType: v.caseType,
    caseRecordClassMapped: v.caseRecordClassMapped ?? null,
    statusCurrent: v.statusCurrent,
    statusCurrentMapped: v.statusCurrentMapped,
    enforcementStage: v.enforcementStage,
    isVacant: v.isVacant ?? false,
    vacateReason: v.vacateReason ?? null,
    hasDemoOrder: v.hasDemoOrder ?? false,
    demoIssuedDate: v.demoIssuedDate
      ? (typeof v.demoIssuedDate === 'string' ? v.demoIssuedDate : v.demoIssuedDate.toISOString())
      : null,
    openedDate: v.openedDate
      ? (typeof v.openedDate === 'string' ? v.openedDate : v.openedDate.toISOString())
      : null,
    initialInspectionDate: v.initialInspectionDate
      ? (typeof v.initialInspectionDate === 'string' ? v.initialInspectionDate : v.initialInspectionDate.toISOString())
      : null,
    lastReInspectionDate: v.lastReInspectionDate
      ? (typeof v.lastReInspectionDate === 'string' ? v.lastReInspectionDate : v.lastReInspectionDate.toISOString())
      : null,
    complianceDeadline: v.complianceDeadline
      ? (typeof v.complianceDeadline === 'string' ? v.complianceDeadline : v.complianceDeadline.toISOString())
      : null,
    lastUpdatedSource: v.lastUpdatedSource
      ? (typeof v.lastUpdatedSource === 'string' ? v.lastUpdatedSource : v.lastUpdatedSource.toISOString())
      : null,
    originalAddress: v.originalAddress ?? null,
    originalCity: v.originalCity ?? null,
    originalState: v.originalState ?? null,
    originalZip: v.originalZip ?? null,
    accelaUrl: v.accelaUrl ?? null,
    latestSourceRecordId: v.latestSourceRecordId ?? null,
    activeFeedStatus: v.activeFeedStatus ?? undefined,
    firstSeenInActiveFeedAt: v.firstSeenInActiveFeedAt
      ? (typeof v.firstSeenInActiveFeedAt === 'string'
          ? v.firstSeenInActiveFeedAt
          : v.firstSeenInActiveFeedAt.toISOString())
      : null,
    lastSeenInActiveFeedAt: v.lastSeenInActiveFeedAt
      ? (typeof v.lastSeenInActiveFeedAt === 'string'
          ? v.lastSeenInActiveFeedAt
          : v.lastSeenInActiveFeedAt.toISOString())
      : null,
    absentFromActiveFeedAt: v.absentFromActiveFeedAt
      ? (typeof v.absentFromActiveFeedAt === 'string'
          ? v.absentFromActiveFeedAt
          : v.absentFromActiveFeedAt.toISOString())
      : null,
    lastActiveSnapshotRunId: v.lastActiveSnapshotRunId ?? null,
    };
  });
}

function toNumberOrNull(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'object' && val !== null && typeof (val as { toNumber?: unknown }).toNumber === 'function') {
    const n = (val as { toNumber: () => number }).toNumber();
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Safely loads the latest NebraskaMAP ParcelAssessmentSnapshot for a property.
 * If the Stage 19c migration has not yet been applied on the database (Prisma P2021),
 * fails closed with `MIGRATION_PENDING` instead of breaking existing property profiles.
 * All other database errors propagate normally so operational or permission failures are never masked.
 */
export async function loadLatestAssessmentSnapshotSafe(
  db: PrismaClient,
  propertyId: string
): Promise<{
  assessmentTransfer: PropertyAssessmentTransferDTO | null;
  assessmentSnapshotStatus: AssessmentSnapshotAvailability;
}> {
  if (!db.parcelAssessmentSnapshot || typeof db.parcelAssessmentSnapshot.findFirst !== 'function') {
    return {
      assessmentTransfer: null,
      assessmentSnapshotStatus: 'MIGRATION_PENDING',
    };
  }

  try {
    const [latest, totalSnapshots] = await Promise.all([
      db.parcelAssessmentSnapshot.findFirst({
        where: { propertyId },
        orderBy: [
          { isLatest: 'desc' },
          { assessmentEffectiveDate: 'desc' },
          { snapshotRevision: 'desc' },
        ],
      }),
      db.parcelAssessmentSnapshot.count({
        where: { propertyId },
      }),
    ]);

    if (!latest) {
      return {
        assessmentTransfer: null,
        assessmentSnapshotStatus: 'UNMATCHED_IN_SNAPSHOT',
      };
    }

    const flags = Array.isArray(latest.dataQualityFlagsJson)
      ? latest.dataQualityFlagsJson.filter((x): x is string => typeof x === 'string')
      : [];

    const dto: PropertyAssessmentTransferDTO = {
      snapshotId: latest.id,
      sourceName: latest.sourceName,
      sourceLabel:
        latest.sourceName === NEBRASKAMAP_PARCEL_CONFIG.sourceName
          ? NEBRASKAMAP_PARCEL_CONFIG.datasetTitle
          : latest.sourceName,
      sourceParcelId: latest.sourceParcelId,
      assessmentEffectiveDate: latest.assessmentEffectiveDate.toISOString().slice(0, 10),
      shapeUpdateDate: latest.shapeUpdateDate
        ? latest.shapeUpdateDate.toISOString().slice(0, 10)
        : null,
      assessmentYear: latest.assessmentYear,
      sourcePublishedAt: latest.sourcePublishedAt
        ? latest.sourcePublishedAt.toISOString().slice(0, 10)
        : null,
      extractedAt: latest.extractedAt.toISOString(),
      snapshotRevision: latest.snapshotRevision,
      historicalSnapshotCount: totalSnapshots,
      sourceVersionKey: latest.sourceVersionKey,
      totalAssessedValue: toNumberOrNull(latest.totalAssessedValue),
      landAssessedValue: toNumberOrNull(latest.landAssessedValue),
      improvementsAssessedValue: toNumberOrNull(latest.improvementsAssessedValue),
      otherImprovementsValue: toNumberOrNull(latest.otherImprovementsValue),
      agLandValue: toNumberOrNull(latest.agLandValue),
      replacementCostNew: toNumberOrNull(latest.replacementCostNew),
      valuationState: (latest.valuationState as ValuationState) || 'UNAVAILABLE',
      valuationSumMatches: latest.valuationSumMatches ?? null,
      recordedTransferDate: latest.recordedTransferDate
        ? latest.recordedTransferDate.toISOString().slice(0, 10)
        : null,
      rawRecordedTransferDate: latest.rawRecordedTransferDate ?? null,
      transferDateStatus: (latest.transferDateStatus as TransferDateStatus) || 'MISSING',
      recordedConsideration: toNumberOrNull(latest.recordedConsideration),
      sharedInstrumentConsideration: toNumberOrNull(latest.sharedInstrumentConsideration),
      considerationStatus: (latest.considerationStatus as ConsiderationStatus) || 'UNAVAILABLE',
      instrumentReference: latest.instrumentReference ?? null,
      instrumentReferenceFormat:
        (latest.instrumentReferenceFormat as InstrumentReferenceFormat | null) ?? null,
      isMultiParcelInstrument: Boolean(latest.isMultiParcelInstrument),
      sharedInstrumentParcelCount: latest.sharedInstrumentParcelCount ?? null,
      saleUseabilityCode: latest.saleUseabilityCode ?? null,
      armsLengthVerified: Boolean(latest.armsLengthVerified),
      schoolDistrictCode: latest.schoolDistrictCode ?? null,
      schoolDistrictName: latest.schoolDistrictName ?? null,
      taxDistrictCode: latest.taxDistrictCode ?? null,
      dataQualityFlags: flags,
      quarantineReason: latest.quarantineReason ?? null,
    };

    return {
      assessmentTransfer: dto,
      assessmentSnapshotStatus: 'AVAILABLE',
    };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === 'P2021') {
      return {
        assessmentTransfer: null,
        assessmentSnapshotStatus: 'MIGRATION_PENDING',
      };
    }
    throw err;
  }
}

/**
 * Retrieves a single eligible property by its internal ID.
 * Returns null if the property does not exist or is not INSIDE_OMAHA.
 */
export async function getEligiblePropertyById(
  id: string,
  db: PrismaClient = defaultPrisma
): Promise<RealPropertyDetailDTO | null> {
  const [record, publisherContext] = await Promise.all([
    db.property.findFirst({
      where: {
        id,
        ...INVESTOR_ELIGIBLE_WHERE, // Strict fail-closed eligibility check
      },
      select: {
        id: true,
        parcelId: true,
        address: true,
        hasAuthoritativeAddress: true,
        city: true,
        state: true,
        zip: true,
        propertyType: true,
        countyClass: true,
        yearBuilt: true,
        squareFeet: true,
        lotSizeSqFt: true,
        condition: true,
        quality: true,
        legalDescription: true,
        dcaAccountType: true,
        latitude: true,
        longitude: true,
        geometryGeoJson: true,
        municipalJurisdiction: true,
        assessorUrl: true,
        treasurerUrl: true,
        opportunityScore: true,
        dataConfidence: true,
        scoreBreakdownJson: true,
        lastScoredAt: true,
        ownershipRecords: {
          take: 1,
          select: {
            ownerName: true,
            mailingAddress: true,
            mailingCity: true,
            mailingState: true,
            mailingZip: true,
            isAbsentee: true,
            isOutOfState: true,
            isCorporate: true,
            absenteeStatus: true,
            outOfStateStatus: true,
            corporateStatus: true,
          },
        },
        sourceRecords: {
          where: { sourceName: 'DOUGLAS_COUNTY_ASSESSOR' },
          orderBy: { ingestedAt: 'desc' },
          take: 1,
          select: {
            sourceName: true,
            sourceRecordId: true,
            ingestionRunId: true,
            matchedStatus: true,
            ingestedAt: true,
            rawPayloadJson: true,
          },
        },
        hotlineReports: {
          select: {
            id: true,
            requestId: true,
            reportCategory: true,
            problemType: true,
            locationText: true,
            status: true,
            recordKind: true,
            reportedAt: true,
            completedAt: true,
            sourceUrl: true,
            sourceObjectId: true,
            matchStatus: true,
            matchMethod: true,
            matchConfidence: true,
            matchAuditJson: true,
          },
          orderBy: { reportedAt: 'desc' },
        },
        taxLienRecords: {
          select: {
            id: true,
            sourceName: true,
            sourceObjectId: true,
            sourcePin: true,
            taxYear: true,
            amountCents: true,
            amountFormatted: true,
            observationStatus: true,
            matchStatus: true,
            firstObservedAt: true,
            lastObservedAt: true,
          },
          orderBy: { taxYear: 'desc' },
        },
        codeViolations: {
          where: {
            matchStatus: { notIn: QUARANTINED_MATCH_STATUSES_ARRAY },
          },
          select: {
            id: true,
            propertyId: true,
            caseNumber: true,
            sourcePin: true,
            matchStatus: true,
            caseType: true,
            caseRecordClassMapped: true,
            statusCurrent: true,
            statusCurrentMapped: true,
            enforcementStage: true,
            violationType: true,
            severity: true,
            status: true,
            description: true,
            inspectorNotes: true,
            violationDate: true,
            isVacant: true,
            vacateReason: true,
            hasDemoOrder: true,
            demoIssuedDate: true,
            openedDate: true,
            initialInspectionDate: true,
            lastReInspectionDate: true,
            complianceDeadline: true,
            complianceDate: true,
            lastUpdatedSource: true,
            originalAddress: true,
            originalCity: true,
            originalState: true,
            originalZip: true,
            accelaUrl: true,
            sourceName: true,
            sourceObjectId: true,
            sourceGlobalId: true,
            latestSourceRecordId: true,
            activeFeedStatus: true,
            firstSeenInActiveFeedAt: true,
            lastSeenInActiveFeedAt: true,
            absentFromActiveFeedAt: true,
            lastActiveSnapshotRunId: true,
            createdAt: true,
          },
          orderBy: [{ openedDate: 'desc' }, { createdAt: 'desc' }],
        },
      },
    }),
    getActiveCodeFeedPublisherContext(db),
  ]);

  if (!record) return null;

  const summary = mapToSummaryDTO(record, publisherContext);
  const primaryOwner = record.ownershipRecords?.[0] ?? null;
  const primarySource = record.sourceRecords?.[0] ?? null;

  let detailIsAbsentee: boolean | null = null;
  if (
    primaryOwner?.absenteeStatus === 'ABSENTEE' ||
    primaryOwner?.absenteeStatus === 'LIKELY_ABSENTEE_ESTIMATED'
  ) {
    detailIsAbsentee = true;
  } else if (
    primaryOwner?.absenteeStatus === 'OWNER_OCCUPIED' ||
    primaryOwner?.absenteeStatus === 'OWNER_OCCUPIED_ESTIMATED'
  ) {
    detailIsAbsentee = false;
  }

  let detailIsOutOfState: boolean | null = null;
  if (primaryOwner?.outOfStateStatus === 'OUT_OF_STATE') {
    detailIsOutOfState = true;
  } else if (primaryOwner?.outOfStateStatus === 'IN_STATE') {
    detailIsOutOfState = false;
  }

  const rawMailing = primaryOwner?.mailingAddress?.trim();
  const cleanMailingAddress = rawMailing ? rawMailing : null;

  const gisAttributes = primarySource?.rawPayloadJson
    ? extractAuthoritativeGisAttributes(
        primarySource.rawPayloadJson as Record<string, unknown>
      )
    : null;

  const [snapshotRes, stackCountRows] = await Promise.all([
    loadLatestAssessmentSnapshotSafe(db, record.id),
    record.latitude !== null &&
    record.longitude !== null &&
    typeof db.$queryRaw === 'function'
      ? db
          .$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
            SELECT COUNT(*)::bigint AS total
            FROM "properties" p
            WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
              AND p."latitude" >= ${record.latitude - 0.000001}
              AND p."latitude" <= ${record.latitude + 0.000001}
              AND p."longitude" >= ${record.longitude - 0.000001}
              AND p."longitude" <= ${record.longitude + 0.000001}
              AND ROUND(p."latitude"::numeric, 6) = ROUND(${record.latitude}::numeric, 6)
              AND ROUND(p."longitude"::numeric, 6) = ROUND(${record.longitude}::numeric, 6)
          `)
          .catch(() => [{ total: 1 }])
      : Promise.resolve([{ total: 1 }]),
  ]);

  const { assessmentTransfer, assessmentSnapshotStatus } = snapshotRes;
  const totalParcelsAtCoordinate = Number(stackCountRows?.[0]?.total ?? 1);

  const imagery = resolvePropertyImagery({
    propertyId: record.id,
    parcelId: record.parcelId,
    latitude: record.latitude,
    longitude: record.longitude,
    geometryGeoJson: record.geometryGeoJson,
    preset: 'detail',
    isMultiParcelStack:
      totalParcelsAtCoordinate > 1 || record.propertyType === 'CONDOMINIUM',
  });

  const fullOpportunityScoreSummary = hydratePersistedScoreV2({
    opportunityScore: record.opportunityScore,
    dataConfidence: record.dataConfidence,
    scoreBreakdownJson: record.scoreBreakdownJson,
    lastScoredAt: record.lastScoredAt,
  });

  return {
    ...summary,
    opportunityScoreSummary: fullOpportunityScoreSummary,
    legalDescription: record.legalDescription ?? null,
    dcaAccountType: record.dcaAccountType ?? null,
    geometryGeoJson: null,
    imagery,
    gisAttributes,
    ownerDetail: primaryOwner
      ? {
          ownerName: primaryOwner.ownerName ?? null,
          ownerClassification: summary.owner?.ownerClassification ?? 'UNKNOWN',
          mailingAddress: cleanMailingAddress,
          mailingCity: primaryOwner.mailingCity || null,
          mailingState: primaryOwner.mailingState || null,
          mailingZip: primaryOwner.mailingZip || null,
          isAbsentee: detailIsAbsentee,
          isOutOfState: detailIsOutOfState,
          isCorporate: primaryOwner.isCorporate ?? false,
          absenteeStatus: primaryOwner.absenteeStatus ?? null,
          outOfStateStatus: primaryOwner.outOfStateStatus ?? null,
          corporateStatus: primaryOwner.corporateStatus ?? null,
          rawStoredCorporateStatus: primaryOwner.corporateStatus ?? null,
          rawStoredAbsenteeStatus: primaryOwner.absenteeStatus ?? null,
        }
      : null,
    provenanceDetail: primarySource
      ? {
          sourceName: primarySource.sourceName,
          sourceRecordId: primarySource.sourceRecordId,
          ingestionRunId: primarySource.ingestionRunId ?? null,
          matchedStatus: primarySource.matchedStatus,
          ingestedAt: primarySource.ingestedAt.toISOString(),
        }
      : null,
    hotlineReports: mapHotlineReports(record.hotlineReports),
    taxLiens: mapTaxLiens(record.taxLienRecords),
    codeViolations: mapCodeViolations(record.codeViolations),
    codeEnforcementPublisherContext: publisherContext,
    assessmentTransfer,
    assessmentSnapshotStatus,
  };
}

/**
 * Retrieves a single eligible property by its Douglas County PIN.
 * Returns null if the property does not exist or is not INSIDE_OMAHA.
 */
export async function getEligiblePropertyByPin(
  pin: string,
  db: PrismaClient = defaultPrisma
): Promise<RealPropertyDetailDTO | null> {
  const cleanPin = pin.trim();
  if (!cleanPin) return null;

  const [record, publisherContext] = await Promise.all([
    db.property.findFirst({
      where: {
        parcelId: cleanPin,
        ...INVESTOR_ELIGIBLE_WHERE, // Strict fail-closed eligibility check
      },
      select: {
        id: true,
        parcelId: true,
        address: true,
        hasAuthoritativeAddress: true,
        city: true,
        state: true,
        zip: true,
        propertyType: true,
        countyClass: true,
        yearBuilt: true,
        squareFeet: true,
        lotSizeSqFt: true,
        condition: true,
        quality: true,
        legalDescription: true,
        dcaAccountType: true,
        latitude: true,
        longitude: true,
        geometryGeoJson: true,
        municipalJurisdiction: true,
        assessorUrl: true,
        treasurerUrl: true,
        opportunityScore: true,
        dataConfidence: true,
        scoreBreakdownJson: true,
        lastScoredAt: true,
        ownershipRecords: {
          take: 1,
          select: {
            ownerName: true,
            mailingAddress: true,
            mailingCity: true,
            mailingState: true,
            mailingZip: true,
            isAbsentee: true,
            isOutOfState: true,
            isCorporate: true,
            absenteeStatus: true,
            outOfStateStatus: true,
            corporateStatus: true,
          },
        },
        sourceRecords: {
          where: { sourceName: 'DOUGLAS_COUNTY_ASSESSOR' },
          orderBy: { ingestedAt: 'desc' },
          take: 1,
          select: {
            sourceName: true,
            sourceRecordId: true,
            ingestionRunId: true,
            matchedStatus: true,
            ingestedAt: true,
            rawPayloadJson: true,
          },
        },
        hotlineReports: {
          select: {
            id: true,
            requestId: true,
            reportCategory: true,
            problemType: true,
            locationText: true,
            status: true,
            recordKind: true,
            reportedAt: true,
            completedAt: true,
            sourceUrl: true,
            sourceObjectId: true,
            matchStatus: true,
            matchMethod: true,
            matchConfidence: true,
            matchAuditJson: true,
          },
          orderBy: { reportedAt: 'desc' },
        },
        taxLienRecords: {
          select: {
            id: true,
            sourceName: true,
            sourceObjectId: true,
            sourcePin: true,
            taxYear: true,
            amountCents: true,
            amountFormatted: true,
            observationStatus: true,
            matchStatus: true,
            firstObservedAt: true,
            lastObservedAt: true,
          },
          orderBy: { taxYear: 'desc' },
        },
        codeViolations: {
          where: {
            matchStatus: { notIn: QUARANTINED_MATCH_STATUSES_ARRAY },
          },
          select: {
            id: true,
            propertyId: true,
            caseNumber: true,
            sourcePin: true,
            matchStatus: true,
            caseType: true,
            caseRecordClassMapped: true,
            statusCurrent: true,
            statusCurrentMapped: true,
            enforcementStage: true,
            violationType: true,
            severity: true,
            status: true,
            description: true,
            inspectorNotes: true,
            violationDate: true,
            isVacant: true,
            vacateReason: true,
            hasDemoOrder: true,
            demoIssuedDate: true,
            openedDate: true,
            initialInspectionDate: true,
            lastReInspectionDate: true,
            complianceDeadline: true,
            complianceDate: true,
            lastUpdatedSource: true,
            originalAddress: true,
            originalCity: true,
            originalState: true,
            originalZip: true,
            accelaUrl: true,
            sourceName: true,
            sourceObjectId: true,
            sourceGlobalId: true,
            latestSourceRecordId: true,
            activeFeedStatus: true,
            firstSeenInActiveFeedAt: true,
            lastSeenInActiveFeedAt: true,
            absentFromActiveFeedAt: true,
            lastActiveSnapshotRunId: true,
            createdAt: true,
          },
          orderBy: [{ openedDate: 'desc' }, { createdAt: 'desc' }],
        },
      },
    }),
    getActiveCodeFeedPublisherContext(db),
  ]);

  if (!record) return null;

  const summary = mapToSummaryDTO(record, publisherContext);
  const primaryOwner = record.ownershipRecords?.[0] ?? null;
  const primarySource = record.sourceRecords?.[0] ?? null;

  let detailIsAbsentee: boolean | null = null;
  if (
    primaryOwner?.absenteeStatus === 'ABSENTEE' ||
    primaryOwner?.absenteeStatus === 'LIKELY_ABSENTEE_ESTIMATED'
  ) {
    detailIsAbsentee = true;
  } else if (
    primaryOwner?.absenteeStatus === 'OWNER_OCCUPIED' ||
    primaryOwner?.absenteeStatus === 'OWNER_OCCUPIED_ESTIMATED'
  ) {
    detailIsAbsentee = false;
  }

  let detailIsOutOfState: boolean | null = null;
  if (primaryOwner?.outOfStateStatus === 'OUT_OF_STATE') {
    detailIsOutOfState = true;
  } else if (primaryOwner?.outOfStateStatus === 'IN_STATE') {
    detailIsOutOfState = false;
  }

  const rawMailing = primaryOwner?.mailingAddress?.trim();
  const cleanMailingAddress = rawMailing ? rawMailing : null;

  const gisAttributes = primarySource?.rawPayloadJson
    ? extractAuthoritativeGisAttributes(
        primarySource.rawPayloadJson as Record<string, unknown>
      )
    : null;

  const [snapshotRes, stackCountRows] = await Promise.all([
    loadLatestAssessmentSnapshotSafe(db, record.id),
    record.latitude !== null &&
    record.longitude !== null &&
    typeof db.$queryRaw === 'function'
      ? db
          .$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
            SELECT COUNT(*)::bigint AS total
            FROM "properties" p
            WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
              AND p."latitude" >= ${record.latitude - 0.000001}
              AND p."latitude" <= ${record.latitude + 0.000001}
              AND p."longitude" >= ${record.longitude - 0.000001}
              AND p."longitude" <= ${record.longitude + 0.000001}
              AND ROUND(p."latitude"::numeric, 6) = ROUND(${record.latitude}::numeric, 6)
              AND ROUND(p."longitude"::numeric, 6) = ROUND(${record.longitude}::numeric, 6)
          `)
          .catch(() => [{ total: 1 }])
      : Promise.resolve([{ total: 1 }]),
  ]);

  const { assessmentTransfer, assessmentSnapshotStatus } = snapshotRes;
  const totalParcelsAtCoordinate = Number(stackCountRows?.[0]?.total ?? 1);

  const imagery = resolvePropertyImagery({
    propertyId: record.id,
    parcelId: record.parcelId,
    latitude: record.latitude,
    longitude: record.longitude,
    geometryGeoJson: record.geometryGeoJson,
    preset: 'detail',
    isMultiParcelStack:
      totalParcelsAtCoordinate > 1 || record.propertyType === 'CONDOMINIUM',
  });

  const fullOpportunityScoreSummary = hydratePersistedScoreV2({
    opportunityScore: record.opportunityScore,
    dataConfidence: record.dataConfidence,
    scoreBreakdownJson: record.scoreBreakdownJson,
    lastScoredAt: record.lastScoredAt,
  });

  return {
    ...summary,
    opportunityScoreSummary: fullOpportunityScoreSummary,
    legalDescription: record.legalDescription ?? null,
    dcaAccountType: record.dcaAccountType ?? null,
    geometryGeoJson: null,
    imagery,
    gisAttributes,
    ownerDetail: primaryOwner
      ? {
          ownerName: primaryOwner.ownerName ?? null,
          ownerClassification: summary.owner?.ownerClassification ?? 'UNKNOWN',
          mailingAddress: cleanMailingAddress,
          mailingCity: primaryOwner.mailingCity || null,
          mailingState: primaryOwner.mailingState || null,
          mailingZip: primaryOwner.mailingZip || null,
          isAbsentee: detailIsAbsentee,
          isOutOfState: detailIsOutOfState,
          isCorporate: primaryOwner.isCorporate ?? false,
          absenteeStatus: primaryOwner.absenteeStatus ?? null,
          outOfStateStatus: primaryOwner.outOfStateStatus ?? null,
          corporateStatus: primaryOwner.corporateStatus ?? null,
          rawStoredCorporateStatus: primaryOwner.corporateStatus ?? null,
          rawStoredAbsenteeStatus: primaryOwner.absenteeStatus ?? null,
        }
      : null,
    provenanceDetail: primarySource
      ? {
          sourceName: primarySource.sourceName,
          sourceRecordId: primarySource.sourceRecordId,
          ingestionRunId: primarySource.ingestionRunId ?? null,
          matchedStatus: primarySource.matchedStatus,
          ingestedAt: primarySource.ingestedAt.toISOString(),
        }
      : null,
    hotlineReports: mapHotlineReports(record.hotlineReports),
    taxLiens: mapTaxLiens(record.taxLienRecords),
    codeViolations: mapCodeViolations(record.codeViolations),
    codeEnforcementPublisherContext: publisherContext,
    assessmentTransfer,
    assessmentSnapshotStatus,
  };
}

export interface RealDashboardMetricsDTO {
  totalEligible: number;
  withBuilding: number;
  noBuilding: number;
  probableBusiness: number;
  likelyAbsentee: number;
  unassignedAddress: number;
  propertyTypeDistribution: Array<{
    type: string;
    label: string;
    count: number;
    percentage: number;
  }>;
  recentPreviewProperties: RealPropertySummaryDTO[];
}

const DASHBOARD_CACHE_TTL_MS = 60_000;
let dashboardMetricsCache: {
  watermark: string;
  expiresAt: number;
  data: RealDashboardMetricsDTO;
} | null = null;

/**
 * Formats Douglas County property type codes cleanly for UI display while keeping raw codes
 * intact on the DTO for exact filter query matching.
 */
export function formatPropertyTypeLabel(rawType: string): string {
  const knownLabels: Record<string, string> = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    TAX_EXEMPT: 'Tax-Exempt',
    UTILITY: 'Utility',
    INDUSTRIAL: 'Industrial',
    MULTI_FAMILY: 'Multi-Family',
    AGRICULTURAL: 'Agricultural',
    CONDOMINIUM: 'Condominium',
    SINGLE_FAMILY: 'Single-Family',
    TOWNHOUSE: 'Townhouse',
    DUPLEX: 'Duplex',
    VACANT_LOT: 'Vacant Lot',
    OTHER: 'Other',
  };
  if (knownLabels[rawType]) return knownLabels[rawType];
  return rawType
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Returns aggregated statistics and sample property records for the DealBeacon dashboard.
 * All metrics are strictly filtered by INVESTOR_ELIGIBLE_WHERE (inside Omaha municipal limits).
 *
 * Uses a freshness-watermarked short-TTL (60s) cache keyed on the latest successful IngestionRun
 * so repeat dashboard visits avoid 8 redundant full-table aggregates while guaranteeing instant
 * invalidation whenever any new ingestion run completes.
 */
export async function getDashboardMetrics(
  db: PrismaClient = defaultPrisma
): Promise<RealDashboardMetricsDTO> {
  const useCache = db === defaultPrisma;
  let watermark = '';

  if (useCache) {
    try {
      const latestRun = await db.ingestionRun.findFirst({
        where: { status: 'SUCCESS' },
        orderBy: [{ completedAt: 'desc' }, { startedAt: 'desc' }],
        select: { id: true, completedAt: true },
      });
      watermark = latestRun
        ? `${latestRun.id}:${latestRun.completedAt?.toISOString() ?? ''}`
        : 'NO_RUNS';
      if (
        dashboardMetricsCache &&
        dashboardMetricsCache.watermark === watermark &&
        Date.now() < dashboardMetricsCache.expiresAt
      ) {
        return dashboardMetricsCache.data;
      }
    } catch {
      // Fall through to live uncached query on watermark lookup error
    }
  }

  const where = INVESTOR_ELIGIBLE_WHERE;

  const [
    totalEligible,
    withBuilding,
    noBuilding,
    probableBusiness,
    likelyAbsentee,
    unassignedAddress,
    propertyTypeGroups,
    recentPreviewRecords,
    publisherContext,
  ] = await Promise.all([
    // Total inside Omaha
    db.property.count({ where }),

    // Physical structure on record
    db.property.count({
      where: {
        ...where,
        OR: [{ squareFeet: { gt: 0 } }, { yearBuilt: { gt: 0 } }],
      },
    }),

    // No building recorded
    db.property.count({
      where: {
        ...where,
        squareFeet: null,
        yearBuilt: null,
      },
    }),

    // Probable business / corporate grantee
    db.property.count({
      where: {
        ...where,
        ownershipRecords: {
          some: {
            corporateStatus: 'PROBABLE_CORPORATE_NAME',
          },
        },
      },
    }),

    // Likely absentee (supports both Stage 19b estimated enum and legacy stored enum)
    db.property.count({
      where: {
        ...where,
        ownershipRecords: {
          some: {
            absenteeStatus: {
              in: ['LIKELY_ABSENTEE_ESTIMATED', 'ABSENTEE'],
            },
          },
        },
      },
    }),

    // Unassigned situs address
    db.property.count({
      where: {
        ...where,
        hasAuthoritativeAddress: false,
      },
    }),

    // Property type distribution group by
    db.property.groupBy({
      by: ['propertyType'],
      where,
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
    }),

    // 5 sample properties with complete relational data
    db.property.findMany({
      where,
      take: 5,
      orderBy: [
        { parcelId: 'asc' },
        { id: 'asc' },
      ],
      select: {
        id: true,
        parcelId: true,
        address: true,
        hasAuthoritativeAddress: true,
        city: true,
        state: true,
        zip: true,
        propertyType: true,
        countyClass: true,
        dcaAccountType: true,
        yearBuilt: true,
        squareFeet: true,
        lotSizeSqFt: true,
        condition: true,
        quality: true,
        latitude: true,
        longitude: true,
        municipalJurisdiction: true,
        assessorUrl: true,
        treasurerUrl: true,
        codeViolations: {
          select: CODE_VIOLATION_SUMMARY_SELECT,
        },
        ownershipRecords: {
          take: 1,
          select: {
            ownerName: true,
            mailingAddress: true,
            isAbsentee: true,
            isCorporate: true,
            absenteeStatus: true,
            corporateStatus: true,
            outOfStateStatus: true,
          },
        },
        sourceRecords: {
          take: 1,
          select: {
            sourceName: true,
            sourceRecordId: true,
            ingestedAt: true,
          },
        },
      },
    }),
    getActiveCodeFeedPublisherContext(db),
  ]);

  const propertyTypeDistribution = propertyTypeGroups.map((group) => {
    const count = group._count.id;
    const percentage = totalEligible > 0 ? (count / totalEligible) * 100 : 0;
    return {
      type: group.propertyType,
      label: formatPropertyTypeLabel(group.propertyType),
      count,
      percentage: Math.round(percentage * 10) / 10,
    };
  });

  const result: RealDashboardMetricsDTO = {
    totalEligible,
    withBuilding,
    noBuilding,
    probableBusiness,
    likelyAbsentee,
    unassignedAddress,
    propertyTypeDistribution,
    recentPreviewProperties: recentPreviewRecords.map((r) =>
      mapToSummaryDTO(r, publisherContext)
    ),
  };

  if (useCache && watermark) {
    dashboardMetricsCache = {
      watermark,
      expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS,
      data: result,
    };
  }

  return result;
}

