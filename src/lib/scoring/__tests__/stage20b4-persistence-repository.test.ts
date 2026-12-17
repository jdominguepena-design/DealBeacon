import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import {
  buildPropertyScorePersistenceRow,
  calculateOpportunityScoreV2,
  hydratePersistedScoreV2,
  PERSISTED_SCORE_SCHEMA_VERSION_V2,
  SCORING_CONFIG_V2,
  serializeScoreBreakdownV2,
} from '../v2';
import {
  DISCOVERY_SORT_OPTIONS,
  getScoreTierMinScore,
  isScoreBackedSort,
  sanitizeScoreTierFilter,
  sanitizeSortOption,
  SCORE_TIER_MIN_SCORES,
} from '@/lib/properties/discovery-constants';
import {
  buildBucketedScoreSortSqlQueries,
  buildPrismaWhere,
  buildPropertyNativeOrderBy,
  buildSnapshotSortSqlQueries,
  listEligibleProperties,
} from '@/lib/repositories/property-repository';
import {
  PUBLIC_PROPERTY_CSV_COLUMNS,
  SAVED_PROPERTY_CSV_COLUMNS,
} from '@/lib/export/property-csv';
import { POST as adminRecalculatePost } from '@/app/api/admin/recalculate/route';
import {
  assertAuthorizedNeonDevTarget,
  AUTHORIZED_NEON_DEV_ENDPOINT,
  buildBulkScoreUpdateSql,
  parseScoreCliArgs,
} from '../../../../scripts/score-omaha-properties-v2';

const REF_DATE = new Date('2026-12-16T00:00:00.000Z');

