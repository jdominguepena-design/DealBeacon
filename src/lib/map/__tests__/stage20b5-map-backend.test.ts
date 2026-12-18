/**
 * Stage 20b.5 Phase 1 — Offline Regression Suite for Map Explorer Backend APIs
 *
 * Verifies:
 * 1. Geographic validation & explicit location-quality classifications
 * 2. Omaha-only viewport clamping & disjoint short-circuiting
 * 3. Strict query validation, discovery filter parity & rejection of private params
 * 4. Opportunity Scoring Engine v2 fail-closed mapping (0/100 vs Not Ranked vs Unavailable)
 * 5. Stacked/multi-unit parcel preservation without coordinate fabrication
 * 6. Parameterized SQL parity & zero exposure of private investor data or raw JSONB blobs
 * 7. HTTP route handlers for GET /api/map/properties and GET /api/map/preview/[id]
 * 8. Configurable basemap provider & gated DOGIS aerial overlay config
 *
 * 100% offline — requires no DATABASE_URL, no Neon connection, and no network access.
 */

import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import {
  classifyPropertyLocation,
  deriveMapScoreState,
  formatCoordinateKey,
  getClusterGridStepDegrees,
  isValidOmahaCoordinate,
  OMAHA_VIEWPORT_MAX_BOUNDS,
  parseAndClampOmahaBbox,
  parseMapPreviewQuery,
  parseMapPropertiesQuery,
} from '../validation';
import {
  OPENFREEMAP_DEFAULT_STYLE_URL,
  resolveBasemapProviderConfig,
  resolveDogisAerialOverlayConfig,
} from '../basemap-config';
import {
  buildCoordinateStacks,
  buildMapFilterSqlParts,
  buildMapOrderBySql,
} from '../../repositories/map-repository';
import {
  handleGetMapProperties,
  handleGetMapPropertyPreview,
} from '../route-handlers';
import {
  buildPropertyScorePersistenceRow,
  calculateOpportunityScoreV2,
  hydratePersistedScoreV2,
  toCompactPropertyScoreSummaryV2,
  type OpportunityScoreV2Input,
} from '../../scoring/v2';
import type { MapPropertyPointDTO } from '../types';

function makeValidScoreRow(overrides?: {
  property?: Partial<OpportunityScoreV2Input['property']>;
  ownership?: OpportunityScoreV2Input['ownership'];
  assessmentSnapshot?: OpportunityScoreV2Input['assessmentSnapshot'];
  codeViolations?: OpportunityScoreV2Input['codeViolations'];
  taxLiens?: OpportunityScoreV2Input['taxLiens'];
  hotlineReports?: OpportunityScoreV2Input['hotlineReports'];
}) {
  const result = calculateOpportunityScoreV2({
    property: {
      parcelId: '1234567890',
      municipalJurisdiction: 'INSIDE_OMAHA',
      propertyType: 'RESIDENTIAL',
      countyClass: 'R',
      dcaAccountType: 'Residential',
      yearBuilt: 1965,
      squareFeet: 1400,
      hasAuthoritativeAddress: true,
      ...(overrides?.property ?? {}),
    },
    ownership:
      overrides?.ownership !== undefined
        ? overrides.ownership
        : {
            ownerName: 'OMAHA RESIDENTIAL TRUST',
            absenteeStatus: 'OWNER_OCCUPIED',
            outOfStateStatus: 'IN_STATE',
            corporateStatus: 'INDIVIDUAL',
          },
    assessmentSnapshot:
      overrides?.assessmentSnapshot !== undefined
        ? overrides.assessmentSnapshot
        : {
            totalAssessedValue: 185000,
            valuationState: 'VALID_POSITIVE',
            recordedTransferDate: '2022-05-01',
            transferDateStatus: 'VALID',
          },
    codeViolations: overrides?.codeViolations ?? [],
    taxLiens: overrides?.taxLiens ?? [],
    hotlineReports: overrides?.hotlineReports ?? [],
    referenceDate: new Date('2026-12-16T00:00:00.000Z'),
  });
  return buildPropertyScorePersistenceRow(result);
}

const FORBIDDEN_PRIVATE_KEYS = new Set([
  'savedProperty',
  'savedProperties',
  'savedStatus',
  'isSaved',
  'leadStatus',
  'priority',
  'notes',
  'propertyNotes',
  'noteCount',
  'userId',
  'ownerId',
  'sessionId',
  'scoreBreakdownJson',
  'geometryGeoJson',
]);

