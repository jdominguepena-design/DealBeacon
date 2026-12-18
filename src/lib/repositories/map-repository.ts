if (typeof window !== 'undefined') {
  throw new Error('This module can only be executed on the server.');
}

import { Prisma, PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '../db';
import { INVESTOR_ELIGIBLE_WHERE } from '../geo/eligibility';
import {
  OFFICIALLY_CLOSED_STAGES,
  QUARANTINED_CODE_VIOLATION_MATCH_STATUSES,
  filterNonQuarantinedCodeViolations,
  summarizePropertyCodeEnforcement,
} from '../code-enforcement/freshness';
import {
  classifyHotlineInvestorRelevance,
} from '../relevance-policy';
import {
  sanitizeAuthoritativeZip,
  sanitizeScoreTierFilter,
  sanitizeSortOption,
  type PropertySortOption,
} from '../properties/discovery-constants';
import {
  hydratePersistedScoreV2,
  SCORING_CONFIG_V2,
  toCompactPropertyScoreSummaryV2,
} from '../scoring/v2';
import {
  buildConditionComplaintSqlCondition,
  buildInvalidOrExcludedScoreSqlCondition,
  buildSnapshotSortSqlQueries,
  buildValidScoredV2SqlCondition,
  deriveDisplayOwnerClassification,
  extractObservedTaxSaleSummary,
  getActiveCodeFeedPublisherContext,
  hasActiveSnapshotFilters,
  loadLatestAssessmentSnapshotsForIdsSafe,
  type PaginationMeta,
} from './property-repository';
import {
  AUTO_POINTS_LOW_DENSITY_THRESHOLD,
  classifyPropertyLocation,
  compareMapScoreStatesDesc,
  deriveMapScoreState,
  formatCoordinateKey,
  getClusterGridStepDegrees,
  OMAHA_PARCEL_VALID_EXTENT,
  POINT_MODE_MIN_ZOOM,
  STREET_LEVEL_FORCE_POINTS_ZOOM,
  type ParsedMapPreviewQuery,
  type ParsedMapPropertiesQuery,
} from '../map/validation';
import {
  filterRecordsInsideNeighborhood,
  getOmahaNeighborhoodBySlug,
} from '../map/neighborhoods';
import { resolvePropertyImagery } from '../imagery';
import type {
  MapClusterDTO,
  MapCoordinateStackDTO,
  MapListItemDTO,
  MapPreviewFactorDTO,
  MapPropertiesResponseDTO,
  MapPropertyPointDTO,
  MapPropertyPreviewDTO,
  MapStackedParcelSiblingDTO,
} from '../map/types';
import type { CodeViolationDTO } from '@/types';

const CLOSED_STAGES_ARRAY = Array.from(OFFICIALLY_CLOSED_STAGES);
const QUARANTINED_MATCH_STATUSES_ARRAY = Array.from(
  QUARANTINED_CODE_VIOLATION_MATCH_STATUSES
);

const MAP_PROVENANCE_DISCLAIMERS = [
  'Public records only — covers parcels inside City of Omaha municipal limits (Douglas County GIS, Assessor, Treasurer, NebraskaMAP, and City of Omaha).',
  'Opportunity Score v2 summarizes public-record signal clusters only; it is not an appraisal, legal advice, or proof of vacancy, foreclosure, tax delinquency, or sale availability.',
  'Unverified Omaha 311 resident complaints are separated from official code enforcement and contribute 0 points to Opportunity Score.',
  'Assessed value is the official NebraskaMAP county assessment roll value and is not market value.',
] as const;

const TAX_SALE_DISCLAIMER =
  'Historical Douglas County tax-sale snapshot record. Does not confirm current tax delinquency, redemption status, or foreclosure.';

const UNVERIFIED_311_DISCLAIMER =
  'Unverified resident 311 reports are not official municipal code violations and contribute 0 points to Opportunity Score.';

/**
 * Parameterized SQL predicate restricting rows to valid, unswapped WGS84
 * coordinates inside the Omaha / Douglas County parcel envelope.
 */
export function buildValidOmahaCoordinateSqlCondition(): Prisma.Sql {
  return Prisma.sql`(
    p."latitude" IS NOT NULL
    AND p."longitude" IS NOT NULL
    AND NOT (p."latitude" = 0 AND p."longitude" = 0)
    AND p."latitude" >= ${OMAHA_PARCEL_VALID_EXTENT.minLat}
    AND p."latitude" <= ${OMAHA_PARCEL_VALID_EXTENT.maxLat}
    AND p."longitude" >= ${OMAHA_PARCEL_VALID_EXTENT.minLon}
    AND p."longitude" <= ${OMAHA_PARCEL_VALID_EXTENT.maxLon}
  )`;
}

/**
 * Index-friendly parameterized SQL complement of `buildValidOmahaCoordinateSqlCondition()`
 * matching truly unmappable rows (NULL, (0,0), or outside Douglas County extent)
 * without forcing a full-table scan through `NOT COALESCE(...)`.
 */
export function buildUnmappableOmahaCoordinateSqlCondition(): Prisma.Sql {
  return Prisma.sql`(
    p."latitude" IS NULL
    OR p."longitude" IS NULL
    OR (p."latitude" = 0 AND p."longitude" = 0)
    OR p."latitude" < ${OMAHA_PARCEL_VALID_EXTENT.minLat}
    OR p."latitude" > ${OMAHA_PARCEL_VALID_EXTENT.maxLat}
    OR p."longitude" < ${OMAHA_PARCEL_VALID_EXTENT.minLon}
    OR p."longitude" > ${OMAHA_PARCEL_VALID_EXTENT.maxLon}
  )`;
}

/**
 * Builds deterministic SQL ORDER BY matching all 10 discovery sort options 1:1.
 * Always terminates in `(p."parcelId" ASC, p."id" ASC)` for pagination stability.
 */
export function buildMapOrderBySql(
  sortBy: PropertySortOption,
  hasValidScoreFilter: boolean
): Prisma.Sql {
  switch (sortBy) {
    case 'score_desc':
      return hasValidScoreFilter
        ? Prisma.sql`p."opportunityScore" DESC, p."parcelId" ASC, p."id" ASC`
        : Prisma.sql`CASE WHEN ${buildValidScoredV2SqlCondition()} THEN p."opportunityScore" ELSE -1 END DESC, p."parcelId" ASC, p."id" ASC`;
    case 'assessed_desc':
      return Prisma.sql`s."totalAssessedValue" DESC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
    case 'assessed_asc':
      return Prisma.sql`s."totalAssessedValue" ASC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
    case 'transfer_desc':
      return Prisma.sql`CASE WHEN s."transferDateStatus" = 'VALID' THEN s."recordedTransferDate" ELSE NULL END DESC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
    case 'transfer_asc':
      return Prisma.sql`CASE WHEN s."transferDateStatus" = 'VALID' THEN s."recordedTransferDate" ELSE NULL END ASC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
    case 'year_built_desc':
      return Prisma.sql`p."yearBuilt" DESC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
    case 'year_built_asc':
      return Prisma.sql`p."yearBuilt" ASC NULLS LAST, p."parcelId" ASC, p."id" ASC`;
    case 'address_asc':
      return Prisma.sql`p."hasAuthoritativeAddress" DESC, p."address" ASC, p."parcelId" ASC, p."id" ASC`;
    case 'address_desc':
      return Prisma.sql`p."hasAuthoritativeAddress" DESC, p."address" DESC, p."parcelId" ASC, p."id" ASC`;
    case 'pin_asc':
    default:
      return Prisma.sql`p."parcelId" ASC, p."id" ASC`;
  }
}

const NEIGHBORHOOD_CACHE_TTL_MS = 5 * 60_000;
const NEIGHBORHOOD_CACHE_MAX_ENTRIES = 20;

interface CachedNeighborhoodEntry {
  watermark: string;
  expiresAt: number;
  points: Array<{ id: string; latitude: number; longitude: number }>;
}

const neighborhoodMembershipCache = new Map<string, CachedNeighborhoodEntry>();

async function getIngestionWatermarkSafe(db: PrismaClient): Promise<string> {
  try {
    const latestRun = await db.ingestionRun.findFirst({
      where: { status: 'SUCCESS' },
      orderBy: [{ completedAt: 'desc' }, { startedAt: 'desc' }],
      select: { id: true, completedAt: true },
    });
    return latestRun
      ? `${latestRun.id}:${latestRun.completedAt?.toISOString() ?? ''}`
      : 'NO_RUNS';
  } catch {
    return '';
  }
}

/**
 * Resolves the exact set of `INSIDE_OMAHA` property IDs whose verified WGS84
 * centroid lies strictly inside an official City of Omaha neighborhood polygon.
 *
 * Uses a freshness-watermarked in-memory LRU cache (`<= 20` neighborhoods,
 * invalidated automatically on any new successful `IngestionRun`) when using
 * the default Prisma client, and intersects against `viewportBbox` in memory
 * when provided so zoomed-in pans avoid sending 10,000–80,000 UUIDs over SQL.
 */
export async function resolveNeighborhoodContainedPropertyIds(
  db: PrismaClient,
  neighborhoodSlug: string,
  viewportBbox?: { west: number; south: number; east: number; north: number } | null
): Promise<string[]> {
  const neighborhood = getOmahaNeighborhoodBySlug(neighborhoodSlug);
  if (!neighborhood) return [];

  const filterByViewport = (
    pts: Array<{ id: string; latitude: number; longitude: number }>
  ): string[] => {
    if (!viewportBbox) return pts.map((p) => p.id);
    const out: string[] = [];
    for (const p of pts) {
      if (
        p.latitude >= viewportBbox.south &&
        p.latitude <= viewportBbox.north &&
        p.longitude >= viewportBbox.west &&
        p.longitude <= viewportBbox.east
      ) {
        out.push(p.id);
      }
    }
    return out;
  };

  const useCache = db === defaultPrisma;
  let watermark = '';
  if (useCache) {
    watermark = await getIngestionWatermarkSafe(db);
    const cached = neighborhoodMembershipCache.get(neighborhood.properties.slug);
    if (
      cached &&
      watermark &&
      cached.watermark === watermark &&
      Date.now() < cached.expiresAt
    ) {
      // Refresh LRU insertion order
      neighborhoodMembershipCache.delete(neighborhood.properties.slug);
      neighborhoodMembershipCache.set(neighborhood.properties.slug, cached);
      return filterByViewport(cached.points);
    }
  }

  const { west, south, east, north } = neighborhood.properties;
  // When uncached AND single-use mock DB, tighten bbox query to viewport intersection
  const queryWest = !useCache && viewportBbox ? Math.max(west, viewportBbox.west) : west;
  const querySouth = !useCache && viewportBbox ? Math.max(south, viewportBbox.south) : south;
  const queryEast = !useCache && viewportBbox ? Math.min(east, viewportBbox.east) : east;
  const queryNorth = !useCache && viewportBbox ? Math.min(north, viewportBbox.north) : north;
  if (queryWest > queryEast || querySouth > queryNorth) {
    return [];
  }

  const candidates = await db.$queryRaw<
    Array<{ id: string; latitude: number | null; longitude: number | null }>
  >(Prisma.sql`
    SELECT p."id", p."latitude", p."longitude"
    FROM "properties" p
    WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
      AND p."latitude" IS NOT NULL
      AND p."longitude" IS NOT NULL
      AND p."latitude" >= ${querySouth}
      AND p."latitude" <= ${queryNorth}
      AND p."longitude" >= ${queryWest}
      AND p."longitude" <= ${queryEast}
  `);

  const contained = filterRecordsInsideNeighborhood(candidates, neighborhood).filter(
    (c): c is { id: string; latitude: number; longitude: number } =>
      c.latitude !== null && c.longitude !== null
  );

  if (useCache && watermark) {
    if (neighborhoodMembershipCache.size >= NEIGHBORHOOD_CACHE_MAX_ENTRIES) {
      const oldest = neighborhoodMembershipCache.keys().next().value;
      if (oldest !== undefined) neighborhoodMembershipCache.delete(oldest);
    }
    neighborhoodMembershipCache.set(neighborhood.properties.slug, {
      watermark,
      expiresAt: Date.now() + NEIGHBORHOOD_CACHE_TTL_MS,
      points: contained,
    });
  }

  return filterByViewport(contained);
}

/**
 * Composes strictly parameterized SQL JOIN and WHERE fragments reusing
 * `buildSnapshotSortSqlQueries()` for 100% parity with `/properties` discovery,
 * plus optional Stage 20b.5 map-specific filters (minScore, confidence, freshness,
 * taxSaleYear, minTaxSaleAmount, coordinateKey, neighborhood polygon, and viewport bbox).
 */
export function buildMapFilterSqlParts(
  input: ParsedMapPropertiesQuery,
  neighborhoodContainedIds?: string[] | null
): {
  joinClause: Prisma.Sql;
  baseWhereSql: Prisma.Sql;
  mappableWhereSql: Prisma.Sql;
  unmappableWhereSql: Prisma.Sql;
  sortBy: PropertySortOption;
  hasValidScoreFilter: boolean;
} {
  const sortBy = sanitizeSortOption(input.discoveryFilters.sortBy);
  const base = buildSnapshotSortSqlQueries(input.discoveryFilters, sortBy, {
    skip: 0,
    pageSize: 1,
  });

  const extraClauses: Prisma.Sql[] = [];
  const validV2 = buildValidScoredV2SqlCondition();

  let hasValidScoreFilter = Boolean(sanitizeScoreTierFilter(input.discoveryFilters.scoreTier));

  if (input.mapFilters.minScore !== undefined) {
    extraClauses.push(Prisma.sql`p."opportunityScore" >= ${input.mapFilters.minScore}`);
    if (!hasValidScoreFilter) {
      extraClauses.push(validV2);
      hasValidScoreFilter = true;
    }
  }

  if (input.mapFilters.confidence !== undefined) {
    if (!hasValidScoreFilter) {
      extraClauses.push(validV2);
      hasValidScoreFilter = true;
    }
    extraClauses.push(
      Prisma.sql`(p."scoreBreakdownJson"->'confidence'->>'level') = ${input.mapFilters.confidence}`
    );
  }

  if (input.mapFilters.freshness !== undefined) {
    if (!hasValidScoreFilter) {
      extraClauses.push(validV2);
      hasValidScoreFilter = true;
    }
    const wantStaleCapped = input.mapFilters.freshness === 'STALE_CAPPED' ? 'true' : 'false';
    extraClauses.push(
      Prisma.sql`(p."scoreBreakdownJson"->'confidence'->>'cappedByFreshness') = ${wantStaleCapped}`
    );
  }

  if (
    input.mapFilters.taxSaleYear !== undefined ||
    input.mapFilters.minTaxSaleAmountDollars !== undefined
  ) {
    const taxClauses: Prisma.Sql[] = [
      Prisma.sql`tl."propertyId" = p."id"`,
      Prisma.sql`tl."matchStatus" = 'MATCHED_TO_CANONICAL_PROPERTY'`,
    ];
    if (input.mapFilters.taxSaleYear !== undefined) {
      taxClauses.push(Prisma.sql`tl."taxYear" = ${input.mapFilters.taxSaleYear}`);
    }
    if (input.mapFilters.minTaxSaleAmountDollars !== undefined) {
      const minCents = input.mapFilters.minTaxSaleAmountDollars * 100;
      taxClauses.push(Prisma.sql`tl."amountCents" >= ${minCents}`);
    }
    extraClauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "tax_lien_records" tl WHERE ${Prisma.join(taxClauses, ' AND ')})`
    );
  }

  if (input.mapFilters.coordinateKey) {
    const { latitude, longitude } = input.mapFilters.coordinateKey;
    extraClauses.push(
      Prisma.sql`(
        p."latitude" >= ${latitude - 0.000001}
        AND p."latitude" <= ${latitude + 0.000001}
        AND p."longitude" >= ${longitude - 0.000001}
        AND p."longitude" <= ${longitude + 0.000001}
        AND ROUND(p."latitude"::numeric, 6) = ${latitude}
        AND ROUND(p."longitude"::numeric, 6) = ${longitude}
      )`
    );
  }

  if (neighborhoodContainedIds !== undefined && neighborhoodContainedIds !== null) {
    if (neighborhoodContainedIds.length === 0) {
      extraClauses.push(Prisma.sql`1 = 0`);
    } else {
      extraClauses.push(Prisma.sql`p."id" = ANY(${neighborhoodContainedIds}::text[])`);
    }
  }

  // Base scope for totalMatching & list: applies viewport bbox when searchInBounds=true
  const scopeClauses: Prisma.Sql[] = [base.whereSql, ...extraClauses];
  const bboxClause = Prisma.sql`(
    p."latitude" >= ${input.bbox.south}
    AND p."latitude" <= ${input.bbox.north}
    AND p."longitude" >= ${input.bbox.west}
    AND p."longitude" <= ${input.bbox.east}
  )`;

  if (input.searchInBounds) {
    scopeClauses.push(buildValidOmahaCoordinateSqlCondition());
    scopeClauses.push(bboxClause);
  }

  const baseWhereSql = Prisma.join(scopeClauses, ' AND ');

  // Map canvas queries always require valid coordinates and active viewport bbox
  const mappableClauses: Prisma.Sql[] = [
    base.whereSql,
    ...extraClauses,
    buildValidOmahaCoordinateSqlCondition(),
    bboxClause,
  ];
  const mappableWhereSql = Prisma.join(mappableClauses, ' AND ');

  // Truly unmappable matching records (index-friendly OR, never confuses out-of-viewport with missing coords)
  const unmappableClauses: Prisma.Sql[] = [
    base.whereSql,
    ...extraClauses,
    buildUnmappableOmahaCoordinateSqlCondition(),
  ];
  const unmappableWhereSql = Prisma.join(unmappableClauses, ' AND ');

  return {
    joinClause: base.joinClause,
    baseWhereSql,
    mappableWhereSql,
    unmappableWhereSql,
    sortBy,
    hasValidScoreFilter,
  };
}

