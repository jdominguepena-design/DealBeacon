if (typeof window !== 'undefined') {
  throw new Error('This module can only be executed on the server.');
}

import { Prisma, PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '../db';
import {
  OFFICIALLY_CLOSED_STAGES,
  QUARANTINED_CODE_VIOLATION_MATCH_STATUSES,
} from '../code-enforcement/freshness';
import {
  DISPUTED_HOTLINE_REQUEST_IDS,
  buildConditionComplaintSqlCondition,
  getActiveCodeFeedPublisherContext,
  loadLatestAssessmentSnapshotsForIdsSafe,
} from './property-repository';
import {
  buildMapFilterSqlParts,
  buildMapOrderBySql,
  buildValidOmahaCoordinateSqlCondition,
  resolveNeighborhoodContainedPropertyIds,
} from './map-repository';
import {
  CODE_LAYER_MIN_ZOOM,
  deriveMapScoreState,
  formatCoordinateKey,
  getClusterGridStepDegrees,
  HOTLINE_311_LAYER_MIN_ZOOM,
  OMAHA_PARCEL_VALID_EXTENT,
  PARCEL_LAYER_MIN_ZOOM,
  type ParsedCodeEnforcementLayerQuery,
  type ParsedMapParcelsQuery,
  type ParsedTaxSalesLayerQuery,
  type ParsedUnverified311LayerQuery,
} from '../map/validation';
import {
  normalizeStoredParcelGeometry,
  isPointInPolygonalGeometry,
} from '../map/geojson-utils';
import { getOmahaNeighborhoodBySlug } from '../map/neighborhoods';
import {
  hydratePersistedScoreV2,
  toCompactPropertyScoreSummaryV2,
} from '../scoring/v2';
import type {
  MapCodeEnforcementClusterDTO,
  MapCodeEnforcementLayerFeatureDTO,
  MapCodeEnforcementLayerResponseDTO,
  MapParcelPolygonFeature,
  MapParcelsResponseDTO,
  MapTaxSaleLayerFeatureDTO,
  MapTaxSalesLayerResponseDTO,
  MapUnverified311FeatureDTO,
  MapUnverified311LayerResponseDTO,
} from '../map/types';

const CLOSED_STAGES_ARRAY = Array.from(OFFICIALLY_CLOSED_STAGES);
const QUARANTINED_MATCH_STATUSES_ARRAY = Array.from(
  QUARANTINED_CODE_VIOLATION_MATCH_STATUSES
);
const DISPUTED_HOTLINE_ARRAY = Array.from(DISPUTED_HOTLINE_REQUEST_IDS);

const CODE_ENFORCEMENT_LAYER_DISCLAIMER =
  'Official City of Omaha municipal code enforcement cases matched by verified parcel PIN (quarantined and unresolved links excluded). Always confirm current status with the City of Omaha Planning Department.';

const UNVERIFIED_311_LAYER_DISCLAIMER =
  'Unverified Omaha 311 resident service requests. These are NOT official municipal code violations, may carry approximate coordinates, and contribute 0 points to Opportunity Score.';

const UNVERIFIED_311_APPROX_WARNING =
  'Approximate 311 complaint location — not verified to a parcel boundary; contributes 0 Opportunity Score points.';

const UNVERIFIED_311_LINKED_WARNING =
  'Unverified resident 311 report linked to parcel centroid — not an official municipal violation; contributes 0 Opportunity Score points.';

const TAX_SALE_LAYER_DISCLAIMER =
  'Historical Douglas County tax-sale snapshot records. Does NOT establish current tax delinquency, redemption status, lien priority, or foreclosure.';

/**
 * 1. GET /api/map/parcels — Authoritative Douglas County Parcel Boundaries Layer
 *
 * - Strictly zoom-gated (`zoom >= 15.5`) and viewport-bounded (`<= 500` polygons).
 * - Uses stored `properties.geometryGeoJson` directly (zero geometry invention).
 * - Normalizes multipart parcels & interior holes to valid RFC 7946 GeoJSON.
 * - Never silently omits outlines: reports `totalMatchingInViewport`, `returnedCount`,
 *   `truncated`, and an explicit user-facing notice when > 500 polygons match.
 */
export async function queryMapParcelPolygons(
  input: ParsedMapParcelsQuery,
  db: PrismaClient = defaultPrisma
): Promise<MapParcelsResponseDTO> {
  if (input.disjointFromOmaha || input.zoom < PARCEL_LAYER_MIN_ZOOM) {
    return {
      zoomRequired: !input.disjointFromOmaha && input.zoom < PARCEL_LAYER_MIN_ZOOM,
      minZoom: PARCEL_LAYER_MIN_ZOOM,
      zoom: input.zoom,
      bbox: input.bbox,
      totalMatchingInViewport: 0,
      returnedCount: 0,
      truncated: false,
      maxPolygons: input.limit,
      notice:
        input.zoom < PARCEL_LAYER_MIN_ZOOM
          ? `Zoom in to level ${PARCEL_LAYER_MIN_ZOOM}+ to display authoritative Douglas County parcel boundaries.`
          : null,
      featureCollection: { type: 'FeatureCollection', features: [] },
      provenance: {
        sourceName: 'Douglas County GIS (DOGIS) Authoritative Parcel Polygons',
        jurisdiction: 'INSIDE_OMAHA',
        publicDataOnly: true,
      },
    };
  }

  const neighborhoodContainedIds = input.mapFilters.neighborhoodSlug
    ? await resolveNeighborhoodContainedPropertyIds(
        db,
        input.mapFilters.neighborhoodSlug,
        input.bbox
      )
    : null;

  const { joinClause, mappableWhereSql, sortBy, hasValidScoreFilter } =
    buildMapFilterSqlParts(
      {
        discoveryFilters: input.discoveryFilters,
        mapFilters: input.mapFilters,
        bbox: input.bbox,
        bboxClamped: input.bboxClamped,
        disjointFromOmaha: false,
        searchInBounds: true,
        zoom: input.zoom,
        mode: 'points',
        include: 'map',
        page: 1,
        pageSize: 25,
        pointLimit: input.limit,
      },
      neighborhoodContainedIds
    );

  const polygonWhereSql = Prisma.sql`${mappableWhereSql} AND p."geometryGeoJson" IS NOT NULL`;
  const orderBySql = buildMapOrderBySql(sortBy, hasValidScoreFilter);

  const [countRows, rawRows] = await Promise.all([
    db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS total
      FROM "properties" p
      ${joinClause}
      WHERE ${polygonWhereSql}
    `),
    db.$queryRaw<
      Array<{
        id: string;
        parcelId: string;
        address: string;
        hasAuthoritativeAddress: boolean;
        propertyType: string;
        latitude: number | null;
        longitude: number | null;
        geometryGeoJson: unknown;
        opportunityScore: number | null;
        dataConfidence: string | null;
        scoreBreakdownJson: unknown;
        lastScoredAt: Date | null;
      }>
    >(Prisma.sql`
      SELECT
        p."id",
        p."parcelId",
        p."address",
        p."hasAuthoritativeAddress",
        p."propertyType",
        p."latitude",
        p."longitude",
        p."geometryGeoJson",
        p."opportunityScore",
        p."dataConfidence",
        p."scoreBreakdownJson",
        p."lastScoredAt"
      FROM "properties" p
      ${joinClause}
      WHERE ${polygonWhereSql}
      ORDER BY ${orderBySql}
      LIMIT ${input.limit}
    `),
  ]);

  const totalMatchingInViewport = Number(countRows[0]?.total ?? 0);
  const snapshotLoad = await loadLatestAssessmentSnapshotsForIdsSafe(
    db,
    rawRows.map((r) => r.id)
  );

  const features: MapParcelPolygonFeature[] = [];
  for (const row of rawRows) {
    const normalizedGeometry = normalizeStoredParcelGeometry(row.geometryGeoJson);
    if (!normalizedGeometry) continue;

    const scoreSummary = toCompactPropertyScoreSummaryV2(
      hydratePersistedScoreV2({
        opportunityScore: row.opportunityScore,
        dataConfidence: row.dataConfidence,
        scoreBreakdownJson: row.scoreBreakdownJson,
        lastScoredAt: row.lastScoredAt,
      })
    );
    const coordinateKey =
      row.latitude !== null && row.longitude !== null
        ? formatCoordinateKey(row.latitude, row.longitude)
        : null;

    features.push({
      type: 'Feature',
      id: row.id,
      properties: {
        id: row.id,
        parcelId: row.parcelId,
        address: row.address,
        hasAuthoritativeAddress: Boolean(row.hasAuthoritativeAddress),
        propertyType: row.propertyType,
        scoreState: deriveMapScoreState(scoreSummary),
        opportunityScore: scoreSummary.status === 'SCORED' ? scoreSummary.score : null,
        totalAssessedValue:
          snapshotLoad.byPropertyId.get(row.id)?.totalAssessedValue ?? null,
        coordinateKey,
      },
      geometry: normalizedGeometry,
    });
  }

  const truncated = totalMatchingInViewport > features.length;
  return {
    zoomRequired: false,
    minZoom: PARCEL_LAYER_MIN_ZOOM,
    zoom: input.zoom,
    bbox: input.bbox,
    totalMatchingInViewport,
    returnedCount: features.length,
    truncated,
    maxPolygons: input.limit,
    notice: truncated
      ? `Showing ${features.length.toLocaleString()} of ${totalMatchingInViewport.toLocaleString()} parcel boundaries in view. Zoom in further to inspect every parcel outline.`
      : null,
    featureCollection: {
      type: 'FeatureCollection',
      features,
    },
    provenance: {
      sourceName: 'Douglas County GIS (DOGIS) Authoritative Parcel Polygons',
      jurisdiction: 'INSIDE_OMAHA',
      publicDataOnly: true,
    },
  };
}

/**
 * 2. GET /api/map/layers/code-enforcement — Official Verified Municipal Code Cases
 *
 * - Strictly excludes quarantined / unresolved parcel links.
 * - Deduplicates by authoritative `(propertyId, caseNumber)` identity.
 * - Clearly separates `ACTIVE_FEED` vs `HISTORICAL_OR_CLOSED` cases.
 * - Never includes unverified Omaha 311 hotline complaints.
 */
export async function queryCodeEnforcementMapLayer(
  input: ParsedCodeEnforcementLayerQuery,
  db: PrismaClient = defaultPrisma
): Promise<MapCodeEnforcementLayerResponseDTO> {
  const publisherContext = await getActiveCodeFeedPublisherContext(db);

  if (input.disjointFromOmaha || input.zoom < CODE_LAYER_MIN_ZOOM) {
    return {
      zoomRequired: !input.disjointFromOmaha && input.zoom < CODE_LAYER_MIN_ZOOM,
      minZoom: CODE_LAYER_MIN_ZOOM,
      mode: input.mode,
      displayMode: 'points',
      bbox: input.bbox,
      totalCasesInViewport: 0,
      returnedCount: 0,
      activeCount: 0,
      historicalCount: 0,
      truncated: false,
      maxFeatures: input.limit,
      notice:
        input.zoom < CODE_LAYER_MIN_ZOOM
          ? `Zoom in to level ${CODE_LAYER_MIN_ZOOM}+ to inspect official municipal code enforcement cases.`
          : null,
      clusters: [],
      features: [],
      publisherContext,
      provenance: {
        sourceName: 'City of Omaha Accela Code Enforcement (Active Feed & Historical Baseline)',
        deduplicationBasis: 'Deduplicated by canonical (propertyId, caseNumber)',
        disclaimer: CODE_ENFORCEMENT_LAYER_DISCLAIMER,
        publicDataOnly: true,
      },
    };
  }

  const neighborhoodContainedIds = input.neighborhoodSlug
    ? await resolveNeighborhoodContainedPropertyIds(
        db,
        input.neighborhoodSlug,
        input.bbox
      )
    : null;

  const whereClauses: Prisma.Sql[] = [
    Prisma.sql`p."municipalJurisdiction" = 'INSIDE_OMAHA'`,
    buildValidOmahaCoordinateSqlCondition(),
    Prisma.sql`p."latitude" >= ${input.bbox.south}`,
    Prisma.sql`p."latitude" <= ${input.bbox.north}`,
    Prisma.sql`p."longitude" >= ${input.bbox.west}`,
    Prisma.sql`p."longitude" <= ${input.bbox.east}`,
    Prisma.sql`cv."propertyId" IS NOT NULL`,
    Prisma.sql`cv."matchStatus" NOT IN (${Prisma.join(QUARANTINED_MATCH_STATUSES_ARRAY)})`,
  ];

  if (neighborhoodContainedIds !== null) {
    if (neighborhoodContainedIds.length === 0) {
      whereClauses.push(Prisma.sql`1 = 0`);
    } else {
      whereClauses.push(Prisma.sql`p."id" = ANY(${neighborhoodContainedIds}::text[])`);
    }
  }

  const isActiveExpr = Prisma.sql`(
    cv."activeFeedStatus" = 'PRESENT_IN_ACTIVE_FEED'
    AND (cv."enforcementStage" IS NULL OR cv."enforcementStage" NOT IN (${Prisma.join(CLOSED_STAGES_ARRAY)}))
  )`;

  if (input.mode === 'active') {
    whereClauses.push(isActiveExpr);
  } else if (input.mode === 'historical') {
    whereClauses.push(Prisma.sql`NOT (${isActiveExpr})`);
  }

  const whereSql = Prisma.join(whereClauses, ' AND ');

  const countRows = await db.$queryRaw<
    Array<{
      totalCases: bigint | number;
      activeCount: bigint | number;
      historicalCount: bigint | number;
    }>
  >(Prisma.sql`
    SELECT
      COUNT(*)::bigint AS "totalCases",
      COUNT(*) FILTER (WHERE d."isActive")::bigint AS "activeCount",
      COUNT(*) FILTER (WHERE NOT d."isActive")::bigint AS "historicalCount"
    FROM (
      SELECT DISTINCT ON (cv."propertyId", COALESCE(NULLIF(TRIM(cv."caseNumber"), ''), cv."id"))
        ${isActiveExpr} AS "isActive"
      FROM "code_violations" cv
      INNER JOIN "properties" p ON p."id" = cv."propertyId"
      WHERE ${whereSql}
      ORDER BY
        cv."propertyId",
        COALESCE(NULLIF(TRIM(cv."caseNumber"), ''), cv."id"),
        (${isActiveExpr}) DESC,
        cv."lastUpdatedSource" DESC NULLS LAST,
        cv."openedDate" DESC NULLS LAST,
        cv."id" ASC
    ) d
  `);

  const totalCasesInViewport = Number(countRows[0]?.totalCases ?? 0);
  const activeCount = Number(countRows[0]?.activeCount ?? 0);
  const historicalCount = Number(countRows[0]?.historicalCount ?? 0);

  if (totalCasesInViewport === 0) {
    return {
      zoomRequired: false,
      minZoom: CODE_LAYER_MIN_ZOOM,
      mode: input.mode,
      displayMode: 'points',
      bbox: input.bbox,
      totalCasesInViewport: 0,
      returnedCount: 0,
      activeCount: 0,
      historicalCount: 0,
      truncated: false,
      maxFeatures: input.limit,
      notice: null,
      clusters: [],
      features: [],
      publisherContext,
      provenance: {
        sourceName: 'City of Omaha Accela Code Enforcement (Active Feed & Historical Baseline)',
        deduplicationBasis: 'Deduplicated by canonical (propertyId, caseNumber)',
        disclaimer: CODE_ENFORCEMENT_LAYER_DISCLAIMER,
        publicDataOnly: true,
      },
    };
  }

  // Non-silent bounded aggregation: when > input.limit (1,000) deduplicated cases
  // match the viewport, switch to exact server-side grid clustering so
  // SUM(cluster.count) === totalCasesInViewport and ZERO cases are omitted.
  if (totalCasesInViewport > input.limit) {
    const gridStep = getClusterGridStepDegrees(input.zoom);
    const clusterRows = await db.$queryRaw<
      Array<{
        gx: number;
        gy: number;
        count: bigint | number;
        activeCount: bigint | number;
        historicalCount: bigint | number;
        centroidLat: number;
        centroidLon: number;
        west: number;
        south: number;
        east: number;
        north: number;
      }>
    >(Prisma.sql`
      SELECT
        FLOOR(d."latitude" / ${gridStep})::int AS "gx",
        FLOOR(d."longitude" / ${gridStep})::int AS "gy",
        COUNT(*)::bigint AS "count",
        COUNT(*) FILTER (WHERE d."isActive")::bigint AS "activeCount",
        COUNT(*) FILTER (WHERE NOT d."isActive")::bigint AS "historicalCount",
        AVG(d."latitude")::double precision AS "centroidLat",
        AVG(d."longitude")::double precision AS "centroidLon",
        MIN(d."longitude")::double precision AS "west",
        MIN(d."latitude")::double precision AS "south",
        MAX(d."longitude")::double precision AS "east",
        MAX(d."latitude")::double precision AS "north"
      FROM (
        SELECT DISTINCT ON (cv."propertyId", COALESCE(NULLIF(TRIM(cv."caseNumber"), ''), cv."id"))
          p."latitude",
          p."longitude",
          ${isActiveExpr} AS "isActive"
        FROM "code_violations" cv
        INNER JOIN "properties" p ON p."id" = cv."propertyId"
        WHERE ${whereSql}
        ORDER BY
          cv."propertyId",
          COALESCE(NULLIF(TRIM(cv."caseNumber"), ''), cv."id"),
          (${isActiveExpr}) DESC,
          cv."lastUpdatedSource" DESC NULLS LAST,
          cv."openedDate" DESC NULLS LAST,
          cv."id" ASC
      ) d
      GROUP BY 1, 2
      ORDER BY "count" DESC, "gx" ASC, "gy" ASC
    `);

    const clusters: MapCodeEnforcementClusterDTO[] = clusterRows.map((c) => ({
      clusterId: `ce_${c.gx}_${c.gy}`,
      count: Number(c.count),
      activeCount: Number(c.activeCount),
      historicalCount: Number(c.historicalCount),
      centroidLat: Number(Number(c.centroidLat).toFixed(6)),
      centroidLon: Number(Number(c.centroidLon).toFixed(6)),
      bounds: {
        west: Number(Number(c.west).toFixed(6)),
        south: Number(Number(c.south).toFixed(6)),
        east: Number(Number(c.east).toFixed(6)),
        north: Number(Number(c.north).toFixed(6)),
      },
    }));

    return {
      zoomRequired: false,
      minZoom: CODE_LAYER_MIN_ZOOM,
      mode: input.mode,
      displayMode: 'clusters',
      bbox: input.bbox,
      totalCasesInViewport,
      returnedCount: totalCasesInViewport,
      activeCount,
      historicalCount,
      truncated: false,
      maxFeatures: input.limit,
      notice: `Clustered view covering all ${totalCasesInViewport.toLocaleString()} deduplicated cases in view. Click any cluster or zoom in to inspect individual case markers.`,
      clusters,
      features: [],
      publisherContext,
      provenance: {
        sourceName: 'City of Omaha Accela Code Enforcement (Active Feed & Historical Baseline)',
        deduplicationBasis: 'Deduplicated by canonical (propertyId, caseNumber)',
        disclaimer: CODE_ENFORCEMENT_LAYER_DISCLAIMER,
        publicDataOnly: true,
      },
    };
  }

  const rows = await db.$queryRaw<
    Array<{
      id: string;
      propertyId: string;
      parcelId: string;
      address: string;
      latitude: number;
      longitude: number;
      caseNumber: string | null;
      isActive: boolean;
      violationType: string;
      caseType: string | null;
      status: string;
      enforcementStage: string | null;
      activeFeedStatus: string;
      isVacant: boolean;
      hasDemoOrder: boolean;
      openedDate: Date | null;
      lastUpdatedSource: Date | null;
      sourceName: string;
    }>
  >(Prisma.sql`
    SELECT *
    FROM (
      SELECT DISTINCT ON (cv."propertyId", COALESCE(NULLIF(TRIM(cv."caseNumber"), ''), cv."id"))
        cv."id",
        cv."propertyId",
        p."parcelId",
        p."address",
        p."latitude",
        p."longitude",
        cv."caseNumber",
        ${isActiveExpr} AS "isActive",
        cv."violationType",
        cv."caseType",
        cv."status",
        cv."enforcementStage",
        cv."activeFeedStatus",
        cv."isVacant",
        cv."hasDemoOrder",
        cv."openedDate",
        cv."lastUpdatedSource",
        cv."sourceName"
      FROM "code_violations" cv
      INNER JOIN "properties" p ON p."id" = cv."propertyId"
      WHERE ${whereSql}
      ORDER BY
        cv."propertyId",
        COALESCE(NULLIF(TRIM(cv."caseNumber"), ''), cv."id"),
        (${isActiveExpr}) DESC,
        cv."lastUpdatedSource" DESC NULLS LAST,
        cv."openedDate" DESC NULLS LAST,
        cv."id" ASC
    ) dedup
    ORDER BY
      dedup."isActive" DESC,
      dedup."hasDemoOrder" DESC,
      dedup."isVacant" DESC,
      dedup."openedDate" DESC NULLS LAST,
      dedup."parcelId" ASC,
      dedup."id" ASC
    LIMIT ${input.limit}
  `);

  const features: MapCodeEnforcementLayerFeatureDTO[] = rows.map((r) => ({
    id: r.id,
    propertyId: r.propertyId,
    parcelId: r.parcelId,
    address: r.address,
    latitude: Number(Number(r.latitude).toFixed(6)),
    longitude: Number(Number(r.longitude).toFixed(6)),
    coordinateKey: formatCoordinateKey(Number(r.latitude), Number(r.longitude)),
    caseNumber: (r.caseNumber ?? r.id).trim(),
    category: r.isActive ? 'ACTIVE_FEED' : 'HISTORICAL_OR_CLOSED',
    violationType: r.violationType,
    caseType: r.caseType ?? null,
    status: r.status,
    enforcementStage: r.enforcementStage ?? null,
    activeFeedStatus: r.activeFeedStatus,
    isVacant: Boolean(r.isVacant),
    hasDemoOrder: Boolean(r.hasDemoOrder),
    openedDate: r.openedDate ? new Date(r.openedDate).toISOString().slice(0, 10) : null,
    lastUpdatedSource: r.lastUpdatedSource
      ? new Date(r.lastUpdatedSource).toISOString().slice(0, 10)
      : null,
    sourceName: r.sourceName,
  }));

  return {
    zoomRequired: false,
    minZoom: CODE_LAYER_MIN_ZOOM,
    mode: input.mode,
    displayMode: 'points',
    bbox: input.bbox,
    totalCasesInViewport,
    returnedCount: features.length,
    activeCount,
    historicalCount,
    truncated: totalCasesInViewport > features.length,
    maxFeatures: input.limit,
    notice: null,
    clusters: [],
    features,
    publisherContext,
    provenance: {
      sourceName: 'City of Omaha Accela Code Enforcement (Active Feed & Historical Baseline)',
      deduplicationBasis: 'Deduplicated by canonical (propertyId, caseNumber)',
      disclaimer: CODE_ENFORCEMENT_LAYER_DISCLAIMER,
      publicDataOnly: true,
    },
  };
}

/**
 * 3. GET /api/map/layers/unverified-311 — Separate Opt-In Unverified 311 Reports Layer
 *
 * Strictly isolated from official code enforcement:
 * - Always labeled "Unverified 311 Reports — 0 Score Points".
 * - Preserves approximate-location warnings on ESRI point coordinates.
 * - Never contributes points to Opportunity Score.
 */
export async function queryUnverified311MapLayer(
  input: ParsedUnverified311LayerQuery,
  db: PrismaClient = defaultPrisma
): Promise<MapUnverified311LayerResponseDTO> {
  if (input.disjointFromOmaha || input.zoom < HOTLINE_311_LAYER_MIN_ZOOM) {
    return {
      zoomRequired: !input.disjointFromOmaha && input.zoom < HOTLINE_311_LAYER_MIN_ZOOM,
      minZoom: HOTLINE_311_LAYER_MIN_ZOOM,
      bbox: input.bbox,
      totalReportsInViewport: 0,
      returnedCount: 0,
      truncated: false,
      maxFeatures: input.limit,
      features: [],
      provenance: {
        layerLabel: 'Unverified 311 Reports — 0 Score Points',
        sourceName: 'City of Omaha Mayor\'s Hotline / 311 Public Service Requests',
        scoreContribution: 0,
        disclaimer: UNVERIFIED_311_LAYER_DISCLAIMER,
        publicDataOnly: true,
      },
    };
  }

  const neighborhood = input.neighborhoodSlug
    ? getOmahaNeighborhoodBySlug(input.neighborhoodSlug)
    : null;

  const effWest = neighborhood
    ? Math.max(input.bbox.west, neighborhood.properties.west)
    : input.bbox.west;
  const effSouth = neighborhood
    ? Math.max(input.bbox.south, neighborhood.properties.south)
    : input.bbox.south;
  const effEast = neighborhood
    ? Math.min(input.bbox.east, neighborhood.properties.east)
    : input.bbox.east;
  const effNorth = neighborhood
    ? Math.min(input.bbox.north, neighborhood.properties.north)
    : input.bbox.north;

  if (effWest > effEast || effSouth > effNorth) {
    return {
      zoomRequired: false,
      minZoom: HOTLINE_311_LAYER_MIN_ZOOM,
      bbox: input.bbox,
      totalReportsInViewport: 0,
      returnedCount: 0,
      truncated: false,
      maxFeatures: input.limit,
      features: [],
      provenance: {
        layerLabel: 'Unverified 311 Reports — 0 Score Points',
        sourceName: 'City of Omaha Mayor\'s Hotline / 311 Public Service Requests',
        scoreContribution: 0,
        disclaimer: UNVERIFIED_311_LAYER_DISCLAIMER,
        publicDataOnly: true,
      },
    };
  }

  // Use confirmed Omaha parcel centroid when linked, otherwise report's own ESRI geocode point
  const effLat = Prisma.sql`COALESCE(CASE WHEN p."municipalJurisdiction" = 'INSIDE_OMAHA' THEN p."latitude" ELSE NULL END, hr."latitude")`;
  const effLon = Prisma.sql`COALESCE(CASE WHEN p."municipalJurisdiction" = 'INSIDE_OMAHA' THEN p."longitude" ELSE NULL END, hr."longitude")`;

  const whereClauses: Prisma.Sql[] = [
    Prisma.sql`${effLat} IS NOT NULL AND ${effLon} IS NOT NULL`,
    Prisma.sql`${effLat} >= ${OMAHA_PARCEL_VALID_EXTENT.minLat} AND ${effLat} <= ${OMAHA_PARCEL_VALID_EXTENT.maxLat}`,
    Prisma.sql`${effLon} >= ${OMAHA_PARCEL_VALID_EXTENT.minLon} AND ${effLon} <= ${OMAHA_PARCEL_VALID_EXTENT.maxLon}`,
    Prisma.sql`${effLat} >= ${effSouth} AND ${effLat} <= ${effNorth}`,
    Prisma.sql`${effLon} >= ${effWest} AND ${effLon} <= ${effEast}`,
    // Exclude non-Omaha linked properties cleanly
    Prisma.sql`(hr."propertyId" IS NULL OR p."municipalJurisdiction" = 'INSIDE_OMAHA')`,
    Prisma.sql`(hr."requestId" IS NULL OR hr."requestId" NOT IN (${Prisma.join(DISPUTED_HOTLINE_ARRAY)}))`,
  ];

  if (input.conditionOnly) {
    whereClauses.push(buildConditionComplaintSqlCondition());
  }

  const whereSql = Prisma.join(whereClauses, ' AND ');
  const fetchLimit = neighborhood ? Math.min(2000, input.limit * 4) : input.limit;

  const [countRows, rows] = await Promise.all([
    neighborhood
      ? Promise.resolve(null)
      : db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
          SELECT COUNT(*)::bigint AS total
          FROM "hotline_reports" hr
          LEFT JOIN "properties" p ON p."id" = hr."propertyId"
          WHERE ${whereSql}
        `),
    db.$queryRaw<
      Array<{
        id: string;
        requestId: string | null;
        propertyId: string | null;
        parcelId: string | null;
        address: string | null;
        latitude: number;
        longitude: number;
        isLinkedOmahaParcel: boolean;
        reportCategory: string | null;
        problemType: string | null;
        status: string | null;
        reportedAt: Date | null;
      }>
    >(Prisma.sql`
      SELECT
        hr."id",
        hr."requestId",
        CASE WHEN p."municipalJurisdiction" = 'INSIDE_OMAHA' THEN p."id" ELSE NULL END AS "propertyId",
        CASE WHEN p."municipalJurisdiction" = 'INSIDE_OMAHA' THEN p."parcelId" ELSE NULL END AS "parcelId",
        CASE WHEN p."municipalJurisdiction" = 'INSIDE_OMAHA' THEN p."address" ELSE hr."locationText" END AS "address",
        ${effLat}::double precision AS "latitude",
        ${effLon}::double precision AS "longitude",
        (p."municipalJurisdiction" = 'INSIDE_OMAHA' AND hr."matchStatus" = 'CONFIRMED') AS "isLinkedOmahaParcel",
        hr."reportCategory",
        hr."problemType",
        hr."status",
        hr."reportedAt"
      FROM "hotline_reports" hr
      LEFT JOIN "properties" p ON p."id" = hr."propertyId"
      WHERE ${whereSql}
      ORDER BY hr."reportedAt" DESC NULLS LAST, hr."id" ASC
      LIMIT ${fetchLimit}
    `),
  ]);

  const filteredRows = neighborhood
    ? rows.filter((r) =>
        isPointInPolygonalGeometry(
          Number(r.longitude),
          Number(r.latitude),
          neighborhood.geometry
        )
      )
    : rows;

  const totalReportsInViewport = neighborhood
    ? filteredRows.length
    : Number(countRows?.[0]?.total ?? filteredRows.length);

  const bounded = filteredRows.slice(0, input.limit);
  const features: MapUnverified311FeatureDTO[] = bounded.map((r) => ({
    id: r.id,
    requestId: r.requestId ?? null,
    propertyId: r.propertyId ?? null,
    parcelId: r.parcelId ?? null,
    address: r.address ?? null,
    latitude: Number(Number(r.latitude).toFixed(6)),
    longitude: Number(Number(r.longitude).toFixed(6)),
    locationQuality: r.isLinkedOmahaParcel
      ? 'LINKED_PARCEL_CENTROID'
      : 'APPROXIMATE_GEOCODE',
    reportCategory: r.reportCategory ?? null,
    problemType: r.problemType ?? null,
    status: r.status ?? null,
    reportedAt: r.reportedAt ? new Date(r.reportedAt).toISOString().slice(0, 10) : null,
    isVerifiedViolation: false,
    scorePoints: 0,
    locationWarning: r.isLinkedOmahaParcel
      ? UNVERIFIED_311_LINKED_WARNING
      : UNVERIFIED_311_APPROX_WARNING,
  }));

  return {
    zoomRequired: false,
    minZoom: HOTLINE_311_LAYER_MIN_ZOOM,
    bbox: input.bbox,
    totalReportsInViewport,
    returnedCount: features.length,
    truncated: totalReportsInViewport > features.length,
    maxFeatures: input.limit,
    features,
    provenance: {
      layerLabel: 'Unverified 311 Reports — 0 Score Points',
      sourceName: 'City of Omaha Mayor\'s Hotline / 311 Public Service Requests',
      scoreContribution: 0,
      disclaimer: UNVERIFIED_311_LAYER_DISCLAIMER,
      publicDataOnly: true,
    },
  };
}