async function runPhase2C1Tests() {
  console.log('========================================================================');
  console.log('  STAGE 20B.4 PHASE 2C.1: PERSISTENCE & REPOSITORY OFFLINE TEST SUITE   ');
  console.log('========================================================================\n');

  let passed = 0;

  // -------------------------------------------------------------------------
  // TEST 1: Compact Versioned Serialization & Lossless Rehydration
  // -------------------------------------------------------------------------
  {
    const scoredResult = calculateOpportunityScoreV2({
      property: {
        parcelId: '1135710000',
        address: '4954 N 35 ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        dcaAccountType: 'Residential',
      },
      ownership: {
        id: 'own-1135710000',
        absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED',
        outOfStateStatus: 'IN_STATE',
      },
      assessmentSnapshot: {
        id: 'snap-1135710000',
        valuationState: 'ASSESSED_POSITIVE',
        totalAssessedValue: 43200,
        transferDateStatus: 'VALID',
        recordedTransferDate: '2019-12-26T00:00:00.000Z',
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
      codeViolations: [
        {
          id: 'cv-1',
          caseNumber: 'CASE-24-03026',
          sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
          matchStatus: 'MATCHED_EXACT_PIN',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          openedDate: '2024-12-17T06:00:00.000Z',
          lastUpdatedSource: '2026-05-12T12:36:21.000Z',
        },
      ],
      taxLiens: [
        {
          id: 'tl-1',
          sourceObjectId: 1165,
          taxYear: '2024',
          amountCents: 106200,
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
        },
      ],
      codeEnforcementPublisherContext: {
        sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
        latestRunId: 'run-stale',
        lastObservedAt: '2026-12-04T06:07:17.238Z',
        upstreamLayerLastEditAt: '2026-07-28T02:44:16.759Z',
        upstreamMaxCaseUpdatedAt: '2026-07-27T15:45:48.000Z',
      },
      referenceDate: REF_DATE,
    });

    const compact = serializeScoreBreakdownV2(scoredResult.breakdown);
    assert.equal(compact.schemaVersion, PERSISTED_SCORE_SCHEMA_VERSION_V2);
    assert.equal(compact.scoreVersion, SCORING_CONFIG_V2.scoreVersion);
    assert.equal('disclaimer' in compact, false, 'Static disclaimer must be omitted from stored JSON');
    assert.equal('categoryCaps' in compact, false, 'Static categoryCaps must be omitted from stored JSON');
    assert.equal('tierLabel' in compact, false, 'Static tierLabel must be omitted from stored JSON');

    const fullBytes = Buffer.byteLength(JSON.stringify(scoredResult.breakdown), 'utf8');
    const compactBytes = Buffer.byteLength(JSON.stringify(compact), 'utf8');
    assert.ok(compactBytes < fullBytes, `Compact JSON (${compactBytes}B) must be smaller than full JSON (${fullBytes}B)`);

    const row = buildPropertyScorePersistenceRow(scoredResult);
    assert.equal(row.opportunityScore, 44);
    assert.equal(row.dataConfidence, 'MEDIUM');
    assert.equal(row.lastScoredAt.toISOString(), REF_DATE.toISOString());

    const hydrated = hydratePersistedScoreV2(row);
    assert.equal(hydrated.status, 'SCORED');
    if (hydrated.status === 'SCORED') {
      assert.equal(hydrated.score, 44);
      assert.equal(hydrated.tier, 'MODERATE_SIGNAL_CLUSTER');
      assert.equal(hydrated.dataConfidence, 'MEDIUM');
      assert.equal(hydrated.cappedByFreshness, true);
      assert.equal(hydrated.completenessScore, 100);
      assert.deepEqual(
        hydrated.breakdown,
        scoredResult.breakdown,
        'Rehydrated ScoreBreakdownV2 must match original ScoreBreakdownV2 losslessly'
      );
    }

    // Non-investable parcel round-trip preserves NOT_APPLICABLE confidence despite Prisma LOW enum
    const gatedResult = calculateOpportunityScoreV2({
      property: {
        parcelId: '0105440004',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'TAX_EXEMPT',
        countyClass: 'E',
        dcaAccountType: 'Ex Religious',
      },
      referenceDate: REF_DATE,
    });
    const gatedRow = buildPropertyScorePersistenceRow(gatedResult);
    assert.equal(gatedRow.opportunityScore, 0);
    assert.equal(gatedRow.dataConfidence, 'LOW');

    const hydratedGated = hydratePersistedScoreV2(gatedRow);
    assert.equal(hydratedGated.status, 'EXCLUDED_NON_INVESTABLE');
    if (hydratedGated.status === 'EXCLUDED_NON_INVESTABLE') {
      assert.equal(hydratedGated.score, null);
      assert.equal(hydratedGated.dataConfidence, 'NOT_APPLICABLE');
      assert.deepEqual(hydratedGated.breakdown, gatedResult.breakdown);
    }

    passed++;
    console.log('✔ PASS 1: Compact serialization shrinks JSON and rehydrates scored & gated breakdowns losslessly');
  }

  // -------------------------------------------------------------------------
  // TEST 2: Unscored vs Genuine 0/100 & Fail-Closed Corruption/Version Guards
  // -------------------------------------------------------------------------
  {
    // 2A. Unscored property (default DB opportunityScore = 0, lastScoredAt = null)
    const unscored = hydratePersistedScoreV2({
      opportunityScore: 0,
      dataConfidence: 'MEDIUM',
      scoreBreakdownJson: null,
      lastScoredAt: null,
    });
    assert.equal(unscored.status, 'UNSCORED');
    if (unscored.status === 'UNSCORED') {
      assert.equal(unscored.reason, 'NEVER_SCORED');
      assert.equal(unscored.score, null);
    }

    // 2B. Genuine scored 0/100 eligible property
    const genuineZero = calculateOpportunityScoreV2({
      property: {
        parcelId: '0100000001',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
      },
      ownership: {
        absenteeStatus: 'OWNER_OCCUPIED_ESTIMATED',
        outOfStateStatus: 'IN_STATE',
      },
      assessmentSnapshot: {
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2024-01-01T00:00:00.000Z',
      },
      referenceDate: REF_DATE,
    });
    const genuineZeroRow = buildPropertyScorePersistenceRow(genuineZero);
    assert.equal(genuineZeroRow.opportunityScore, 0);
    const hydratedZero = hydratePersistedScoreV2(genuineZeroRow);
    assert.equal(hydratedZero.status, 'SCORED');
    if (hydratedZero.status === 'SCORED') {
      assert.equal(hydratedZero.score, 0);
      assert.equal(hydratedZero.tier, 'LOW_CONTEXT_ONLY');
      assert.equal(hydratedZero.dataConfidence, 'HIGH');
    }

    // 2C. Missing JSON breakdown despite lastScoredAt
    const missingJson = hydratePersistedScoreV2({
      opportunityScore: 0,
      dataConfidence: 'HIGH',
      scoreBreakdownJson: null,
      lastScoredAt: REF_DATE,
    });
    assert.equal(missingJson.status, 'UNSCORED');
    assert.equal(missingJson.status === 'UNSCORED' && missingJson.reason, 'MISSING_BREAKDOWN');

    // 2D. Legacy v1 array-shaped breakdown
    const legacyV1 = hydratePersistedScoreV2({
      opportunityScore: 45,
      dataConfidence: 'MEDIUM',
      scoreBreakdownJson: [{ ruleId: 'OLD_V1_RULE', points: 45 }],
      lastScoredAt: REF_DATE,
    });
    assert.equal(legacyV1.status, 'UNSCORED');
    assert.equal(legacyV1.status === 'UNSCORED' && legacyV1.reason, 'VERSION_MISMATCH');

    // 2E. Version-mismatched v2 breakdown
    const wrongVer = hydratePersistedScoreV2({
      ...genuineZeroRow,
      scoreBreakdownJson: { ...genuineZeroRow.scoreBreakdownJson, scoreVersion: '1.9.0' },
    });
    assert.equal(wrongVer.status, 'UNSCORED');
    assert.equal(wrongVer.status === 'UNSCORED' && wrongVer.reason, 'VERSION_MISMATCH');

    // 2F. Scalar opportunityScore column desynced from JSON breakdown
    const colMismatch = hydratePersistedScoreV2({
      ...genuineZeroRow,
      opportunityScore: 55,
    });
    assert.equal(colMismatch.status, 'UNSCORED');
    assert.equal(colMismatch.status === 'UNSCORED' && colMismatch.reason, 'SCORE_COLUMN_MISMATCH');

    // 2G. Stale scoring run exceeds maxAgeDays
    const staleRun = hydratePersistedScoreV2(genuineZeroRow, {
      maxAgeDays: 30,
      referenceDate: new Date('2027-02-15T00:00:00.000Z'), // 61 days later
    });
    assert.equal(staleRun.status, 'UNSCORED');
    assert.equal(staleRun.status === 'UNSCORED' && staleRun.reason, 'STALE_SCORING_RUN');

    passed++;
    console.log('✔ PASS 2: Unscored vs genuine 0/100 distinction and fail-closed version/corruption/stale guards verified');
  }

  // -------------------------------------------------------------------------
  // TEST 3: Guarded CLI Defaults, Neon DEV Endpoint Gate & Bulk SQL Builder
  // -------------------------------------------------------------------------
  {
    const defaultArgs = parseScoreCliArgs([]);
    assert.equal(defaultArgs.apply, false, 'CLI must default to dry-run (apply=false)');
    assert.equal(defaultArgs.mode, 'full');

    const pinsArgs = parseScoreCliArgs(['--pins=1135710000,0608950000']);
    assert.equal(pinsArgs.apply, false);
    assert.equal(pinsArgs.mode, 'pins');
    assert.deepEqual(pinsArgs.pins, ['1135710000', '0608950000']);

    assert.throws(() => parseScoreCliArgs(['--mode=invalid']), /Invalid --mode/);
    assert.throws(() => parseScoreCliArgs(['--unknown-flag']), /Unknown CLI flag/);
    assert.throws(() => parseScoreCliArgs(['--mode=pins']), /requires --pins/);

    // Neon DEV endpoint gate rejects TEST, prod, and missing URLs
    assert.throws(
      () =>
        assertAuthorizedNeonDevTarget({
          DATABASE_URL: 'postgresql://u:p@ep-test-branch-999-pooler.us-east-2.aws.neon.tech/dealbeacon?sslmode=require',
          DIRECT_URL: 'postgresql://u:p@ep-test-branch-999.us-east-2.aws.neon.tech/dealbeacon?sslmode=require',
        })
    );
    assert.throws(
      () =>
        assertAuthorizedNeonDevTarget(
          {
            DATABASE_URL: `postgresql://u:p@${AUTHORIZED_NEON_DEV_ENDPOINT}-pooler.us-east-2.aws.neon.tech/dealbeacon?sslmode=require`,
            DIRECT_URL: `postgresql://u:p@${AUTHORIZED_NEON_DEV_ENDPOINT}.us-east-2.aws.neon.tech/dealbeacon?sslmode=require`,
          },
          'dealbeacon_prod'
        ),
      /ABORT/
    );
    const devVerified = assertAuthorizedNeonDevTarget(
      {
        DATABASE_URL: `postgresql://u:p@${AUTHORIZED_NEON_DEV_ENDPOINT}-pooler.us-east-2.aws.neon.tech/dealbeacon?sslmode=require`,
        DIRECT_URL: `postgresql://u:p@${AUTHORIZED_NEON_DEV_ENDPOINT}.us-east-2.aws.neon.tech/dealbeacon?sslmode=require`,
      },
      'dealbeacon'
    );
    assert.equal(devVerified.endpoint, AUTHORIZED_NEON_DEV_ENDPOINT);

    // Parameterized bulk UPDATE SQL builder
    const sampleResult = calculateOpportunityScoreV2({
      property: { parcelId: '1135710000', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      referenceDate: REF_DATE,
    });
    const sampleRow = buildPropertyScorePersistenceRow(sampleResult);
    const bulkSql = buildBulkScoreUpdateSql([
      {
        propertyId: 'prop-1',
        ...sampleRow,
      },
    ]);
    const sqlText = bulkSql.strings.join('?');
    assert.ok(sqlText.includes('UPDATE "properties" AS p'));
    assert.ok(sqlText.includes('FROM UNNEST('));
    assert.ok(
      sqlText.includes(`AND p."municipalJurisdiction" = 'INSIDE_OMAHA'`),
      'Bulk UPDATE must enforce INSIDE_OMAHA directly in SQL WHERE clause'
    );
    assert.equal(bulkSql.values.length, 5, 'All 5 array columns must be bound as parameters');
    assert.throws(() => buildBulkScoreUpdateSql([]), /empty row set/);
    assert.throws(
      () =>
        buildBulkScoreUpdateSql([
          { propertyId: 'prop-1', ...sampleRow, opportunityScore: 105 },
        ]),
      /Invalid opportunityScore/
    );

    passed++;
    console.log('✔ PASS 3: Guarded CLI dry-run default, Neon DEV gate, and parameterized bulk UPDATE verified');
  }

  // -------------------------------------------------------------------------
  // TEST 4: Constants Parity, UI Isolation, CSV Invariance & Disabled Admin Route
  // -------------------------------------------------------------------------
  {
    assert.equal(SCORE_TIER_MIN_SCORES.HIGH, SCORING_CONFIG_V2.tiers.highSignalMinScore);
    assert.equal(SCORE_TIER_MIN_SCORES.MODERATE_PLUS, SCORING_CONFIG_V2.tiers.moderateSignalMinScore);
    assert.equal(SCORE_TIER_MIN_SCORES.MILD_PLUS, SCORING_CONFIG_V2.tiers.mildSignalMinScore);

    assert.equal(sanitizeScoreTierFilter('high'), 'HIGH');
    assert.equal(sanitizeScoreTierFilter('MODERATE_PLUS'), 'MODERATE_PLUS');
    assert.equal(sanitizeScoreTierFilter('mild_plus'), 'MILD_PLUS');
    assert.equal(sanitizeScoreTierFilter('LOW'), undefined);
    assert.equal(sanitizeScoreTierFilter('DROP TABLE'), undefined);
    assert.equal(getScoreTierMinScore('HIGH'), 50);
    assert.equal(getScoreTierMinScore('MODERATE_PLUS'), 30);
    assert.equal(getScoreTierMinScore('MILD_PLUS'), 15);

    // Phase 2C.2: UI sort dropdown now exposes score_desc as "Highest Signal Score"
    const scoreSortOpt = DISCOVERY_SORT_OPTIONS.find((o) => o.value === 'score_desc');
    assert.ok(scoreSortOpt, 'DISCOVERY_SORT_OPTIONS must expose score_desc in Phase 2C.2');
    assert.equal(scoreSortOpt?.label, 'Highest Signal Score');
    assert.equal(sanitizeSortOption('score_desc'), 'score_desc');
    assert.equal(isScoreBackedSort('score_desc'), true);
    assert.equal(isScoreBackedSort('assessed_desc'), false);

    // CSV column schemas strictly unchanged (27 public / 19 saved)
    assert.equal(PUBLIC_PROPERTY_CSV_COLUMNS.length, 27);
    assert.equal(SAVED_PROPERTY_CSV_COLUMNS.length, 19);

    // /api/admin/recalculate remains strictly HTTP 501 FEATURE_DISABLED
    const recalcRes = await adminRecalculatePost();
    assert.equal(recalcRes.status, 501);
    const recalcBody = await recalcRes.json();
    assert.equal(recalcBody.code, 'FEATURE_DISABLED');

    passed++;
    console.log('✔ PASS 4: Tier-threshold parity, UI isolation, 27/19 CSV invariance, and disabled /api/admin/recalculate verified');
  }

  // -------------------------------------------------------------------------
  // TEST 5: Prisma vs Parameterized SQL Parity for scoreTier & score_desc
  // -------------------------------------------------------------------------
  {
    // 5A. Non-investable parcels remain publicly searchable when scoreTier is NOT set
    const exemptSearchWhere = buildPrismaWhere({ propertyType: 'TAX_EXEMPT' });
    assert.equal(exemptSearchWhere.municipalJurisdiction, 'INSIDE_OMAHA');
    assert.equal(exemptSearchWhere.propertyType, 'TAX_EXEMPT');
    assert.equal(exemptSearchWhere.AND, undefined, 'Normal search must not hide TAX_EXEMPT parcels');

    // 5B. scoreTier filter enforces INSIDE_OMAHA + gte minScore + lastScoredAt + v2 schema/version + ELIGIBLE
    const tierWhere = buildPrismaWhere({ scoreTier: 'MODERATE_PLUS', zip: '68111' });
    assert.equal(tierWhere.municipalJurisdiction, 'INSIDE_OMAHA');
    assert.equal(tierWhere.zip, '68111');
    const tierJson = JSON.stringify(tierWhere.AND);
    assert.ok(tierJson.includes('"opportunityScore":{"gte":30}'));
    assert.ok(tierJson.includes('"lastScoredAt":{"not":null}'));
    assert.ok(tierJson.includes('"path":["schemaVersion"],"equals":2'));
    assert.ok(tierJson.includes(`"path":["scoreVersion"],"equals":"${SCORING_CONFIG_V2.scoreVersion}"`));
    assert.ok(tierJson.includes('"path":["eligibilityStatus"],"equals":"ELIGIBLE"'));

    // 5C. Parameterized SQL query for score_desc without snapshot filters omits snapshot JOIN
    //     and uses index-friendly JSONB containment (@> jsonb_build_object) for fail-closed v2 matching
    const sqlScoreOnly = buildSnapshotSortSqlQueries(
      { scoreTier: 'HIGH', zip: '68111' },
      'score_desc',
      { skip: 0, pageSize: 25 }
    );
    const idsSqlText = sqlScoreOnly.idsSql.strings.join('?');
    const countSqlText = sqlScoreOnly.countSql.strings.join('?');
    assert.ok(countSqlText.includes(`p."municipalJurisdiction" = 'INSIDE_OMAHA'`));
    assert.ok(!countSqlText.includes('parcel_assessment_snapshots'), 'score_desc without snapshot filters must skip snapshot JOIN');
    assert.ok(countSqlText.includes('p."opportunityScore" >= ?'));
    assert.ok(countSqlText.includes('p."lastScoredAt" IS NOT NULL'));
    assert.ok(
      countSqlText.includes(`p."scoreBreakdownJson" @> jsonb_build_object`),
      'scoreTier SQL must validate schemaVersion, scoreVersion, eligibilityStatus, and score parity via parameterized JSONB containment'
    );
    assert.ok(sqlScoreOnly.countSql.values.includes(50));
    assert.ok(sqlScoreOnly.countSql.values.includes(2));
    assert.ok(sqlScoreOnly.countSql.values.includes(SCORING_CONFIG_V2.scoreVersion));
    assert.ok(
      idsSqlText.includes('ORDER BY p."opportunityScore" DESC, p."parcelId" ASC, p."id" ASC'),
      'scoreTier-filtered score_desc uses direct index-order ORDER BY since WHERE enforces valid v2 rows'
    );

    const sqlScoreUnfiltered = buildSnapshotSortSqlQueries(
      { zip: '68111' },
      'score_desc',
      { skip: 0, pageSize: 25 }
    );
    assert.ok(
      sqlScoreUnfiltered.idsSql.strings
        .join('?')
        .includes('THEN p."opportunityScore" ELSE -1 END DESC, p."parcelId" ASC, p."id" ASC'),
      'Unfiltered score_desc fallback ORDER BY must fail closed to -1 for unscored/gated/version-mismatched rows'
    );

    // 5C2. Bucketed score_desc query partitions positive scored, genuine 0/100, and invalid/excluded rows
    const bucketed = buildBucketedScoreSortSqlQueries(
      { zip: '68111' },
      { skip: 0, pageSize: 25 }
    );
    const b0Text = bucketed.bucket0IdsSql.strings.join('?');
    assert.ok(b0Text.includes('p."opportunityScore" > 0'));
    assert.ok(b0Text.includes('ORDER BY p."opportunityScore" DESC, p."parcelId" ASC, p."id" ASC'));
    const b1Text = bucketed.buildBucket1IdsSql(0, 25).strings.join('?');
    assert.ok(b1Text.includes('p."opportunityScore" = 0'));
    assert.ok(b1Text.includes('ORDER BY p."parcelId" ASC, p."id" ASC'));
    const b2Text = bucketed.buildBucket2IdsSql(0, 25).strings.join('?');
    assert.ok(b2Text.includes('NOT COALESCE('));
    assert.ok(b2Text.includes('ORDER BY p."parcelId" ASC, p."id" ASC'));

    // 5D. Combining score_desc WITH snapshot filters cleanly adds INNER JOIN parcel_assessment_snapshots
    const sqlScorePlusSnap = buildSnapshotSortSqlQueries(
      { scoreTier: 'MILD_PLUS', minAssessedValue: 50000 },
      'score_desc',
      { skip: 0, pageSize: 25 }
    );
    assert.ok(
      sqlScorePlusSnap.countSql.strings.join('?').includes('INNER JOIN "parcel_assessment_snapshots" s')
    );

    // 5E. Native fallback orderBy supports score_desc deterministically
    assert.deepEqual(buildPropertyNativeOrderBy('score_desc'), [
      { opportunityScore: 'desc' },
      { parcelId: 'asc' },
      { id: 'asc' },
    ]);

    passed++;
    console.log('✔ PASS 5: Prisma & parameterized SQL parity for scoreTier filtering and fail-closed score_desc sorting verified');
  }

  // -------------------------------------------------------------------------
  // TEST 6: End-to-End Mocked listEligibleProperties Score-Sort & Hydration
  // -------------------------------------------------------------------------
  {
    const scoredSample = calculateOpportunityScoreV2({
      property: { parcelId: '1135710000', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED', outOfStateStatus: 'IN_STATE' },
      assessmentSnapshot: {
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2000-01-01T00:00:00.000Z',
      },
      referenceDate: REF_DATE,
    });
    const persisted = buildPropertyScorePersistenceRow(scoredSample);

    let rawQueryCount = 0;
    const mockDb = {
      $queryRaw: async (sql: any) => {
        rawQueryCount++;
        const text = sql.strings.join('?');
        // Bucketed score_desc queries:
        // - totalCount (no > 0 / = 0 filter): 2 total rows (1 positive scored, 0 genuine zero, 1 unscored)
        // - bucket0Count (has > 0): 1 row
        // - bucket1Count (has = 0): 0 rows
        if (text.includes('COUNT(*)')) {
          if (text.includes('p."opportunityScore" > 0')) return [{ total: BigInt(1) }];
          if (text.includes('p."opportunityScore" = 0')) return [{ total: BigInt(0) }];
          return [{ total: BigInt(2) }];
        }
        if (text.includes('p."opportunityScore" > 0')) return [{ id: 'p-scored' }];
        if (text.includes('p."opportunityScore" = 0')) return [];
        if (text.includes('NOT COALESCE(')) return [{ id: 'p-unscored' }];
        return [{ id: 'p-scored' }, { id: 'p-unscored' }];
      },
      property: {
        findMany: async () => [
          {
            id: 'p-unscored',
            parcelId: '0100000002',
            address: '200 UNSCORED ST',
            hasAuthoritativeAddress: true,
            city: 'Omaha',
            state: 'NE',
            zip: '68111',
            propertyType: 'RESIDENTIAL',
            countyClass: 'R',
            dcaAccountType: 'Residential',
            yearBuilt: 1950,
            squareFeet: 1200,
            lotSizeSqFt: BigInt(5000),
            condition: null,
            quality: null,
            latitude: null,
            longitude: null,
            municipalJurisdiction: 'INSIDE_OMAHA',
            assessorUrl: null,
            treasurerUrl: null,
            opportunityScore: 0,
            dataConfidence: 'MEDIUM',
            scoreBreakdownJson: null,
            lastScoredAt: null,
            taxLienRecords: [],
            hotlineReports: [],
            codeViolations: [],
            ownershipRecords: [],
            sourceRecords: [],
          },
          {
            id: 'p-scored',
            parcelId: '1135710000',
            address: '4954 N 35 ST',
            hasAuthoritativeAddress: true,
            city: 'Omaha',
            state: 'NE',
            zip: '68111',
            propertyType: 'RESIDENTIAL',
            countyClass: 'R',
            dcaAccountType: 'Residential',
            yearBuilt: 1914,
            squareFeet: 694,
            lotSizeSqFt: BigInt(4000),
            condition: null,
            quality: null,
            latitude: null,
            longitude: null,
            municipalJurisdiction: 'INSIDE_OMAHA',
            assessorUrl: null,
            treasurerUrl: null,
            opportunityScore: persisted.opportunityScore,
            dataConfidence: persisted.dataConfidence,
            scoreBreakdownJson: persisted.scoreBreakdownJson,
            lastScoredAt: persisted.lastScoredAt,
            taxLienRecords: [],
            hotlineReports: [],
            codeViolations: [],
            ownershipRecords: [],
            sourceRecords: [],
          },
        ],
      },
      ingestionRun: {
        findFirst: async () => null,
      },
      parcelAssessmentSnapshot: {
        findMany: async () => [],
      },
    } as unknown as PrismaClient;

    const listRes = await listEligibleProperties(
      { sortBy: 'score_desc' },
      { page: 1, pageSize: 25 },
      mockDb
    );
    assert.ok(rawQueryCount >= 2, 'score_desc executes bucketed parameterized SQL queries');
    assert.equal(listRes.meta.totalRecords, 2);
    assert.equal(listRes.properties[0].id, 'p-scored', 'Ordered by ID page order (scored before unscored)');
    assert.equal(listRes.properties[0].opportunityScoreSummary?.status, 'SCORED');
    assert.equal(listRes.properties[0].opportunityScoreSummary?.score, 11);
    assert.equal(listRes.properties[1].id, 'p-unscored');
    assert.equal(listRes.properties[1].opportunityScoreSummary?.status, 'UNSCORED');
    assert.equal(listRes.properties[1].opportunityScoreSummary?.score, null);

    passed++;
    console.log('✔ PASS 6: End-to-end listEligibleProperties score_desc routing & fail-closed DTO hydration verified');
  }

  console.log('\n========================================================================');
  console.log(`  ALL ${passed} STAGE 20B.4 PHASE 2C.1 PERSISTENCE & REPOSITORY TESTS PASSED!`);
  console.log('========================================================================\n');
}

runPhase2C1Tests().catch((err) => {
  console.error('Phase 2C.1 test suite failed:', err);
  process.exit(1);
});