/**
 * Bucketed index-driven page ID selector for `score_desc` inside any map scope,
 * avoiding full-corpus JSONB detoasting while guaranteeing exact Bucket 0 (>0),
 * Bucket 1 (valid 0/100), and Bucket 2 (Not Ranked / Unavailable) ordering.
 */
async function fetchOrderedPropertyIdsForMap(
  db: PrismaClient,
  joinClause: Prisma.Sql,
  whereSql: Prisma.Sql,
  sortBy: PropertySortOption,
  hasValidScoreFilter: boolean,
  pagination: { skip: number; limit: number; totalHint?: number }
): Promise<string[]> {
  if (sortBy !== 'score_desc' || hasValidScoreFilter) {
    const orderBySql = buildMapOrderBySql(sortBy, hasValidScoreFilter);
    const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT p."id"
      FROM "properties" p
      ${joinClause}
      WHERE ${whereSql}
      ORDER BY ${orderBySql}
      LIMIT ${pagination.limit}
      OFFSET ${pagination.skip}
    `);
    return rows.map((r) => r.id);
  }

  const validV2 = buildValidScoredV2SqlCondition();
  const invalidOrExcluded = buildInvalidOrExcludedScoreSqlCondition();

  const bucket0Rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT p."id"
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND p."opportunityScore" > 0
      AND ${validV2}
    ORDER BY p."opportunityScore" DESC, p."parcelId" ASC, p."id" ASC
    LIMIT ${pagination.limit}
    OFFSET ${pagination.skip}
  `);

  const ids = bucket0Rows.map((r) => r.id);
  const remainingAfterB0 = pagination.limit - ids.length;
  if (
    remainingAfterB0 <= 0 ||
    (pagination.totalHint !== undefined && pagination.skip + ids.length >= pagination.totalHint)
  ) {
    return ids;
  }

  const b0CountRows = await db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
    SELECT COUNT(*)::bigint AS total
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND p."opportunityScore" > 0
      AND ${validV2}
  `);
  const bucket0Total = Number(b0CountRows[0]?.total ?? 0);
  const b1Skip = Math.max(0, pagination.skip - bucket0Total);

  const bucket1Rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT p."id"
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND p."opportunityScore" = 0
      AND ${validV2}
    ORDER BY p."parcelId" ASC, p."id" ASC
    LIMIT ${remainingAfterB0}
    OFFSET ${b1Skip}
  `);
  for (const r of bucket1Rows) ids.push(r.id);

  const remainingAfterB1 = pagination.limit - ids.length;
  if (
    remainingAfterB1 <= 0 ||
    (pagination.totalHint !== undefined && pagination.skip + ids.length >= pagination.totalHint)
  ) {
    return ids;
  }

  const b1CountRows = await db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
    SELECT COUNT(*)::bigint AS total
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND p."opportunityScore" = 0
      AND ${validV2}
  `);
  const bucket1Total = Number(b1CountRows[0]?.total ?? 0);
  const b2Skip = Math.max(0, pagination.skip - bucket0Total - bucket1Total);

  const bucket2Rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT p."id"
    FROM "properties" p
    ${joinClause}
    WHERE ${whereSql}
      AND ${invalidOrExcluded}
    ORDER BY p."parcelId" ASC, p."id" ASC
    LIMIT ${remainingAfterB1}
    OFFSET ${b2Skip}
  `);
  for (const r of bucket2Rows) ids.push(r.id);

  return ids;
}

