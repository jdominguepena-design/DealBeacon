import assert from 'node:assert';
import { PrismaClient } from '@prisma/client';
import {
  canonicalizeCountyPin,
  isQuarantinedCodeViolationMatchStatus,
  isUsableCountyPin,
  resolveCodeViolationPinUpdate,
} from '../normalize';
import { matchPropertyByPin, runAccelaCollector } from '../collector';
import {
  buildDirectoryCodeFreshnessContext,
  filterNonQuarantinedCodeViolations,
  summarizePropertyCodeEnforcement,
} from '../../../code-enforcement/freshness';
import {
  buildCodeEnforcementPrismaConditions,
  buildSnapshotSortSqlQueries,
  extractObservedTaxSaleSummary,
  listEligibleProperties,
  mapCodeViolations,
} from '../../../repositories/property-repository';
import { calculateOpportunityScore } from '../../../scoring/engine';
import {
  PUBLIC_PROPERTY_CSV_COLUMNS,
  SAVED_PROPERTY_CSV_COLUMNS,
} from '../../../export/property-csv';
import { formatTaxSaleBadgeCopy } from '../../../../components/ui/ProvenanceBadge';
import {
  classifyPinDivergenceRow,
  validateReconciliationPreconditions,
  type DivergentViolationInput,
} from '../../../../../scripts/reconcile-code-violation-pins';

