import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PrismaClient } from '@prisma/client';
import {
  buildPropertyScorePersistenceRow,
  calculateOpportunityScoreV2,
  hydratePersistedScoreV2,
  SCORING_CONFIG_V2,
  toCompactPropertyScoreSummaryV2,
} from '../v2';
import { SignalScorePill } from '@/components/scoring/SignalScorePill';
import { OpportunityScoreCard } from '@/components/detail/OpportunityScoreCard';
import {
  DISCOVERY_SORT_OPTIONS,
  SCORE_TIER_FILTER_OPTIONS,
} from '@/lib/properties/discovery-constants';
import {
  ALL_DISCOVERY_FILTER_KEYS,
  buildActiveFilterChips,
  buildDiscoveryUrl,
  countActiveDrawerFilters,
} from '@/lib/properties/filter-helpers';
import {
  extractDiscoveryParamsFromSearchParams,
  parseDiscoveryFilterParams,
} from '@/lib/properties/discovery-query';
import {
  getEligiblePropertyById,
  listEligibleProperties,
} from '@/lib/repositories/property-repository';
import { listSavedPropertiesForUser } from '@/lib/repositories/investor-research-repository';
import {
  PUBLIC_PROPERTY_CSV_COLUMNS,
  SAVED_PROPERTY_CSV_COLUMNS,
} from '@/lib/export/property-csv';
import { POST as adminRecalculatePost } from '@/app/api/admin/recalculate/route';

const REF_DATE = new Date('2026-12-16T00:00:00.000Z');