function mapRawViolationsToDto(rawViolations: any[] | undefined): CodeViolationDTO[] {
  if (!rawViolations || rawViolations.length === 0) return [];
  const clean = filterNonQuarantinedCodeViolations(rawViolations);
  return clean.map((v: any) => ({
    id: v.id,
    propertyId: v.propertyId,
    caseNumber: v.caseNumber ?? null,
    sourcePin: v.sourcePin ?? null,
    matchStatus: v.matchStatus ?? 'MATCHED_EXACT_PIN',
    caseType: v.caseType ?? null,
    statusCurrent: v.statusCurrent ?? null,
    statusCurrentMapped: v.statusCurrentMapped ?? null,
    enforcementStage: v.enforcementStage ?? null,
    violationType: v.violationType,
    severity: v.severity ?? null,
    status: v.status,
    description: v.description ?? null,
    inspectorNotes: v.inspectorNotes ?? null,
    violationDate: v.violationDate ? new Date(v.violationDate).toISOString() : null,
    isVacant: Boolean(v.isVacant),
    hasDemoOrder: Boolean(v.hasDemoOrder),
    openedDate: v.openedDate ? new Date(v.openedDate).toISOString() : null,
    complianceDate: v.complianceDate ? new Date(v.complianceDate).toISOString() : null,
    lastUpdatedSource: v.lastUpdatedSource
      ? new Date(v.lastUpdatedSource).toISOString()
      : null,
    activeFeedStatus: v.activeFeedStatus ?? 'HISTORICAL_BASELINE_ONLY',
    lastSeenInActiveFeedAt: v.lastSeenInActiveFeedAt
      ? new Date(v.lastSeenInActiveFeedAt).toISOString()
      : null,
    createdAt: v.createdAt ? new Date(v.createdAt).toISOString() : new Date(0).toISOString(),
  }));
}

/**
 * Pure helper to group returned individual points into explicit coordinate stacks,
 * merging true viewport stack totals so truncated condo towers still report their
 * full parcel count without fabricating jittered coordinates.
 */
export function buildCoordinateStacks(
  points: MapPropertyPointDTO[],
  trueStackCountByCoordKey: Map<string, number>
): MapCoordinateStackDTO[] {
  const byCoord = new Map<string, MapPropertyPointDTO[]>();
  for (const pt of points) {
    const existing = byCoord.get(pt.coordinateKey);
    if (existing) {
      existing.push(pt);
    } else {
      byCoord.set(pt.coordinateKey, [pt]);
    }
  }

  const stacks: MapCoordinateStackDTO[] = [];
  for (const [coordinateKey, group] of byCoord.entries()) {
    const totalCount = Math.max(
      group.length,
      trueStackCountByCoordKey.get(coordinateKey) ?? group.length
    );
    if (totalCount < 2) continue;

    // Determine highest accessible score state & score among loaded points
    let bestState = group[0].scoreState;
    let bestScore: number | null = group[0].opportunityScore;
    for (let i = 1; i < group.length; i++) {
      const candidate = group[i];
      if (compareMapScoreStatesDesc(candidate.scoreState, bestState) < 0) {
        bestState = candidate.scoreState;
      }
      if (
        candidate.opportunityScore !== null &&
        (bestScore === null || candidate.opportunityScore > bestScore)
      ) {
        bestScore = candidate.opportunityScore;
      }
    }

    const firstWithAddress =
      group.find((p) => p.hasAuthoritativeAddress) ?? group[0];

    stacks.push({
      coordinateKey,
      latitude: group[0].latitude,
      longitude: group[0].longitude,
      totalCount,
      loadedCount: group.length,
      primaryAddress: firstWithAddress.address,
      highestScoreState: bestState,
      highestOpportunityScore: bestScore,
      samplePropertyIds: group.slice(0, 10).map((p) => p.id),
      sampleParcelIds: group.slice(0, 10).map((p) => p.parcelId),
    });
  }

  stacks.sort(
    (a, b) =>
      b.totalCount - a.totalCount || a.coordinateKey.localeCompare(b.coordinateKey)
  );
  return stacks;
}