function assertNoForbiddenKeysDeep(value: unknown, path = '$'): void {
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenKeysDeep(value[i], `${path}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    assert.ok(
      !FORBIDDEN_PRIVATE_KEYS.has(k),
      `Forbidden private/oversized key "${k}" found at ${path}.${k}`
    );
    assertNoForbiddenKeysDeep(v, `${path}.${k}`);
  }
}

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => void | Promise<void>) {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  }

  console.log('Running Stage 20b.5 Phase 1 Map Backend Offline Regression Suite...');

  // 1. Coordinate validation & location-quality classification
  await test('Coordinate validation accepts valid Omaha coords and rejects invalid/swapped/null', () => {
    assert.equal(isValidOmahaCoordinate(41.256536, -95.934503), true);
    assert.equal(isValidOmahaCoordinate(0, 0), false);
    assert.equal(isValidOmahaCoordinate(null, -95.93), false);
    assert.equal(isValidOmahaCoordinate(41.25, undefined), false);
    assert.equal(isValidOmahaCoordinate(Number.NaN, -95.93), false);
    assert.equal(isValidOmahaCoordinate(-95.934503, 41.256536), false); // Swapped lat/lon
    assert.equal(isValidOmahaCoordinate(39.0997, -94.5786), false); // Kansas City
  });

  await test('Location-quality classifier distinguishes all 4 explicit states without fabrication', () => {
    const verified = classifyPropertyLocation({
      latitude: 41.2565364,
      longitude: -95.9345032,
      hasParcelGeometry: true,
    });
    assert.equal(verified.isMappable, true);
    assert.equal(verified.locationQuality, 'VERIFIED_PARCEL_GEOMETRY');
    assert.equal(verified.coordinateKey, '41.256536,-95.934503');
    assert.equal(verified.hasParcelGeometry, true);

    const addrPoint = classifyPropertyLocation({
      latitude: 41.256536,
      longitude: -95.934503,
      hasParcelGeometry: false,
      sourceKind: 'ADDRESS_POINT',
    });
    assert.equal(addrPoint.locationQuality, 'AUTHORITATIVE_ADDRESS_POINT');
    assert.equal(addrPoint.hasParcelGeometry, false);

    const approx = classifyPropertyLocation({
      latitude: 41.256536,
      longitude: -95.934503,
      hasParcelGeometry: false,
      sourceKind: 'GEOCODE',
    });
    assert.equal(approx.locationQuality, 'APPROXIMATE_GEOCODE');

    const unavail = classifyPropertyLocation({
      latitude: null,
      longitude: null,
      hasParcelGeometry: true,
    });
    assert.equal(unavail.isMappable, false);
    assert.equal(unavail.locationQuality, 'LOCATION_UNAVAILABLE');
    assert.equal(unavail.coordinateKey, null);
    assert.equal(unavail.hasParcelGeometry, false);
  });

  // 2. Bbox parsing, Omaha clamping & disjoint detection
  await test('Bbox parsing clamps wide viewports to Omaha and detects disjoint viewports', () => {
    const inside = parseAndClampOmahaBbox('-96.10,41.22,-95.92,41.31');
    assert.equal(inside.bboxClamped, false);
    assert.equal(inside.disjointFromOmaha, false);
    assert.deepEqual(inside.bbox, { west: -96.1, south: 41.22, east: -95.92, north: 41.31 });

    const wide = parseAndClampOmahaBbox('-104.0,40.0,-95.0,43.0');
    assert.equal(wide.bboxClamped, true);
    assert.equal(wide.disjointFromOmaha, false);
    assert.deepEqual(wide.bbox, OMAHA_VIEWPORT_MAX_BOUNDS);

    const disjoint = parseAndClampOmahaBbox('-95.0,38.8,-94.2,39.4');
    assert.equal(disjoint.disjointFromOmaha, true);

    assert.throws(() => parseAndClampOmahaBbox('-95.9,41.2,-96.1,41.3'), /west < east/);
    assert.throws(() => parseAndClampOmahaBbox('-96.1,41.3,-95.9,41.2'), /south < north/);
    assert.throws(() => parseAndClampOmahaBbox('not,a,valid,bbox'), /finite decimal/);
    assert.throws(() => parseAndClampOmahaBbox('-200,41.2,-95.9,41.3'), /WGS84/);
  });

  // 3. Query parsing, discovery filter parity & security rejection
  await test('Map query parser preserves discovery filters and rejects private/unknown/duplicate params', () => {
    const params = new URLSearchParams({
      bbox: '-96.12,41.21,-95.91,41.32',
      zoom: '15.5',
      zip: '68104',
      schoolDistrict: '280001',
      minAssessedValue: '50000',
      maxAssessedValue: '250000',
      outOfStateStatus: 'OUT_OF_STATE',
      codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
      scoreTier: 'MODERATE_PLUS',
      minScore: '40',
      confidence: 'HIGH',
      freshness: 'STALE_CAPPED',
      taxSaleYear: '2024',
      minTaxSaleAmount: '500',
      sortBy: 'score_desc',
      page: '2',
      pageSize: '25',
      pointLimit: '250',
    });
    const parsed = parseMapPropertiesQuery(params, { referenceDateIso: '2026-12-16' });
    assert.equal(parsed.discoveryFilters.zip, '68104');
    assert.equal(parsed.discoveryFilters.schoolDistrictCode, '280001');
    assert.equal(parsed.discoveryFilters.minAssessedValue, 50000);
    assert.equal(parsed.discoveryFilters.maxAssessedValue, 250000);
    assert.equal(parsed.discoveryFilters.outOfStateStatus, 'OUT_OF_STATE');
    assert.equal(parsed.discoveryFilters.codeEnforcementFilter, 'LATEST_ACTIVE_FEED');
    assert.equal(parsed.discoveryFilters.scoreTier, 'MODERATE_PLUS');
    assert.equal(parsed.discoveryFilters.sortBy, 'score_desc');
    assert.equal(parsed.mapFilters.minScore, 40);
    assert.equal(parsed.mapFilters.confidence, 'HIGH');
    assert.equal(parsed.mapFilters.freshness, 'STALE_CAPPED');
    assert.equal(parsed.mapFilters.taxSaleYear, '2024');
    assert.equal(parsed.mapFilters.minTaxSaleAmountDollars, 500);
    assert.equal(parsed.searchInBounds, true);
    assert.equal(parsed.pointLimit, 250);

    // Reject private/unknown parameters
    for (const forbidden of ['userId=abc', 'ownerId=1', 'savedOnly=true', 'includeNotes=true', 'role=ADMIN']) {
      assert.throws(
        () => parseMapPropertiesQuery(new URLSearchParams(forbidden)),
        /Unexpected query parameter/i
      );
    }

    // Reject duplicate keys
    const dup = new URLSearchParams();
    dup.append('zip', '68104');
    dup.append('zip', '68111');
    assert.throws(() => parseMapPropertiesQuery(dup), /Duplicate query parameter/);

    // Reject out-of-range zoom / pointLimit / pageSize
    assert.throws(() => parseMapPropertiesQuery(new URLSearchParams('zoom=25')), /Invalid zoom/);
    assert.throws(() => parseMapPropertiesQuery(new URLSearchParams('pointLimit=999')), /pointLimit/);
    assert.throws(() => parseMapPropertiesQuery(new URLSearchParams('pageSize=100')), /pageSize/);
  });

  // 4. Opportunity Scoring Engine v2 fail-closed state mapping
  await test('Score state distinguishes scored 0/100, positive tiers, Not Ranked, and Score Unavailable', () => {
    // Genuine 0/100 eligible parcel
    const zeroRow = makeValidScoreRow();
    const zeroCompact = toCompactPropertyScoreSummaryV2(hydratePersistedScoreV2(zeroRow));
    assert.equal(zeroCompact.status, 'SCORED');
    assert.equal(zeroCompact.score, 0);
    assert.equal(deriveMapScoreState(zeroCompact), 'LOW');

    // High signal eligible parcel (active demo + tax sale + out-of-state + long tenure)
    const highRow = makeValidScoreRow({
      codeViolations: [
        {
          caseNumber: 'CASE-25-99999',
          violationType: 'Dangerous Building',
          status: 'Open',
          enforcementStage: 'ACTIVE_CASE',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          matchStatus: 'MATCHED_EXACT_PIN',
          isVacant: true,
          hasDemoOrder: true,
          openedDate: '2025-09-01',
          lastUpdatedSource: '2026-07-01',
        },
      ],
      taxLiens: [
        {
          taxYear: '2024',
          amountCents: 250000,
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
        },
      ],
      ownership: {
        ownerName: 'OUT OF STATE HOLDER',
        absenteeStatus: 'ABSENTEE',
        outOfStateStatus: 'OUT_OF_STATE',
        corporateStatus: 'INDIVIDUAL',
      },
      assessmentSnapshot: {
        totalAssessedValue: 140000,
        valuationState: 'VALID_POSITIVE',
        recordedTransferDate: '2001-01-15',
        transferDateStatus: 'VALID',
      },
    });
    const highCompact = toCompactPropertyScoreSummaryV2(hydratePersistedScoreV2(highRow));
    assert.equal(highCompact.status, 'SCORED');
    assert.ok((highCompact.score ?? 0) >= 50);
    assert.equal(deriveMapScoreState(highCompact), 'HIGH');

    // Unverified 311 complaints MUST contribute 0 points
    const only311Row = makeValidScoreRow({
      hotlineReports: [
        {
          id: 'hl_test_1',
          requestId: '311-TEST-1',
          reportCategory: 'Code/Housing Violati',
          problemType: 'Vacant Structure',
          matchStatus: 'CONFIRMED',
          reportedAt: '2026-06-01',
        },
      ],
    });
    const only311Hydrated = hydratePersistedScoreV2(only311Row);
    assert.equal(only311Hydrated.status, 'SCORED');
    assert.equal(only311Hydrated.score, 0);
    assert.equal(deriveMapScoreState(toCompactPropertyScoreSummaryV2(only311Hydrated)), 'LOW');

    // Non-investable / public parcel -> NOT_RANKED (never 0)
    const excludedRow = makeValidScoreRow({
      property: {
        propertyType: 'TAX_EXEMPT',
        countyClass: 'E',
        dcaAccountType: 'Ex Government',
      },
      ownership: {
        ownerName: 'CITY OF OMAHA',
      },
    });
    const excludedCompact = toCompactPropertyScoreSummaryV2(hydratePersistedScoreV2(excludedRow));
    assert.equal(excludedCompact.status, 'EXCLUDED_NON_INVESTABLE');
    assert.equal(excludedCompact.score, null);
    assert.equal(deriveMapScoreState(excludedCompact), 'NOT_RANKED');

    // Unscored / malformed / version mismatch -> UNAVAILABLE (never 0)
    const unscoredCompact = toCompactPropertyScoreSummaryV2(
      hydratePersistedScoreV2({
        opportunityScore: 0,
        dataConfidence: 'LOW',
        scoreBreakdownJson: null,
        lastScoredAt: null,
      })
    );
    assert.equal(unscoredCompact.status, 'UNSCORED');
    assert.equal(deriveMapScoreState(unscoredCompact), 'UNAVAILABLE');

    const corruptedCompact = toCompactPropertyScoreSummaryV2(
      hydratePersistedScoreV2({
        opportunityScore: 88,
        dataConfidence: 'HIGH',
        scoreBreakdownJson: { schemaVersion: 2, scoreVersion: '1.0.0', score: 88 },
        lastScoredAt: new Date(),
      })
    );
    assert.equal(corruptedCompact.status, 'UNSCORED');
    assert.equal(deriveMapScoreState(corruptedCompact), 'UNAVAILABLE');
  });

  // 5. Stacked multi-unit preservation without coordinate fabrication
  await test('Stacked coordinate grouping preserves distinct parcels and true total stack count', () => {
    const coordKey = formatCoordinateKey(41.254012, -95.945118);
    const points: MapPropertyPointDTO[] = [
      {
        id: 'prop-unit-101',
        parcelId: '0604000101',
        address: '604 S 22 ST',
        hasAuthoritativeAddress: true,
        zip: '68102',
        propertyType: 'CONDOMINIUM',
        latitude: 41.254012,
        longitude: -95.945118,
        coordinateKey: coordKey,
        stackCount: 405,
        locationQuality: 'VERIFIED_PARCEL_GEOMETRY',
        hasParcelGeometry: true,
        scoreState: 'MODERATE',
        opportunityScore: 34,
        scoreTier: 'MODERATE_SIGNAL_CLUSTER',
        scoreTierLabel: 'Moderate Signal Cluster',
        dataConfidence: 'MEDIUM',
        cappedByFreshness: false,
        totalAssessedValue: 175000,
        hasActiveCodeCase: false,
        hasTaxSaleRecord: true,
        hasUnverifiedConditionComplaint: false,
      },
      {
        id: 'prop-unit-102',
        parcelId: '0604000102',
        address: '604 S 22 ST',
        hasAuthoritativeAddress: true,
        zip: '68102',
        propertyType: 'CONDOMINIUM',
        latitude: 41.254012,
        longitude: -95.945118,
        coordinateKey: coordKey,
        stackCount: 405,
        locationQuality: 'VERIFIED_PARCEL_GEOMETRY',
        hasParcelGeometry: true,
        scoreState: 'LOW',
        opportunityScore: 0,
        scoreTier: 'LOW_CONTEXT_ONLY',
        scoreTierLabel: 'Low / Context Only',
        dataConfidence: 'HIGH',
        cappedByFreshness: false,
        totalAssessedValue: 162000,
        hasActiveCodeCase: false,
        hasTaxSaleRecord: false,
        hasUnverifiedConditionComplaint: false,
      },
      {
        id: 'prop-single-1',
        parcelId: '0111222333',
        address: '101 N 38 ST',
        hasAuthoritativeAddress: true,
        zip: '68131',
        propertyType: 'RESIDENTIAL',
        latitude: 41.261111,
        longitude: -95.968888,
        coordinateKey: formatCoordinateKey(41.261111, -95.968888),
        stackCount: 1,
        locationQuality: 'VERIFIED_PARCEL_GEOMETRY',
        hasParcelGeometry: true,
        scoreState: 'LOW',
        opportunityScore: 8,
        scoreTier: 'LOW_CONTEXT_ONLY',
        scoreTierLabel: 'Low / Context Only',
        dataConfidence: 'HIGH',
        cappedByFreshness: false,
        totalAssessedValue: 220000,
        hasActiveCodeCase: false,
        hasTaxSaleRecord: false,
        hasUnverifiedConditionComplaint: false,
      },
    ];

    const trueStackMap = new Map([[coordKey, 405]]);
    const stacks = buildCoordinateStacks(points, trueStackMap);
    assert.equal(stacks.length, 1);
    assert.equal(stacks[0].coordinateKey, coordKey);
    assert.equal(stacks[0].totalCount, 405);
    assert.equal(stacks[0].loadedCount, 2);
    assert.equal(stacks[0].highestScoreState, 'MODERATE');
    assert.equal(stacks[0].highestOpportunityScore, 34);
    assert.deepEqual(stacks[0].sampleParcelIds, ['0604000101', '0604000102']);
    // Coordinates remain exact (zero jitter fabrication)
    assert.equal(stacks[0].latitude, 41.254012);
    assert.equal(stacks[0].longitude, -95.945118);
  });

  // 6. Parameterized SQL parity & Omaha-only enforcement
  await test('SQL filter builder enforces INSIDE_OMAHA, fail-closed v2 score predicates, and all 10 sorts', () => {
    const parsed = parseMapPropertiesQuery(
      new URLSearchParams({
        bbox: '-96.12,41.21,-95.91,41.32',
        zoom: '13',
        minScore: '30',
        confidence: 'MEDIUM',
        freshness: 'STALE_CAPPED',
        taxSaleYear: '2024',
        minTaxSaleAmount: '100',
        codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
        sortBy: 'year_built_desc',
      })
    );
    const parts = buildMapFilterSqlParts(parsed);
    const baseSqlText = parts.baseWhereSql.strings.join('?');
    assert.ok(baseSqlText.includes(`"municipalJurisdiction" = 'INSIDE_OMAHA'`));
    assert.ok(baseSqlText.includes(`"opportunityScore" >=`));
    assert.ok(baseSqlText.includes(`scoreBreakdownJson`));
    assert.ok(baseSqlText.includes(`cappedByFreshness`));
    assert.ok(baseSqlText.includes(`tax_lien_records`));
    assert.ok(baseSqlText.includes(`MATCHED_TO_CANONICAL_PROPERTY`));
    assert.ok(!baseSqlText.includes(`saved_properties`));
    assert.ok(!baseSqlText.includes(`property_notes`));

    for (const sortMode of [
      'pin_asc',
      'score_desc',
      'assessed_desc',
      'assessed_asc',
      'transfer_desc',
      'transfer_asc',
      'year_built_desc',
      'year_built_asc',
      'address_asc',
      'address_desc',
    ] as const) {
      const orderSql = buildMapOrderBySql(sortMode, false).strings.join('?');
      assert.ok(orderSql.includes(`p."parcelId" ASC, p."id" ASC`), `Missing deterministic tie-breaker for ${sortMode}`);
    }
    assert.ok(getClusterGridStepDegrees(10) > getClusterGridStepDegrees(14));
  });

  // 7. Route handler tests (mocked Prisma — 100% offline)
  await test('GET /api/map/properties short-circuits disjoint bbox with 0 property DB queries', async () => {
    let rawCalls = 0;
    const mockDb = {
      $queryRaw: async () => {
        rawCalls++;
        return [];
      },
      ingestionRun: {
        findFirst: async () => null,
      },
    } as unknown as PrismaClient;

    const req = new Request(
      'http://localhost:3000/api/map/properties?bbox=-95.0,38.8,-94.2,39.4&zoom=12&searchInBounds=true'
    );
    const res = await handleGetMapProperties(req, { db: mockDb });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-DealBeacon-Data-Scope'), 'PUBLIC_OMAHA_RECORDS_ONLY');
    assert.equal(rawCalls, 0);
    const body = await res.json();
    assert.equal(body.viewport.disjointFromOmaha, true);
    assert.equal(body.summary.totalMatching, 0);
    assert.equal(body.provenance.publicDataOnly, true);
    assertNoForbiddenKeysDeep(body);
  });

  await test('GET /api/map/properties returns compact public-only points preserving 0/100, Not Ranked, and Unavailable', async () => {
    const zeroScore = makeValidScoreRow();
    const excludedScore = makeValidScoreRow({
      property: {
        propertyType: 'TAX_EXEMPT',
        dcaAccountType: 'Ex Government',
      },
      ownership: {
        ownerName: 'CITY OF OMAHA',
      },
    });

    let queryStep = 0;
    const mockDb = {
      $queryRaw: async (sql: { strings?: string[] }) => {
        queryStep++;
        const text = (sql?.strings ?? []).join('?');
        // Count queries
        if (text.includes('COUNT(*)::bigint AS total')) {
          if (text.includes('p."latitude" IS NULL')) return [{ total: BigInt(0) }];
          return [{ total: BigInt(3) }];
        }
        // Stack aggregation query
        if (text.includes('HAVING COUNT(*) > 1')) {
          return [{ lat: 41.254012, lon: -95.945118, stackCount: BigInt(2) }];
        }
        // Point hydration query
        if (text.includes('AS "hasParcelGeometry"')) {
          return [
            {
              id: 'prop_00000001',
              parcelId: '0100000001',
              address: '604 S 22 ST',
              hasAuthoritativeAddress: true,
              zip: '68102',
              propertyType: 'CONDOMINIUM',
              latitude: 41.254012,
              longitude: -95.945118,
              hasParcelGeometry: true,
              opportunityScore: zeroScore.opportunityScore,
              dataConfidence: zeroScore.dataConfidence,
              scoreBreakdownJson: zeroScore.scoreBreakdownJson,
              lastScoredAt: zeroScore.lastScoredAt,
              hasActiveCodeCase: false,
              hasTaxSaleRecord: false,
              hasUnverifiedConditionComplaint: false,
            },
            {
              id: 'prop_00000002',
              parcelId: '0100000002',
              address: '604 S 22 ST',
              hasAuthoritativeAddress: true,
              zip: '68102',
              propertyType: 'TAX_EXEMPT',
              latitude: 41.254012,
              longitude: -95.945118,
              hasParcelGeometry: true,
              opportunityScore: excludedScore.opportunityScore,
              dataConfidence: excludedScore.dataConfidence,
              scoreBreakdownJson: excludedScore.scoreBreakdownJson,
              lastScoredAt: excludedScore.lastScoredAt,
              hasActiveCodeCase: false,
              hasTaxSaleRecord: false,
              hasUnverifiedConditionComplaint: false,
            },
            {
              id: 'prop_00000003',
              parcelId: '0100000003',
              address: '100 N 16 ST',
              hasAuthoritativeAddress: true,
              zip: '68102',
              propertyType: 'RESIDENTIAL',
              latitude: 41.2601,
              longitude: -95.9368,
              hasParcelGeometry: false,
              opportunityScore: 0,
              dataConfidence: 'LOW',
              scoreBreakdownJson: null,
              lastScoredAt: null,
              hasActiveCodeCase: false,
              hasTaxSaleRecord: true,
              hasUnverifiedConditionComplaint: false,
            },
          ];
        }
        // Ordered IDs query
        return [
          { id: 'prop_00000001' },
          { id: 'prop_00000002' },
          { id: 'prop_00000003' },
        ];
      },
      property: {
        findMany: async () => [
          {
            id: 'prop_00000001',
            parcelId: '0100000001',
            address: '604 S 22 ST',
            hasAuthoritativeAddress: true,
            city: 'Omaha',
            state: 'NE',
            zip: '68102',
            propertyType: 'CONDOMINIUM',
            countyClass: 'R',
            yearBuilt: 1995,
            squareFeet: 1100,
            dcaAccountType: 'Residential',
            latitude: 41.254012,
            longitude: -95.945118,
            assessorUrl: null,
            treasurerUrl: null,
            opportunityScore: zeroScore.opportunityScore,
            dataConfidence: zeroScore.dataConfidence,
            scoreBreakdownJson: zeroScore.scoreBreakdownJson,
            lastScoredAt: zeroScore.lastScoredAt,
            ownershipRecords: [],
            taxLienRecords: [],
            hotlineReports: [],
            codeViolations: [],
          },
          {
            id: 'prop_00000002',
            parcelId: '0100000002',
            address: '604 S 22 ST',
            hasAuthoritativeAddress: true,
            city: 'Omaha',
            state: 'NE',
            zip: '68102',
            propertyType: 'TAX_EXEMPT',
            countyClass: 'E',
            yearBuilt: null,
            squareFeet: null,
            dcaAccountType: 'Ex Government',
            latitude: 41.254012,
            longitude: -95.945118,
            assessorUrl: null,
            treasurerUrl: null,
            opportunityScore: excludedScore.opportunityScore,
            dataConfidence: excludedScore.dataConfidence,
            scoreBreakdownJson: excludedScore.scoreBreakdownJson,
            lastScoredAt: excludedScore.lastScoredAt,
            ownershipRecords: [],
            taxLienRecords: [],
            hotlineReports: [],
            codeViolations: [],
          },
          {
            id: 'prop_00000003',
            parcelId: '0100000003',
            address: '100 N 16 ST',
            hasAuthoritativeAddress: true,
            city: 'Omaha',
            state: 'NE',
            zip: '68102',
            propertyType: 'RESIDENTIAL',
            countyClass: 'R',
            yearBuilt: 1920,
            squareFeet: 1450,
            dcaAccountType: 'Residential',
            latitude: 41.2601,
            longitude: -95.9368,
            assessorUrl: null,
            treasurerUrl: null,
            opportunityScore: 0,
            dataConfidence: 'LOW',
            scoreBreakdownJson: null,
            lastScoredAt: null,
            ownershipRecords: [],
            taxLienRecords: [
              { matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY', taxYear: '2024', lastObservedAt: new Date() },
            ],
            hotlineReports: [],
            codeViolations: [],
          },
        ],
      },
      parcelAssessmentSnapshot: {
        findMany: async () => [],
      },
      ingestionRun: {
        findFirst: async () => null,
      },
    } as unknown as PrismaClient;

    const req = new Request(
      'http://localhost:3000/api/map/properties?bbox=-95.96,41.24,-95.92,41.27&zoom=16'
    );
    const res = await handleGetMapProperties(req, { db: mockDb });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(queryStep > 0);
    assert.equal(body.mode, 'points');
    assert.equal(body.points.length, 3);
    assert.equal(body.stacks.length, 1);
    assert.equal(body.stacks[0].totalCount, 2);

    // Verify exact 3-way distinction: genuine 0/100 vs Not Ranked vs Score Unavailable
    const byId = new Map<string, MapPropertyPointDTO>(
      body.points.map((p: MapPropertyPointDTO) => [p.id, p])
    );
    assert.equal(byId.get('prop_00000001')?.scoreState, 'LOW');
    assert.equal(byId.get('prop_00000001')?.opportunityScore, 0);
    assert.equal(byId.get('prop_00000002')?.scoreState, 'NOT_RANKED');
    assert.equal(byId.get('prop_00000002')?.opportunityScore, null);
    assert.equal(byId.get('prop_00000003')?.scoreState, 'UNAVAILABLE');
    assert.equal(byId.get('prop_00000003')?.opportunityScore, null);
    assert.equal(byId.get('prop_00000003')?.locationQuality, 'AUTHORITATIVE_ADDRESS_POINT');

    // Strictly zero private keys or raw scoreBreakdownJson / geometryGeoJson payloads
    assertNoForbiddenKeysDeep(body);
  });

  await test('GET /api/map/preview/[id] returns 404 for non-Omaha/missing and 400 for malformed IDs', async () => {
    const mockDb = {
      property: { findFirst: async () => null },
      $queryRaw: async () => [],
      ingestionRun: { findFirst: async () => null },
    } as unknown as PrismaClient;

    const badIdRes = await handleGetMapPropertyPreview(
      new Request('http://localhost:3000/api/map/preview/bad!id'),
      'bad!id',
      { db: mockDb }
    );
    assert.equal(badIdRes.status, 400);

    const notFoundRes = await handleGetMapPropertyPreview(
      new Request('http://localhost:3000/api/map/preview/prop_outside_omaha'),
      'prop_outside_omaha',
      { db: mockDb }
    );
    assert.equal(notFoundRes.status, 404);

    assert.throws(
      () => parseMapPreviewQuery(new URLSearchParams('userId=leak')),
      /Unexpected query parameter/i
    );
  });

  await test('GET /api/map/preview/[id] returns explainable v2 preview, stack siblings, and zero private data', async () => {
    const scoredRow = makeValidScoreRow({
      taxLiens: [
        {
          taxYear: '2024',
          amountCents: 185000,
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
        },
      ],
      hotlineReports: [
        {
          id: 'hl_test_99',
          requestId: '311-TEST-99',
          reportCategory: 'Litter_Waste_Recycling',
          problemType: 'Trash',
          matchStatus: 'CONFIRMED',
          reportedAt: '2026-06-15',
        },
      ],
    });

    const mockDb = {
      property: {
        findFirst: async () => ({
          id: 'prop_preview_01',
          parcelId: '0604000101',
          address: '604 S 22 ST',
          hasAuthoritativeAddress: true,
          city: 'Omaha',
          state: 'NE',
          zip: '68102',
          propertyType: 'CONDOMINIUM',
          countyClass: 'R',
          yearBuilt: 2001,
          squareFeet: 1200,
          lotSizeSqFt: 4500,
          dcaAccountType: 'Residential',
          latitude: 41.254012,
          longitude: -95.945118,
          geometryGeoJson: {
            type: 'Polygon',
            coordinates: [
              [
                [-95.9453, 41.25385],
                [-95.9449, 41.25385],
                [-95.9449, 41.25418],
                [-95.9453, 41.25418],
                [-95.9453, 41.25385],
              ],
            ],
          },
          assessorUrl: 'https://example.org/assessor',
          treasurerUrl: 'https://example.org/treasurer',
          opportunityScore: scoredRow.opportunityScore,
          dataConfidence: scoredRow.dataConfidence,
          scoreBreakdownJson: scoredRow.scoreBreakdownJson,
          lastScoredAt: scoredRow.lastScoredAt,
          ownershipRecords: [
            {
              ownerName: 'OMAHA RESIDENTIAL TRUST',
              isCorporate: false,
              absenteeStatus: 'OWNER_OCCUPIED',
              corporateStatus: 'INDIVIDUAL',
              outOfStateStatus: 'IN_STATE',
            },
          ],
          sourceRecords: [
            {
              sourceName: 'DOUGLAS_COUNTY_ASSESSOR',
              sourceRecordId: '12345',
              ingestedAt: new Date('2026-08-01T00:00:00Z'),
            },
          ],
          taxLienRecords: [
            {
              matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
              taxYear: '2024',
              lastObservedAt: new Date('2026-08-02T00:00:00Z'),
            },
          ],
          hotlineReports: [
            {
              requestId: '311-TEST-99',
              reportCategory: 'Litter_Waste_Recycling',
              problemType: 'Trash',
              matchStatus: 'CONFIRMED',
              matchAuditJson: { investorRelevance: 'POTENTIAL_PROPERTY_CONDITION' },
            },
          ],
          codeViolations: [],
        }),
      },
      $queryRaw: async (sql: { strings?: string[] }) => {
        const text = (sql?.strings ?? []).join('?');
        if (text.includes('AS "hasParcelGeometry"')) {
          return [{ hasParcelGeometry: true }];
        }
        if (text.includes('COUNT(*)::bigint AS total')) {
          return [{ total: BigInt(2) }];
        }
        return [
          {
            id: 'prop_preview_01',
            parcelId: '0604000101',
            address: '604 S 22 ST',
            hasAuthoritativeAddress: true,
            propertyType: 'CONDOMINIUM',
            opportunityScore: scoredRow.opportunityScore,
            dataConfidence: scoredRow.dataConfidence,
            scoreBreakdownJson: scoredRow.scoreBreakdownJson,
            lastScoredAt: scoredRow.lastScoredAt,
            hasActiveCodeCase: false,
            hasTaxSaleRecord: true,
          },
          {
            id: 'prop_preview_02',
            parcelId: '0604000102',
            address: '604 S 22 ST',
            hasAuthoritativeAddress: true,
            propertyType: 'CONDOMINIUM',
            opportunityScore: 0,
            dataConfidence: 'LOW',
            scoreBreakdownJson: null,
            lastScoredAt: null,
            hasActiveCodeCase: false,
            hasTaxSaleRecord: false,
          },
        ];
      },
      parcelAssessmentSnapshot: {
        findMany: async () => [],
      },
      ingestionRun: {
        findFirst: async () => null,
      },
    } as unknown as PrismaClient;

    const res = await handleGetMapPropertyPreview(
      new Request('http://localhost:3000/api/map/preview/prop_preview_01?includeStack=true'),
      'prop_preview_01',
      { db: mockDb }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.municipalJurisdiction, 'INSIDE_OMAHA');
    assert.equal(body.location.locationQuality, 'VERIFIED_PARCEL_GEOMETRY');
    assert.equal(body.signals.hasTaxSaleRecord, true);
    assert.ok(body.signals.taxSaleDisclaimer.includes('Does not confirm current tax delinquency'));
    assert.equal(body.signals.unverifiedConditionComplaintCount, 1);
    assert.ok(body.signals.unverifiedComplaintDisclaimer.includes('0 points'));
    // Unverified 311 complaint must NOT appear as a positive scoring factor
    assert.ok(
      body.scoreExplanation.topFactors.every(
        (f: { ruleId: string; points: number }) => !f.ruleId.includes('311') && f.points > 0
      )
    );
    assert.equal(body.stack.totalParcelsAtCoordinate, 2);
    assert.equal(body.stack.hasMultipleParcels, true);
    assert.equal(body.stack.siblings.items.length, 2);
    // Default environment (NEXT_PUBLIC_ENABLE_DOGIS_AERIAL unset) must fail closed to UNAVAILABLE
    assert.equal(body.imagery.status, 'UNAVAILABLE');
    assert.equal(body.imagery.provider, 'NONE');
    assert.equal(body.imagery.isMultiParcelStack, true);
    assert.equal(body.imagery.viewport, null);
    assert.equal(body.provenance.publicDataOnly, true);
    assertNoForbiddenKeysDeep(body);
  });

  // 8. Basemap & gated DOGIS aerial provider config
  await test('Basemap config defaults to OpenFreeMap, supports Protomaps, and disables DOGIS aerial unless explicitly true', () => {
    const def = resolveBasemapProviderConfig({});
    assert.equal(def.provider, 'openfreemap');
    assert.equal(def.styleUrl, OPENFREEMAP_DEFAULT_STYLE_URL);
    assert.equal(def.requiresApiKey, false);
    assert.ok(def.attributionPlainText.includes('OpenStreetMap'));

    const proto = resolveBasemapProviderConfig({
      NEXT_PUBLIC_MAP_BASEMAP_PROVIDER: 'protomaps',
      NEXT_PUBLIC_MAP_STYLE_URL: 'https://cdn.example.com/omaha-style.json',
    });
    assert.equal(proto.provider, 'protomaps');
    assert.equal(proto.styleUrl, 'https://cdn.example.com/omaha-style.json');

    // Unset, false, or non-"true" values must keep DOGIS aerial disabled
    const aerialDefault = resolveDogisAerialOverlayConfig({});
    assert.equal(aerialDefault.enabled, false);
    assert.equal(aerialDefault.permissionsVerified, false);
    assert.equal(aerialDefault.tileUrlTemplate, null);

    const aerialDisabled = resolveDogisAerialOverlayConfig({
      NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'false',
    });
    assert.equal(aerialDisabled.enabled, false);
    assert.equal(aerialDisabled.permissionsVerified, false);

    const aerialNonTrue = resolveDogisAerialOverlayConfig({
      NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: '1',
      NEXT_PUBLIC_DOGIS_AERIAL_TILE_URL: 'https://tiles.example.org/dogis/{z}/{y}/{x}.png',
    });
    assert.equal(aerialNonTrue.enabled, false);
    assert.equal(aerialNonTrue.tileUrlTemplate, null);

    // Only explicit "true" enables DOGIS aerial
    const aerialEnabled = resolveDogisAerialOverlayConfig({
      NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'true',
      NEXT_PUBLIC_DOGIS_AERIAL_TILE_URL: 'https://tiles.example.org/dogis/{z}/{y}/{x}.png',
    });
    assert.equal(aerialEnabled.enabled, true);
    assert.equal(aerialEnabled.permissionsVerified, true);
    assert.equal(aerialEnabled.tileUrlTemplate, 'https://tiles.example.org/dogis/{z}/{y}/{x}.png');
  });

  console.log(`\nAll ${passed} Stage 20b.5 Phase 1 offline tests passed!`);
}

runTests().catch((err) => {
  console.error('Stage 20b.5 Phase 1 test suite failed:', err);
  process.exit(1);
});