async function runPhase2C2Tests() {
  console.log('========================================================================');
  console.log('  STAGE 20B.4 PHASE 2C.2: EXPLAINABLE SCORING UI & SORTING TEST SUITE   ');
  console.log('========================================================================\n');

  let passed = 0;

  // Build representative hydrated scores (SCORED, EXCLUDED_NON_INVESTABLE, UNSCORED)
  const scoredResult = calculateOpportunityScoreV2({
    property: {
      parcelId: '1628010000',
      address: '4114 N 48 ST',
      municipalJurisdiction: 'INSIDE_OMAHA',
      propertyType: 'RESIDENTIAL',
      countyClass: 'R',
      dcaAccountType: 'Residential',
    },
    ownership: {
      id: 'own-1628010000',
      absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED',
      outOfStateStatus: 'OUT_OF_STATE',
    },
    assessmentSnapshot: {
      id: 'snap-1628010000',
      valuationState: 'ASSESSED_POSITIVE',
      totalAssessedValue: 48600,
      transferDateStatus: 'VALID',
      recordedTransferDate: '2004-06-15T00:00:00.000Z',
      assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
    },
    codeViolations: [
      {
        id: 'cv-active-demo',
        caseNumber: 'CASE-25-00112',
        sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
        matchStatus: 'MATCHED_EXACT_PIN',
        activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
        enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
        hasDemoOrder: true,
        isVacant: true,
        openedDate: '2025-02-10T00:00:00.000Z',
        lastUpdatedSource: '2026-07-27T15:45:48.000Z',
      },
      {
        id: 'cv-closed',
        caseNumber: 'CASE-22-00999',
        sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
        matchStatus: 'MATCHED_EXACT_PIN',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
        enforcementStage: 'CLOSED_COMPLIED',
        statusCurrentMapped: 'CLOSED',
        openedDate: '2022-05-01T00:00:00.000Z',
      },
      {
        id: 'cv-quarantined',
        caseNumber: 'CASE-24-00372',
        sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
        matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
        activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
        enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
        openedDate: '2024-03-01T00:00:00.000Z',
      },
    ],
    hotlineReports: [
      {
        id: 'hl-1',
        requestId: 'SR-2026-88412',
        reportCategory: 'PROPERTY_CONDITION',
        problemType: 'High Weeds',
        status: 'OPEN',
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
  const hydratedScored = hydratePersistedScoreV2(
    buildPropertyScorePersistenceRow(scoredResult)
  );
  assert.equal(hydratedScored.status, 'SCORED');

  const excludedResult = calculateOpportunityScoreV2({
    property: {
      parcelId: '0105440004',
      address: '20500 WEST MAPLE RD',
      municipalJurisdiction: 'INSIDE_OMAHA',
      propertyType: 'TAX_EXEMPT',
      countyClass: 'E',
      dcaAccountType: 'Ex Religious',
    },
    referenceDate: REF_DATE,
  });
  const hydratedExcluded = hydratePersistedScoreV2(
    buildPropertyScorePersistenceRow(excludedResult)
  );
  assert.equal(hydratedExcluded.status, 'EXCLUDED_NON_INVESTABLE');

  const hydratedUnscored = hydratePersistedScoreV2({
    opportunityScore: 0,
    dataConfidence: 'MEDIUM',
    scoreBreakdownJson: null,
    lastScoredAt: null,
  });
  assert.equal(hydratedUnscored.status, 'UNSCORED');

  // -------------------------------------------------------------------------
  // TEST 1: SignalScorePill Rendering (SCORED, EXCLUDED, UNSCORED)
  // -------------------------------------------------------------------------
  {
    const scoredHtml = renderToStaticMarkup(
      React.createElement(SignalScorePill, { summary: hydratedScored, compact: true })
    );
    assert.ok(scoredHtml.includes('data-testid="signal-score-pill"'));
    assert.ok(scoredHtml.includes(`${scoredResult.totalScore}`));
    assert.ok(scoredHtml.includes('Moderate'));
    assert.ok(scoredHtml.includes('Med. conf.'));
    assert.ok(scoredHtml.includes('Stale Code Feed'));

    const excludedHtml = renderToStaticMarkup(
      React.createElement(SignalScorePill, { summary: hydratedExcluded, compact: true })
    );
    assert.ok(excludedHtml.includes('data-testid="signal-score-pill-excluded"'));
    assert.ok(excludedHtml.includes('Not Ranked'));
    assert.ok(!excludedHtml.includes('/100'), 'Excluded pill must never show /100');
    assert.ok(!excludedHtml.includes('>0<'), 'Excluded pill must never display misleading 0');

    const unscoredHtml = renderToStaticMarkup(
      React.createElement(SignalScorePill, { summary: hydratedUnscored, compact: true })
    );
    assert.ok(unscoredHtml.includes('data-testid="signal-score-pill-unavailable"'));
    assert.ok(unscoredHtml.includes('Score Unavailable'));
    assert.ok(!unscoredHtml.includes('/100'), 'Unscored pill must never show /100');

    passed++;
    console.log('✔ PASS 1: SignalScorePill accurately renders SCORED, Not Ranked, and Score Unavailable states');
  }

  // -------------------------------------------------------------------------
  // TEST 2: OpportunityScoreCard Rendering (All 9 Required Detail Elements)
  // -------------------------------------------------------------------------
  {
    const cardHtml = renderToStaticMarkup(
      React.createElement(OpportunityScoreCard, { summary: hydratedScored })
    );

    // 1. Numeric score & tier
    assert.ok(cardHtml.includes('data-testid="opportunity-score-value"'));
    assert.ok(cardHtml.includes(`>${scoredResult.totalScore}<`));
    assert.ok(cardHtml.includes('Moderate Signal Cluster'));
    // 2. Engine version 2.0.0
    assert.ok(cardHtml.includes(`Engine v${SCORING_CONFIG_V2.scoreVersion}`));
    // 3. Last calculated timestamp
    assert.ok(cardHtml.includes('Calculated'));
    assert.ok(cardHtml.includes('UTC'));
    // 4. Separate Data Completeness & Source Freshness indicators
    assert.ok(cardHtml.includes('data-testid="opportunity-score-completeness"'));
    assert.ok(cardHtml.includes('Data Completeness'));
    assert.ok(cardHtml.includes('data-testid="opportunity-score-freshness"'));
    assert.ok(cardHtml.includes('Source Freshness'));
    assert.ok(cardHtml.includes('Capped by source freshness'));
    // 5. Five-category breakdown (45 / 20 / 16 / 9 / 10)
    assert.ok(cardHtml.includes('Code Enforcement'));
    assert.ok(cardHtml.includes('Historical Tax Sale'));
    assert.ok(cardHtml.includes('Ownership &amp; Tenure'));
    assert.ok(cardHtml.includes('Authoritative Recency'));
    assert.ok(cardHtml.includes('Independent Convergence'));
    assert.ok(cardHtml.includes('/ 45'));
    assert.ok(cardHtml.includes('/ 20'));
    assert.ok(cardHtml.includes('/ 16'));
    assert.ok(cardHtml.includes('/ 9'));
    assert.ok(cardHtml.includes('/ 10'));
    // 6. Itemized "Why This Score?" evidence with case IDs, sources & separated dates
    assert.ok(cardHtml.includes('Why This Score?'));
    assert.ok(cardHtml.includes('CASE-25-00112'));
    assert.ok(cardHtml.includes('Same-case capped'));
    assert.ok(cardHtml.includes('Publisher Updated:'));
    assert.ok(cardHtml.includes('Retrieved:'));
    // 7. Excluded records contributing 0 points (closed, quarantined, 311)
    assert.ok(cardHtml.includes('Excluded Records Contributing 0 Points'));
    assert.ok(cardHtml.includes('CASE-22-00999'));
    assert.ok(cardHtml.includes('CASE-24-00372'));
    assert.ok(cardHtml.includes('SR-2026-88412'));
    assert.ok(cardHtml.includes('0 pts'));
    // 8 & 9. Confidence explanation & neutral disclaimer
    assert.ok(cardHtml.includes('data-testid="opportunity-score-disclaimer"'));
    assert.ok(cardHtml.includes('not an appraisal'));

    // Excluded card shows Not Ranked and eligibility reasons without misleading 0/100
    const excludedCardHtml = renderToStaticMarkup(
      React.createElement(OpportunityScoreCard, { summary: hydratedExcluded })
    );
    assert.ok(excludedCardHtml.includes('data-testid="opportunity-score-excluded-badge"'));
    assert.ok(excludedCardHtml.includes('Not Ranked'));
    assert.ok(!excludedCardHtml.includes('/ 100'));

    // Unscored card fails closed to Score Unavailable
    const unscoredCardHtml = renderToStaticMarkup(
      React.createElement(OpportunityScoreCard, { summary: hydratedUnscored })
    );
    assert.ok(unscoredCardHtml.includes('data-testid="opportunity-score-unavailable-badge"'));
    assert.ok(unscoredCardHtml.includes('Score Unavailable'));
    assert.ok(!unscoredCardHtml.includes('/ 100'));

    passed++;
    console.log('✔ PASS 2: OpportunityScoreCard renders all 9 required explainability elements and fail-closed states');
  }

  // -------------------------------------------------------------------------
  // TEST 3: Directory scoreTier Filter, URL Builder, Active Chips & Strict Parsing
  // -------------------------------------------------------------------------
  {
    assert.ok(ALL_DISCOVERY_FILTER_KEYS.includes('scoreTier'));
    assert.equal(SCORE_TIER_FILTER_OPTIONS.length, 3);
    assert.ok(
      DISCOVERY_SORT_OPTIONS.some(
        (o) => o.value === 'score_desc' && o.label === 'Highest Signal Score'
      )
    );

    const extracted = extractDiscoveryParamsFromSearchParams(
      new URLSearchParams('scoreTier=MODERATE_PLUS&sortBy=score_desc&zip=68111')
    );
    assert.equal(extracted.scoreTier, 'MODERATE_PLUS');
    assert.equal(extracted.sortBy, 'score_desc');

    const parsedStrict = parseDiscoveryFilterParams(extracted, { strict: true });
    assert.equal(parsedStrict.filters.scoreTier, 'MODERATE_PLUS');
    assert.equal(parsedStrict.filters.sortBy, 'score_desc');

    assert.throws(
      () => parseDiscoveryFilterParams({ scoreTier: 'INVALID_TIER' }, { strict: true }),
      /Invalid scoreTier/
    );

    const chips = buildActiveFilterChips({ scoreTier: 'MODERATE_PLUS' });
    assert.equal(chips.length, 1);
    assert.equal(chips[0].id, 'scoreTier');
    assert.ok(chips[0].label.includes('Moderate or Higher (30+)'));
    assert.equal(countActiveDrawerFilters({ scoreTier: 'MILD_PLUS' }), 1);

    const url = buildDiscoveryUrl({ scoreTier: 'HIGH', sortBy: 'score_desc' });
    assert.ok(url.includes('scoreTier=HIGH'));
    assert.ok(url.includes('sortBy=score_desc'));

    passed++;
    console.log('✔ PASS 3: Directory scoreTier filter, chips, URL preservation, and strict export validation verified');
  }

  // -------------------------------------------------------------------------
  // TEST 4: Bucketed score_desc Cross-Bucket Ordering (Bucket 0 -> Bucket 1 -> Bucket 2)
  // -------------------------------------------------------------------------
  {
    const zeroResult = calculateOpportunityScoreV2({
      property: { parcelId: '0100000001', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { absenteeStatus: 'OWNER_OCCUPIED_ESTIMATED', outOfStateStatus: 'IN_STATE' },
      assessmentSnapshot: {
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2025-01-01T00:00:00.000Z',
      },
      referenceDate: REF_DATE,
    });
    const zeroRow = buildPropertyScorePersistenceRow(zeroResult);
    const posRow = buildPropertyScorePersistenceRow(scoredResult);
    const exclRow = buildPropertyScorePersistenceRow(excludedResult);

    // Simulate a page spanning across Bucket 0 (1 row), Bucket 1 (1 row), and Bucket 2 (1 row)
    const mockDb = {
      $queryRaw: async (sql: any) => {
        const text = sql.strings.join('?');
        if (text.includes('COUNT(*)')) {
          if (text.includes('p."opportunityScore" > 0')) return [{ total: BigInt(1) }];
          if (text.includes('p."opportunityScore" = 0')) return [{ total: BigInt(1) }];
          return [{ total: BigInt(3) }];
        }
        if (text.includes('p."opportunityScore" > 0')) return [{ id: 'p-pos' }];
        if (text.includes('p."opportunityScore" = 0')) return [{ id: 'p-zero' }];
        if (text.includes('NOT COALESCE(')) return [{ id: 'p-excl' }];
        return [];
      },
      property: {
        findMany: async () => [
          // Intentionally shuffled DB return order to verify strict bucket ordering restoration
          {
            id: 'p-excl',
            parcelId: '0105440004',
            address: '20500 WEST MAPLE RD',
            hasAuthoritativeAddress: true,
            city: 'Omaha',
            state: 'NE',
            zip: '68130',
            propertyType: 'TAX_EXEMPT',
            countyClass: 'E',
            dcaAccountType: 'Ex Religious',
            yearBuilt: null,
            squareFeet: null,
            lotSizeSqFt: null,
            condition: null,
            quality: null,
            latitude: null,
            longitude: null,
            municipalJurisdiction: 'INSIDE_OMAHA',
            assessorUrl: null,
            treasurerUrl: null,
            ...exclRow,
            taxLienRecords: [],
            hotlineReports: [],
            codeViolations: [],
            ownershipRecords: [],
            sourceRecords: [],
          },
          {
            id: 'p-zero',
            parcelId: '0100000001',
            address: '100 ZERO ST',
            hasAuthoritativeAddress: true,
            city: 'Omaha',
            state: 'NE',
            zip: '68102',
            propertyType: 'RESIDENTIAL',
            countyClass: 'R',
            dcaAccountType: 'Residential',
            yearBuilt: 2010,
            squareFeet: 1800,
            lotSizeSqFt: BigInt(6000),
            condition: null,
            quality: null,
            latitude: null,
            longitude: null,
            municipalJurisdiction: 'INSIDE_OMAHA',
            assessorUrl: null,
            treasurerUrl: null,
            ...zeroRow,
            taxLienRecords: [],
            hotlineReports: [],
            codeViolations: [],
            ownershipRecords: [],
            sourceRecords: [],
          },
          {
            id: 'p-pos',
            parcelId: '1628010000',
            address: '4114 N 48 ST',
            hasAuthoritativeAddress: true,
            city: 'Omaha',
            state: 'NE',
            zip: '68104',
            propertyType: 'RESIDENTIAL',
            countyClass: 'R',
            dcaAccountType: 'Residential',
            yearBuilt: 1925,
            squareFeet: 1100,
            lotSizeSqFt: BigInt(5000),
            condition: null,
            quality: null,
            latitude: null,
            longitude: null,
            municipalJurisdiction: 'INSIDE_OMAHA',
            assessorUrl: null,
            treasurerUrl: null,
            ...posRow,
            taxLienRecords: [],
            hotlineReports: [],
            codeViolations: [],
            ownershipRecords: [],
            sourceRecords: [],
          },
        ],
      },
      ingestionRun: { findFirst: async () => null },
      parcelAssessmentSnapshot: { findMany: async () => [] },
    } as unknown as PrismaClient;

    const res = await listEligibleProperties({ sortBy: 'score_desc' }, { page: 1, pageSize: 25 }, mockDb);
    assert.equal(res.meta.totalRecords, 3);
    assert.deepEqual(
      res.properties.map((p) => p.id),
      ['p-pos', 'p-zero', 'p-excl'],
      'Bucketed score_desc must order positive scored -> genuine 0/100 -> excluded/invalid'
    );
    assert.equal(res.properties[0].opportunityScoreSummary?.status, 'SCORED');
    assert.equal(res.properties[1].opportunityScoreSummary?.status, 'SCORED');
    assert.equal(res.properties[1].opportunityScoreSummary?.score, 0);
    assert.equal(res.properties[2].opportunityScoreSummary?.status, 'EXCLUDED_NON_INVESTABLE');
    assert.equal(res.properties[2].opportunityScoreSummary?.score, null);

    passed++;
    console.log('✔ PASS 4: Bucketed score_desc cross-bucket ordering (Positive -> Genuine 0 -> Excluded) verified');
  }

  // -------------------------------------------------------------------------
  // TEST 5: Saved Properties Hydration, CSV Schema Invariance & Disabled Admin Route
  // -------------------------------------------------------------------------
  {
    const posRow = buildPropertyScorePersistenceRow(scoredResult);
    const savedMockDb = {
      savedProperty: {
        findMany: async (args: any) => {
          if (args.select?.status && !args.include) {
            return [{ status: 'RESEARCHING' }];
          }
          return [
            {
              id: 'sp-1',
              userId: 'user-abc',
              propertyId: 'prop-1',
              status: 'RESEARCHING',
              priority: 'HIGH',
              createdAt: REF_DATE,
              updatedAt: REF_DATE,
              property: {
                id: 'prop-1',
                parcelId: '1628010000',
                address: '4114 N 48 ST',
                hasAuthoritativeAddress: true,
                city: 'Omaha',
                state: 'NE',
                zip: '68104',
                propertyType: 'RESIDENTIAL',
                yearBuilt: 1925,
                squareFeet: 1100,
                ...posRow,
                ownershipRecords: [{ ownerName: 'PUBLIC RECORD OWNER' }],
              },
            },
          ];
        },
        count: async () => 1,
      },
      parcelAssessmentSnapshot: { findMany: async () => [] },
      propertyNote: { findMany: async () => [] },
    } as unknown as PrismaClient;

    const savedRes = await listSavedPropertiesForUser('user-abc', {}, savedMockDb);
    assert.equal(savedRes.items.length, 1);
    assert.equal(savedRes.items[0].property.opportunityScoreSummary?.status, 'SCORED');
    assert.equal(savedRes.items[0].property.opportunityScoreSummary?.score, scoredResult.totalScore);

    // CSV column schemas strictly preserved (27 public / 19 saved)
    assert.equal(PUBLIC_PROPERTY_CSV_COLUMNS.length, 27);
    assert.equal(SAVED_PROPERTY_CSV_COLUMNS.length, 19);

    // /api/admin/recalculate remains strictly HTTP 501 FEATURE_DISABLED
    const recalcRes = await adminRecalculatePost();
    assert.equal(recalcRes.status, 501);
    const recalcJson = await recalcRes.json();
    assert.equal(recalcJson.code, 'FEATURE_DISABLED');

    passed++;
    console.log('✔ PASS 5: Saved properties score hydration, 27/19 CSV invariance, and HTTP 501 admin route verified');
  }

  // -------------------------------------------------------------------------
  // TEST 6: Exhaustive Multi-Page Bucketed Pagination (Buckets 0, 1, 2)
  //         Zero duplicates, zero missing, exact tie-breaking, exact counts
  // -------------------------------------------------------------------------
  {
    type SimRow = {
      id: string;
      parcelId: string;
      address: string;
      municipalJurisdiction: 'INSIDE_OMAHA' | 'OUTSIDE_OMAHA' | 'UNASSIGNED';
      propertyType: string;
      opportunityScore: number;
      dataConfidence: string;
      scoreBreakdownJson: unknown;
      lastScoredAt: Date | null;
    };

    const makeValidScoreRow = (
      id: string,
      parcelId: string,
      address: string,
      score: number,
      municipalJurisdiction: 'INSIDE_OMAHA' | 'OUTSIDE_OMAHA' = 'INSIDE_OMAHA'
    ): SimRow => {
      const base = calculateOpportunityScoreV2({
        property: { parcelId, address, municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
        ownership: { absenteeStatus: 'OWNER_OCCUPIED_ESTIMATED', outOfStateStatus: 'IN_STATE' },
        assessmentSnapshot: {
          valuationState: 'ASSESSED_POSITIVE',
          transferDateStatus: 'VALID',
          recordedTransferDate: '2025-01-01T00:00:00.000Z',
        },
        referenceDate: REF_DATE,
      });
      const persisted = buildPropertyScorePersistenceRow(base);
      const tier =
        score >= 50
          ? 'HIGH_SIGNAL_CLUSTER'
          : score >= 30
          ? 'MODERATE_SIGNAL_CLUSTER'
          : score >= 15
          ? 'MILD_SIGNAL_CLUSTER'
          : 'LOW_CONTEXT_ONLY';
      return {
        id,
        parcelId,
        address,
        municipalJurisdiction,
        propertyType: 'RESIDENTIAL',
        opportunityScore: score,
        dataConfidence: persisted.dataConfidence,
        scoreBreakdownJson: {
          ...persisted.scoreBreakdownJson,
          score,
          tier,
        },
        lastScoredAt: persisted.lastScoredAt,
      };
    };

    const excludedPersisted = buildPropertyScorePersistenceRow(excludedResult);
    const validSampleRow = makeValidScoreRow('tmp', '0000000000', 'TMP', 25);

    // Build a comprehensive 17-row synthetic corpus containing:
    // - 5 valid Bucket 0 rows (including identical score + identical parcelId tie-breakers)
    // - 4 valid Bucket 1 rows (genuine 0/100 eligible)
    // - 6 Bucket 2 rows (EXCLUDED_NON_INVESTABLE, unscored null, malformed string JSON,
    //                    legacy array JSON, version-mismatched 1.9.0, scalar/JSON mismatch, out-of-range >100)
    // - 2 non-Omaha rows (OUTSIDE_OMAHA high score + UNASSIGNED) that MUST NEVER appear
    const fullCorpus: SimRow[] = [
      // Bucket 0 (valid positive scores, intentionally unsorted)
      makeValidScoreRow('b0-score30-pinB', '0200000002', '200 MAPLE ST', 30),
      makeValidScoreRow('b0-score48-pinA', '0100000001', '100 MAPLE ST', 48),
      makeValidScoreRow('b0-score30-pinA-id2', '0100000005', '105 OAK ST', 30),
      makeValidScoreRow('b0-score30-pinA-id1', '0100000005', '105 OAK ST', 30),
      makeValidScoreRow('b0-score12-pinC', '0300000003', '300 PINE ST', 12),
      // Bucket 1 (valid genuine 0/100 eligible)
      makeValidScoreRow('b1-zero-pinD', '0400000004', '400 MAPLE ST', 0),
      makeValidScoreRow('b1-zero-pinA', '0050000001', '50 ELM ST', 0),
      makeValidScoreRow('b1-zero-pinB-id2', '0150000002', '150 MAPLE ST', 0),
      makeValidScoreRow('b1-zero-pinB-id1', '0150000002', '150 MAPLE ST', 0),
      // Bucket 2 (excluded, unscored, malformed, version-mismatched, column-mismatched, >100)
      {
        id: 'b2-excluded-exempt',
        parcelId: '0010000001',
        address: '10 MAPLE CHURCH RD',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'TAX_EXEMPT',
        opportunityScore: excludedPersisted.opportunityScore,
        dataConfidence: excludedPersisted.dataConfidence,
        scoreBreakdownJson: excludedPersisted.scoreBreakdownJson,
        lastScoredAt: excludedPersisted.lastScoredAt,
      },
      {
        id: 'b2-unscored-null',
        parcelId: '0020000002',
        address: '20 UNSCORED MAPLE ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        opportunityScore: 0,
        dataConfidence: 'MEDIUM',
        scoreBreakdownJson: null,
        lastScoredAt: null,
      },
      {
        id: 'b2-malformed-string',
        parcelId: '0030000003',
        address: '30 CORRUPT ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        opportunityScore: 65,
        dataConfidence: 'HIGH',
        scoreBreakdownJson: 'corrupt-non-object',
        lastScoredAt: REF_DATE,
      },
      {
        id: 'b2-legacy-array',
        parcelId: '0040000004',
        address: '40 LEGACY V1 ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        opportunityScore: 70,
        dataConfidence: 'HIGH',
        scoreBreakdownJson: [{ ruleId: 'OLD_V1', points: 70 }],
        lastScoredAt: REF_DATE,
      },
      {
        id: 'b2-version-mismatch',
        parcelId: '0060000006',
        address: '60 OLD VERSION ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        opportunityScore: 40,
        dataConfidence: 'HIGH',
        scoreBreakdownJson: {
          ...(validSampleRow.scoreBreakdownJson as Record<string, unknown>),
          scoreVersion: '1.9.0',
          score: 40,
        },
        lastScoredAt: REF_DATE,
      },
      {
        id: 'b2-score-desync',
        parcelId: '0070000007',
        address: '70 DESYNC MAPLE ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        opportunityScore: 80,
        dataConfidence: 'HIGH',
        scoreBreakdownJson: {
          ...(validSampleRow.scoreBreakdownJson as Record<string, unknown>),
          score: 10,
        },
        lastScoredAt: REF_DATE,
      },
      {
        id: 'b2-out-of-range-105',
        parcelId: '0080000008',
        address: '80 OVERCAP ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        opportunityScore: 105,
        dataConfidence: 'HIGH',
        scoreBreakdownJson: {
          ...(validSampleRow.scoreBreakdownJson as Record<string, unknown>),
          score: 105,
        },
        lastScoredAt: REF_DATE,
      },
      // Non-Omaha rows (MUST be excluded by municipalJurisdiction = 'INSIDE_OMAHA')
      makeValidScoreRow('outside-omaha-high', '0001000001', '1 MAPLE OUTSIDE RD', 95, 'OUTSIDE_OMAHA'),
      {
        id: 'unassigned-jurisdiction',
        parcelId: '0002000002',
        address: '2 MAPLE UNASSIGNED RD',
        municipalJurisdiction: 'UNASSIGNED',
        propertyType: 'RESIDENTIAL',
        opportunityScore: 90,
        dataConfidence: 'HIGH',
        scoreBreakdownJson: validSampleRow.scoreBreakdownJson,
        lastScoredAt: REF_DATE,
      },
    ];

    const isSqlValidV2 = (row: SimRow): boolean => {
      if (!row.lastScoredAt) return false;
      if (row.opportunityScore < 0 || row.opportunityScore > SCORING_CONFIG_V2.maxScore) return false;
      const jb = row.scoreBreakdownJson;
      if (!jb || typeof jb !== 'object' || Array.isArray(jb)) return false;
      const rec = jb as Record<string, unknown>;
      return (
        rec.schemaVersion === 2 &&
        rec.scoreVersion === SCORING_CONFIG_V2.scoreVersion &&
        rec.eligibilityStatus === 'ELIGIBLE' &&
        rec.score === row.opportunityScore
      );
    };

    const createSimulatedDb = (rows: SimRow[]) => {
      const toPrismaRow = (r: SimRow) => ({
        ...r,
        hasAuthoritativeAddress: true,
        city: 'Omaha',
        state: 'NE',
        zip: '68104',
        countyClass: r.propertyType === 'TAX_EXEMPT' ? 'E' : 'R',
        dcaAccountType: r.propertyType === 'TAX_EXEMPT' ? 'Ex Religious' : 'Residential',
        yearBuilt: 1950,
        squareFeet: 1200,
        lotSizeSqFt: BigInt(5000),
        condition: null,
        quality: null,
        latitude: null,
        longitude: null,
        assessorUrl: null,
        treasurerUrl: null,
        taxLienRecords: [],
        hotlineReports: [],
        codeViolations: [],
        ownershipRecords: [],
        sourceRecords: [],
      });

      return {
        $queryRaw: async (sql: { strings: readonly string[]; values: readonly unknown[] }) => {
          const text = sql.strings.join('?');
          const vals = sql.values;

          // Strictly mirror SQL WHERE predicates emitted by buildSnapshotSortSqlQueries & buildBucketedScoreSortSqlQueries
          let filtered = rows.filter((r) => r.municipalJurisdiction === 'INSIDE_OMAHA');

          // Keyword ILIKE filter
          const ilikeIdx = text.indexOf('p."parcelId" ILIKE ?');
          if (ilikeIdx !== -1) {
            const pattern = vals.find(
              (v): v is string => typeof v === 'string' && v.startsWith('%') && v.endsWith('%')
            );
            if (pattern) {
              const needle = pattern.slice(1, -1).toLowerCase();
              filtered = filtered.filter(
                (r) =>
                  r.parcelId.toLowerCase().includes(needle) ||
                  r.address.toLowerCase().includes(needle)
              );
            }
          }

          // PropertyType filter
          if (text.includes('p."propertyType" = ?')) {
            const propType = vals.find(
              (v): v is string =>
                typeof v === 'string' && (v === 'RESIDENTIAL' || v === 'TAX_EXEMPT')
            );
            if (propType) {
              filtered = filtered.filter((r) => r.propertyType === propType);
            }
          }

          // scoreTier minScore filter (`p."opportunityScore" >= ?`)
          if (text.includes('p."opportunityScore" >= ?')) {
            const minScore = vals.find(
              (v): v is number => typeof v === 'number' && (v === 50 || v === 30 || v === 15)
            );
            if (minScore !== undefined) {
              filtered = filtered.filter(
                (r) => isSqlValidV2(r) && r.opportunityScore >= minScore
              );
            }
          }

          // Bucket-specific predicates
          const isBucket0 = text.includes('AND p."opportunityScore" > 0');
          const isBucket1 = text.includes('AND p."opportunityScore" = 0');
          const isBucket2 = text.includes('AND NOT COALESCE(');

          if (isBucket0) {
            filtered = filtered.filter((r) => isSqlValidV2(r) && r.opportunityScore > 0);
          } else if (isBucket1) {
            filtered = filtered.filter((r) => isSqlValidV2(r) && r.opportunityScore === 0);
          } else if (isBucket2) {
            filtered = filtered.filter((r) => !isSqlValidV2(r));
          }

          if (text.includes('SELECT COUNT(*)::bigint AS total')) {
            return [{ total: BigInt(filtered.length) }];
          }

          // Deterministic SQL ORDER BY
          const sorted = [...filtered].sort((a, b) => {
            if (isBucket0 || text.includes('ORDER BY p."opportunityScore" DESC')) {
              if (b.opportunityScore !== a.opportunityScore) {
                return b.opportunityScore - a.opportunityScore;
              }
            }
            if (a.parcelId !== b.parcelId) return a.parcelId.localeCompare(b.parcelId);
            return a.id.localeCompare(b.id);
          });

          // Last two values in ID queries are always LIMIT (take) and OFFSET (skip)
          const limit = Number(vals[vals.length - 2]);
          const offset = Number(vals[vals.length - 1]);
          return sorted.slice(offset, offset + limit).map((r) => ({ id: r.id }));
        },
        property: {
          findMany: async (args: { where: { id: { in: string[] } } }) => {
            const idSet = new Set(args.where.id.in);
            // Reverse order deliberately so repository order restoration is tested every page
            return rows
              .filter((r) => idSet.has(r.id))
              .reverse()
              .map(toPrismaRow);
          },
        },
        ingestionRun: { findFirst: async () => null },
        parcelAssessmentSnapshot: { findMany: async () => [] },
      } as unknown as PrismaClient;
    };

    const computeGroundTruthOrder = (rows: SimRow[]): string[] => {
      const bucketRank = (r: SimRow) => {
        if (!isSqlValidV2(r)) return 2;
        return r.opportunityScore > 0 ? 0 : 1;
      };
      return [...rows]
        .sort((a, b) => {
          const br = bucketRank(a) - bucketRank(b);
          if (br !== 0) return br;
          if (bucketRank(a) === 0 && b.opportunityScore !== a.opportunityScore) {
            return b.opportunityScore - a.opportunityScore;
          }
          if (a.parcelId !== b.parcelId) return a.parcelId.localeCompare(b.parcelId);
          return a.id.localeCompare(b.id);
        })
        .map((r) => r.id);
    };

    const expectedAllOmahaOrder = computeGroundTruthOrder(
      fullCorpus.filter((r) => r.municipalJurisdiction === 'INSIDE_OMAHA')
    );
    assert.equal(expectedAllOmahaOrder.length, 16, '16 INSIDE_OMAHA rows (2 non-Omaha excluded)');

    // 6A. Exhaustively paginate across all pages for pageSize = 3, 4, 5, 7, 25
    const simDb = createSimulatedDb(fullCorpus);
    for (const pageSize of [3, 4, 5, 7, 25]) {
      const expectedTotalPages = Math.ceil(expectedAllOmahaOrder.length / pageSize);
      const collectedIds: string[] = [];

      for (let p = 1; p <= expectedTotalPages; p++) {
        const res = await listEligibleProperties({ sortBy: 'score_desc' }, { page: p, pageSize }, simDb);
        assert.equal(res.meta.totalRecords, expectedAllOmahaOrder.length);
        assert.equal(res.meta.totalPages, expectedTotalPages);
        assert.equal(res.meta.hasPreviousPage, p > 1);
        assert.equal(res.meta.hasNextPage, p < expectedTotalPages);

        // Verify all Bucket 2 malformed/version-mismatched/missing/desynced rows hydrate fail-closed
        for (const prop of res.properties) {
          if (prop.id.startsWith('b2-excluded')) {
            assert.equal(prop.opportunityScoreSummary?.status, 'EXCLUDED_NON_INVESTABLE');
            assert.equal(prop.opportunityScoreSummary?.score, null);
          } else if (prop.id.startsWith('b2-')) {
            assert.equal(
              prop.opportunityScoreSummary?.status,
              'UNSCORED',
              `${prop.id} must fail closed to UNSCORED`
            );
            assert.equal(prop.opportunityScoreSummary?.score, null);
          } else if (prop.id.startsWith('b1-')) {
            assert.equal(prop.opportunityScoreSummary?.status, 'SCORED');
            assert.equal(prop.opportunityScoreSummary?.score, 0);
          } else if (prop.id.startsWith('b0-')) {
            assert.equal(prop.opportunityScoreSummary?.status, 'SCORED');
            assert.ok((prop.opportunityScoreSummary?.score ?? 0) > 0);
          }
        }

        collectedIds.push(...res.properties.map((x) => x.id));
      }

      // Past-the-end page returns [] with consistent totalRecords/totalPages
      const beyondEnd = await listEligibleProperties(
        { sortBy: 'score_desc' },
        { page: expectedTotalPages + 1, pageSize },
        simDb
      );
      assert.equal(beyondEnd.properties.length, 0);
      assert.equal(beyondEnd.meta.totalRecords, expectedAllOmahaOrder.length);

      // Zero duplicates, zero missing, exact tie-breaker order
      assert.equal(new Set(collectedIds).size, collectedIds.length, `No duplicates for pageSize=${pageSize}`);
      assert.deepEqual(
        collectedIds,
        expectedAllOmahaOrder,
        `Exact cross-bucket order mismatch for pageSize=${pageSize}`
      );
    }

    // 6B. Empty-bucket & undersized-bucket scenarios
    //   - Bucket 1 empty (Bucket 0 -> Bucket 2 directly across a single page boundary)
    const noBucket1Rows = fullCorpus.filter((r) => !r.id.startsWith('b1-'));
    const noB1Db = createSimulatedDb(noBucket1Rows);
    const expectedNoB1 = computeGroundTruthOrder(
      noBucket1Rows.filter((r) => r.municipalJurisdiction === 'INSIDE_OMAHA')
    );
    const collectedNoB1: string[] = [];
    for (let p = 1; p <= Math.ceil(expectedNoB1.length / 4); p++) {
      const r = await listEligibleProperties({ sortBy: 'score_desc' }, { page: p, pageSize: 4 }, noB1Db);
      collectedNoB1.push(...r.properties.map((x) => x.id));
    }
    assert.deepEqual(collectedNoB1, expectedNoB1, 'Direct Bucket 0 -> Bucket 2 pagination when Bucket 1 is empty');

    //   - Bucket 0 empty (only Bucket 1 + Bucket 2)
    const noBucket0Rows = fullCorpus.filter((r) => !r.id.startsWith('b0-'));
    const noB0Db = createSimulatedDb(noBucket0Rows);
    const expectedNoB0 = computeGroundTruthOrder(
      noBucket0Rows.filter((r) => r.municipalJurisdiction === 'INSIDE_OMAHA')
    );
    const collectedNoB0: string[] = [];
    for (let p = 1; p <= Math.ceil(expectedNoB0.length / 3); p++) {
      const r = await listEligibleProperties({ sortBy: 'score_desc' }, { page: p, pageSize: 3 }, noB0Db);
      collectedNoB0.push(...r.properties.map((x) => x.id));
    }
    assert.deepEqual(collectedNoB0, expectedNoB0, 'Bucket 1 -> Bucket 2 pagination when Bucket 0 is empty');

    //   - Bucket 0 & Bucket 1 BOTH empty (propertyType: 'TAX_EXEMPT' -> Bucket 2 only)
    const exemptOnly = await listEligibleProperties(
      { sortBy: 'score_desc', propertyType: 'TAX_EXEMPT' },
      { page: 1, pageSize: 10 },
      simDb
    );
    assert.equal(exemptOnly.meta.totalRecords, 1);
    assert.deepEqual(
      exemptOnly.properties.map((x) => x.id),
      ['b2-excluded-exempt']
    );

    //   - Single page spanning ALL THREE BUCKETS (2 in B0, 1 in B1, 2 in B2 with pageSize = 4)
    const tiny3BucketRows = [
      fullCorpus.find((r) => r.id === 'b0-score48-pinA')!,
      fullCorpus.find((r) => r.id === 'b0-score12-pinC')!,
      fullCorpus.find((r) => r.id === 'b1-zero-pinA')!,
      fullCorpus.find((r) => r.id === 'b2-excluded-exempt')!,
      fullCorpus.find((r) => r.id === 'b2-unscored-null')!,
    ];
    const tinyDb = createSimulatedDb(tiny3BucketRows);
    const tinyP1 = await listEligibleProperties({ sortBy: 'score_desc' }, { page: 1, pageSize: 4 }, tinyDb);
    const tinyP2 = await listEligibleProperties({ sortBy: 'score_desc' }, { page: 2, pageSize: 4 }, tinyDb);
    assert.deepEqual(
      [...tinyP1.properties, ...tinyP2.properties].map((x) => x.id),
      ['b0-score48-pinA', 'b0-score12-pinC', 'b1-zero-pinA', 'b2-excluded-exempt', 'b2-unscored-null']
    );

    // 6C. Combined filters: score_desc + keyword query ("MAPLE") + jurisdiction exclusion + scoreTier
    const expectedMaple = computeGroundTruthOrder(
      fullCorpus.filter(
        (r) => r.municipalJurisdiction === 'INSIDE_OMAHA' && r.address.includes('MAPLE')
      )
    );
    const mapleCollected: string[] = [];
    for (let p = 1; p <= Math.ceil(expectedMaple.length / 2); p++) {
      const r = await listEligibleProperties(
        { sortBy: 'score_desc', query: 'MAPLE' },
        { page: p, pageSize: 2 },
        simDb
      );
      assert.equal(r.meta.totalRecords, expectedMaple.length);
      mapleCollected.push(...r.properties.map((x) => x.id));
    }
    assert.deepEqual(mapleCollected, expectedMaple, 'score_desc + keyword query must exclude non-Omaha and order B0->B1->B2');

    //   - score_desc + scoreTier=MODERATE_PLUS (30+): strictly valid eligible >= 30, excludes B1/B2/low/non-Omaha
    const tierModP1 = await listEligibleProperties(
      { sortBy: 'score_desc', scoreTier: 'MODERATE_PLUS' },
      { page: 1, pageSize: 2 },
      simDb
    );
    const tierModP2 = await listEligibleProperties(
      { sortBy: 'score_desc', scoreTier: 'MODERATE_PLUS' },
      { page: 2, pageSize: 2 },
      simDb
    );
    assert.equal(tierModP1.meta.totalRecords, 4);
    assert.deepEqual(
      [...tierModP1.properties, ...tierModP2.properties].map((x) => x.id),
      ['b0-score48-pinA', 'b0-score30-pinA-id1', 'b0-score30-pinA-id2', 'b0-score30-pinB']
    );

    passed++;
    console.log(
      '✔ PASS 6: Exhaustive bucketed pagination verified across B0/B1/B2, empty buckets, malformed payloads, tie-breakers, and combined filters'
    );
  }

  // -------------------------------------------------------------------------
  // TEST 7: Compact Directory Score DTO (Phase 2C.3) vs Full Detail Breakdown
  // -------------------------------------------------------------------------
  {
    const compactScored = toCompactPropertyScoreSummaryV2(hydratedScored);
    const compactExcluded = toCompactPropertyScoreSummaryV2(hydratedExcluded);
    const compactUnscored = toCompactPropertyScoreSummaryV2(hydratedUnscored);

    // 7A. Compact DTO strips full breakdown/evidence payloads while preserving pill metadata
    assert.equal('breakdown' in compactScored, false, 'Compact scored DTO must omit breakdown');
    assert.equal('factors' in compactScored, false, 'Compact scored DTO must omit factors');
    assert.equal('excludedSignals' in compactScored, false, 'Compact scored DTO must omit excludedSignals');
    assert.equal('disclaimer' in compactScored, false, 'Compact scored DTO must omit disclaimer');
    assert.equal('breakdown' in compactExcluded, false, 'Compact excluded DTO must omit breakdown');
    assert.equal('breakdown' in compactUnscored, false, 'Compact unscored DTO must omit breakdown');

    const fullBytes = Buffer.byteLength(JSON.stringify(hydratedScored), 'utf8');
    const compactBytes = Buffer.byteLength(JSON.stringify(compactScored), 'utf8');
    assert.ok(
      compactBytes < fullBytes / 3,
      `Compact DTO (${compactBytes}B) must be dramatically smaller than full hydrated DTO (${fullBytes}B)`
    );

    // 7B. SignalScorePill renders byte-for-byte identical HTML for Compact vs Full DTO across all 3 states
    for (const [fullDto, compactDto, label] of [
      [hydratedScored, compactScored, 'SCORED'],
      [hydratedExcluded, compactExcluded, 'EXCLUDED_NON_INVESTABLE'],
      [hydratedUnscored, compactUnscored, 'UNSCORED'],
    ] as const) {
      const fullHtml = renderToStaticMarkup(
        React.createElement(SignalScorePill, { summary: fullDto, compact: true })
      );
      const compactHtml = renderToStaticMarkup(
        React.createElement(SignalScorePill, { summary: compactDto, compact: true })
      );
      assert.equal(
        compactHtml,
        fullHtml,
        `SignalScorePill HTML must be identical between Compact and Full DTO for ${label}`
      );
    }

    // 7C. Directory listEligibleProperties() returns compact DTO, while getEligiblePropertyById() preserves full breakdown
    const posRow = buildPropertyScorePersistenceRow(scoredResult);
    const mockRow = {
      id: 'prop-1628010000',
      parcelId: '1628010000',
      address: '4114 N 48 ST',
      hasAuthoritativeAddress: true,
      city: 'Omaha',
      state: 'NE',
      zip: '68104',
      propertyType: 'RESIDENTIAL',
      countyClass: 'R',
      dcaAccountType: 'Residential',
      yearBuilt: 1925,
      squareFeet: 1100,
      lotSizeSqFt: BigInt(5000),
      condition: null,
      quality: null,
      legalDescription: null,
      latitude: null,
      longitude: null,
      municipalJurisdiction: 'INSIDE_OMAHA',
      assessorUrl: null,
      treasurerUrl: null,
      ...posRow,
      taxLienRecords: [],
      hotlineReports: [],
      codeViolations: [],
      ownershipRecords: [],
      sourceRecords: [],
    };
    const dualMockDb = {
      property: {
        count: async () => 1,
        findMany: async () => [mockRow],
        findFirst: async () => mockRow,
      },
      ingestionRun: { findFirst: async () => null },
      parcelAssessmentSnapshot: {
        findMany: async () => [],
        findFirst: async () => null,
        count: async () => 0,
      },
    } as unknown as PrismaClient;

    const dirRes = await listEligibleProperties({}, { page: 1, pageSize: 25 }, dualMockDb);
    assert.equal(dirRes.properties.length, 1);
    assert.equal(dirRes.properties[0].opportunityScoreSummary?.status, 'SCORED');
    assert.equal(
      'breakdown' in (dirRes.properties[0].opportunityScoreSummary ?? {}),
      false,
      'listEligibleProperties() must return CompactPropertyScoreSummaryV2 without breakdown'
    );

    const detailRes = await getEligiblePropertyById('prop-1628010000', dualMockDb);
    assert.ok(detailRes, 'getEligiblePropertyById() must return detail DTO');
    assert.equal(detailRes.opportunityScoreSummary?.status, 'SCORED');
    if (detailRes.opportunityScoreSummary?.status === 'SCORED') {
      assert.ok(detailRes.opportunityScoreSummary.breakdown, 'Detail DTO must preserve full ScoreBreakdownV2');
      assert.ok(
        detailRes.opportunityScoreSummary.breakdown.factors.length > 0,
        'Detail DTO must preserve itemized factors'
      );
      assert.ok(
        detailRes.opportunityScoreSummary.breakdown.excludedSignals.length > 0,
        'Detail DTO must preserve excludedSignals'
      );
      assert.ok(
        detailRes.opportunityScoreSummary.breakdown.disclaimer.includes('not an appraisal'),
        'Detail DTO must preserve neutral disclaimer'
      );
    }

    // 7D. Saved properties list also strips full breakdown from opportunityScoreSummary
    const savedMockDb = {
      savedProperty: {
        findMany: async (args: any) => {
          if (args.select?.status && !args.include) return [{ status: 'NEW' }];
          return [
            {
              id: 'sp-compact-1',
              userId: 'user-compact',
              propertyId: 'prop-1628010000',
              status: 'NEW',
              priority: 'NORMAL',
              createdAt: REF_DATE,
              updatedAt: REF_DATE,
              property: {
                id: 'prop-1628010000',
                parcelId: '1628010000',
                address: '4114 N 48 ST',
                hasAuthoritativeAddress: true,
                city: 'Omaha',
                state: 'NE',
                zip: '68104',
                propertyType: 'RESIDENTIAL',
                yearBuilt: 1925,
                squareFeet: 1100,
                ...posRow,
                ownershipRecords: [],
              },
            },
          ];
        },
        count: async () => 1,
      },
      parcelAssessmentSnapshot: { findMany: async () => [] },
      propertyNote: { findMany: async () => [] },
    } as unknown as PrismaClient;

    const savedRes = await listSavedPropertiesForUser('user-compact', {}, savedMockDb);
    assert.equal(savedRes.items[0].property.opportunityScoreSummary?.status, 'SCORED');
    assert.equal(
      'breakdown' in (savedRes.items[0].property.opportunityScoreSummary ?? {}),
      false,
      'listSavedPropertiesForUser() must return CompactPropertyScoreSummaryV2 without breakdown'
    );

    passed++;
    console.log(
      `✔ PASS 7: Compact directory/saved DTO (${compactBytes}B vs ${fullBytes}B full), identical pill HTML, and full detail breakdown verified`
    );
  }

  console.log('\n========================================================================');
  console.log(`  ALL ${passed} STAGE 20B.4 PHASE 2C.2 UI & SORTING TESTS PASSED!`);
  console.log('========================================================================\n');
}

runPhase2C2Tests().catch((err) => {
  console.error('Phase 2C.2 test suite failed:', err);
  process.exit(1);
});
