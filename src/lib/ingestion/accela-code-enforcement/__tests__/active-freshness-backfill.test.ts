import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import {
  classifyViolationActiveFreshness,
  extractCaseNumberFromSourceRecordId,
  runActiveViolationFreshnessBackfill,
  BackfillViolationRow,
  BackfillSourceRecordRow,
  ActiveSnapshotRunSummary,
} from '../active-freshness-backfill';
import {
  ACTIVE_CODE_VIOLATIONS_SOURCE,
  HISTORICAL_ACCELA_SOURCE,
} from '../collector';
import {
  AUTHORIZED_NEON_DEV_ENDPOINT,
  parseBackfillCliArgs,
  REQUIRED_LIVE_CONFIRMATION_TOKEN,
  verifyAuthorizedDevBackfillTarget,
} from '../../../../../scripts/backfill-active-violation-freshness';

interface StatefulViolation extends BackfillViolationRow {
  propertyId: string | null;
  matchStatus: string;
  statusCurrent: string;
  isVacant: boolean;
  hasDemoOrder: boolean;
}

function createOfflineBackfillPrisma(
  seed: {
    violations: StatefulViolation[];
    sourceRecords: BackfillSourceRecordRow[];
    activeRuns: ActiveSnapshotRunSummary[];
  },
  hooks?: {
    failOnUpdateIds?: Set<string>;
  }
) {
  const violations = new Map(seed.violations.map((v) => [v.id, { ...v }]));
  const updateCalls: Array<{ id: string; data: Record<string, any> }> = [];

  const prisma = {
    codeViolation: {
      findMany: async () => Array.from(violations.values()).map((v) => ({ ...v })),
      update: async ({ where, data }: any) => {
        if (hooks?.failOnUpdateIds?.has(where.id)) {
          throw new Error(`Simulated mid-backfill transient DB failure on ${where.id}`);
        }
        const row = violations.get(where.id);
        if (!row) throw new Error(`CodeViolation not found: ${where.id}`);
        updateCalls.push({ id: where.id, data: { ...data } });
        Object.assign(row, data);
        return { ...row };
      },
    },
    sourceRecord: {
      findMany: async ({ where }: any) =>
        seed.sourceRecords
          .filter((sr) => sr.sourceName === where?.sourceName)
          .map((sr) => ({ ...sr })),
    },
    ingestionRun: {
      findMany: async ({ where }: any) =>
        seed.activeRuns
          .filter(
            (r) =>
              where?.sourceName === ACTIVE_CODE_VIOLATIONS_SOURCE && r.status === 'SUCCESS'
          )
          .sort(
            (a, b) =>
              (b.completedAt ?? b.startedAt).getTime() - (a.completedAt ?? a.startedAt).getTime()
          ),
    },
  } as unknown as PrismaClient;

  return { prisma, violations, updateCalls };
}