async function runPinReconciliationAndTransparencyTests() {
  console.log('========================================================================');
  console.log('  STAGE 20B.4: DATA INTEGRITY & TRANSPARENCY REGRESSION TEST SUITE      ');
  console.log('========================================================================\n');

  let passed = 0;

  // -------------------------------------------------------------------------
  // Test 1: Leading-Zero Canonicalization & Raw Provenance Preservation
  // -------------------------------------------------------------------------
  assert.strictEqual(canonicalizeCountyPin('726560000'), '0726560000');
  assert.strictEqual(canonicalizeCountyPin(' 0726560000 '), '0726560000');
  assert.strictEqual(canonicalizeCountyPin(''), '');
  assert.strictEqual(isUsableCountyPin('726560000'), true);
  assert.strictEqual(isUsableCountyPin('0726560000'), true);
  assert.strictEqual(isUsableCountyPin('0000000000'), false);
  assert.strictEqual(isUsableCountyPin('N/A'), false);
  assert.strictEqual(isUsableCountyPin(''), false);

  const propMap = new Map([
    ['0726550000', { id: 'prop-2305-q', parcelId: '0726550000' }],
    ['0726560000', { id: 'prop-2303-q', parcelId: '0726560000' }],
    ['1643320002', { id: 'prop-1723-n33', parcelId: '1643320002' }],
  ]);

  const paddedMatch = matchPropertyByPin('726560000', propMap);
  assert.strictEqual(paddedMatch.rawSourcePin, '726560000', 'Raw PIN must be preserved');
  assert.strictEqual(paddedMatch.sourcePin, '0726560000', 'Matched sourcePin must be canonical 10-digit parcelId');
  assert.strictEqual(paddedMatch.matchedProp?.id, 'prop-2303-q');
  assert.strictEqual(paddedMatch.matchStatus, 'MATCHED_EXACT_PIN');
  passed++;
  console.log('✔ PASS 1: Leading-zero PIN canonicalization preserves raw PIN and enforces 10-digit canonical match');

  // -------------------------------------------------------------------------
  // Test 2: Live Cross-Parcel Reassignment Conflict (CASE-24-00372 Pattern)
  // -------------------------------------------------------------------------
  const conflictDecision = resolveCodeViolationPinUpdate(
    {
      propertyId: 'prop-2305-q',
      sourcePin: '0726550000',
      matchStatus: 'MATCHED_EXACT_PIN',
      linkedParcelId: '0726550000',
    },
    {
      rawSourcePin: '726560000',
      canonicalPin: '0726560000',
      matchedProp: { id: 'prop-2303-q', parcelId: '0726560000' },
    }
  );
  assert.strictEqual(conflictDecision.violationUpdate.propertyId, null, 'Conflicting reassignment must unlink propertyId');
  assert.strictEqual(
    conflictDecision.violationUpdate.matchStatus,
    'PIN_CONFLICT_REVIEW_REQUIRED',
    'Conflicting reassignment must fail closed to PIN_CONFLICT_REVIEW_REQUIRED'
  );
  assert.strictEqual(
    'sourcePin' in conflictDecision.violationUpdate,
    false,
    'Historical sourcePin must remain preserved on conflict'
  );
  assert.strictEqual(conflictDecision.sourceRecordPropertyId, null);
  assert.strictEqual(conflictDecision.sourceRecordMatchedStatus, 'PIN_CONFLICT_REVIEW_REQUIRED');
  assert.strictEqual(conflictDecision.isMatched, false);
  assert.strictEqual(conflictDecision.quarantineKind, 'PIN_CONFLICT_REVIEW_REQUIRED');
  passed++;
  console.log('✔ PASS 2: Live cross-parcel reassignment fails closed to PIN_CONFLICT_REVIEW_REQUIRED without overwriting historical sourcePin');

  // -------------------------------------------------------------------------
  // Test 3: Unverified Historical-to-Active PIN Transition (4 Retired-PIN Cases)
  // -------------------------------------------------------------------------
  const transitionDecision = resolveCodeViolationPinUpdate(
    {
      propertyId: null,
      sourcePin: '1643350004',
      matchStatus: 'UNMATCHED_COUNTY_PIN',
      linkedParcelId: null,
    },
    {
      rawSourcePin: '1643320002',
      canonicalPin: '1643320002',
      matchedProp: { id: 'prop-1723-n33', parcelId: '1643320002' },
    }
  );
  assert.strictEqual(transitionDecision.violationUpdate.propertyId, null);
  assert.strictEqual(
    transitionDecision.violationUpdate.matchStatus,
    'PIN_TRANSITION_PENDING_VERIFICATION'
  );
  assert.strictEqual('sourcePin' in transitionDecision.violationUpdate, false);
  assert.strictEqual(transitionDecision.isMatched, false);
  assert.strictEqual(transitionDecision.quarantineKind, 'PIN_TRANSITION_PENDING_VERIFICATION');
  passed++;
  console.log('✔ PASS 3: Unverified historical-to-active PIN transition fails closed to PIN_TRANSITION_PENDING_VERIFICATION');

  // -------------------------------------------------------------------------
  // Test 4: Missing / Unusable Incoming PIN Preserves Valid Property Link
  // -------------------------------------------------------------------------
  for (const blankOrBad of ['', '   ', '0000000000', 'N/A']) {
    const missingPinDecision = resolveCodeViolationPinUpdate(
      {
        propertyId: 'prop-2305-q',
        sourcePin: '0726550000',
        matchStatus: 'MATCHED_EXACT_PIN',
        linkedParcelId: '0726550000',
      },
      {
        rawSourcePin: blankOrBad.trim(),
        canonicalPin: canonicalizeCountyPin(blankOrBad),
        matchedProp: undefined,
      }
    );
    assert.strictEqual('propertyId' in missingPinDecision.violationUpdate, false);
    assert.strictEqual('matchStatus' in missingPinDecision.violationUpdate, false);
    assert.strictEqual(missingPinDecision.isMatched, true);
    assert.strictEqual(missingPinDecision.quarantineKind, null);
    assert.strictEqual(missingPinDecision.sourceRecordPropertyId, 'prop-2305-q');
  }
  passed++;
  console.log('✔ PASS 4: Missing or unusable incoming PINs never clear an existing valid parcel association');

  // -------------------------------------------------------------------------
  // Test 5: Quarantine Persistence Across Repeat Imports & Pre-Existing Divergence
  // -------------------------------------------------------------------------
  for (const status of [
    'PIN_CONFLICT_REVIEW_REQUIRED',
    'PIN_TRANSITION_PENDING_VERIFICATION',
  ] as const) {
    assert.strictEqual(isQuarantinedCodeViolationMatchStatus(status), true);
    const repeatDecision = resolveCodeViolationPinUpdate(
      {
        propertyId: null,
        sourcePin: '0726550000',
        matchStatus: status,
        linkedParcelId: null,
      },
      {
        rawSourcePin: '726560000',
        canonicalPin: '0726560000',
        matchedProp: { id: 'prop-2303-q', parcelId: '0726560000' },
      }
    );
    assert.strictEqual(repeatDecision.isMatched, false);
    assert.strictEqual(repeatDecision.quarantineKind, status);
    assert.strictEqual(repeatDecision.sourceRecordPropertyId, null);
    assert.strictEqual(repeatDecision.sourceRecordMatchedStatus, status);
    assert.strictEqual('propertyId' in repeatDecision.violationUpdate, false);
  }

  // Already-corrupted row where propertyId matches incoming parcel but historical sourcePin differs
  const preExistingDiverged = resolveCodeViolationPinUpdate(
    {
      propertyId: 'prop-2303-q',
      sourcePin: '0726550000',
      matchStatus: 'MATCHED_EXACT_PIN',
      linkedParcelId: '0726560000',
    },
    {
      rawSourcePin: '726560000',
      canonicalPin: '0726560000',
      matchedProp: { id: 'prop-2303-q', parcelId: '0726560000' },
    }
  );
  assert.strictEqual(preExistingDiverged.violationUpdate.propertyId, null);
  assert.strictEqual(
    preExistingDiverged.violationUpdate.matchStatus,
    'PIN_CONFLICT_REVIEW_REQUIRED'
  );
  passed++;
  console.log('✔ PASS 5: Quarantined rows cannot auto-promote on repeat runs and pre-existing diverged links are caught');

  // -------------------------------------------------------------------------
  // Test 6: End-to-End Mocked Collector Run (Immutable SourceRecord + Absence Safety)
  // -------------------------------------------------------------------------
  const createdSourceRecords: any[] = [];
  const codeViolationUpserts: any[] = [];
  const absenceUpdates: any[] = [];

  const mockExistingRows = [
    {
      id: 'cv-24-00372',
      caseNumber: 'CASE-24-00372',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      sourcePin: '0726550000',
      propertyId: 'prop-2305-q',
      property: { parcelId: '0726550000' },
      matchStatus: 'MATCHED_EXACT_PIN',
      accelaUrl: 'https://www.omahapermits.com/permitinfo2020/old',
      enforcementStage: 'INSPECTION_PENDING',
      severity: 'MEDIUM',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      firstSeenInActiveFeedAt: null,
      lastSeenInActiveFeedAt: null,
      absentFromActiveFeedAt: null,
      lastActiveSnapshotRunId: null,
      latestSourceRecord: null,
    },
    {
      id: 'cv-21-00710',
      caseNumber: 'CASE-21-00710',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      sourcePin: '1643350004',
      propertyId: null,
      property: null,
      matchStatus: 'UNMATCHED_COUNTY_PIN',
      accelaUrl: 'https://www.omahapermits.com/permitinfo2020/old2',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      severity: 'CRITICAL',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      firstSeenInActiveFeedAt: null,
      lastSeenInActiveFeedAt: null,
      absentFromActiveFeedAt: null,
      lastActiveSnapshotRunId: null,
      latestSourceRecord: null,
    },
    {
      id: 'cv-quarantined-absent',
      caseNumber: 'CASE-23-99999',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      sourcePin: '0726550000',
      propertyId: null,
      property: null,
      matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      severity: 'HIGH',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
    },
  ];

  const mockActiveFeatures = [
    {
      objectid: 1,
      globalid: '',
      permitnum: 'CASE-24-00372',
      pin: '726560000',
      statuscurrent: 'In Violation',
      statuscurrentmapped: 'Active Violation',
      vacant: 'No',
      demo_order: 'No',
      originaladdress1: '2303 Q ST',
      link: 'https://aca-prod.accela.com/OMAHA/Cap/CapDetail.aspx?capID1=24CAP',
      lastupdated: 1784573203000,
    },
    {
      objectid: 2,
      globalid: '',
      permitnum: 'CASE-21-00710',
      pin: '1643320002',
      statuscurrent: 'In Violation',
      statuscurrentmapped: 'Active Violation',
      vacant: 'Yes',
      demo_order: 'Yes',
      originaladdress1: '1723 33 ST N',
      link: 'https://aca-prod.accela.com/OMAHA/Cap/CapDetail.aspx?capID1=21CAP',
      lastupdated: 1763155739000,
    },
    {
      objectid: 3,
      globalid: '',
      permitnum: 'CASE-26-00001',
      pin: '726560000',
      statuscurrent: 'In Violation',
      statuscurrentmapped: 'Active Violation',
      vacant: 'No',
      demo_order: 'No',
      originaladdress1: '2303 Q ST',
      link: 'https://aca-prod.accela.com/OMAHA/Cap/CapDetail.aspx?capID1=26CAP',
      lastupdated: 1785167148000,
    },
  ];

  const collectorPrisma = {
    ingestionRun: {
      create: async () => ({ id: 'run-test-1' }),
      update: async () => ({ id: 'run-test-1' }),
      findFirst: async () => null,
    },
    property: {
      findMany: async (args: any) => {
        const pins: string[] = args?.where?.parcelId?.in || [];
        return Array.from(propMap.values()).filter((p) => pins.includes(p.parcelId));
      },
    },
    codeViolation: {
      count: async () => 1,
      findMany: async (args: any) => {
        if (args?.where?.activeFeedStatus === 'PRESENT_IN_ACTIVE_FEED') {
          return [{ id: 'cv-quarantined-absent', caseNumber: 'CASE-23-99999' }];
        }
        const cases: string[] = args?.where?.caseNumber?.in || [];
        return mockExistingRows.filter((r) => cases.includes(r.caseNumber));
      },
      upsert: async (args: any) => {
        codeViolationUpserts.push(args);
        return { id: 'cv-' + args.where.caseNumber };
      },
      updateMany: async (args: any) => {
        absenceUpdates.push(args);
        return { count: 1 };
      },
    },
    sourceRecord: {
      findUnique: async () => null,
      upsert: async (args: any) => {
        createdSourceRecords.push(args.create);
        return {
          id: 'sr-' + args.create.sourceRecordId,
          rawPayloadJson: args.create.rawPayloadJson,
        };
      },
    },
  };

  const collectorResult = await runAccelaCollector(
    {
      source: 'active',
      mode: 'full',
      dryRun: false,
      allowLargeChangeReviewOverride: true,
      now: new Date('2026-12-16T00:00:00.000Z'),
      fetchJsonFn: async (url: string) => {
        if (url.endsWith('?f=json')) {
          return { editingInfo: { lastEditDate: 1785206656759 } };
        }
        if (url.includes('outStatistics')) {
          return { features: [{ attributes: { min_oid: 1, max_oid: 3, total: 3 } }] };
        }
        return {
          features: mockActiveFeatures.map((attributes) => ({ attributes })),
          exceededTransferLimit: false,
        };
      },
    },
    collectorPrisma as unknown as PrismaClient
  );

  assert.strictEqual(collectorResult.pinConflictCount, 1);
  assert.strictEqual(collectorResult.pinTransitionPendingCount, 1);
  assert.strictEqual(collectorResult.matchedCount, 1, 'Only CASE-26-00001 should count as matched');
  assert.strictEqual(collectorResult.unmatchedCount, 2, 'Both quarantined cases must not count as matched');

  const upsertConflict = codeViolationUpserts.find((u) => u.where.caseNumber === 'CASE-24-00372');
  assert.strictEqual(upsertConflict.update.propertyId, null);
  assert.strictEqual(upsertConflict.update.matchStatus, 'PIN_CONFLICT_REVIEW_REQUIRED');
  assert.strictEqual('sourcePin' in upsertConflict.update, false);
  assert.strictEqual(
    upsertConflict.update.accelaUrl,
    'https://aca-prod.accela.com/OMAHA/Cap/CapDetail.aspx?capID1=24CAP'
  );

  const upsertTransition = codeViolationUpserts.find((u) => u.where.caseNumber === 'CASE-21-00710');
  assert.strictEqual(upsertTransition.update.propertyId, null);
  assert.strictEqual(upsertTransition.update.matchStatus, 'PIN_TRANSITION_PENDING_VERIFICATION');

  const upsertNewPadded = codeViolationUpserts.find((u) => u.where.caseNumber === 'CASE-26-00001');
  assert.strictEqual(upsertNewPadded.create.sourcePin, '0726560000', 'New insert canonicalizes 9-digit PIN');
  assert.strictEqual(upsertNewPadded.create.matchStatus, 'MATCHED_EXACT_PIN');

  const srNewPadded = createdSourceRecords.find((sr) =>
    sr.sourceRecordId.startsWith('CASE-26-00001@')
  );
  assert.strictEqual(
    srNewPadded.rawPayloadJson.pin,
    '726560000',
    'Immutable SourceRecord MUST retain verbatim raw 9-digit upstream PIN'
  );

  const srConflict = createdSourceRecords.find((sr) =>
    sr.sourceRecordId.startsWith('CASE-24-00372@')
  );
  assert.strictEqual(srConflict.propertyId, null);
  assert.strictEqual(srConflict.matchedStatus, 'PIN_CONFLICT_REVIEW_REQUIRED');
  assert.strictEqual(srConflict.rawPayloadJson.pin, '726560000');

  // Absence reconciliation MUST NOT touch propertyId or matchStatus on quarantined records
  const absenceUpdate = absenceUpdates.find(
    (u) => u.data?.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE'
  );
  assert.ok(absenceUpdate, 'Absence update must have executed for CASE-23-99999');
  assert.strictEqual('propertyId' in absenceUpdate.data, false);
  assert.strictEqual('matchStatus' in absenceUpdate.data, false);
  passed++;
  console.log('✔ PASS 6: Collector enforces quarantine, preserves raw SourceRecords, and keeps absence reconciliation safe');

  // -------------------------------------------------------------------------
  // Test 7: Repository, SQL Parity, Summaries, CSV Indicator & Future Scoring Exclusion
  // -------------------------------------------------------------------------
  const prismaActiveConds = buildCodeEnforcementPrismaConditions({
    codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
    hasLatestActiveFeedVacancy: true,
    hasLatestActiveFeedDemoOrder: true,
  });
  const prismaJson = JSON.stringify(prismaActiveConds);
  assert(
    prismaJson.includes('PIN_CONFLICT_REVIEW_REQUIRED') &&
      prismaJson.includes('PIN_TRANSITION_PENDING_VERIFICATION'),
    'Prisma code-enforcement filter conditions must exclude quarantined match statuses'
  );

  const sqlQueries = buildSnapshotSortSqlQueries(
    {
      codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
      hasLatestActiveFeedVacancy: true,
      hasLatestActiveFeedDemoOrder: true,
    },
    'assessed_desc',
    { skip: 0, pageSize: 25 }
  );
  const countSqlText = sqlQueries.countSql.strings.join('?');
  const countSqlValues = sqlQueries.countSql.values;
  assert(
    countSqlText.includes('"matchStatus" NOT IN'),
    'Parameterized SQL query must exclude quarantined matchStatus values'
  );
  assert(
    countSqlValues.includes('PIN_CONFLICT_REVIEW_REQUIRED') &&
      countSqlValues.includes('PIN_TRANSITION_PENDING_VERIFICATION'),
    'Parameterized SQL query values must include both quarantined match statuses'
  );

  const quarantinedViolations = [
    {
      id: 'q1',
      propertyId: 'prop-2303-q',
      caseNumber: 'CASE-24-00372',
      violationDate: '2024-02-14T00:00:00.000Z',
      violationType: 'HOUSING_CODE_INSPECTION',
      severity: 'CRITICAL' as const,
      status: 'Active Violation',
      description: 'In Violation',
      inspectorNotes: null,
      complianceDate: null,
      createdAt: '2026-10-14T00:00:00.000Z',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED' as const,
      isVacant: true,
      hasDemoOrder: true,
    },
    {
      id: 'q2',
      propertyId: 'prop-1723-n33',
      caseNumber: 'CASE-21-00710',
      violationDate: '2021-05-26T00:00:00.000Z',
      violationType: 'HOUSING_CODE_INSPECTION',
      severity: 'CRITICAL' as const,
      status: 'Active Violation',
      description: 'In Violation',
      inspectorNotes: null,
      complianceDate: null,
      createdAt: '2026-10-14T00:00:00.000Z',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      matchStatus: 'PIN_TRANSITION_PENDING_VERIFICATION',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED' as const,
      isVacant: true,
      hasDemoOrder: true,
    },
  ];

  assert.strictEqual(filterNonQuarantinedCodeViolations(quarantinedViolations).length, 0);
  assert.strictEqual(mapCodeViolations(quarantinedViolations).length, 0);

  const summary = summarizePropertyCodeEnforcement(quarantinedViolations);
  assert.strictEqual(summary.totalCases, 0);
  assert.strictEqual(summary.hasLatestActiveFeedCase, false);
  assert.strictEqual(summary.hasLatestActiveFeedDemoOrder, false);
  assert.strictEqual(summary.hasLatestActiveFeedVacancy, false);
  assert.strictEqual(summary.primaryBadge, null);

  // Future scoring defensive guard (scoring remains disabled in app; direct engine call must yield 0 pts)
  const scoreRes = calculateOpportunityScore({
    municipalJurisdiction: 'INSIDE_OMAHA',
    codeViolations: quarantinedViolations,
  });
  assert.strictEqual(scoreRes.totalScore, 0);
  assert.strictEqual(scoreRes.categoryTotals.property, 0);
  assert.strictEqual(scoreRes.breakdown.length, 0);

  // CSV column schema invariance check (27 public, 19 saved)
  assert.strictEqual(PUBLIC_PROPERTY_CSV_COLUMNS.length, 27);
  assert.strictEqual(SAVED_PROPERTY_CSV_COLUMNS.length, 19);
  const codeStatusCol = PUBLIC_PROPERTY_CSV_COLUMNS.find(
    (c) => c.key === 'code_enforcement_status'
  );
  assert.ok(codeStatusCol);
  assert.strictEqual(
    codeStatusCol.value({ codeEnforcementSummary: summary } as any),
    'NONE',
    'CSV code_enforcement_status must report NONE when only quarantined cases exist'
  );
  passed++;
  console.log('✔ PASS 7: Repository Prisma/SQL parity, summaries, CSV indicator, and scoring exclude quarantined violations');

  // -------------------------------------------------------------------------
  // Test 8: Publisher vs. Retrieval Freshness & Zero-Row Context Availability
  // -------------------------------------------------------------------------
  const staleFreshness = buildDirectoryCodeFreshnessContext(
    {
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      latestRunId: 'run-dec-4',
      lastObservedAt: '2026-12-04T06:07:12.128Z',
      upstreamLayerLastEditAt: '2026-07-28T02:44:16.759Z',
      upstreamMaxCaseUpdatedAt: '2026-07-27T15:45:48.000Z',
    },
    new Date('2026-12-16T00:00:00.000Z')
  );
  assert.ok(staleFreshness);
  assert.strictEqual(staleFreshness.hasStaleActiveFeed, true, 'Recent retrieval must NEVER mask stale publisher edit date');
  assert.strictEqual(staleFreshness.publisherDateFormatted, 'Jul 28, 2026');
  assert.strictEqual(staleFreshness.retrievedDateFormatted, 'Dec 4, 2026');
  assert.strictEqual(staleFreshness.maxCaseUpdatedFormatted, 'Jul 27, 2026');
  assert(
    staleFreshness.daysSinceUpdate !== null && staleFreshness.daysSinceUpdate > 140,
    'Days since publisher update must measure from Jul 28, 2026'
  );

  // When publisher timestamps are absent, retrieval date must NEVER be substituted as publisher date
  const retrievalOnly = buildDirectoryCodeFreshnessContext(
    {
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      latestRunId: 'run-dec-4',
      lastObservedAt: '2026-12-04T06:07:12.128Z',
      upstreamLayerLastEditAt: null,
      upstreamMaxCaseUpdatedAt: null,
    },
    new Date('2026-12-16T00:00:00.000Z')
  );
  assert.ok(retrievalOnly);
  assert.strictEqual(retrievalOnly.publisherDateFormatted, null);
  assert.strictEqual(retrievalOnly.retrievedDateFormatted, 'Dec 4, 2026');
  assert.strictEqual(retrievalOnly.publisherFreshnessState, 'UNKNOWN');

  // Zero-row listEligibleProperties MUST still return codeEnforcementPublisherContext
  const zeroRowMockDb = {
    property: {
      count: async () => 0,
      findMany: async () => [],
    },
    ingestionRun: {
      findFirst: async () => ({
        id: 'run-dec-4',
        sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
        completedAt: new Date('2026-12-04T06:07:12.128Z'),
        statsJson: {
          upstreamLayerLastEditAt: '2026-07-28T02:44:16.759Z',
          upstreamMaxCaseUpdatedAt: '2026-07-27T15:45:48.000Z',
        },
      }),
    },
    parcelAssessmentSnapshot: {
      findMany: async () => [],
    },
  } as unknown as PrismaClient;

  const zeroRowRes = await listEligibleProperties(
    { codeEnforcementFilter: 'LATEST_ACTIVE_FEED', zip: '68199' },
    { page: 1, pageSize: 25 },
    zeroRowMockDb
  );
  assert.strictEqual(zeroRowRes.properties.length, 0);
  assert.strictEqual(
    zeroRowRes.codeEnforcementPublisherContext?.upstreamLayerLastEditAt,
    '2026-07-28T02:44:16.759Z'
  );
  assert.strictEqual(
    zeroRowRes.codeEnforcementPublisherContext?.lastObservedAt,
    '2026-12-04T06:07:12.128Z'
  );
  passed++;
  console.log('✔ PASS 8: Publisher vs. retrieval freshness never conflates dates and remains available on 0-row filtered queries');

  // -------------------------------------------------------------------------
  // Test 9: Tax-Sale Year DTO Extraction & Badge Formatting
  // -------------------------------------------------------------------------
  const singleYearSummary = extractObservedTaxSaleSummary([
    {
      matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
      taxYear: '2024',
      lastObservedAt: new Date('2026-10-13T18:00:00.000Z'),
    },
  ]);
  assert.strictEqual(singleYearSummary.hasTaxSaleRecord, true);
  assert.deepStrictEqual(singleYearSummary.taxSaleYears, ['2024']);
  assert.strictEqual(singleYearSummary.latestTaxSaleObservedAt, '2026-10-13T18:00:00.000Z');

  const multiYearSummary = extractObservedTaxSaleSummary([
    { matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY', taxYear: '2022', lastObservedAt: '2026-10-13T00:00:00.000Z' },
    { matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY', taxYear: '2024', lastObservedAt: '2026-10-14T00:00:00.000Z' },
    { matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY', taxYear: '2024', lastObservedAt: '2026-10-13T00:00:00.000Z' },
    { matchStatus: 'UNMATCHED_COUNTY_PIN', taxYear: '2021', lastObservedAt: '2026-10-13T00:00:00.000Z' },
  ]);
  assert.deepStrictEqual(multiYearSummary.taxSaleYears, ['2024', '2022']);

  const nullYearSummary = extractObservedTaxSaleSummary([
    { matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY', taxYear: null, lastObservedAt: null },
  ]);
  assert.strictEqual(nullYearSummary.hasTaxSaleRecord, true);
  assert.deepStrictEqual(nullYearSummary.taxSaleYears, [], 'Missing taxYear must never be fabricated');

  const copy2024 = formatTaxSaleBadgeCopy(['2024']);
  assert.strictEqual(copy2024.label, 'Tax-Sale (2024)');
  assert(copy2024.tooltip.toLowerCase().includes('does not prove current unpaid delinquency or active foreclosure'));

  const copyContiguous = formatTaxSaleBadgeCopy(['2024', '2023']);
  assert.strictEqual(copyContiguous.label, 'Tax-Sale (2023–2024)');

  const copyNonContiguous = formatTaxSaleBadgeCopy(['2024', '2022']);
  assert.strictEqual(copyNonContiguous.label, 'Tax-Sale (2022, 2024)');

  const copyMissing = formatTaxSaleBadgeCopy([]);
  assert.strictEqual(copyMissing.label, 'Tax-Sale Snapshot (Year Unspecified)');
  passed++;
  console.log('✔ PASS 9: Tax-sale DTO & badge copy surface exact observed years without fabricating missing years or implying foreclosure');

  // -------------------------------------------------------------------------
  // Test 10: Reconciliation Script Classifier & Fail-Closed Preconditions
  // -------------------------------------------------------------------------
  const makeRow = (overrides: Partial<DivergentViolationInput>): DivergentViolationInput => ({
    id: 'v-1',
    caseNumber: 'CASE-24-00001',
    sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
    sourcePin: '104140004',
    originalAddress: '100 MAIN ST',
    matchStatus: 'MATCHED_EXACT_PIN',
    activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
    enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
    propertyId: 'prop-1',
    linkedParcelId: '0104140004',
    linkedAddress: '100 MAIN ST',
    linkedAssessorUrl: 'https://beacon.schneidercorp.com',
    historicalPinPropertyId: 'prop-1',
    historicalPinAddress: '100 MAIN ST',
    latestSourceRecordId: 'sr-1',
    latestSourcePayloadPin: '104140004',
    latestSourcePayloadLink: 'https://aca-prod.accela.com/OMAHA/test',
    ...overrides,
  });

  const cFmt = classifyPinDivergenceRow(makeRow({}));
  assert.strictEqual(cFmt.bucket, 'LEADING_ZERO_FORMATTING');
  assert.strictEqual(cFmt.proposedUpdate?.sourcePin, '0104140004');

  const cConflict = classifyPinDivergenceRow(
    makeRow({
      caseNumber: 'CASE-24-00372',
      sourcePin: '0726550000',
      propertyId: 'prop-2303-q',
      linkedParcelId: '0726560000',
      linkedAddress: '2303 Q ST',
      historicalPinPropertyId: 'prop-2305-q',
      historicalPinAddress: '2305 Q ST',
      latestSourcePayloadPin: '726560000',
    })
  );
  assert.strictEqual(cConflict.bucket, 'LIVE_CROSS_PARCEL_CONFLICT');
  assert.strictEqual(cConflict.proposedUpdate?.propertyId, null);
  assert.strictEqual(cConflict.proposedUpdate?.matchStatus, 'PIN_CONFLICT_REVIEW_REQUIRED');

  const cTrans = classifyPinDivergenceRow(
    makeRow({
      caseNumber: 'CASE-21-00710',
      sourcePin: '1643350004',
      propertyId: 'prop-1723-n33',
      linkedParcelId: '1643320002',
      linkedAddress: '1723 N 33 ST',
      historicalPinPropertyId: null,
      historicalPinAddress: null,
      latestSourcePayloadPin: '1643320002',
    })
  );
  assert.strictEqual(cTrans.bucket, 'UNVERIFIED_PIN_TRANSITION');
  assert.strictEqual(cTrans.proposedUpdate?.propertyId, null);
  assert.strictEqual(
    cTrans.proposedUpdate?.matchStatus,
    'PIN_TRANSITION_PENDING_VERIFICATION'
  );

  // Fail-closed preconditions check when DB state differs from expected 303 + 1 + 4
  const driftedCheck = validateReconciliationPreconditions([cFmt, cConflict, cTrans]);
  assert.strictEqual(driftedCheck.passed, false);
  assert(driftedCheck.failures.length > 0);
  passed++;
  console.log('✔ PASS 10: Reconciliation classifier & precondition gate classify deterministically and fail closed on drift');

  console.log(`\n========================================================================`);
  console.log(`  ALL ${passed} STAGE 20B.4 INTEGRITY & TRANSPARENCY TESTS PASSED!`);
  console.log(`========================================================================\n`);
}

runPinReconciliationAndTransparencyTests().catch((err) => {
  console.error('Stage 20b.4 integrity & transparency tests failed:', err);
  process.exit(1);
});