/**
 * 4. GET /api/map/layers/tax-sales — Matched Historical Douglas County Tax-Sale Overlay
 *
 * - Strictly requires `INSIDE_OMAHA` and `matchStatus = 'MATCHED_TO_CANONICAL_PROPERTY'`.
 * - Supports `taxSaleYear`, `minTaxSaleAmount`, and verified `neighborhood` polygon filtering.
 * - Includes mandatory disclaimer that historical records do not prove current delinquency/foreclosure.
 */
export async function queryTaxSalesMapLayer(
  input: ParsedTaxSalesLayerQuery,
  db: PrismaClient = defaultPrisma
): Promise<MapTaxSalesLayerResponseDTO> {
  if (input.disjointFromOmaha) {
    return {
      bbox: input.bbox,
      totalRecordsInViewport: 0,
      returnedCount: 0,
      truncated: false,
      maxFeatures: input.limit,
      availableYears: [],
      features: [],
      provenance: {
        sourceName: 'Douglas County Treasurer Historical Tax-Sale Snapshot',
        historicalDisclaimer: TAX_SALE_LAYER_DISCLAIMER,
        publicDataOnly: true,
      },
    };
  }

  const neighborhoodContainedIds = input.neighborhoodSlug
    ? await resolveNeighborhoodContainedPropertyIds(
        db,
        input.neighborhoodSlug,
        input.bbox
      )
    : null;

  const whereClauses: Prisma.Sql[] = [
    Prisma.sql`p."municipalJurisdiction" = 'INSIDE_OMAHA'`,
    buildValidOmahaCoordinateSqlCondition(),
    Prisma.sql`p."latitude" >= ${input.bbox.south}`,
    Prisma.sql`p."latitude" <= ${input.bbox.north}`,
    Prisma.sql`p."longitude" >= ${input.bbox.west}`,
    Prisma.sql`p."longitude" <= ${input.bbox.east}`,
    Prisma.sql`tl."matchStatus" = 'MATCHED_TO_CANONICAL_PROPERTY'`,
  ];

  if (neighborhoodContainedIds !== null) {
    if (neighborhoodContainedIds.length === 0) {
      whereClauses.push(Prisma.sql`1 = 0`);
    } else {
      whereClauses.push(Prisma.sql`p."id" = ANY(${neighborhoodContainedIds}::text[])`);
    }
  }

  if (input.taxSaleYear !== undefined) {
    whereClauses.push(Prisma.sql`tl."taxYear" = ${input.taxSaleYear}`);
  }
  if (input.minTaxSaleAmountDollars !== undefined) {
    whereClauses.push(
      Prisma.sql`tl."amountCents" >= ${input.minTaxSaleAmountDollars * 100}`
    );
  }

  const whereSql = Prisma.join(whereClauses, ' AND ');

  const [countRows, yearRows, rows] = await Promise.all([
    db.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS total
      FROM "tax_lien_records" tl
      INNER JOIN "properties" p ON p."id" = tl."propertyId"
      WHERE ${whereSql}
    `),
    db.$queryRaw<Array<{ taxYear: string }>>(Prisma.sql`
      SELECT DISTINCT tl."taxYear"
      FROM "tax_lien_records" tl
      INNER JOIN "properties" p ON p."id" = tl."propertyId"
      WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
        AND tl."matchStatus" = 'MATCHED_TO_CANONICAL_PROPERTY'
        AND tl."taxYear" IS NOT NULL
      ORDER BY tl."taxYear" DESC
    `),
    db.$queryRaw<
      Array<{
        id: string;
        propertyId: string;
        parcelId: string;
        address: string;
        latitude: number;
        longitude: number;
        taxYear: string;
        amountCents: number;
        amountFormatted: string;
        sourceName: string;
        observationStatus: string;
        lastObservedAt: Date | null;
      }>
    >(Prisma.sql`
      SELECT
        tl."id",
        tl."propertyId",
        p."parcelId",
        p."address",
        p."latitude",
        p."longitude",
        tl."taxYear",
        tl."amountCents",
        tl."amountFormatted",
        tl."sourceName",
        tl."observationStatus",
        tl."lastObservedAt"
      FROM "tax_lien_records" tl
      INNER JOIN "properties" p ON p."id" = tl."propertyId"
      WHERE ${whereSql}
      ORDER BY tl."taxYear" DESC, tl."amountCents" DESC, p."parcelId" ASC, tl."id" ASC
      LIMIT ${input.limit}
    `),
  ]);

  const totalRecordsInViewport = Number(countRows[0]?.total ?? 0);
  const availableYears = yearRows
    .map((y) => y.taxYear?.trim())
    .filter((y): y is string => Boolean(y));

  const features: MapTaxSaleLayerFeatureDTO[] = rows.map((r) => ({
    id: r.id,
    propertyId: r.propertyId,
    parcelId: r.parcelId,
    address: r.address,
    latitude: Number(Number(r.latitude).toFixed(6)),
    longitude: Number(Number(r.longitude).toFixed(6)),
    coordinateKey: formatCoordinateKey(Number(r.latitude), Number(r.longitude)),
    taxYear: r.taxYear,
    amountCents: Number(r.amountCents),
    amountFormatted: r.amountFormatted,
    sourceName: r.sourceName,
    observationStatus: r.observationStatus,
    lastObservedAt: r.lastObservedAt
      ? new Date(r.lastObservedAt).toISOString().slice(0, 10)
      : null,
  }));

  return {
    bbox: input.bbox,
    totalRecordsInViewport,
    returnedCount: features.length,
    truncated: totalRecordsInViewport > features.length,
    maxFeatures: input.limit,
    availableYears,
    features,
    provenance: {
      sourceName: 'Douglas County Treasurer Historical Tax-Sale Snapshot',
      historicalDisclaimer: TAX_SALE_LAYER_DISCLAIMER,
      publicDataOnly: true,
    },
  };
}
