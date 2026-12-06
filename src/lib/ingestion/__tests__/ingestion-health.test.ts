import assert from 'node:assert';
import { PrismaClient } from '@prisma/client';
import {
  checkIngestionHealth,
  FRESHNESS_THRESHOLDS_HOURS,
  evaluatePipelineHealth,
  evaluateUpstreamFreshness,
} from '../../../../scripts/check-ingestion-health';

/**
 * Builds a 100% offline, deterministic mock PrismaClient representing all 5 municipal
 * sources at a fixed reference timestamp so tests never depend on live Neon DEV state.
 */
function createDeterministicHealthFixturePrisma(fixedNow: number) {
  const hourMs = 60 * 60 * 1000;
  const dayMs = 24 * hourMs;

  const sourceRecordCounts: Record<string, number> = {
    OMAHA_CODE_VIOLATIONS_ACTIVE: 1175,
    OMAHA_ACCELA_CODE_ENFORCEMENT: 12153,
    OMAHA_HOTLINE: 2592,
    DOUGLAS_COUNTY_TAX_LIEN: 380,
    DOUGLAS_COUNTY_ASSESSOR: 217423,
  };

  // Fixture active violations: 1,170 linked + 5 unmatched = 1,175 total (stagnant publisher 95d ago)
  const activeViolationRows = [
    ...Array.from({ length: 1170 }, (_, idx) => ({
      id: `cv-linked-${idx}`,
      propertyId: `prop-${idx}`,
      lastUpdatedSource: new Date(fixedNow - 95 * dayMs),
    })),
    ...Array.from({ length: 5 }, (_, idx) => ({
      id: `cv-unmatched-${idx}`,
      propertyId: null,
      lastUpdatedSource: new Date(fixedNow - 95 * dayMs),
    })),
  ];

  // Fixture IngestionRuns:
  // - OMAHA_CODE_VIOLATIONS_ACTIVE: synced 2h ago (HEALTHY pipeline, STAGNANT 95d publisher)
  // - OMAHA_ACCELA_CODE_ENFORCEMENT: synced 900h ago (HEALTHY within 8760h annual baseline, STATIC_BASELINE)
  // - OMAHA_HOTLINE: synced 200h ago (STALE > 168h threshold, FRESH 2d publisher)
  // - DOUGLAS_COUNTY_TAX_LIEN: synced 100h ago (HEALTHY <= 720h)
  // - DOUGLAS_COUNTY_ASSESSOR: synced 100h ago (HEALTHY <= 720h)
  const latestRuns: Record<string, { id: string; status: string; startedAt: Date; completedAt: Date | null }> = {
    OMAHA_CODE_VIOLATIONS_ACTIVE: {
      id: 'fixture-run-active',
      status: 'SUCCESS',
      startedAt: new Date(fixedNow - 2 * hourMs),
      completedAt: new Date(fixedNow - 2 * hourMs),
    },
    OMAHA_ACCELA_CODE_ENFORCEMENT: {
      id: 'fixture-run-historical',
      status: 'SUCCESS',
      startedAt: new Date(fixedNow - 900 * hourMs),
      completedAt: new Date(fixedNow - 900 * hourMs),
    },
    OMAHA_HOTLINE: {
      id: 'fixture-run-hotline-stale',
      status: 'SUCCESS',
      startedAt: new Date(fixedNow - 200 * hourMs),
      completedAt: new Date(fixedNow - 200 * hourMs),
    },
    DOUGLAS_COUNTY_TAX_LIEN: {
      id: 'fixture-run-tax',
      status: 'SUCCESS',
      startedAt: new Date(fixedNow - 100 * hourMs),
      completedAt: new Date(fixedNow - 100 * hourMs),
    },
    DOUGLAS_COUNTY_ASSESSOR: {
      id: 'fixture-run-assessor',
      status: 'SUCCESS',
      startedAt: new Date(fixedNow - 100 * hourMs),
      completedAt: new Date(fixedNow - 100 * hourMs),
    },
  };

  return {
    sourceRecord: {
      count: async ({ where }: any) => sourceRecordCounts[where?.sourceName] ?? 0,
    },
    codeViolation: {
      findMany: async ({ where }: any) => {
        if (where?.latestSourceRecord?.sourceName === 'OMAHA_CODE_VIOLATIONS_ACTIVE') {
          return activeViolationRows;
        }
        return [];
      },
      count: async ({ where }: any) => {
        if (where?.sourceName === 'OMAHA_ACCELA_CODE_ENFORCEMENT') {
          if (where?.propertyId?.not === null) return 11485;
          if (where?.propertyId === null) return 668;
          return 12153;
        }
        return 0;
      },
      aggregate: async () => ({
        _max: { lastUpdatedSource: new Date(fixedNow - 365 * dayMs) },
      }),
    },
    hotlineReport: {
      count: async ({ where }: any = {}) => {
        if (where?.propertyId?.not === null) return 215;
        if (where?.propertyId === null) return 2323;
        return 2538;
      },
      aggregate: async () => ({
        _max: {
          sourceEditedAt: new Date(fixedNow - 2 * dayMs),
          sourceCreatedAt: new Date(fixedNow - 3 * dayMs),
        },
      }),
    },
    taxLienRecord: {
      count: async ({ where }: any = {}) => {
        if (where?.propertyId?.not === null) return 379;
        if (where?.propertyId === null) return 1;
        return 380;
      },
      aggregate: async () => ({
        _max: { lastObservedAt: new Date(fixedNow - 5 * dayMs) },
      }),
    },
    property: {
      count: async () => 217347,
      aggregate: async () => ({
        _max: { updatedAt: new Date(fixedNow - 10 * dayMs) },
      }),
    },
    ingestionRun: {
      findFirst: async ({ where }: any) => latestRuns[where?.sourceName] ?? null,
    },
  } as unknown as PrismaClient;
}

