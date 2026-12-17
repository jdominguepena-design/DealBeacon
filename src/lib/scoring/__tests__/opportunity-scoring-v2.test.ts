import assert from 'node:assert/strict';
import type { CodeEnforcementPublisherContext, CodeViolationDTO } from '@/types';
import {
  calculateConfidenceV2,
  calculateOpportunityScoreV2,
  evaluateParcelRankingEligibility,
  SCORING_CONFIG_V2,
  type OpportunityScoreV2Input,
  type ScoringConfigV2,
} from '../v2';

const REF_DATE = new Date('2026-12-16T00:00:00.000Z');

const STALE_OMAHA_PUBLISHER_CTX: CodeEnforcementPublisherContext = {
  sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
  latestRunId: 'cmx8l03fh0000vhm4psn0sq2j',
  lastObservedAt: '2026-12-04T06:07:12.128Z', // Fresh DealBeacon retrieval (12d ago)
  upstreamLayerLastEditAt: '2026-07-28T02:44:16.759Z', // Stale Omaha publisher (141d ago > 30d)
  upstreamMaxCaseUpdatedAt: '2026-07-27T15:45:48.000Z',
};

const FRESH_OMAHA_PUBLISHER_CTX: CodeEnforcementPublisherContext = {
  sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
  latestRunId: 'run-fresh-20261214',
  lastObservedAt: '2026-12-15T12:00:00.000Z',
  upstreamLayerLastEditAt: '2026-12-14T12:00:00.000Z', // 2 days old (CURRENT)
  upstreamMaxCaseUpdatedAt: '2026-12-14T10:00:00.000Z',
};