/**
 * Queries Omaha-eligible properties for the interactive Map Explorer:
 * - Strictly enforces `INSIDE_OMAHA` and all discovery filters.
 * - Returns server-side grid clusters when zoomed out or dense, or bounded
 *   compact point markers + exact stacked-parcel metadata when zoomed in.
 * - Returns a deterministically paginated sidebar list synced to the active filters/bounds.
 * - Contains ZERO private investor data and ZERO raw `scoreBreakdownJson` payloads.
 */
export async function queryMapProperties(
  input: ParsedMapPropertiesQuery,
  db: PrismaClient = defaultPrisma
): Promise<MapPropertiesResponseDTO> {
  // Fast zero-query short-circuit when viewport does not intersect Omaha at all
  if (input.disjointFromOmaha && input.searchInBounds) {
    const publisherContext = await getActiveCodeFeedPublisherContext(db);
    return {
      mode: input.mode === 'points' ? 'points' : 'clusters',
      viewport: {
        bbox: input.bbox,
        zoom: input.zoom,
        searchInBounds: input.searchInBounds,
        bboxClamped: input.bboxClamped,
        disjointFromOmaha: true,
      },
      summary: {
        totalMatching: 0,
        mappableCount: 0,
        unmappableCount: 0,
        returnedPointCount: 0,
        returnedClusterCount: 0,
        truncatedPoints: false,
        adaptiveClusterActive: false,
        pointLimit: input.pointLimit,
        clusterGridDegrees:
          input.mode === 'points' ? null : getClusterGridStepDegrees(input.zoom),
      },
      clusters: [],
      points: [],
      stacks: [],
      list: {
        items: [],
        meta: {
          page: input.page,
          pageSize: input.pageSize,
          totalRecords: 0,
          totalPages: 0,
          hasPreviousPage: input.page > 1,
          hasNextPage: false,
        },
      },
      codeEnforcementPublisherContext: publisherContext,
      provenance: {
        jurisdiction: 'INSIDE_OMAHA',
        scoringVersion: SCORING_CONFIG_V2.scoreVersion,
        publicDataOnly: true,
        disclaimers: [...MAP_PROVENANCE_DISCLAIMERS],
      },
    };
  }

  const neighborhoodContainedIds = input.mapFilters.neighborhoodSlug
    ? await resolveNeighborhoodContainedPropertyIds(
        db,
        input.mapFilters.neighborhoodSlug,
        input.searchInBounds ? input.bbox : null
      )
    : null;

  const {
    joinClause,
    baseWhereSql,
    mappableWhereSql,
    unmappableWhereSql,
    sortBy,
    hasValidScoreFilter,
  } = buildMapFilterSqlParts(input, neighborhoodContainedIds);

  const listSkip = (input.page - 1) * input.pageSize;
  const includeMap = input.include !== 'list';
  const includeList = input.include !== 'map';
  const validV2 = buildValidScoredV2SqlCondition();

  type RawClusterRow = {
    gx: number;
    gy: number;
    count: bigint | number;
    centroidLat: number;
    centroidLon: number;
    west: number;
    south: number;
    east: number;
    north: number;
    highCount: bigint | number;
    moderateCount: bigint | number;
    mildCount: bigint | number;
    maxOpportunityScore: number | null;
  };

  const runClusterQuery = (gridStep: number) =>
    db.$queryRaw<RawClusterRow[]>(Prisma.sql`
      SELECT
        sub."gx",
        sub."gy",
        COUNT(*)::bigint AS "count",
        AVG(sub."latitude")::double precision AS "centroidLat",
        AVG(sub."longitude")::double precision AS "centroidLon",
        MIN(sub."longitude")::double precision AS "west",
        MIN(sub."latitude")::double precision AS "south",
        MAX(sub."longitude")::double precision AS "east",
        MAX(sub."latitude")::double precision AS "north",
        COUNT(*) FILTER (WHERE sub."verifiedScore" >= 50)::bigint AS "highCount",
        COUNT(*) FILTER (WHERE sub."verifiedScore" >= 30 AND sub."verifiedScore" < 50)::bigint AS "moderateCount",
        COUNT(*) FILTER (WHERE sub."verifiedScore" >= 15 AND sub."verifiedScore" < 30)::bigint AS "mildCount",
        MAX(sub."verifiedScore")::int AS "maxOpportunityScore"
      FROM (
        SELECT
          FLOOR(p."latitude" / ${gridStep})::int AS "gx",
          FLOOR(p."longitude" / ${gridStep})::int AS "gy",
          p."latitude",
          p."longitude",
          CASE
            WHEN p."lastScoredAt" IS NOT NULL AND p."opportunityScore" >= 15 THEN
              CASE WHEN ${validV2} THEN p."opportunityScore" ELSE NULL END
            ELSE NULL
          END AS "verifiedScore"
        FROM "properties" p
        ${joinClause}
        WHERE ${mappableWhereSql}
      ) sub
      GROUP BY sub."gx", sub."gy"
      ORDER BY "count" DESC, sub."gx" ASC, sub."gy" ASC
    `);

  let totalMatching = 0;
  let mappableCount = 0;
  let unmappableCount = 0;
  let publisherContext: Awaited<ReturnType<typeof getActiveCodeFeedPublisherContext>> = null;
  let clusterRows: RawClusterRow[] = [];
  let pointIds: string[] = [];
  let stackAggRows: Array<{ lat: number; lon: number; stackCount: bigint | number }> = [];
  let listPageIds: string[] = [];
  let resolvedMode: 'clusters' | 'points' = input.mode === 'points' ? 'points' : 'clusters';
  let adaptiveClusterActive = false;
  let clusterGridDegrees: number | null = null;

  // Fast single-round-trip path for zoomed-out / cluster viewport pans with searchInBounds=true:
  // Eliminates redundant full-table COUNT(*) + unmappable scans because SUM(cluster.count) === totalMatching.
  const useSingleRoundTripClusterPath =
    includeMap &&
    input.searchInBounds &&
    (input.mode === 'clusters' ||
      (input.mode === 'auto' && input.zoom < POINT_MODE_MIN_ZOOM));

  if (useSingleRoundTripClusterPath) {
    const step = getClusterGridStepDegrees(input.zoom);
    const [rawClusters, fetchedListIds, pubCtx] = await Promise.all([
      runClusterQuery(step),
      includeList
        ? fetchOrderedPropertyIdsForMap(
            db,
            joinClause,
            baseWhereSql,
            sortBy,
            hasValidScoreFilter,
            { skip: listSkip, limit: input.pageSize }
          )
        : Promise.resolve([]),
      getActiveCodeFeedPublisherContext(db),
    ]);

    publisherContext = pubCtx;
    listPageIds = fetchedListIds;
    mappableCount = rawClusters.reduce((acc, r) => acc + Number(r.count), 0);
    totalMatching = mappableCount;
    unmappableCount = 0;

    const shouldPromoteLowDensityToPoints =
      input.mode === 'auto' &&
      mappableCount > 0 &&
      mappableCount <= AUTO_POINTS_LOW_DENSITY_THRESHOLD;

    if (shouldPromoteLowDensityToPoints) {
      resolvedMode = 'points';
      clusterGridDegrees = null;
      clusterRows = [];
      const [ids, stacks] = await Promise.all([
        fetchOrderedPropertyIdsForMap(
          db,
          joinClause,
          mappableWhereSql,
          sortBy,
          hasValidScoreFilter,
          { skip: 0, limit: input.pointLimit, totalHint: mappableCount }
        ),
        mappableCount > 1
          ? db.$queryRaw<
              Array<{ lat: number; lon: number; stackCount: bigint | number }>
            >(Prisma.sql`
              SELECT
                ROUND(p."latitude"::numeric, 6)::double precision AS "lat",
                ROUND(p."longitude"::numeric, 6)::double precision AS "lon",
                COUNT(*)::bigint AS "stackCount"
              FROM "properties" p
              ${joinClause}
              WHERE ${mappableWhereSql}
              GROUP BY 1, 2
              HAVING COUNT(*) > 1
              ORDER BY "stackCount" DESC, "lat" ASC, "lon" ASC
              LIMIT 500
            `)
          : Promise.resolve([]),
      ]);
      pointIds = ids;
      stackAggRows = stacks;
    } else {
      resolvedMode = 'clusters';
      clusterGridDegrees = step;
      clusterRows = rawClusters;
    }
  } else if (!includeMap && includeList) {
    // Fast parallel path for sidebar-only pagination (`include=list`):
    // Fetch totalMatching count, publisherContext, and ordered page IDs in ONE round-trip!
    resolvedMode = input.mode === 'points' ? 'points' : 'clusters';
    const [totalRows, unmappableRows, fetchedListIds, pubCtx] = await Promise.all([
      db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS total
        FROM "properties" p
        ${joinClause}
        WHERE ${baseWhereSql}
      `),
      input.searchInBounds
        ? Promise.resolve([{ total: 0 }])
        : db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
            SELECT COUNT(*)::bigint AS total
            FROM "properties" p
            ${joinClause}
            WHERE ${unmappableWhereSql}
          `),
      fetchOrderedPropertyIdsForMap(
        db,
        joinClause,
        baseWhereSql,
        sortBy,
        hasValidScoreFilter,
        { skip: listSkip, limit: input.pageSize }
      ),
      getActiveCodeFeedPublisherContext(db),
    ]);
    publisherContext = pubCtx;
    totalMatching = Number(totalRows[0]?.total ?? 0);
    mappableCount = totalMatching;
    unmappableCount = Number(unmappableRows[0]?.total ?? 0);
    listPageIds = fetchedListIds;
  } else {
    // Standard path: street-level zoom, explicit points mode, or searchInBounds=false
    const [totalRows, mappableRows, unmappableRows, pubCtx] = await Promise.all([
      db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS total
        FROM "properties" p
        ${joinClause}
        WHERE ${baseWhereSql}
      `),
      !includeMap || input.searchInBounds
        ? Promise.resolve(null)
        : db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
            SELECT COUNT(*)::bigint AS total
            FROM "properties" p
            ${joinClause}
            WHERE ${mappableWhereSql}
          `),
      input.searchInBounds
        ? Promise.resolve([{ total: 0 }])
        : db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
            SELECT COUNT(*)::bigint AS total
            FROM "properties" p
            ${joinClause}
            WHERE ${unmappableWhereSql}
          `),
      getActiveCodeFeedPublisherContext(db),
    ]);

    publisherContext = pubCtx;
    totalMatching = Number(totalRows[0]?.total ?? 0);
    mappableCount = input.searchInBounds
      ? totalMatching
      : includeMap
      ? Number(mappableRows?.[0]?.total ?? 0)
      : totalMatching;
    unmappableCount = Number(unmappableRows[0]?.total ?? 0);

    // Resolve clusters vs points mode with adaptive clustering so >400 distinct coordinates are never silently omitted
    let stackedTowerPointMode = false;
    if (!includeMap) {
      resolvedMode = input.mode === 'points' ? 'points' : 'clusters';
    } else if (input.mode === 'clusters') {
      resolvedMode = 'clusters';
    } else if (input.mode === 'points') {
      resolvedMode = 'points';
    } else {
      const fitsDirectly =
        mappableCount <= input.pointLimit &&
        (input.zoom >= POINT_MODE_MIN_ZOOM ||
          mappableCount <= AUTO_POINTS_LOW_DENSITY_THRESHOLD);

      if (fitsDirectly) {
        resolvedMode = 'points';
      } else if (
        input.zoom >= STREET_LEVEL_FORCE_POINTS_ZOOM &&
        mappableCount > input.pointLimit
      ) {
        // Check distinct coordinate count: if >400 parcels exist ONLY due to stacked condo/multi-unit
        // buildings (e.g., 405 parcels at 604 S 22 ST), show every distinct coordinate + stack badge!
        // Otherwise stay in fine-grained adaptive clusters so zero properties are silently omitted.
        const distinctRows = await db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
          SELECT COUNT(DISTINCT (ROUND(p."latitude"::numeric, 6), ROUND(p."longitude"::numeric, 6)))::bigint AS total
          FROM "properties" p
          ${joinClause}
          WHERE ${mappableWhereSql}
        `);
        const distinctCount = Number(distinctRows[0]?.total ?? 0);
        if (distinctCount <= input.pointLimit) {
          resolvedMode = 'points';
          stackedTowerPointMode = true;
        } else {
          resolvedMode = 'clusters';
          adaptiveClusterActive = true;
        }
      } else {
        resolvedMode = 'clusters';
        if (input.zoom >= POINT_MODE_MIN_ZOOM && mappableCount > input.pointLimit) {
          adaptiveClusterActive = true;
        }
      }
    }

    clusterGridDegrees =
      includeMap && resolvedMode === 'clusters'
        ? getClusterGridStepDegrees(input.zoom)
        : null;

    // Fetch one representative top-ranked property per distinct coordinate when a stacked condo tower
    // pushes mappableCount > pointLimit while distinct coordinates <= pointLimit.
    const fetchDistinctCoordinateRepresentativeIds = async (): Promise<string[]> => {
      const orderBySql = buildMapOrderBySql(sortBy, hasValidScoreFilter);
      const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT DISTINCT ON (ROUND(p."latitude"::numeric, 6), ROUND(p."longitude"::numeric, 6))
          p."id"
        FROM "properties" p
        ${joinClause}
        WHERE ${mappableWhereSql}
        ORDER BY
          ROUND(p."latitude"::numeric, 6),
          ROUND(p."longitude"::numeric, 6),
          ${orderBySql}
        LIMIT ${input.pointLimit}
      `);
      return rows.map((r) => r.id);
    };

    const [fetchedClusters, fetchedPointIds, fetchedStacks, fetchedListIds] =
      await Promise.all([
        includeMap &&
        resolvedMode === 'clusters' &&
        mappableCount > 0 &&
        clusterGridDegrees !== null
          ? runClusterQuery(clusterGridDegrees)
          : Promise.resolve([]),

        includeMap && resolvedMode === 'points' && mappableCount > 0
          ? stackedTowerPointMode
            ? fetchDistinctCoordinateRepresentativeIds()
            : fetchOrderedPropertyIdsForMap(
                db,
                joinClause,
                mappableWhereSql,
                sortBy,
                hasValidScoreFilter,
                { skip: 0, limit: input.pointLimit, totalHint: mappableCount }
              )
          : Promise.resolve([]),

        includeMap && resolvedMode === 'points' && mappableCount > 1
          ? db.$queryRaw<
              Array<{ lat: number; lon: number; stackCount: bigint | number }>
            >(Prisma.sql`
              SELECT
                ROUND(p."latitude"::numeric, 6)::double precision AS "lat",
                ROUND(p."longitude"::numeric, 6)::double precision AS "lon",
                COUNT(*)::bigint AS "stackCount"
              FROM "properties" p
              ${joinClause}
              WHERE ${mappableWhereSql}
              GROUP BY 1, 2
              HAVING COUNT(*) > 1
              ORDER BY "stackCount" DESC, "lat" ASC, "lon" ASC
              LIMIT 500
            `)
          : Promise.resolve([]),

        includeList && totalMatching > 0
          ? fetchOrderedPropertyIdsForMap(
              db,
              joinClause,
              baseWhereSql,
              sortBy,
              hasValidScoreFilter,
              { skip: listSkip, limit: input.pageSize, totalHint: totalMatching }
            )
          : Promise.resolve([]),
      ]);

    clusterRows = fetchedClusters;
    pointIds = fetchedPointIds;
    stackAggRows = fetchedStacks;
    listPageIds = fetchedListIds;
  }

  // Step 3: Batch-hydrate points & list items (ZERO N+1 queries, ZERO full geometryGeoJson payload!)
  const trueStackCountByCoordKey = new Map<string, number>();
  for (const row of stackAggRows) {
    const key = formatCoordinateKey(Number(row.lat), Number(row.lon));
    trueStackCountByCoordKey.set(key, Number(row.stackCount));
  }

  const allHydrateIds = Array.from(new Set([...pointIds, ...listPageIds]));

  const [pointMetaRows, listRecords, snapshotLoad] =
    allHydrateIds.length > 0
      ? await Promise.all([
          // Lightweight SQL hydration ONLY for point markers (skipped completely in cluster/list-only modes!)
          pointIds.length > 0
            ? db.$queryRaw<
                Array<{
                  id: string;
                  parcelId: string;
                  address: string;
                  hasAuthoritativeAddress: boolean;
                  zip: string | null;
                  propertyType: string;
                  latitude: number | null;
                  longitude: number | null;
                  hasParcelGeometry: boolean;
                  opportunityScore: number | null;
                  dataConfidence: string | null;
                  scoreBreakdownJson: unknown;
                  lastScoredAt: Date | null;
                  hasActiveCodeCase: boolean;
                  hasTaxSaleRecord: boolean;
                  hasUnverifiedConditionComplaint: boolean;
                }>
              >(Prisma.sql`
                SELECT
                  p."id",
                  p."parcelId",
                  p."address",
                  p."hasAuthoritativeAddress",
                  p."zip",
                  p."propertyType",
                  p."latitude",
                  p."longitude",
                  (p."geometryGeoJson" IS NOT NULL) AS "hasParcelGeometry",
                  p."opportunityScore",
                  p."dataConfidence",
                  p."scoreBreakdownJson",
                  p."lastScoredAt",
                  EXISTS (
                    SELECT 1 FROM "code_violations" cv
                    WHERE cv."propertyId" = p."id"
                      AND cv."matchStatus" NOT IN (${Prisma.join(QUARANTINED_MATCH_STATUSES_ARRAY)})
                      AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED'
                      AND cv."enforcementStage" NOT IN (${Prisma.join(CLOSED_STAGES_ARRAY)})
                  ) AS "hasActiveCodeCase",
                  EXISTS (
                    SELECT 1 FROM "tax_lien_records" tl
                    WHERE tl."propertyId" = p."id"
                      AND tl."matchStatus" = 'MATCHED_TO_CANONICAL_PROPERTY'
                  ) AS "hasTaxSaleRecord",
                  EXISTS (
                    SELECT 1 FROM "hotline_reports" hr
                    WHERE hr."propertyId" = p."id"
                      AND ${buildConditionComplaintSqlCondition()}
                  ) AS "hasUnverifiedConditionComplaint"
                FROM "properties" p
                WHERE p."id" IN (${Prisma.join(pointIds)})
                  AND p."municipalJurisdiction" = 'INSIDE_OMAHA'
              `)
            : Promise.resolve([]),

          // Sidebar list items (at most 50 rows) with strict public-only relation selects (includes geometryGeoJson for imagery)
          listPageIds.length > 0
            ? db.property.findMany({
                where: { id: { in: listPageIds }, ...INVESTOR_ELIGIBLE_WHERE },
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
                  dcaAccountType: true,
                  latitude: true,
                  longitude: true,
                  geometryGeoJson: true,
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
                      isCorporate: true,
                      absenteeStatus: true,
                      corporateStatus: true,
                      outOfStateStatus: true,
                    },
                  },
                  taxLienRecords: {
                    where: { matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY' },
                    select: {
                      matchStatus: true,
                      taxYear: true,
                      lastObservedAt: true,
                    },
                  },
                  hotlineReports: {
                    select: {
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
                    select: {
                      id: true,
                      propertyId: true,
                      caseNumber: true,
                      sourcePin: true,
                      matchStatus: true,
                      violationType: true,
                      caseType: true,
                      statusCurrent: true,
                      statusCurrentMapped: true,
                      status: true,
                      enforcementStage: true,
                      activeFeedStatus: true,
                      severity: true,
                      isVacant: true,
                      hasDemoOrder: true,
                      violationDate: true,
                      openedDate: true,
                      complianceDate: true,
                      lastUpdatedSource: true,
                      lastSeenInActiveFeedAt: true,
                      description: true,
                      inspectorNotes: true,
                      createdAt: true,
                    },
                  },
                },
              })
            : Promise.resolve([]),

          loadLatestAssessmentSnapshotsForIdsSafe(db, allHydrateIds),
        ])
      : [[], [], { byPropertyId: new Map(), migrationPending: false }];

  const metaById = new Map(pointMetaRows.map((r) => [r.id, r]));
  const geomById = new Map<string, boolean>();
  for (const r of pointMetaRows) geomById.set(r.id, Boolean(r.hasParcelGeometry));
  const listById = new Map(listRecords.map((r) => [r.id, r]));
  const snapshotById = snapshotLoad.byPropertyId;

  // Build Clusters DTO
  const clusters: MapClusterDTO[] = clusterRows.map((c) => {
    const count = Number(c.count);
    const highCount = Number(c.highCount);
    const moderateCount = Number(c.moderateCount);
    const mildCount = Number(c.mildCount);
    const otherCount = Math.max(0, count - highCount - moderateCount - mildCount);
    return {
      clusterId: `g_${c.gx}_${c.gy}`,
      count,
      centroidLat: Number(Number(c.centroidLat).toFixed(6)),
      centroidLon: Number(Number(c.centroidLon).toFixed(6)),
      bounds: {
        west: Number(Number(c.west).toFixed(6)),
        south: Number(Number(c.south).toFixed(6)),
        east: Number(Number(c.east).toFixed(6)),
        north: Number(Number(c.north).toFixed(6)),
      },
      highCount,
      moderateCount,
      mildCount,
      otherCount,
      maxOpportunityScore:
        c.maxOpportunityScore !== null && c.maxOpportunityScore !== undefined
          ? Number(c.maxOpportunityScore)
          : null,
    };
  });

  // Build Points DTO (preserving deterministic pointIds order)
  const points: MapPropertyPointDTO[] = [];
  for (const id of pointIds) {
    const row = metaById.get(id);
    if (!row) continue;

    const location = classifyPropertyLocation({
      latitude: row.latitude,
      longitude: row.longitude,
      hasParcelGeometry: Boolean(row.hasParcelGeometry),
      sourceKind: row.hasParcelGeometry ? 'PARCEL_GEOMETRY' : 'ADDRESS_POINT',
    });
    if (!location.isMappable || location.latitude === null || location.longitude === null || !location.coordinateKey) {
      continue;
    }

    const scoreSummary = toCompactPropertyScoreSummaryV2(
      hydratePersistedScoreV2({
        opportunityScore: row.opportunityScore,
        dataConfidence: row.dataConfidence,
        scoreBreakdownJson: row.scoreBreakdownJson,
        lastScoredAt: row.lastScoredAt,
      })
    );
    const scoreState = deriveMapScoreState(scoreSummary);
    const snap = snapshotById.get(id);

    points.push({
      id: row.id,
      parcelId: row.parcelId,
      address: row.address,
      hasAuthoritativeAddress: Boolean(row.hasAuthoritativeAddress),
      zip: sanitizeAuthoritativeZip(row.zip) ?? null,
      propertyType: row.propertyType,
      latitude: location.latitude,
      longitude: location.longitude,
      coordinateKey: location.coordinateKey,
      stackCount: trueStackCountByCoordKey.get(location.coordinateKey) ?? 1,
      locationQuality: location.locationQuality as Exclude<
        typeof location.locationQuality,
        'LOCATION_UNAVAILABLE'
      >,
      hasParcelGeometry: location.hasParcelGeometry,
      scoreState,
      opportunityScore: scoreSummary.status === 'SCORED' ? scoreSummary.score : null,
      scoreTier: scoreSummary.tier,
      scoreTierLabel: scoreSummary.tierLabel,
      dataConfidence: scoreSummary.dataConfidence,
      cappedByFreshness: scoreSummary.cappedByFreshness,
      totalAssessedValue: snap?.totalAssessedValue ?? null,
      hasActiveCodeCase: Boolean(row.hasActiveCodeCase),
      hasTaxSaleRecord: Boolean(row.hasTaxSaleRecord),
      hasUnverifiedConditionComplaint: Boolean(row.hasUnverifiedConditionComplaint),
    });
  }

  const stacks = buildCoordinateStacks(points, trueStackCountByCoordKey);

  // Build Synced List Items DTO (preserving deterministic listPageIds order)
  const listItems: MapListItemDTO[] = [];
  for (const id of listPageIds) {
    const rec = listById.get(id);
    if (!rec) continue;
    const hasGeom = Boolean(rec.geometryGeoJson) || (geomById.get(id) ?? false);

    const location = classifyPropertyLocation({
      latitude: rec.latitude,
      longitude: rec.longitude,
      hasParcelGeometry: hasGeom,
      sourceKind: hasGeom ? 'PARCEL_GEOMETRY' : 'ADDRESS_POINT',
    });

    const isMultiParcelStack =
      Boolean(
        location.coordinateKey &&
          (trueStackCountByCoordKey.get(location.coordinateKey) ?? 1) > 1
      ) || rec.propertyType === 'CONDOMINIUM';

    const imagery = resolvePropertyImagery({
      propertyId: rec.id,
      parcelId: rec.parcelId,
      latitude: location.latitude,
      longitude: location.longitude,
      geometryGeoJson: rec.geometryGeoJson,
      preset: 'card',
      isMultiParcelStack,
    });

    const primaryOwner = rec.ownershipRecords?.[0] ?? null;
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

    const { hasTaxSaleRecord, taxSaleYears } = extractObservedTaxSaleSummary(
      rec.taxLienRecords
    );
    const hasPropertyConditionComplaint = Boolean(
      rec.hotlineReports?.some(
        (r) => classifyHotlineInvestorRelevance(r) === 'POTENTIAL_PROPERTY_CONDITION'
      )
    );
    const codeEnforcementSummary = summarizePropertyCodeEnforcement(
      mapRawViolationsToDto(rec.codeViolations),
      { publisherContext }
    );
    const opportunityScoreSummary = toCompactPropertyScoreSummaryV2(
      hydratePersistedScoreV2({
        opportunityScore: rec.opportunityScore,
        dataConfidence: rec.dataConfidence,
        scoreBreakdownJson: rec.scoreBreakdownJson,
        lastScoredAt: rec.lastScoredAt,
      })
    );

    listItems.push({
      id: rec.id,
      parcelId: rec.parcelId,
      address: rec.address,
      hasAuthoritativeAddress: rec.hasAuthoritativeAddress,
      city: rec.city,
      state: rec.state,
      zip: sanitizeAuthoritativeZip(rec.zip) ?? null,
      propertyType: rec.propertyType,
      countyClass: rec.countyClass ?? null,
      yearBuilt: rec.yearBuilt ?? null,
      squareFeet: rec.squareFeet ?? null,
      latitude: location.latitude,
      longitude: location.longitude,
      coordinateKey: location.coordinateKey,
      locationQuality: location.locationQuality,
      hasParcelGeometry: location.hasParcelGeometry,
      municipalJurisdiction: 'INSIDE_OMAHA',
      assessorUrl: rec.assessorUrl ?? null,
      treasurerUrl: rec.treasurerUrl ?? null,
      hasTaxSaleRecord,
      taxSaleYears,
      hasPropertyConditionComplaint,
      codeEnforcementSummary,
      assessmentSummary: snapshotById.get(id) ?? null,
      opportunityScoreSummary,
      scoreState: deriveMapScoreState(opportunityScoreSummary),
      imagery,
      owner: primaryOwner
        ? {
            ownerName: primaryOwner.ownerName ?? null,
            ownerClassification: deriveDisplayOwnerClassification(
              primaryOwner.ownerName,
              rec.dcaAccountType,
              primaryOwner.corporateStatus
            ),
            isAbsentee,
            isCorporate: Boolean(primaryOwner.isCorporate),
            absenteeStatus: primaryOwner.absenteeStatus ?? null,
            outOfStateStatus: primaryOwner.outOfStateStatus ?? null,
          }
        : null,
    });
  }

  const totalPages = Math.ceil(totalMatching / input.pageSize);
  const meta: PaginationMeta = {
    page: input.page,
    pageSize: input.pageSize,
    totalRecords: totalMatching,
    totalPages,
    hasPreviousPage: input.page > 1,
    hasNextPage: input.page < totalPages,
  };

  return {
    mode: resolvedMode,
    viewport: {
      bbox: input.bbox,
      zoom: input.zoom,
      searchInBounds: input.searchInBounds,
      bboxClamped: input.bboxClamped,
      disjointFromOmaha: false,
    },
    summary: {
      totalMatching,
      mappableCount,
      unmappableCount,
      returnedPointCount: points.length,
      returnedClusterCount: clusters.length,
      truncatedPoints:
        resolvedMode === 'points' &&
        includeMap &&
        mappableCount > points.length &&
        stacks.reduce((acc, s) => acc + (s.totalCount - s.loadedCount), 0) <
          mappableCount - points.length,
      adaptiveClusterActive,
      pointLimit: input.pointLimit,
      clusterGridDegrees,
    },
    clusters,
    points,
    stacks,
    list: {
      items: listItems,
      meta,
    },
    codeEnforcementPublisherContext: publisherContext,
    provenance: {
      jurisdiction: 'INSIDE_OMAHA',
      scoringVersion: SCORING_CONFIG_V2.scoreVersion,
      publicDataOnly: true,
      disclaimers: [...MAP_PROVENANCE_DISCLAIMERS],
    },
  };
}

/**
 * Retrieves a public-data-only preview DTO for a single Omaha-eligible property,
 * including explainable Scoring Engine v2 top factors, signal provenance, and
 * optional paginated sibling parcels sharing the exact same coordinate stack.
 *
 * Returns `null` if the property does not exist or is outside Omaha limits.
 * Never queries or exposes `saved_properties` or `property_notes`.
 */
export async function getMapPropertyPreviewById(
  id: string,
  options: ParsedMapPreviewQuery = { includeStack: false, stackPage: 1, stackPageSize: 25 },
  db: PrismaClient = defaultPrisma
): Promise<MapPropertyPreviewDTO | null> {
  const [record, geomFlagRows, publisherContext] = await Promise.all([
    db.property.findFirst({
      where: {
        id,
        ...INVESTOR_ELIGIBLE_WHERE,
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
        dcaAccountType: true,
        latitude: true,
        longitude: true,
        geometryGeoJson: true,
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
            isCorporate: true,
            absenteeStatus: true,
            corporateStatus: true,
            outOfStateStatus: true,
          },
        },
        sourceRecords: {
          where: { sourceName: 'DOUGLAS_COUNTY_ASSESSOR' },
          orderBy: { ingestedAt: 'desc' },
          take: 1,
          select: {
            sourceName: true,
            sourceRecordId: true,
            ingestedAt: true,
          },
        },
        taxLienRecords: {
          where: { matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY' },
          select: {
            matchStatus: true,
            taxYear: true,
            lastObservedAt: true,
          },
        },
        hotlineReports: {
          select: {
            requestId: true,
            reportCategory: true,
            problemType: true,
            matchStatus: true,
            matchAuditJson: true,
          },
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
            violationType: true,
            caseType: true,
            statusCurrent: true,
            statusCurrentMapped: true,
            status: true,
            enforcementStage: true,
            activeFeedStatus: true,
            severity: true,
            isVacant: true,
            hasDemoOrder: true,
            violationDate: true,
            openedDate: true,
            complianceDate: true,
            lastUpdatedSource: true,
            lastSeenInActiveFeedAt: true,
            description: true,
            inspectorNotes: true,
            createdAt: true,
          },
        },
      },
    }),
    db.$queryRaw<Array<{ hasParcelGeometry: boolean }>>(Prisma.sql`
      SELECT (p."geometryGeoJson" IS NOT NULL) AS "hasParcelGeometry"
      FROM "properties" p
      WHERE p."id" = ${id}
        AND p."municipalJurisdiction" = 'INSIDE_OMAHA'
      LIMIT 1
    `),
    getActiveCodeFeedPublisherContext(db),
  ]);

  if (!record) return null;

  const hasParcelGeometry =
    Boolean(record.geometryGeoJson) || Boolean(geomFlagRows[0]?.hasParcelGeometry);
  const location = classifyPropertyLocation({
    latitude: record.latitude,
    longitude: record.longitude,
    hasParcelGeometry,
    sourceKind: hasParcelGeometry ? 'PARCEL_GEOMETRY' : 'ADDRESS_POINT',
  });

  // Load latest assessment snapshot + coordinate stack count in parallel
  const [snapshotLoad, stackCountRows] = await Promise.all([
    loadLatestAssessmentSnapshotsForIdsSafe(db, [record.id]),
    location.isMappable && location.latitude !== null && location.longitude !== null
      ? db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
          SELECT COUNT(*)::bigint AS total
          FROM "properties" p
          WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
            AND p."latitude" >= ${location.latitude - 0.000001}
            AND p."latitude" <= ${location.latitude + 0.000001}
            AND p."longitude" >= ${location.longitude - 0.000001}
            AND p."longitude" <= ${location.longitude + 0.000001}
            AND ROUND(p."latitude"::numeric, 6) = ${location.latitude}
            AND ROUND(p."longitude"::numeric, 6) = ${location.longitude}
        `)
      : Promise.resolve([{ total: 1 }]),
  ]);

  const totalParcelsAtCoordinate = Number(stackCountRows[0]?.total ?? 1);

  let siblingsResult:
    | { items: MapStackedParcelSiblingDTO[]; meta: PaginationMeta }
    | undefined;

  if (
    options.includeStack &&
    totalParcelsAtCoordinate > 1 &&
    location.isMappable &&
    location.latitude !== null &&
    location.longitude !== null
  ) {
    const stackSkip = (options.stackPage - 1) * options.stackPageSize;
    const validV2 = buildValidScoredV2SqlCondition();
    const siblingRows = await db.$queryRaw<
      Array<{
        id: string;
        parcelId: string;
        address: string;
        hasAuthoritativeAddress: boolean;
        propertyType: string;
        opportunityScore: number | null;
        dataConfidence: string | null;
        scoreBreakdownJson: unknown;
        lastScoredAt: Date | null;
        hasActiveCodeCase: boolean;
        hasTaxSaleRecord: boolean;
      }>
    >(Prisma.sql`
      SELECT
        p."id",
        p."parcelId",
        p."address",
        p."hasAuthoritativeAddress",
        p."propertyType",
        p."opportunityScore",
        p."dataConfidence",
        p."scoreBreakdownJson",
        p."lastScoredAt",
        EXISTS (
          SELECT 1 FROM "code_violations" cv
          WHERE cv."propertyId" = p."id"
            AND cv."matchStatus" NOT IN (${Prisma.join(QUARANTINED_MATCH_STATUSES_ARRAY)})
            AND cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED'
            AND cv."enforcementStage" NOT IN (${Prisma.join(CLOSED_STAGES_ARRAY)})
        ) AS "hasActiveCodeCase",
        EXISTS (
          SELECT 1 FROM "tax_lien_records" tl
          WHERE tl."propertyId" = p."id"
            AND tl."matchStatus" = 'MATCHED_TO_CANONICAL_PROPERTY'
        ) AS "hasTaxSaleRecord"
      FROM "properties" p
      WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
        AND p."latitude" >= ${location.latitude - 0.000001}
        AND p."latitude" <= ${location.latitude + 0.000001}
        AND p."longitude" >= ${location.longitude - 0.000001}
        AND p."longitude" <= ${location.longitude + 0.000001}
        AND ROUND(p."latitude"::numeric, 6) = ${location.latitude}
        AND ROUND(p."longitude"::numeric, 6) = ${location.longitude}
      ORDER BY
        CASE WHEN ${validV2} THEN p."opportunityScore" ELSE -1 END DESC,
        p."parcelId" ASC,
        p."id" ASC
      LIMIT ${options.stackPageSize}
      OFFSET ${stackSkip}
    `);

    const siblingSnaps = await loadLatestAssessmentSnapshotsForIdsSafe(
      db,
      siblingRows.map((s) => s.id)
    );

    const siblingItems: MapStackedParcelSiblingDTO[] = siblingRows.map((s) => {
      const compact = toCompactPropertyScoreSummaryV2(
        hydratePersistedScoreV2({
          opportunityScore: s.opportunityScore,
          dataConfidence: s.dataConfidence,
          scoreBreakdownJson: s.scoreBreakdownJson,
          lastScoredAt: s.lastScoredAt,
        })
      );
      return {
        id: s.id,
        parcelId: s.parcelId,
        address: s.address,
        hasAuthoritativeAddress: Boolean(s.hasAuthoritativeAddress),
        propertyType: s.propertyType,
        scoreState: deriveMapScoreState(compact),
        opportunityScore: compact.status === 'SCORED' ? compact.score : null,
        scoreTier: compact.tier,
        totalAssessedValue: siblingSnaps.byPropertyId.get(s.id)?.totalAssessedValue ?? null,
        hasActiveCodeCase: Boolean(s.hasActiveCodeCase),
        hasTaxSaleRecord: Boolean(s.hasTaxSaleRecord),
      };
    });

    const totalStackPages = Math.ceil(totalParcelsAtCoordinate / options.stackPageSize);
    siblingsResult = {
      items: siblingItems,
      meta: {
        page: options.stackPage,
        pageSize: options.stackPageSize,
        totalRecords: totalParcelsAtCoordinate,
        totalPages: totalStackPages,
        hasPreviousPage: options.stackPage > 1,
        hasNextPage: options.stackPage < totalStackPages,
      },
    };
  }

  // Hydrate full Scoring Engine v2 breakdown strictly fail-closed
  const hydratedScore = hydratePersistedScoreV2({
    opportunityScore: record.opportunityScore,
    dataConfidence: record.dataConfidence,
    scoreBreakdownJson: record.scoreBreakdownJson,
    lastScoredAt: record.lastScoredAt,
  });
  const opportunityScoreSummary = toCompactPropertyScoreSummaryV2(hydratedScore);
  const scoreState = deriveMapScoreState(opportunityScoreSummary);

  const topFactors: MapPreviewFactorDTO[] =
    hydratedScore.status === 'SCORED' && hydratedScore.breakdown
      ? [...hydratedScore.breakdown.factors]
          .filter((f) => f.points > 0)
          .sort((a, b) => b.points - a.points || a.ruleId.localeCompare(b.ruleId))
          .slice(0, 4)
          .map((f) => ({
            ruleId: f.ruleId,
            category: f.category,
            label: f.label,
            points: f.points,
            description: f.description,
            sourceName: f.sourceName,
            evidenceId: f.evidenceId,
            authoritativeEventDate: f.authoritativeEventDate,
          }))
      : [];

  const eligibilityReasons =
    hydratedScore.status !== 'UNSCORED' && hydratedScore.breakdown
      ? hydratedScore.breakdown.eligibilityReasons
      : [];
  const excludedSignalCount =
    hydratedScore.status !== 'UNSCORED' && hydratedScore.breakdown
      ? hydratedScore.breakdown.excludedSignals.length
      : 0;
  const limitations =
    hydratedScore.status !== 'UNSCORED' && hydratedScore.breakdown
      ? hydratedScore.breakdown.limitations
      : [];

  const primaryOwner = record.ownershipRecords?.[0] ?? null;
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

  const { hasTaxSaleRecord, taxSaleYears, latestTaxSaleObservedAt } =
    extractObservedTaxSaleSummary(record.taxLienRecords);

  const unverifiedConditionComplaintCount = (record.hotlineReports ?? []).filter(
    (r) => classifyHotlineInvestorRelevance(r) === 'POTENTIAL_PROPERTY_CONDITION'
  ).length;

  const codeEnforcementSummary = summarizePropertyCodeEnforcement(
    mapRawViolationsToDto(record.codeViolations),
    { publisherContext }
  );

  const primarySource = record.sourceRecords?.[0] ?? null;

  return {
    id: record.id,
    parcelId: record.parcelId,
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
    municipalJurisdiction: 'INSIDE_OMAHA',
    assessorUrl: record.assessorUrl ?? null,
    treasurerUrl: record.treasurerUrl ?? null,
    location,
    scoreState,
    opportunityScoreSummary,
    scoreExplanation: {
      topFactors,
      eligibilityReasons,
      excludedSignalCount,
      limitations,
    },
    signals: {
      codeEnforcementSummary,
      hasTaxSaleRecord,
      taxSaleYears,
      latestTaxSaleObservedAt,
      taxSaleDisclaimer: hasTaxSaleRecord ? TAX_SALE_DISCLAIMER : null,
      unverifiedConditionComplaintCount,
      unverifiedComplaintDisclaimer: UNVERIFIED_311_DISCLAIMER,
    },
    assessmentSummary: snapshotLoad.byPropertyId.get(record.id) ?? null,
    owner: primaryOwner
      ? {
          ownerName: primaryOwner.ownerName ?? null,
          ownerClassification: deriveDisplayOwnerClassification(
            primaryOwner.ownerName,
            record.dcaAccountType,
            primaryOwner.corporateStatus
          ),
          isAbsentee,
          isCorporate: Boolean(primaryOwner.isCorporate),
          absenteeStatus: primaryOwner.absenteeStatus ?? null,
          outOfStateStatus: primaryOwner.outOfStateStatus ?? null,
        }
      : null,
    stack: {
      coordinateKey: location.coordinateKey,
      totalParcelsAtCoordinate,
      hasMultipleParcels: totalParcelsAtCoordinate > 1,
      ...(siblingsResult ? { siblings: siblingsResult } : {}),
    },
    imagery: resolvePropertyImagery({
      propertyId: record.id,
      parcelId: record.parcelId,
      latitude: location.latitude,
      longitude: location.longitude,
      geometryGeoJson: record.geometryGeoJson,
      preset: 'preview',
      isMultiParcelStack: totalParcelsAtCoordinate > 1,
    }),
    codeEnforcementPublisherContext: publisherContext,
    provenance: {
      sourceName: primarySource?.sourceName ?? null,
      sourceRecordId: primarySource?.sourceRecordId ?? null,
      ingestedAt: primarySource?.ingestedAt
        ? primarySource.ingestedAt.toISOString()
        : null,
      publicDataOnly: true,
    },
  };
}

// Re-export snapshot filter check for tests verifying parity
export { hasActiveSnapshotFilters };