async function runHealthMonitorTests() {
  console.log('========================================================================');
  console.log('  INGESTION HEALTH & FRESHNESS MONITOR DETERMINISTIC UNIT TEST SUITE    ');
  console.log('========================================================================\n');

  let passed = 0;
  const fixedNow = Date.parse('2026-12-03T18:00:00.000Z');
  const fixturePrisma = createDeterministicHealthFixturePrisma(fixedNow);

  // -------------------------------------------------------------------------
  // Test 1: Source Registry Completeness & Cadence Thresholds
  // -------------------------------------------------------------------------
  const expectedSources = [
    'OMAHA_CODE_VIOLATIONS_ACTIVE',
    'OMAHA_ACCELA_CODE_ENFORCEMENT',
    'OMAHA_HOTLINE',
    'DOUGLAS_COUNTY_TAX_LIEN',
    'DOUGLAS_COUNTY_ASSESSOR',
  ];

  for (const s of expectedSources) {
    assert(s in FRESHNESS_THRESHOLDS_HOURS, `Source ${s} must have a defined freshness threshold`);
  }
  assert.strictEqual(FRESHNESS_THRESHOLDS_HOURS.OMAHA_CODE_VIOLATIONS_ACTIVE, 48, 'Active code violations threshold must be 48h');
  assert.strictEqual(FRESHNESS_THRESHOLDS_HOURS.OMAHA_HOTLINE, 168, 'Hotline threshold must be 168h (7 days)');
  assert.strictEqual(FRESHNESS_THRESHOLDS_HOURS.DOUGLAS_COUNTY_TAX_LIEN, 720, 'Tax lien threshold must be 720h (30 days)');
  assert.strictEqual(FRESHNESS_THRESHOLDS_HOURS.DOUGLAS_COUNTY_ASSESSOR, 720, 'County Assessor threshold must be 720h (30 days)');
  passed++;
  console.log('✔ PASS 1: All 5 municipal data sources are registered with appropriate operational cadence thresholds');

  // -------------------------------------------------------------------------
  // Test 2: Active Code Violations Full Domain Count Representation (Fixture)
  // -------------------------------------------------------------------------
  const { allHealthy, sources } = await checkIngestionHealth({
    skipPreflight: true,
    prismaClient: fixturePrisma,
    now: fixedNow,
    quiet: true,
  });
  const activeSource = sources.find((s) => s.sourceName === 'OMAHA_CODE_VIOLATIONS_ACTIVE');

  assert.strictEqual(allHealthy, false, 'Aggregate health must be false when any fixture source is STALE');
  assert(activeSource, 'OMAHA_CODE_VIOLATIONS_ACTIVE must be present in health check results');
  assert.strictEqual(activeSource.totalSourceRecords, 1175, 'Active source must report 1,175 raw source records');
  assert.strictEqual(
    activeSource.totalDomainRecords,
    1175,
    'Active source must represent all 1,175 domain cases (including historical overlap cases)'
  );
  assert.strictEqual(activeSource.linkedCount, 1170, 'Active source must report 1,170 linked cases');
  assert.strictEqual(activeSource.unmatchedCount, 5, 'Active source must report 5 unmatched cases');
  passed++;
  console.log('✔ PASS 2: Active source metrics accurately reflect all 1,175 active cases from deterministic fixture');

  // -------------------------------------------------------------------------
  // Test 3: Distinction Between Pipeline Sync and Upstream Data Freshness
  // -------------------------------------------------------------------------
  assert.strictEqual(activeSource.pipelineHealth, 'HEALTHY', 'Active pipeline synced 2h ago must be HEALTHY');
  assert.strictEqual(activeSource.hoursSinceLastSuccess, 2, 'Active pipeline sync age must be 2h');
  assert.strictEqual(activeSource.upstreamDataFreshness, 'STAGNANT', 'Upstream data 95d old must report STAGNANT');
  assert(activeSource.upstreamStatusMessage.includes('WARNING: Stagnant'), 'Must include explicit stagnant warning');
  assert.strictEqual(activeSource.daysSinceUpstreamUpdate, 95, 'Days since upstream update must equal 95d');

  // Direct evaluator unit checks: fresh pipeline sync with stagnant upstream dataset
  const mockHealthyPipeline = evaluatePipelineHealth({
    source: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
    latestRun: { id: 'run-fresh', status: 'SUCCESS', startedAt: new Date(fixedNow - 2 * 3600 * 1000) },
    lastSuccessRun: { id: 'run-fresh', completedAt: new Date(fixedNow - 2 * 3600 * 1000) },
    now: fixedNow,
  });
  const mockStagnantUpstream = evaluateUpstreamFreshness({
    source: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
    latestUpstreamUpdateAt: new Date(fixedNow - 95 * 86400 * 1000),
    now: fixedNow,
  });

  assert.strictEqual(mockHealthyPipeline.pipelineHealth, 'HEALTHY', 'Pipeline sync within 48h must report HEALTHY');
  assert.strictEqual(mockStagnantUpstream.upstreamDataFreshness, 'STAGNANT', 'Upstream dataset > 30d must report STAGNANT');
  assert(mockStagnantUpstream.upstreamStatusMessage.includes('WARNING: Stagnant'), 'Stagnant dataset must emit warning message');
  passed++;
  console.log('✔ PASS 3: Health monitor distinguishes pipeline sync freshness from upstream publisher data age');

  // -------------------------------------------------------------------------
  // Test 4: Detection of Stale vs Healthy Pipeline Sync (Fixture-Driven)
  // -------------------------------------------------------------------------
  const hotlineSource = sources.find((s) => s.sourceName === 'OMAHA_HOTLINE');
  assert(hotlineSource, 'OMAHA_HOTLINE must be present in health check results');
  assert.strictEqual(hotlineSource.pipelineHealth, 'STALE', 'Fixture Hotline synced 200h ago must be STALE (> 168h)');
  assert(hotlineSource.alert.includes('WARNING: Ingestion Stale'), 'Alert message must flag stale ingestion');
  assert.strictEqual(hotlineSource.upstreamDataFreshness, 'FRESH', 'Fixture Hotline publisher 2d ago must report FRESH');

  const freshHotlineEval = evaluatePipelineHealth({
    source: 'OMAHA_HOTLINE',
    latestRun: { id: 'run-hotline-recent', status: 'SUCCESS', startedAt: new Date(fixedNow - 1 * 3600 * 1000) },
    lastSuccessRun: { id: 'run-hotline-recent', completedAt: new Date(fixedNow - 1 * 3600 * 1000) },
    now: fixedNow,
  });
  assert.strictEqual(freshHotlineEval.pipelineHealth, 'HEALTHY', 'Hotline synced 1h ago must report HEALTHY');
  passed++;
  console.log('✔ PASS 4: Health monitor reliably detects both stale (>168h) and healthy Hotline synchronization');

  // -------------------------------------------------------------------------
  // Test 5: Historical Accela Baseline Stability
  // -------------------------------------------------------------------------
  const histSource = sources.find((s) => s.sourceName === 'OMAHA_ACCELA_CODE_ENFORCEMENT');
  assert(histSource, 'OMAHA_ACCELA_CODE_ENFORCEMENT must be present in health check results');
  assert.strictEqual(histSource.totalSourceRecords, 12153, 'Historical source must maintain 12,153 source records');
  assert.strictEqual(histSource.totalDomainRecords, 12153, 'Historical source must maintain 12,153 domain records');
  assert.strictEqual(histSource.pipelineHealth, 'HEALTHY', 'Historical source within annual baseline threshold must be HEALTHY');
  assert.strictEqual(histSource.upstreamDataFreshness, 'STATIC_BASELINE', 'Historical source must be flagged as static baseline');
  passed++;
  console.log('✔ PASS 5: Historical Accela baseline maintains stable record counts and static baseline classification');

  // -------------------------------------------------------------------------
  // Test 6: Precedence of Failure and Stuck Alerting Over Recent Success
  // -------------------------------------------------------------------------
  const recentSuccess = { id: 'run-success-prev', completedAt: new Date(fixedNow - 5 * 60 * 1000) };

  const failedEval = evaluatePipelineHealth({
    source: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
    latestRun: { id: 'run-fail-1', status: 'FAILED', startedAt: new Date(fixedNow - 60000) },
    lastSuccessRun: recentSuccess,
    now: fixedNow,
  });
  assert.strictEqual(failedEval.pipelineHealth, 'FAILED', 'Failed run must take precedence over recent success');
  assert.strictEqual(failedEval.alert, 'ALERT: Latest run FAILED (run-fail-1)');

  const stuckEval = evaluatePipelineHealth({
    source: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
    latestRun: { id: 'run-stuck-1', status: 'RUNNING', startedAt: new Date(fixedNow - 90 * 60 * 1000) },
    lastSuccessRun: recentSuccess,
    now: fixedNow,
  });
  assert.strictEqual(stuckEval.pipelineHealth, 'STUCK', 'Run in RUNNING > 60m must take precedence over recent success');
  assert.strictEqual(stuckEval.alert, 'ALERT: Run stuck in RUNNING > 60m');

  const noRunsEval = evaluatePipelineHealth({
    source: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
    latestRun: null,
    lastSuccessRun: null,
    now: fixedNow,
  });
  assert.strictEqual(noRunsEval.pipelineHealth, 'NO_RUNS');
  assert.strictEqual(noRunsEval.alert, 'NOTICE: No IngestionRuns recorded');

  passed++;
  console.log('✔ PASS 6: Failed or stuck run detection takes precedence over prior successful runs');

  console.log('\n========================================================================');
  console.log(`  ALL ${passed} INGESTION HEALTH MONITOR UNIT TESTS PASSED!`);
  console.log('========================================================================\n');
}

runHealthMonitorTests().catch((err) => {
  console.error('Health monitor test failed:', err);
  process.exit(1);
});