function makeViolation(overrides: Partial<CodeViolationDTO>): Partial<CodeViolationDTO> {
  return {
    id: overrides.id ?? 'cv-1',
    propertyId: overrides.propertyId ?? 'prop-1',
    caseNumber: overrides.caseNumber ?? 'CASE-26-00001',
    sourceName: overrides.sourceName ?? 'OMAHA_CODE_VIOLATIONS_ACTIVE',
    matchStatus: overrides.matchStatus ?? 'MATCHED_EXACT_PIN',
    enforcementStage: overrides.enforcementStage ?? 'ACTIVE_CONFIRMED_VIOLATION',
    statusCurrent: overrides.statusCurrent ?? 'In Violation',
    statusCurrentMapped: overrides.statusCurrentMapped ?? 'Active Violation',
    status: overrides.status ?? 'Active Violation',
    severity: overrides.severity ?? 'MEDIUM',
    violationType: overrides.violationType ?? 'HOUSING_CODE_INSPECTION',
    description: overrides.description ?? 'In Violation',
    isVacant: overrides.isVacant ?? false,
    hasDemoOrder: overrides.hasDemoOrder ?? false,
    openedDate: 'openedDate' in overrides ? overrides.openedDate : '2026-04-01T00:00:00.000Z',
    lastUpdatedSource:
      'lastUpdatedSource' in overrides ? overrides.lastUpdatedSource : '2026-07-20T00:00:00.000Z',
    latestSourceRecordId: overrides.latestSourceRecordId ?? 'sr-cv-1',
    activeFeedStatus: overrides.activeFeedStatus ?? 'PRESENT_IN_ACTIVE_FEED',
    lastSeenInActiveFeedAt:
      'lastSeenInActiveFeedAt' in overrides
        ? overrides.lastSeenInActiveFeedAt
        : '2026-12-04T06:07:12.128Z',
    createdAt: overrides.createdAt ?? '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function runOpportunityScoringV2Tests() {
  console.log('========================================================================');
  console.log('  STAGE 20B.4 PHASE 2A: OPPORTUNITY SCORING ENGINE V2 REGRESSION SUITE  ');
  console.log('========================================================================\n');

  let passed = 0;

  // -------------------------------------------------------------------------
  // TEST 1: Initial Calibration Parameters & Category Cap Bounds
  // -------------------------------------------------------------------------
  {
    const c = SCORING_CONFIG_V2.categories;
    assert.equal(c.CODE_ENFORCEMENT.maxPoints, 45);
    assert.equal(c.TAX_SALE_HISTORY.maxPoints, 20);
    assert.equal(c.OWNERSHIP_AND_TENURE.maxPoints, 16);
    assert.equal(c.SIGNAL_RECENCY.maxPoints, 9);
    assert.equal(c.SIGNAL_CONVERGENCE.maxPoints, 10);
    assert.equal(
      c.CODE_ENFORCEMENT.maxPoints +
        c.TAX_SALE_HISTORY.maxPoints +
        c.OWNERSHIP_AND_TENURE.maxPoints +
        c.SIGNAL_RECENCY.maxPoints +
        c.SIGNAL_CONVERGENCE.maxPoints,
      100,
      'Approved category caps must sum to exactly 100'
    );
    assert.equal(c.TAX_SALE_HISTORY.nominalCertificateThresholdDollars, 100);
    assert.equal(SCORING_CONFIG_V2.tiers.highSignalMinScore, 50);
    assert.equal(SCORING_CONFIG_V2.tiers.moderateSignalMinScore, 30);
    assert.equal(SCORING_CONFIG_V2.tiers.mildSignalMinScore, 15);
    assert.equal(c.TAX_SALE_HISTORY.rules.TAX_SALE_RECENT_ROLL.points, 14);

    // Extreme stacked distress must respect every category cap and 0-100 bound
    const extreme = calculateOpportunityScoreV2({
      property: {
        parcelId: '9999990001',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        dcaAccountType: 'Residential',
      },
      ownership: {
        id: 'own-ext',
        absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED',
        outOfStateStatus: 'OUT_OF_STATE',
        mailingState: 'AZ',
      },
      assessmentSnapshot: {
        id: 'snap-ext',
        valuationState: 'ASSESSED_POSITIVE',
        totalAssessedValue: 95000,
        transferDateStatus: 'VALID',
        recordedTransferDate: '2000-01-01T00:00:00.000Z',
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
      taxLiens: [
        {
          id: 'tl-1',
          sourceObjectId: 101,
          taxYear: '2024',
          amountCents: 450000,
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
        },
        {
          id: 'tl-2',
          sourceObjectId: 102,
          taxYear: '2023',
          amountCents: 380000,
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
        },
      ],
      codeViolations: [
        makeViolation({
          id: 'cv-ext-1',
          caseNumber: 'CASE-26-EXT1',
          severity: 'CRITICAL',
          hasDemoOrder: true,
          openedDate: '2026-10-01T00:00:00.000Z',
          lastUpdatedSource: '2026-12-10T00:00:00.000Z', // 6 days ago
        }),
        makeViolation({
          id: 'cv-ext-2',
          caseNumber: 'CASE-26-EXT2',
          severity: 'HIGH',
          isVacant: true,
          openedDate: '2026-11-01T00:00:00.000Z',
          lastUpdatedSource: '2026-12-12T00:00:00.000Z', // 4 days ago
        }),
      ],
      codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });

    // Code: +28 severe + +7 repeat + +12 separate vacancy = 47 -> clamped to 45
    assert.equal(extreme.categoryTotals.codeEnforcement, 45);
    // Tax: +14 recent + +4 multi-year = 18
    assert.equal(extreme.categoryTotals.taxSaleHistory, 18);
    // Ownership: +8 out-of-state + +6 long tenure = 14
    assert.equal(extreme.categoryTotals.ownershipAndTenure, 14);
    // Recency: 4d ago -> +9
    assert.equal(extreme.categoryTotals.signalRecency, 9);
    // Convergence: 3-way -> +10
    assert.equal(extreme.categoryTotals.signalConvergence, 10);
    // Total: 45 + 18 + 14 + 9 + 10 = 96 <= 100
    assert.equal(extreme.totalScore, 96);
    assert.equal(extreme.tier, 'HIGH_SIGNAL_CLUSTER');
    assert.equal(extreme.dataConfidence, 'HIGH');
    assert.equal(extreme.breakdown.confidence.cappedByFreshness, false);
    passed++;
    console.log('✔ PASS 1: Calibration caps (45/20/16/9/10 = 100) and extreme stacked bounds enforced');
  }

  // -------------------------------------------------------------------------
  // TEST 2: Omaha Municipal Boundary & Public/Exempt/Utility Parcel Gating
  // -------------------------------------------------------------------------
  {
    for (const badJurisdiction of [
      'OUTSIDE_OMAHA',
      'CROSSES_BOUNDARY',
      'UNRESOLVED',
      '',
      null,
      undefined,
    ]) {
      const res = calculateOpportunityScoreV2({
        property: {
          parcelId: '0100010000',
          municipalJurisdiction: badJurisdiction,
          propertyType: 'RESIDENTIAL',
        },
        codeViolations: [makeViolation({ hasDemoOrder: true, severity: 'CRITICAL' })],
        codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
        referenceDate: REF_DATE,
      });
      assert.equal(res.eligibilityStatus, 'EXCLUDED_OUTSIDE_OMAHA');
      assert.equal(res.totalScore, 0);
      assert.equal(res.tier, 'EXCLUDED_OUTSIDE_OMAHA');
      assert.equal(res.dataConfidence, 'NOT_APPLICABLE');
      assert.equal(res.breakdown.factors.length, 0);
    }

    const gatedCases: Array<{
      name: string;
      property: OpportunityScoreV2Input['property'];
      ownership?: OpportunityScoreV2Input['ownership'];
    }> = [
      {
        name: 'TAX_EXEMPT propertyType',
        property: { municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'TAX_EXEMPT' },
      },
      {
        name: 'UTILITY propertyType',
        property: { municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'UTILITY' },
      },
      {
        name: 'Douglas County class E',
        property: { municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'COMMERCIAL', countyClass: 'E' },
      },
      {
        name: 'Assessor Ex Government account type',
        property: { municipalJurisdiction: 'INSIDE_OMAHA', dcaAccountType: 'Ex Government' },
      },
      {
        name: 'Explicit GOVERNMENT_OR_PUBLIC ownerClassification',
        property: { municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'COMMERCIAL' },
        ownership: { ownerClassification: 'GOVERNMENT_OR_PUBLIC', absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED' },
      },
      {
        name: 'Public owner entity name (CITY OF OMAHA)',
        property: { municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
        ownership: { ownerName: 'CITY OF OMAHA', absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED' },
      },
    ];

    for (const tc of gatedCases) {
      const gate = evaluateParcelRankingEligibility(tc.property, tc.ownership);
      assert.equal(gate.status, 'EXCLUDED_NON_INVESTABLE', `${tc.name} must be gated`);
      assert.equal(gate.isEligibleForRanking, false);
      assert.ok(gate.reasons.length > 0);

      const res = calculateOpportunityScoreV2({
        property: tc.property,
        ownership: tc.ownership,
        codeViolations: [makeViolation({ hasDemoOrder: true })],
        referenceDate: REF_DATE,
      });
      assert.equal(res.totalScore, 0, `${tc.name} must score 0`);
      assert.equal(res.eligibilityStatus, 'EXCLUDED_NON_INVESTABLE');
      assert.equal(res.dataConfidence, 'NOT_APPLICABLE');
      assert.ok(
        res.breakdown.limitations.some((l) => l.includes('Public-record profile visibility is preserved')),
        'Gated breakdown must clarify public-record profile remains accessible'
      );
    }

    passed++;
    console.log('✔ PASS 2: Omaha boundary and public/exempt/utility ranking gates fail closed while preserving profile access');
  }

  // -------------------------------------------------------------------------
  // TEST 3: Seven Real Omaha Property Examples (from Phase 2 Proposal)
  //         Personal owner names strictly omitted.
  // -------------------------------------------------------------------------
  {
    // Example 1: 4954 N 35 ST (PIN 1135710000) — 3-Way Convergence
    const ex1 = calculateOpportunityScoreV2({
      property: {
        parcelId: '1135710000',
        address: '4954 N 35 ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        dcaAccountType: 'Residential',
        yearBuilt: 1914,
        squareFeet: 694,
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
        recordedTransferDate: '2019-12-26T00:00:00.000Z', // ~7 yrs (<10y => 0 pts)
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
      codeViolations: [
        makeViolation({
          id: 'cv-4954-1',
          caseNumber: 'CASE-21-00854',
          sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          openedDate: '2021-06-17T00:00:00.000Z',
          lastUpdatedSource: '2024-02-21T06:00:00.000Z',
          lastSeenInActiveFeedAt: null,
        }),
        makeViolation({
          id: 'cv-4954-2',
          caseNumber: 'CASE-24-03026',
          sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          openedDate: '2024-12-17T06:00:00.000Z',
          lastUpdatedSource: '2026-05-12T12:36:21.000Z', // 217d ago (>180d => 0 recency)
        }),
      ],
      taxLiens: [
        {
          id: 'tl-4954-1',
          sourceObjectId: 202401,
          taxYear: '2024',
          amountCents: 106200, // $1,062.00
          amountFormatted: '1062.00',
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
          lastObservedAt: '2026-10-13T18:00:00.000Z',
        },
      ],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.deepEqual(ex1.categoryTotals, {
      codeEnforcement: 15,
      taxSaleHistory: 14,
      ownershipAndTenure: 5,
      signalRecency: 0,
      signalConvergence: 10,
    });
    assert.equal(ex1.totalScore, 44);
    assert.equal(ex1.tier, 'MODERATE_SIGNAL_CLUSTER');
    assert.equal(ex1.breakdown.confidence.completeness.score, 100);
    assert.equal(ex1.breakdown.confidence.completeness.level, 'HIGH');
    assert.equal(ex1.dataConfidence, 'MEDIUM');
    assert.equal(ex1.breakdown.confidence.cappedByFreshness, true);
    assert.equal(ex1.breakdown.confidence.capReason, 'ACTIVE_CODE_PUBLISHER_STALE');

    // Example 2: 5413 N 37 ST (PIN 1325940002) — 3-Way Convergence + Unknown Absentee + Closed History
    const ex2 = calculateOpportunityScoreV2({
      property: {
        parcelId: '1325940002',
        address: '5413 N 37 ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        dcaAccountType: 'Residential',
        yearBuilt: null,
        squareFeet: null,
      },
      ownership: {
        id: 'own-1325940002',
        absenteeStatus: 'UNKNOWN',
        outOfStateStatus: 'IN_STATE',
      },
      assessmentSnapshot: {
        id: 'snap-1325940002',
        valuationState: 'ASSESSED_POSITIVE',
        totalAssessedValue: 7900,
        transferDateStatus: 'VALID',
        recordedTransferDate: '2010-12-21T00:00:00.000Z', // ~15.98 yrs (>=15y => +6)
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
      codeViolations: [
        makeViolation({
          id: 'cv-5413-1',
          caseNumber: 'CASE-18-01480',
          sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          enforcementStage: 'CLOSED_HISTORICAL',
          statusCurrentMapped: 'Closed',
          status: 'Closed',
          isVacant: true,
          hasDemoOrder: true,
          openedDate: '2018-10-29T00:00:00.000Z',
          lastUpdatedSource: '2019-09-20T05:00:00.000Z',
          lastSeenInActiveFeedAt: null,
        }),
        makeViolation({
          id: 'cv-5413-2',
          caseNumber: 'CASE-26-00554',
          sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          openedDate: '2026-04-14T05:00:00.000Z',
          lastUpdatedSource: '2026-06-25T13:39:10.000Z', // 173d ago (91-180d => +2)
        }),
      ],
      taxLiens: [
        {
          id: 'tl-5413-1',
          sourceObjectId: 202201,
          taxYear: '2022',
          amountCents: 1072200, // $10,722.00
          amountFormatted: '10722.00',
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
          lastObservedAt: '2026-10-13T18:00:00.000Z',
        },
      ],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.deepEqual(ex2.categoryTotals, {
      codeEnforcement: 15,
      taxSaleHistory: 8,
      ownershipAndTenure: 6,
      signalRecency: 2,
      signalConvergence: 10,
    });
    assert.equal(ex2.totalScore, 41);
    assert.equal(ex2.tier, 'MODERATE_SIGNAL_CLUSTER');
    assert.equal(ex2.breakdown.confidence.completeness.score, 75);
    assert.deepEqual(ex2.breakdown.confidence.completeness.missingDimensions, [
      'ABSENTEE_CLASSIFICATION',
    ]);
    assert.equal(ex2.dataConfidence, 'MEDIUM');
    assert.ok(
      ex2.breakdown.excludedSignals.some(
        (s) => s.evidenceId === 'CASE-18-01480' && s.reason === 'OFFICIALLY_CLOSED_CASE'
      ),
      'Closed historical demo/vacant case CASE-18-01480 must be logged as excluded (0 pts)'
    );

    // Example 3: 3519 HAWTHORNE AV (PIN 0608950000) — Active Code + Vacancy + Out-of-State + 20y Tenure
    const ex3 = calculateOpportunityScoreV2({
      property: {
        parcelId: '0608950000',
        address: '3519 HAWTHORNE AV',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        dcaAccountType: 'Residential',
        yearBuilt: 1900,
        squareFeet: 1550,
      },
      ownership: {
        id: 'own-0608950000',
        absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED',
        outOfStateStatus: 'OUT_OF_STATE',
      },
      assessmentSnapshot: {
        id: 'snap-0608950000',
        valuationState: 'ASSESSED_POSITIVE',
        totalAssessedValue: 246000,
        transferDateStatus: 'VALID',
        recordedTransferDate: '2006-07-26T00:00:00.000Z', // ~20 yrs (+6)
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
      codeViolations: [
        makeViolation({
          id: 'cv-3519-1',
          caseNumber: 'CASE-23-01265',
          sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          isVacant: true,
          hasDemoOrder: false,
          openedDate: '2023-06-21T00:00:00.000Z',
          lastUpdatedSource: '2026-04-29T20:12:01.000Z', // 230d ago (>180d => 0)
        }),
      ],
      taxLiens: [],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.deepEqual(ex3.categoryTotals, {
      codeEnforcement: 24, // +15 confirmed stale + +9 vacancy stale
      taxSaleHistory: 0,
      ownershipAndTenure: 14, // +8 out-of-state + +6 long tenure
      signalRecency: 0,
      signalConvergence: 5, // 2-way (active code + ownership/tenure)
    });
    assert.equal(ex3.totalScore, 43);
    assert.equal(ex3.tier, 'MODERATE_SIGNAL_CLUSTER');
    assert.equal(ex3.dataConfidence, 'MEDIUM');
    assert.equal(ex3.breakdown.confidence.cappedByFreshness, true);

    // Example 4: 5805 N 48 ST (PIN 0240870000) — Nominal $8 Sliver-Lot Tax-Sale Cap
    const ex4 = calculateOpportunityScoreV2({
      property: {
        parcelId: '0240870000',
        address: '5805 N 48 ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        dcaAccountType: 'Residential',
      },
      ownership: {
        id: 'own-0240870000',
        absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED',
        outOfStateStatus: 'IN_STATE',
      },
      assessmentSnapshot: {
        id: 'snap-0240870000',
        valuationState: 'ASSESSED_POSITIVE',
        totalAssessedValue: 100,
        transferDateStatus: 'VALID',
        recordedTransferDate: '1999-12-18T00:00:00.000Z', // ~26.9 yrs (+6)
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
      codeViolations: [],
      taxLiens: [
        {
          id: 'tl-5805-1',
          sourceObjectId: 202409,
          taxYear: '2024',
          amountCents: 800, // $8.00 (< $100 threshold)
          amountFormatted: '8.00',
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
        },
      ],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.deepEqual(ex4.categoryTotals, {
      codeEnforcement: 0,
      taxSaleHistory: 4, // Nominal sliver cap (+4)
      ownershipAndTenure: 11, // +5 absentee + +6 tenure
      signalRecency: 0,
      signalConvergence: 0, // Nominal tax cert must NOT unlock convergence
    });
    assert.equal(ex4.totalScore, 15);
    assert.equal(ex4.tier, 'MILD_SIGNAL_CLUSTER');
    assert.equal(ex4.dataConfidence, 'HIGH');
    assert.equal(ex4.breakdown.confidence.cappedByFreshness, false);

    // Example 5: 14404 Q ST (PIN 0116370008) — Clean Out-of-State + 23y Tenure Only
    const ex5 = calculateOpportunityScoreV2({
      property: {
        parcelId: '0116370008',
        address: '14404 Q ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        dcaAccountType: 'Residential',
        yearBuilt: 1958,
        squareFeet: 1920,
      },
      ownership: {
        id: 'own-0116370008',
        absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED',
        outOfStateStatus: 'OUT_OF_STATE',
      },
      assessmentSnapshot: {
        id: 'snap-0116370008',
        valuationState: 'ASSESSED_POSITIVE',
        totalAssessedValue: 279700,
        transferDateStatus: 'VALID',
        recordedTransferDate: '2003-06-18T00:00:00.000Z', // ~23.5 yrs (+6)
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
      codeViolations: [],
      taxLiens: [],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.deepEqual(ex5.categoryTotals, {
      codeEnforcement: 0,
      taxSaleHistory: 0,
      ownershipAndTenure: 14,
      signalRecency: 0,
      signalConvergence: 0,
    });
    assert.equal(ex5.totalScore, 14);
    assert.equal(ex5.tier, 'LOW_CONTEXT_ONLY');
    assert.equal(ex5.dataConfidence, 'HIGH');

    // Example 6: 2303 Q ST (PIN 0726560000) — Quarantined CASE-24-00372 Strictly Excluded
    const ex6 = calculateOpportunityScoreV2({
      property: {
        parcelId: '0726560000',
        address: '2303 Q ST',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        dcaAccountType: 'Residential',
        yearBuilt: 1900,
        squareFeet: 800,
      },
      ownership: {
        id: 'own-0726560000',
        absenteeStatus: 'OWNER_OCCUPIED_ESTIMATED',
        outOfStateStatus: 'IN_STATE',
      },
      assessmentSnapshot: {
        id: 'snap-0726560000',
        valuationState: 'ASSESSED_POSITIVE',
        totalAssessedValue: 55700,
        transferDateStatus: 'VALID',
        recordedTransferDate: '2010-08-08T00:00:00.000Z', // ~16.3 yrs (+6)
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
      // Pass the quarantined case explicitly to prove defensive fail-closed exclusion in engine v2
      codeViolations: [
        makeViolation({
          id: 'cv-24-00372',
          caseNumber: 'CASE-24-00372',
          matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          isVacant: true,
          hasDemoOrder: true,
        }),
      ],
      taxLiens: [],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.deepEqual(ex6.categoryTotals, {
      codeEnforcement: 0,
      taxSaleHistory: 0,
      ownershipAndTenure: 6,
      signalRecency: 0,
      signalConvergence: 0,
    });
    assert.equal(ex6.totalScore, 6);
    assert.equal(ex6.tier, 'LOW_CONTEXT_ONLY');
    assert.equal(ex6.dataConfidence, 'HIGH');
    assert.ok(
      ex6.breakdown.excludedSignals.some(
        (s) => s.evidenceId === 'CASE-24-00372' && s.reason === 'QUARANTINED_PIN_DISPUTE' && s.points === 0
      )
    );

    // Example 7: 20500 WEST MAPLE RD (PIN 0105440004) — Tax-Exempt Religious Campus Gated
    const ex7 = calculateOpportunityScoreV2({
      property: {
        parcelId: '0105440004',
        address: '20500 WEST MAPLE RD',
        municipalJurisdiction: 'INSIDE_OMAHA',
        propertyType: 'TAX_EXEMPT',
        countyClass: 'E',
        dcaAccountType: 'Ex Religious',
        yearBuilt: 1966,
        squareFeet: 91613,
      },
      ownership: {
        id: 'own-0105440004',
        absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED',
        outOfStateStatus: 'IN_STATE',
      },
      assessmentSnapshot: {
        id: 'snap-0105440004',
        valuationState: 'ZERO_ASSESSED_OR_EXEMPT',
        totalAssessedValue: 0,
        transferDateStatus: 'MISSING',
        recordedTransferDate: null,
      },
      codeViolations: [],
      taxLiens: [],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(ex7.eligibilityStatus, 'EXCLUDED_NON_INVESTABLE');
    assert.equal(ex7.totalScore, 0);
    assert.equal(ex7.tier, 'EXCLUDED_NON_INVESTABLE');
    assert.equal(ex7.dataConfidence, 'NOT_APPLICABLE');

    passed++;
    console.log('✔ PASS 3: All 7 real Omaha property examples match approved Phase 2 proposal scores & confidence');
  }

  // -------------------------------------------------------------------------
  // TEST 4: Duplicate Municipal Case Prevention & Same-Case Stacking Caps
  // -------------------------------------------------------------------------
  {
    const duplicateCaseRes = calculateOpportunityScoreV2({
      property: { parcelId: '1000000001', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      codeViolations: [
        makeViolation({
          id: 'cv-dup-a',
          caseNumber: 'CASE-26-00999',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          openedDate: '2026-05-01T00:00:00.000Z',
          lastUpdatedSource: '2026-12-10T00:00:00.000Z',
        }),
        makeViolation({
          id: 'cv-dup-b',
          caseNumber: '  case-26-00999 ', // Same case with whitespace/lowercase variation
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          openedDate: '2026-05-01T00:00:00.000Z',
          lastUpdatedSource: '2026-05-02T00:00:00.000Z',
        }),
      ],
      codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });

    assert.equal(
      duplicateCaseRes.categoryTotals.codeEnforcement,
      20,
      'Duplicate entries for the same municipal case must NEVER trigger repeat-violation scoring'
    );
    assert.ok(
      duplicateCaseRes.breakdown.excludedSignals.some(
        (s) => s.reason === 'DUPLICATE_CASE_SUPPRESSED' && s.points === 0
      )
    );

    // Same-case severe + vacancy cap (stale & fresh)
    const sameCaseStale = calculateOpportunityScoreV2({
      property: { parcelId: '1000000002', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      codeViolations: [
        makeViolation({
          caseNumber: 'CASE-25-DEMO1',
          severity: 'CRITICAL',
          hasDemoOrder: true,
          isVacant: true,
          openedDate: '2025-06-01T00:00:00.000Z',
          lastUpdatedSource: '2026-04-01T00:00:00.000Z',
        }),
      ],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(sameCaseStale.categoryTotals.codeEnforcement, 26, 'Stale severe (+22) + same-case capped vacancy (+4) = 26');
    const staleVacFactor = sameCaseStale.breakdown.factors.find(
      (f) => f.ruleId === 'VACANCY_SAME_CASE_CAPPED_STALE'
    );
    assert.ok(staleVacFactor && staleVacFactor.sameCaseCapApplied === true && staleVacFactor.uncappedPoints === 9);

    const sameCaseFresh = calculateOpportunityScoreV2({
      property: { parcelId: '1000000003', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      codeViolations: [
        makeViolation({
          caseNumber: 'CASE-26-DEMO2',
          severity: 'CRITICAL',
          hasDemoOrder: true,
          isVacant: true,
          openedDate: '2026-10-01T00:00:00.000Z',
          lastUpdatedSource: '2026-12-10T00:00:00.000Z',
        }),
      ],
      codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(sameCaseFresh.categoryTotals.codeEnforcement, 34, 'Fresh severe (+28) + same-case capped vacancy (+6) = 34');
    const freshVacFactor = sameCaseFresh.breakdown.factors.find(
      (f) => f.ruleId === 'VACANCY_SAME_CASE_CAPPED_FRESH'
    );
    assert.ok(freshVacFactor && freshVacFactor.sameCaseCapApplied === true && freshVacFactor.uncappedPoints === 12);

    passed++;
    console.log('✔ PASS 4: Duplicate municipal case suppression and same-case severe+vacancy caps verified');
  }

  // -------------------------------------------------------------------------
  // TEST 5: Quarantined, Closed, Unfounded, Pending, and 311 Exclusions
  // -------------------------------------------------------------------------
  {
    const excludedOnly = calculateOpportunityScoreV2({
      property: { parcelId: '1000000010', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      codeViolations: [
        makeViolation({
          id: 'q-1',
          caseNumber: 'CASE-24-00372',
          matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
          hasDemoOrder: true,
          isVacant: true,
        }),
        makeViolation({
          id: 'q-2',
          caseNumber: 'CASE-21-00710',
          matchStatus: 'PIN_TRANSITION_PENDING_VERIFICATION',
          hasDemoOrder: true,
          isVacant: true,
        }),
        makeViolation({
          id: 'u-1',
          caseNumber: 'CASE-25-UNM1',
          matchStatus: 'UNMATCHED_COUNTY_PIN',
          hasDemoOrder: true,
        }),
        makeViolation({
          id: 'cl-1',
          caseNumber: 'CASE-26-CL1',
          enforcementStage: 'CLOSED_COMPLIED',
          statusCurrentMapped: 'Closed',
          status: 'Closed',
          openedDate: '2026-06-01T00:00:00.000Z',
          lastUpdatedSource: '2026-12-10T00:00:00.000Z',
          hasDemoOrder: true,
          isVacant: true,
        }),
        makeViolation({
          id: 'cl-2',
          caseNumber: 'CASE-26-UNF1',
          enforcementStage: 'CLOSED_UNFOUNDED',
          statusCurrentMapped: 'No Violation Found',
          status: 'No Violation Found',
          openedDate: '2026-07-01T00:00:00.000Z',
          lastUpdatedSource: '2026-12-11T00:00:00.000Z',
        }),
      ],
      hotlineReports: [
        {
          id: 'hr-1',
          requestId: '701001',
          reportCategory: 'Code/Housing Violati',
          recordKind: 'UNVERIFIED_COMPLAINT',
          reportedAt: '2026-12-14T00:00:00.000Z',
          matchStatus: 'CONFIRMED',
        },
      ],
      codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });

    assert.equal(excludedOnly.totalScore, 0);
    assert.equal(excludedOnly.breakdown.factors.length, 0);
    assert.equal(excludedOnly.breakdown.excludedSignals.length, 6);
    assert.ok(excludedOnly.breakdown.excludedSignals.every((s) => s.points === 0));

    // Pending inspection must NEVER trigger recency or convergence
    const pendingWithOwnership = calculateOpportunityScoreV2({
      property: { parcelId: '1000000011', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { outOfStateStatus: 'OUT_OF_STATE', absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED' },
      codeViolations: [
        makeViolation({
          caseNumber: 'CASE-26-PEND1',
          enforcementStage: 'INSPECTION_PENDING',
          statusCurrentMapped: 'Inspection Scheduled',
          openedDate: '2026-12-05T00:00:00.000Z',
          lastUpdatedSource: '2026-12-10T00:00:00.000Z', // 6 days ago
        }),
      ],
      codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(pendingWithOwnership.categoryTotals.codeEnforcement, 7);
    assert.equal(pendingWithOwnership.categoryTotals.signalRecency, 0, 'Pending inspection must not receive recency bonus');
    assert.equal(pendingWithOwnership.categoryTotals.signalConvergence, 0, 'Pending inspection must not unlock convergence');

    passed++;
    console.log('✔ PASS 5: Quarantined, unmatched, closed, unfounded, 311, and pending-inspection safeguards verified');
  }

  // -------------------------------------------------------------------------
  // TEST 6: Historical Tax-Sale Weighting & Configurable Nominal Threshold
  // -------------------------------------------------------------------------
  {
    const baseTaxInput: OpportunityScoreV2Input = {
      property: { parcelId: '1000000020', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED', outOfStateStatus: 'IN_STATE' },
      taxLiens: [
        {
          id: 'tl-a',
          sourceObjectId: 5001,
          taxYear: '2024',
          amountCents: 106200, // $1,062.00
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
        },
        {
          id: 'tl-a-dup',
          sourceObjectId: 5001, // Duplicate OID suppressed
          taxYear: '2024',
          amountCents: 106200,
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
        },
        {
          id: 'tl-unmatched',
          sourceObjectId: 5002,
          taxYear: '2023',
          amountCents: 500000,
          matchStatus: 'UNMATCHED_COUNTY_PIN',
          observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
        },
        {
          id: 'tl-released',
          sourceObjectId: 5003,
          taxYear: '2022',
          amountCents: 500000,
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          observationStatus: 'OFFICIALLY_CONFIRMED_RELEASED_OR_REDEEMED',
        },
      ],
      referenceDate: REF_DATE,
    };

    const defaultRes = calculateOpportunityScoreV2(baseTaxInput);
    assert.equal(defaultRes.categoryTotals.taxSaleHistory, 14, 'Single valid 2024 roll >= $100 gets +14 (no multi-year from duplicate/unmatched/released)');
    assert.equal(defaultRes.categoryTotals.signalConvergence, 5, 'Substantive tax-sale + absentee triggers 2-way convergence (+5)');
    assert.equal(defaultRes.breakdown.excludedSignals.length, 3);

    // Raise configurable threshold above $1,062 => treated as nominal (+4 cap, 0 convergence)
    const highThresholdConfig: ScoringConfigV2 = {
      ...SCORING_CONFIG_V2,
      categories: {
        ...SCORING_CONFIG_V2.categories,
        TAX_SALE_HISTORY: {
          ...SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY,
          nominalCertificateThresholdDollars: 1500,
        },
      },
    };
    const highThreshRes = calculateOpportunityScoreV2(baseTaxInput, highThresholdConfig);
    assert.equal(highThreshRes.categoryTotals.taxSaleHistory, 4);
    assert.equal(highThreshRes.categoryTotals.signalConvergence, 0);

    // Lower configurable threshold to $5 on the $8 sliver lot => becomes substantive (+14 + 5 convergence)
    const lowThresholdConfig: ScoringConfigV2 = {
      ...SCORING_CONFIG_V2,
      categories: {
        ...SCORING_CONFIG_V2.categories,
        TAX_SALE_HISTORY: {
          ...SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY,
          nominalCertificateThresholdDollars: 5,
        },
      },
    };
    const lowThreshRes = calculateOpportunityScoreV2(
      {
        property: { parcelId: '0240870000', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
        ownership: { absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED', outOfStateStatus: 'IN_STATE' },
        taxLiens: [
          {
            id: 'tl-sliver',
            sourceObjectId: 6001,
            taxYear: '2024',
            amountCents: 800,
            matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
          },
        ],
        referenceDate: REF_DATE,
      },
      lowThresholdConfig
    );
    assert.equal(lowThreshRes.categoryTotals.taxSaleHistory, 14);
    assert.equal(lowThreshRes.categoryTotals.signalConvergence, 5);

    passed++;
    console.log('✔ PASS 6: Historical tax-sale deduplication, exclusions, and configurable nominal threshold verified');
  }

  // -------------------------------------------------------------------------
  // TEST 7: Tri-State Ownership (UNKNOWN != False), Quarantined Dates & Standalone Cap
  // -------------------------------------------------------------------------
  {
    const unknownOwnership = calculateOpportunityScoreV2({
      property: { parcelId: '1000000030', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: {
        absenteeStatus: 'UNKNOWN',
        outOfStateStatus: 'UNKNOWN',
      },
      assessmentSnapshot: {
        id: 'snap-quar',
        valuationState: 'ASSESSED_POSITIVE',
        totalAssessedValue: 150000,
        transferDateStatus: 'QUARANTINED_FUTURE_OR_POST_SNAPSHOT',
        recordedTransferDate: null,
        rawRecordedTransferDate: '2099-01-01',
      },
      referenceDate: REF_DATE,
    });
    assert.equal(unknownOwnership.categoryTotals.ownershipAndTenure, 0);
    assert.equal(unknownOwnership.breakdown.confidence.completeness.score, 30, 'Only assessment snapshot present (30/100)');
    assert.deepEqual(unknownOwnership.breakdown.confidence.completeness.missingDimensions, [
      'VALID_TRANSFER_DATE',
      'ABSENTEE_CLASSIFICATION',
      'OUT_OF_STATE_CLASSIFICATION',
    ]);
    assert.equal(unknownOwnership.dataConfidence, 'LOW');
    assert.ok(
      unknownOwnership.breakdown.excludedSignals.some(
        (s) => s.reason === 'QUARANTINED_TRANSFER_DATE' && s.points === 0
      )
    );

    // Medium tenure (10-14 yrs => +3)
    const medTenure = calculateOpportunityScoreV2({
      property: { parcelId: '1000000031', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { absenteeStatus: 'OWNER_OCCUPIED_ESTIMATED', outOfStateStatus: 'IN_STATE' },
      assessmentSnapshot: {
        id: 'snap-med',
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2014-06-01T00:00:00.000Z', // ~12.5 yrs
      },
      referenceDate: REF_DATE,
    });
    assert.equal(medTenure.categoryTotals.ownershipAndTenure, 3);
    assert.equal(medTenure.breakdown.factors[0]?.ruleId, 'TRANSFER_TENURE_MEDIUM');

    passed++;
    console.log('✔ PASS 7: Tri-state UNKNOWN ownership handling and quarantined transfer-date exclusion verified');
  }

  // -------------------------------------------------------------------------
  // TEST 8: Completeness vs. Freshness Separation & Stale Municipal Evidence Cap
  // -------------------------------------------------------------------------
  {
    const baseComplete = {
      ownership: {
        absenteeStatus: 'OWNER_OCCUPIED_ESTIMATED',
        outOfStateStatus: 'IN_STATE',
      },
      assessmentSnapshot: {
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2015-01-01T00:00:00.000Z',
        assessmentEffectiveDate: '2026-01-01T00:00:00.000Z',
      },
    };

    // 8A. 100% completeness + active code drives score + FRESH publisher => HIGH
    const freshConfidence = calculateConfidenceV2({
      ...baseComplete,
      activeCodeFeedState: 'CURRENT',
      activeCodePublisherUpdatedAt: '2026-12-14T12:00:00.000Z',
      activeCodeRetrievedAt: '2026-12-15T12:00:00.000Z',
      activeCodeDaysSincePublisherUpdate: 1.5,
      activeCodeDrivesScore: true,
      historicalCodeOnlyDrivesScore: false,
      taxSaleLatestRollYear: null,
      taxSaleDrivesScore: false,
    });
    assert.equal(freshConfidence.completeness.score, 100);
    assert.equal(freshConfidence.completeness.level, 'HIGH');
    assert.equal(freshConfidence.level, 'HIGH');
    assert.equal(freshConfidence.cappedByFreshness, false);

    // 8B. 100% completeness + active code drives score + STALE publisher => completeness still 100/HIGH, final capped MEDIUM
    const staleConfidence = calculateConfidenceV2({
      ...baseComplete,
      activeCodeFeedState: 'STALE',
      activeCodePublisherUpdatedAt: '2026-07-28T02:44:16.759Z',
      activeCodeRetrievedAt: '2026-12-04T06:07:12.128Z',
      activeCodeDaysSincePublisherUpdate: 141,
      activeCodeDrivesScore: true,
      historicalCodeOnlyDrivesScore: false,
      taxSaleLatestRollYear: null,
      taxSaleDrivesScore: false,
    });
    assert.equal(staleConfidence.completeness.score, 100, 'Completeness must stay decoupled from publisher staleness');
    assert.equal(staleConfidence.completeness.level, 'HIGH');
    assert.equal(staleConfidence.level, 'MEDIUM');
    assert.equal(staleConfidence.cappedByFreshness, true);
    assert.equal(staleConfidence.capReason, 'ACTIVE_CODE_PUBLISHER_STALE');

    // 8C. 100% completeness + active code does NOT drive score + STALE publisher => HIGH (not penalized)
    const cleanConfidence = calculateConfidenceV2({
      ...baseComplete,
      activeCodeFeedState: 'STALE',
      activeCodePublisherUpdatedAt: '2026-07-28T02:44:16.759Z',
      activeCodeRetrievedAt: '2026-12-04T06:07:12.128Z',
      activeCodeDaysSincePublisherUpdate: 141,
      activeCodeDrivesScore: false,
      historicalCodeOnlyDrivesScore: false,
      taxSaleLatestRollYear: null,
      taxSaleDrivesScore: false,
    });
    assert.equal(cleanConfidence.level, 'HIGH');
    assert.equal(cleanConfidence.cappedByFreshness, false);

    // 8D. Unmatched NebraskaMAP snapshot (missing snapshot + missing transfer date) => LOW completeness (45/100)
    const unmatchedConfidence = calculateConfidenceV2({
      ownership: baseComplete.ownership,
      assessmentSnapshot: null,
      activeCodeFeedState: 'CURRENT',
      activeCodePublisherUpdatedAt: '2026-12-14T12:00:00.000Z',
      activeCodeRetrievedAt: '2026-12-15T12:00:00.000Z',
      activeCodeDaysSincePublisherUpdate: 1.5,
      activeCodeDrivesScore: false,
      historicalCodeOnlyDrivesScore: false,
      taxSaleLatestRollYear: null,
      taxSaleDrivesScore: false,
    });
    assert.equal(unmatchedConfidence.completeness.score, 45);
    assert.equal(unmatchedConfidence.level, 'LOW');
    assert.equal(unmatchedConfidence.cappedByFreshness, false);

    // 8E. Recency strictly ignores DealBeacon sync timestamps (createdAt / lastSeenInActiveFeedAt)
    const syncImmuneRes = calculateOpportunityScoreV2({
      property: { parcelId: '1000000040', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      codeViolations: [
        makeViolation({
          caseNumber: 'CASE-25-SYNC1',
          openedDate: '2025-01-01T00:00:00.000Z',
          lastUpdatedSource: '2025-06-01T00:00:00.000Z', // > 180d ago
          createdAt: '2026-12-15T23:00:00.000Z', // 1 hour ago
          lastSeenInActiveFeedAt: '2026-12-15T23:00:00.000Z', // 1 hour ago
        }),
      ],
      codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(syncImmuneRes.categoryTotals.signalRecency, 0);

    passed++;
    console.log('✔ PASS 8: Completeness/freshness separation, stale-driver cap, and sync-timestamp immunity verified');
  }

  // -------------------------------------------------------------------------
  // TEST 9: Determinism, Input-Order Invariance & Non-Misleading Explainability
  // -------------------------------------------------------------------------
  {
    const violA = makeViolation({
      id: 'cv-ord-a',
      caseNumber: 'CASE-26-00100',
      severity: 'MEDIUM',
      isVacant: false,
      openedDate: '2026-02-01T00:00:00.000Z',
      lastUpdatedSource: '2026-07-10T00:00:00.000Z',
    });
    const violB = makeViolation({
      id: 'cv-ord-b',
      caseNumber: 'CASE-26-00200',
      severity: 'HIGH',
      isVacant: true,
      openedDate: '2026-03-01T00:00:00.000Z',
      lastUpdatedSource: '2026-07-15T00:00:00.000Z',
    });
    const violClosed = makeViolation({
      id: 'cv-ord-c',
      caseNumber: 'CASE-21-00050',
      enforcementStage: 'CLOSED_HISTORICAL',
      statusCurrentMapped: 'Closed',
      status: 'Closed',
    });
    const lienA = {
      id: 'tl-ord-1',
      sourceObjectId: 9001,
      taxYear: '2024',
      amountCents: 250000,
      matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY' as const,
    };
    const lienB = {
      id: 'tl-ord-2',
      sourceObjectId: 9002,
      taxYear: '2022',
      amountCents: 180000,
      matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY' as const,
    };
    const hotlineA = { id: 'h-1', requestId: '8001' };
    const hotlineB = { id: 'h-2', requestId: '8002' };

    const run1 = calculateOpportunityScoreV2({
      property: { parcelId: '1000000050', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { id: 'own-det', absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED', outOfStateStatus: 'OUT_OF_STATE' },
      assessmentSnapshot: {
        id: 'snap-det',
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2005-01-01T00:00:00.000Z',
      },
      codeViolations: [violA, violB, violClosed],
      taxLiens: [lienA, lienB],
      hotlineReports: [hotlineA, hotlineB],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });

    const run2 = calculateOpportunityScoreV2({
      property: { parcelId: '1000000050', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { id: 'own-det', absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED', outOfStateStatus: 'OUT_OF_STATE' },
      assessmentSnapshot: {
        id: 'snap-det',
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2005-01-01T00:00:00.000Z',
      },
      codeViolations: [violClosed, violB, violA],
      taxLiens: [lienB, lienA],
      hotlineReports: [hotlineB, hotlineA],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });

    assert.equal(
      JSON.stringify(run1),
      JSON.stringify(run2),
      'ScoreBreakdownV2 must be byte-identical regardless of input array ordering'
    );

    // Verify explainability contract & prohibited misleading phrasing
    const serialized = JSON.stringify(run1.breakdown);
    assert.ok(!/high estimated equity/i.test(serialized), 'Must never claim High Estimated Equity');
    assert.ok(!/currently delinquent/i.test(serialized), 'Must never claim Currently Delinquent');
    assert.ok(!/confirmed vacant/i.test(serialized), 'Must never claim Confirmed Vacant');
    for (const f of run1.breakdown.factors) {
      assert.ok(f.ruleId.length > 0);
      assert.ok(f.sourceName.length > 0);
      assert.ok(f.limitationNote.length > 0);
      assert.ok(f.points > 0);
    }

    passed++;
    console.log('✔ PASS 9: Determinism, input-order invariance, and neutral explainability contract verified');
  }

  // -------------------------------------------------------------------------
  // TEST 10: Calibrated Tier Threshold Boundaries (50 / 30 / 15)
  // -------------------------------------------------------------------------
  {
    // 14 pts => LOW_CONTEXT_ONLY (Out-of-state +8 + long tenure +6)
    const at14 = calculateOpportunityScoreV2({
      property: { parcelId: '2000000014', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED', outOfStateStatus: 'OUT_OF_STATE' },
      assessmentSnapshot: {
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2005-01-01T00:00:00.000Z',
      },
      referenceDate: REF_DATE,
    });
    assert.equal(at14.totalScore, 14);
    assert.equal(at14.tier, 'LOW_CONTEXT_ONLY');

    // 15 pts => MILD_SIGNAL_CLUSTER (Stale confirmed active code +15)
    const at15 = calculateOpportunityScoreV2({
      property: { parcelId: '2000000015', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      codeViolations: [
        makeViolation({
          caseNumber: 'CASE-25-B15',
          lastUpdatedSource: '2026-04-01T00:00:00.000Z',
        }),
      ],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(at15.totalScore, 15);
    assert.equal(at15.tier, 'MILD_SIGNAL_CLUSTER');

    // 29 pts => MILD_SIGNAL_CLUSTER (Stale confirmed +15 + Vacancy +9 + Convergence +5? No, without ownership: +15 + +9 + +5 repeat = 29!)
    const at29 = calculateOpportunityScoreV2({
      property: { parcelId: '2000000029', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      codeViolations: [
        makeViolation({
          id: 'cv-b29-1',
          caseNumber: 'CASE-26-B29A',
          isVacant: true,
          openedDate: '2026-02-01T00:00:00.000Z',
          lastUpdatedSource: '2026-04-01T00:00:00.000Z',
        }),
        makeViolation({
          id: 'cv-b29-2',
          caseNumber: 'CASE-26-B29B',
          openedDate: '2026-03-01T00:00:00.000Z',
          lastUpdatedSource: '2026-04-02T00:00:00.000Z',
        }),
      ],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(at29.totalScore, 29);
    assert.equal(at29.tier, 'MILD_SIGNAL_CLUSTER');

    // 30 pts => MODERATE_SIGNAL_CLUSTER (Fresh confirmed +20 + In-State Absentee +5 + 2-way Convergence +5 = 30)
    const at30 = calculateOpportunityScoreV2({
      property: { parcelId: '2000000030', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED', outOfStateStatus: 'IN_STATE' },
      codeViolations: [
        makeViolation({
          caseNumber: 'CASE-25-B30',
          openedDate: '2025-05-01T00:00:00.000Z',
          lastUpdatedSource: '2026-04-01T00:00:00.000Z', // >180d => 0 recency
        }),
      ],
      codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(at30.totalScore, 30);
    assert.equal(at30.tier, 'MODERATE_SIGNAL_CLUSTER');

    // 49 pts => MODERATE_SIGNAL_CLUSTER (Stale severe +22 + separate vac +9 + OOS +8 + med tenure +3 + recency +2 + conv +5 = 49)
    const at49 = calculateOpportunityScoreV2({
      property: { parcelId: '2000000049', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED', outOfStateStatus: 'OUT_OF_STATE' },
      assessmentSnapshot: {
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2014-01-01T00:00:00.000Z', // ~12.9 yrs (+3)
      },
      codeViolations: [
        makeViolation({
          id: 'cv-b49-1',
          caseNumber: 'CASE-24-B49A',
          severity: 'CRITICAL',
          hasDemoOrder: true,
          openedDate: '2024-01-01T00:00:00.000Z',
          lastUpdatedSource: '2026-07-01T00:00:00.000Z', // 168d => +2
        }),
        makeViolation({
          id: 'cv-b49-2',
          caseNumber: 'CASE-23-B49B',
          isVacant: true,
          openedDate: '2023-01-01T00:00:00.000Z',
          lastUpdatedSource: '2024-05-01T00:00:00.000Z',
        }),
      ],
      codeEnforcementPublisherContext: STALE_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(at49.totalScore, 49);
    assert.equal(at49.tier, 'MODERATE_SIGNAL_CLUSTER');

    // 50 pts => HIGH_SIGNAL_CLUSTER (Fresh confirmed +20 + Recent 2024 tax-sale +14 + Long tenure +6 + 3-way conv +10 = 50)
    const at50 = calculateOpportunityScoreV2({
      property: { parcelId: '2000000050', municipalJurisdiction: 'INSIDE_OMAHA', propertyType: 'RESIDENTIAL' },
      ownership: { absenteeStatus: 'OWNER_OCCUPIED_ESTIMATED', outOfStateStatus: 'IN_STATE' },
      assessmentSnapshot: {
        valuationState: 'ASSESSED_POSITIVE',
        transferDateStatus: 'VALID',
        recordedTransferDate: '2005-01-01T00:00:00.000Z', // ~21.9 yrs (+6)
      },
      codeViolations: [
        makeViolation({
          caseNumber: 'CASE-25-B50',
          openedDate: '2025-05-01T00:00:00.000Z',
          lastUpdatedSource: '2026-04-01T00:00:00.000Z', // >180d => 0 recency
        }),
      ],
      taxLiens: [
        {
          id: 'tl-b50',
          sourceObjectId: 9950,
          taxYear: '2024',
          amountCents: 200000,
          matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
        },
      ],
      codeEnforcementPublisherContext: FRESH_OMAHA_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(at50.totalScore, 50);
    assert.equal(at50.tier, 'HIGH_SIGNAL_CLUSTER');

    passed++;
    console.log('✔ PASS 10: Calibrated tier threshold boundaries (14/15, 29/30, 49/50) verified');
  }

  console.log('\n========================================================================');
  console.log(`  ALL ${passed} STAGE 20B.4 PHASE 2A SCORING V2 TESTS PASSED!`);
  console.log('========================================================================\n');
}

runOpportunityScoringV2Tests();