async function runBackfillTests() {
  console.log('========================================================================');
  console.log('  STAGE 17L.1: ACTIVE VIOLATION FRESHNESS & SAFETY OFFLINE TEST SUITE   ');
  console.log('========================================================================\n');

  let passed = 0;

  // -------------------------------------------------------------------------
  // Test 1: SourceRecord case-number extraction (in-place & versioned IDs)
  // -------------------------------------------------------------------------
  assert.strictEqual(extractCaseNumberFromSourceRecordId('CASE-25-00123'), 'CASE-25-00123');
  assert.strictEqual(extractCaseNumberFromSourceRecordId('CASE-25-00123@abcdef0123456789'), 'CASE-25-00123');
  passed++;
  console.log('✔ PASS 1: extractCaseNumberFromSourceRecordId handles both in-place and versioned snapshot IDs');

  // -------------------------------------------------------------------------
  // Test 2: Previously observed active cases (PRESENT & ABSENT) via authoritative
  //         SourceRecord provenance even when latestSourceRecordId changed
  // -------------------------------------------------------------------------
  {
    const run1Completed = new Date('2026-10-01T12:00:00.000Z');
    const run2Completed = new Date('2026-10-28T00:31:29.220Z');
    const runMap = new Map<string, Date>([
      ['run-active-1', run1Completed],
      ['run-active-2', run2Completed],
    ]);
    const latestRun: ActiveSnapshotRunSummary = {
      id: 'run-active-2',
      startedAt: new Date('2026-10-28T00:30:51.000Z'),
      completedAt: run2Completed,
      status: 'SUCCESS',
    };

    const decPresent = classifyViolationActiveFreshness({
      violation: {
        id: 'v-a',
        caseNumber: 'CASE-24-00001',
        sourceName: HISTORICAL_ACCELA_SOURCE,
        enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
        statusCurrentMapped: 'Active Violation',
        complianceDate: null,
        lastUpdatedSource: new Date('2026-07-27T15:45:48.000Z'),
        latestSourceRecordId: 'sr-hist-overwrote-latest',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      },
      activeSourceRecords: [
        {
          id: 'sr-act-1',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: 'CASE-24-00001@oldhash',
          ingestionRunId: 'run-active-1',
          ingestedAt: new Date('2026-10-01T11:59:00.000Z'),
        },
        {
          id: 'sr-act-2',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: 'CASE-24-00001',
          ingestionRunId: 'run-active-2',
          ingestedAt: new Date('2026-10-28T00:31:10.000Z'),
        },
      ],
      historicalSourceRecords: [
        {
          id: 'sr-hist-overwrote-latest',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          sourceRecordId: 'CASE-24-00001',
          ingestionRunId: 'run-hist',
          ingestedAt: new Date('2026-10-14T00:00:00.000Z'),
        },
      ],
      latestSuccessfulActiveRun: latestRun,
      runCompletedAtById: runMap,
    });

    assert.strictEqual(decPresent.kind, 'CLASSIFIED');
    assert.strictEqual(decPresent.target.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    assert.strictEqual(decPresent.target.firstSeenInActiveFeedAt?.toISOString(), '2026-10-01T11:59:00.000Z');
    assert.strictEqual(decPresent.target.lastSeenInActiveFeedAt?.toISOString(), run2Completed.toISOString());
    assert.strictEqual(decPresent.target.absentFromActiveFeedAt, null);
    assert.strictEqual(decPresent.target.lastActiveSnapshotRunId, 'run-active-2');

    const decAbsent = classifyViolationActiveFreshness({
      violation: {
        id: 'v-b',
        caseNumber: 'CASE-24-00002',
        sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
        enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
        statusCurrentMapped: 'Active Violation',
        complianceDate: null,
        lastUpdatedSource: new Date('2026-07-27T15:45:48.000Z'),
        latestSourceRecordId: 'sr-hist-other',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      },
      activeSourceRecords: [
        {
          id: 'sr-act-old',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: 'CASE-24-00002',
          ingestionRunId: 'run-active-1',
          ingestedAt: new Date('2026-10-01T11:58:00.000Z'),
        },
      ],
      historicalSourceRecords: [],
      latestSuccessfulActiveRun: latestRun,
      runCompletedAtById: runMap,
    });

    assert.strictEqual(decAbsent.kind, 'CLASSIFIED');
    assert.strictEqual(decAbsent.target.activeFeedStatus, 'ABSENT_FROM_LATEST_ACTIVE');
    assert.strictEqual(decAbsent.target.firstSeenInActiveFeedAt?.toISOString(), '2026-10-01T11:58:00.000Z');
    assert.strictEqual(decAbsent.target.lastSeenInActiveFeedAt?.toISOString(), run1Completed.toISOString());
    assert.strictEqual(decAbsent.target.absentFromActiveFeedAt?.toISOString(), run2Completed.toISOString());
    assert.strictEqual(decAbsent.target.lastActiveSnapshotRunId, 'run-active-2');

    passed++;
    console.log('✔ PASS 2: Previously observed active cases (PRESENT & ABSENT) classified via authoritative SourceRecord provenance');
  }

  // -------------------------------------------------------------------------
  // Test 3: Historical-only cases (ACTIVE, CITATION, PENDING, CLOSED)
  //         never accidentally closed and classified as HISTORICAL_BASELINE_ONLY
  // -------------------------------------------------------------------------
  {
    const stages = [
      'ACTIVE_CONFIRMED_VIOLATION',
      'ACTIVE_LEGAL_CITATION',
      'INSPECTION_PENDING',
      'CLOSED_HISTORICAL',
    ] as const;

    for (const stage of stages) {
      const dec = classifyViolationActiveFreshness({
        violation: {
          id: `v-${stage}`,
          caseNumber: `CASE-23-${stage}`,
          sourceName: HISTORICAL_ACCELA_SOURCE,
          enforcementStage: stage,
          statusCurrentMapped: stage.startsWith('CLOSED') ? 'Closed' : 'Active Violation',
          complianceDate: null,
          lastUpdatedSource: new Date('2024-02-29T06:00:00.000Z'),
          latestSourceRecordId: `sr-${stage}`,
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
        },
        activeSourceRecords: [],
        historicalSourceRecords: [
          {
            id: `sr-${stage}`,
            sourceName: HISTORICAL_ACCELA_SOURCE,
            sourceRecordId: `CASE-23-${stage}`,
            ingestionRunId: 'run-hist-1',
            ingestedAt: new Date('2026-10-14T00:00:00.000Z'),
          },
        ],
        latestSuccessfulActiveRun: {
          id: 'run-active-2',
          startedAt: new Date('2026-10-28T00:30:51.000Z'),
          completedAt: new Date('2026-10-28T00:31:29.220Z'),
          status: 'SUCCESS',
        },
        runCompletedAtById: new Map(),
      });

      assert.strictEqual(dec.kind, 'CLASSIFIED');
      assert.strictEqual(dec.target.activeFeedStatus, 'HISTORICAL_BASELINE_ONLY');
      assert.strictEqual(dec.target.firstSeenInActiveFeedAt, null);
      assert.strictEqual(dec.target.lastSeenInActiveFeedAt, null);
      assert.strictEqual(dec.target.absentFromActiveFeedAt, null);
      assert.strictEqual(dec.target.lastActiveSnapshotRunId, null);
    }

    passed++;
    console.log('✔ PASS 3: Historical-only cases across all stages classify as HISTORICAL_BASELINE_ONLY without accidental closure');
  }

  // -------------------------------------------------------------------------
  // Test 4: Missing & contradictory SourceRecord provenance fail closed
  // -------------------------------------------------------------------------
  {
    const missingProv = classifyViolationActiveFreshness({
      violation: {
        id: 'v-missing',
        caseNumber: 'CASE-99-00001',
        sourceName: HISTORICAL_ACCELA_SOURCE,
        enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
        statusCurrentMapped: 'Active Violation',
        complianceDate: null,
        lastUpdatedSource: null,
        latestSourceRecordId: null,
      },
      activeSourceRecords: [],
      historicalSourceRecords: [],
      latestSuccessfulActiveRun: null,
      runCompletedAtById: new Map(),
    });
    assert.strictEqual(missingProv.kind, 'AMBIGUOUS');
    assert.strictEqual(missingProv.ambiguityReason, 'MISSING_ALL_SOURCE_PROVENANCE');

    const contradictoryProv = classifyViolationActiveFreshness({
      violation: {
        id: 'v-contradictory',
        caseNumber: 'CASE-99-00002',
        sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
        enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
        statusCurrentMapped: 'Active Violation',
        complianceDate: null,
        lastUpdatedSource: null,
        latestSourceRecordId: 'sr-hist-only',
      },
      activeSourceRecords: [],
      historicalSourceRecords: [
        {
          id: 'sr-hist-only',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          sourceRecordId: 'CASE-99-00002',
          ingestionRunId: 'run-hist-1',
          ingestedAt: new Date('2026-10-14T00:00:00.000Z'),
        },
      ],
      latestSuccessfulActiveRun: null,
      runCompletedAtById: new Map(),
    });
    assert.strictEqual(contradictoryProv.kind, 'AMBIGUOUS');
    assert.strictEqual(
      contradictoryProv.ambiguityReason,
      'ACTIVE_SOURCE_NAME_WITHOUT_ACTIVE_PROVENANCE'
    );

    passed++;
    console.log('✔ PASS 4: Missing and contradictory SourceRecord provenance fail closed as AMBIGUOUS');
  }

  // -------------------------------------------------------------------------
  // Test 5: Dry-run (0 writes), official status & property-link preservation,
  //         publisher freshness separation, and repeated backfill (0 extra writes)
  // -------------------------------------------------------------------------
  {
    const run1Completed = new Date('2026-10-01T12:00:00.000Z');
    const run2Completed = new Date('2026-10-28T00:31:29.220Z');
    const julyPublisherDate = new Date('2026-07-27T15:45:48.000Z');
    const evalNow = new Date('2026-12-03T23:30:00.000Z');

    const db = createOfflineBackfillPrisma({
      violations: [
        {
          id: 'v-present',
          caseNumber: 'CASE-25-01000',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          complianceDate: null,
          lastUpdatedSource: julyPublisherDate,
          latestSourceRecordId: 'sr-present',
          propertyId: 'prop-100',
          matchStatus: 'MATCHED_EXACT_PIN',
          isVacant: true,
          hasDemoOrder: false,
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          firstSeenInActiveFeedAt: null,
          lastSeenInActiveFeedAt: null,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: null,
        },
        {
          id: 'v-absent',
          caseNumber: 'CASE-25-01001',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          complianceDate: null,
          lastUpdatedSource: julyPublisherDate,
          latestSourceRecordId: 'sr-absent',
          propertyId: 'prop-101',
          matchStatus: 'MATCHED_EXACT_PIN',
          isVacant: false,
          hasDemoOrder: true,
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          firstSeenInActiveFeedAt: null,
          lastSeenInActiveFeedAt: null,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: null,
        },
        {
          id: 'v-hist-active',
          caseNumber: 'CASE-23-09999',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          complianceDate: null,
          lastUpdatedSource: new Date('2024-02-29T06:00:00.000Z'),
          latestSourceRecordId: 'sr-hist-active',
          propertyId: 'prop-102',
          matchStatus: 'MATCHED_EXACT_PIN',
          isVacant: true,
          hasDemoOrder: true,
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          firstSeenInActiveFeedAt: null,
          lastSeenInActiveFeedAt: null,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: null,
        },
        {
          id: 'v-missing-prov',
          caseNumber: 'CASE-99-00001',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          complianceDate: null,
          lastUpdatedSource: null,
          latestSourceRecordId: null,
          propertyId: null,
          matchStatus: 'UNMATCHED_COUNTY_PIN',
          isVacant: false,
          hasDemoOrder: false,
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          firstSeenInActiveFeedAt: null,
          lastSeenInActiveFeedAt: null,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: null,
        },
      ],
      sourceRecords: [
        {
          id: 'sr-present',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: 'CASE-25-01000',
          ingestionRunId: 'run-active-2',
          ingestedAt: new Date('2026-10-28T00:31:00.000Z'),
        },
        {
          id: 'sr-absent',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: 'CASE-25-01001',
          ingestionRunId: 'run-active-1',
          ingestedAt: new Date('2026-10-01T11:55:00.000Z'),
        },
        {
          id: 'sr-hist-active',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          sourceRecordId: 'CASE-23-09999',
          ingestionRunId: 'run-hist-1',
          ingestedAt: new Date('2026-10-14T00:00:00.000Z'),
        },
      ],
      activeRuns: [
        { id: 'run-active-1', startedAt: new Date('2026-10-01T11:50:00.000Z'), completedAt: run1Completed, status: 'SUCCESS' },
        { id: 'run-active-2', startedAt: new Date('2026-10-28T00:30:51.000Z'), completedAt: run2Completed, status: 'SUCCESS' },
      ],
    });

    // Dry-run executes 0 writes and flags July 2026 publisher stagnation
    const dryReport = await runActiveViolationFreshnessBackfill(db.prisma, { dryRun: true, now: evalNow });
    assert.strictEqual(db.updateCalls.length, 0);
    assert.strictEqual(dryReport.classifiedPresentInActiveFeed, 1);
    assert.strictEqual(dryReport.classifiedAbsentFromLatestActive, 1);
    assert.strictEqual(dryReport.classifiedHistoricalBaselineOnly, 1);
    assert.strictEqual(dryReport.ambiguousSkippedCount, 1);
    assert(dryReport.publisherFreshnessWarning?.includes('NOT confirmed current enforcement status'));

    // Live run writes ONLY the 5 freshness columns
    const live1 = await runActiveViolationFreshnessBackfill(db.prisma, { dryRun: false, now: evalNow });
    assert.strictEqual(live1.updatedRowsCount, 2);
    assert.strictEqual(db.updateCalls.length, 2);
    const allowedKeys = new Set([
      'activeFeedStatus',
      'firstSeenInActiveFeedAt',
      'lastSeenInActiveFeedAt',
      'absentFromActiveFeedAt',
      'lastActiveSnapshotRunId',
    ]);
    for (const call of db.updateCalls) {
      for (const k of Object.keys(call.data)) {
        assert(allowedKeys.has(k), `Unexpected column mutation: ${k}`);
      }
    }

    // Verify official status and property links preserved verbatim
    const absentRow = db.violations.get('v-absent')!;
    assert.strictEqual(absentRow.enforcementStage, 'ACTIVE_CONFIRMED_VIOLATION');
    assert.strictEqual(absentRow.statusCurrent, 'In Violation');
    assert.strictEqual(absentRow.statusCurrentMapped, 'Active Violation');
    assert.strictEqual(absentRow.complianceDate, null);
    assert.strictEqual(absentRow.propertyId, 'prop-101');
    assert.strictEqual(absentRow.matchStatus, 'MATCHED_EXACT_PIN');
    assert.strictEqual(absentRow.hasDemoOrder, true);

    // Repeated execution performs strictly 0 writes
    db.updateCalls.length = 0;
    const live2 = await runActiveViolationFreshnessBackfill(db.prisma, {
      dryRun: false,
      now: new Date('2026-12-04T00:00:00.000Z'),
    });
    assert.strictEqual(live2.updatedRowsCount, 0);
    assert.strictEqual(live2.unchangedRowsCount, 3);
    assert.strictEqual(db.updateCalls.length, 0);

    passed++;
    console.log('✔ PASS 5: Official case status & property links preserved, publisher staleness distinguished, repeated backfill executes 0 writes');
  }

  // -------------------------------------------------------------------------
  // Test 6: Interrupted backfill and safe retry convergence
  // -------------------------------------------------------------------------
  {
    const runCompleted = new Date('2026-10-28T00:31:29.220Z');
    const makeRow = (n: number): StatefulViolation => ({
      id: `v-retry-${n}`,
      caseNumber: `CASE-25-0200${n}`,
      sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      statusCurrent: 'In Violation',
      statusCurrentMapped: 'Active Violation',
      complianceDate: null,
      lastUpdatedSource: new Date('2026-07-27T15:45:48.000Z'),
      latestSourceRecordId: `sr-retry-${n}`,
      propertyId: `prop-retry-${n}`,
      matchStatus: 'MATCHED_EXACT_PIN',
      isVacant: false,
      hasDemoOrder: false,
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      firstSeenInActiveFeedAt: null,
      lastSeenInActiveFeedAt: null,
      absentFromActiveFeedAt: null,
      lastActiveSnapshotRunId: null,
    });

    const failSet = new Set<string>(['v-retry-2']);
    const db = createOfflineBackfillPrisma(
      {
        violations: [makeRow(1), makeRow(2), makeRow(3)],
        sourceRecords: [1, 2, 3].map((n) => ({
          id: `sr-retry-${n}`,
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: `CASE-25-0200${n}`,
          ingestionRunId: 'run-active-2',
          ingestedAt: new Date('2026-10-28T00:31:00.000Z'),
        })),
        activeRuns: [
          { id: 'run-active-2', startedAt: new Date('2026-10-28T00:30:51.000Z'), completedAt: runCompleted, status: 'SUCCESS' },
        ],
      },
      { failOnUpdateIds: failSet }
    );

    // Attempt 1 fails mid-chunk on v-retry-2 (v-retry-1 & v-retry-3 succeed in Promise.all)
    let threwOnInterrupt = false;
    try {
      await runActiveViolationFreshnessBackfill(db.prisma, { dryRun: false });
    } catch (err: any) {
      threwOnInterrupt = err.message.includes('Simulated mid-backfill transient DB failure on v-retry-2');
    }
    assert.strictEqual(threwOnInterrupt, true, 'Interrupted run must surface failure');
    assert.strictEqual(db.violations.get('v-retry-1')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    assert.strictEqual(db.violations.get('v-retry-2')!.activeFeedStatus, 'HISTORICAL_BASELINE_ONLY');
    assert.strictEqual(db.violations.get('v-retry-3')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');

    // Attempt 2 (retry after transient failure clears): writes ONLY the 1 remaining row (v-retry-2)
    failSet.clear();
    db.updateCalls.length = 0;
    const retryReport = await runActiveViolationFreshnessBackfill(db.prisma, { dryRun: false });
    assert.strictEqual(retryReport.updatedRowsCount, 1, 'Retry must update only the previously failed row');
    assert.strictEqual(retryReport.unchangedRowsCount, 2, 'Already-completed rows must be skipped cleanly');
    assert.strictEqual(db.updateCalls.length, 1);
    assert.strictEqual(db.updateCalls[0].id, 'v-retry-2');
    assert.strictEqual(db.violations.get('v-retry-2')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');

    // Attempt 3: 0 writes
    db.updateCalls.length = 0;
    const verifyReport = await runActiveViolationFreshnessBackfill(db.prisma, { dryRun: false });
    assert.strictEqual(verifyReport.updatedRowsCount, 0);
    assert.strictEqual(verifyReport.unchangedRowsCount, 3);
    assert.strictEqual(db.updateCalls.length, 0);

    passed++;
    console.log('✔ PASS 6: Interrupted backfill recovers cleanly on retry, updating only unfinished rows and converging to 0 writes');
  }

  // -------------------------------------------------------------------------
  // Test 7: Neon branch preflight & live confirmation-token safeguards
  // -------------------------------------------------------------------------
  {
    const validDevEnv = {
      NEON_DEV_ENDPOINT_ID: AUTHORIZED_NEON_DEV_ENDPOINT,
      DATABASE_URL: `postgresql://user:pass@${AUTHORIZED_NEON_DEV_ENDPOINT}-pooler.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require`,
      DIRECT_URL: `postgresql://user:pass@${AUTHORIZED_NEON_DEV_ENDPOINT}.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require`,
    };

    const ok = verifyAuthorizedDevBackfillTarget(validDevEnv);
    assert.strictEqual(ok.valid, true);
    assert.strictEqual(ok.expectedEndpointId, AUTHORIZED_NEON_DEV_ENDPOINT);

    // Must fail closed if NEON_DEV_ENDPOINT_ID is missing
    assert.throws(
      () => verifyAuthorizedDevBackfillTarget({ ...validDevEnv, NEON_DEV_ENDPOINT_ID: '' }),
      /FAIL CLOSED/
    );

    // Must fail closed if pointing to Neon TEST or production endpoint
    assert.throws(
      () =>
        verifyAuthorizedDevBackfillTarget({
          NEON_DEV_ENDPOINT_ID: 'ep-some-test-branch-1234',
          DATABASE_URL: 'postgresql://user:pass@ep-some-test-branch-1234-pooler.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require',
          DIRECT_URL: 'postgresql://user:pass@ep-some-test-branch-1234.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require',
        }),
      /does not match authorized DEV endpoint/
    );

    // Must fail closed if DATABASE_URL targets a different Neon host even when NEON_DEV_ENDPOINT_ID is right
    assert.throws(
      () =>
        verifyAuthorizedDevBackfillTarget({
          ...validDevEnv,
          DATABASE_URL: 'postgresql://user:pass@ep-prod-branch-9999-pooler.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require',
        }),
      /DATABASE_URL|Safety|Preflight|mismatch/i
    );

    // CLI mode & confirmation token guards
    assert.strictEqual(parseBackfillCliArgs([], {}).dryRun, true, 'Default mode must be dry-run');
    assert.strictEqual(parseBackfillCliArgs(['--dry-run'], {}).dryRun, true);
    assert.strictEqual(
      parseBackfillCliArgs(['--execute-live', '--dry-run', `--confirm-live=${REQUIRED_LIVE_CONFIRMATION_TOKEN}`], {}).dryRun,
      true,
      '--dry-run must override --execute-live'
    );
    assert.throws(
      () => parseBackfillCliArgs(['--execute-live'], {}),
      /SAFEGUARD ERROR: Live backfill requires explicit confirmation token/
    );
    assert.throws(
      () => parseBackfillCliArgs(['--execute-live', '--confirm-live=WRONG_TOKEN'], {}),
      /SAFEGUARD ERROR: Live backfill requires explicit confirmation token/
    );
    assert.strictEqual(
      parseBackfillCliArgs(['--execute-live', `--confirm-live=${REQUIRED_LIVE_CONFIRMATION_TOKEN}`], {}).dryRun,
      false
    );

    passed++;
    console.log('✔ PASS 7: Neon DEV branch preflight and live confirmation token fail closed on wrong branches or missing tokens');
  }

  // -------------------------------------------------------------------------
  // Test 8: down.sql safety check — must NOT touch _prisma_migrations
  // -------------------------------------------------------------------------
  {
    const downSqlPath = path.resolve(
      process.cwd(),
      'prisma/migrations/20261204000000_add_code_violation_active_feed_freshness/down.sql'
    );
    const downSql = fs.readFileSync(downSqlPath, 'utf8');
    const executableLines = downSql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');

    assert.strictEqual(
      /DELETE\s+FROM\s+["']?_prisma_migrations["']?/i.test(executableLines),
      false,
      'down.sql must NOT execute DELETE FROM "_prisma_migrations"'
    );
    assert.strictEqual(
      /DROP\s+TYPE\s+IF\s+EXISTS\s+"ActiveViolationFeedStatus"/i.test(executableLines),
      true,
      'down.sql must drop ActiveViolationFeedStatus enum'
    );

    passed++;
    console.log('✔ PASS 8: down.sql separates schema rollback from _prisma_migrations history reconciliation');
  }

  console.log('\n========================================================================');
  console.log(`  ALL ${passed} ACTIVE VIOLATION FRESHNESS & SAFETY TESTS PASSED!`);
  console.log('========================================================================\n');
}

runBackfillTests().catch((err) => {
  console.error('Active freshness backfill test failed:', err);
  process.exit(1);
});
