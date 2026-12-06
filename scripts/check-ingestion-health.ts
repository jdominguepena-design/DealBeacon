import { PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '../src/lib/db';
import { verifyNeonDevEndpoints } from '../src/lib/neon-preflight';

const AUTHORIZED_NEON_DEV_ENDPOINT = 'ep-restless-bonus-b4xv9ig1';

export interface SourceHealthMetrics {
  sourceName: string;
  displayName: string;
  totalSourceRecords: number;
  totalDomainRecords: number;
  linkedCount: number;
  unmatchedCount: number;
  latestRunId: string | null;
  latestStatus: string | null;
  lastSuccessAt: string | null;
  hoursSinceLastSuccess: number | null;
  latestUpstreamUpdateAt: string | null;
  daysSinceUpstreamUpdate: number | null;
  pipelineHealth: 'HEALTHY' | 'STALE' | 'FAILED' | 'STUCK' | 'NO_RUNS';
  upstreamDataFreshness: 'FRESH' | 'STAGNANT' | 'STATIC_BASELINE' | 'UNKNOWN';
  upstreamStatusMessage: string;
  cadenceRecommendation: string;
  alert: string;
}

export const FRESHNESS_THRESHOLDS_HOURS: Record<string, number> = {
  OMAHA_CODE_VIOLATIONS_ACTIVE: 48,      // Daily active full sync / in-place state reconciliation
  OMAHA_ACCELA_CODE_ENFORCEMENT: 8760,   // Static historical 2024 extract (1 year baseline)
  OMAHA_HOTLINE: 168,                    // Weekly public complaints refresh (7 days)
  DOUGLAS_COUNTY_TAX_LIEN: 720,          // Monthly tax sale delinquency roll (30 days)
  DOUGLAS_COUNTY_ASSESSOR: 720,          // Monthly countywide GIS parcel refresh (30 days)
};

export function evaluatePipelineHealth(params: {
  source: string;
  latestRun: { id: string; status: string; startedAt: Date } | null;
  lastSuccessRun: { id: string; completedAt: Date | null } | null;
  now?: number;
}): {
  hoursSinceLastSuccess: number | null;
  pipelineHealth: SourceHealthMetrics['pipelineHealth'];
  alert: string;
} {
  const now = params.now ?? Date.now();
  const threshold = FRESHNESS_THRESHOLDS_HOURS[params.source] || 48;

  let hoursSinceLastSuccess: number | null = null;
  if (params.lastSuccessRun?.completedAt) {
    hoursSinceLastSuccess = parseFloat(
      ((now - params.lastSuccessRun.completedAt.getTime()) / (1000 * 60 * 60)).toFixed(1)
    );
  }

  const isStale = hoursSinceLastSuccess !== null && hoursSinceLastSuccess > threshold;
  const hasStuckRun =
    params.latestRun?.status === 'RUNNING' && now - params.latestRun.startedAt.getTime() > 60 * 60 * 1000;
  const hasRecentFailure = params.latestRun?.status === 'FAILED';

  let pipelineHealth: SourceHealthMetrics['pipelineHealth'] = 'HEALTHY';
  let alert = 'OK (Healthy)';

  // Failures and stuck runs override any previous success timestamp
  if (hasStuckRun) {
    pipelineHealth = 'STUCK';
    alert = 'ALERT: Run stuck in RUNNING > 60m';
  } else if (hasRecentFailure) {
    pipelineHealth = 'FAILED';
    alert = `ALERT: Latest run FAILED (${params.latestRun?.id})`;
  } else if (isStale) {
    pipelineHealth = 'STALE';
    alert = `WARNING: Ingestion Stale (${hoursSinceLastSuccess}h > ${threshold}h)`;
  } else if (!params.latestRun) {
    pipelineHealth = 'NO_RUNS';
    alert = 'NOTICE: No IngestionRuns recorded';
  }

  return { hoursSinceLastSuccess, pipelineHealth, alert };
}

export function evaluateUpstreamFreshness(params: {
  source: string;
  latestUpstreamUpdateAt: Date | null;
  now?: number;
}): {
  daysSinceUpstreamUpdate: number | null;
  upstreamDataFreshness: SourceHealthMetrics['upstreamDataFreshness'];
  upstreamStatusMessage: string;
} {
  const now = params.now ?? Date.now();
  let daysSinceUpstreamUpdate: number | null = null;
  if (params.latestUpstreamUpdateAt) {
    daysSinceUpstreamUpdate = parseFloat(
      ((now - params.latestUpstreamUpdateAt.getTime()) / (1000 * 60 * 60 * 24)).toFixed(1)
    );
  }

  let upstreamDataFreshness: SourceHealthMetrics['upstreamDataFreshness'] = 'UNKNOWN';
  let upstreamStatusMessage = 'Unknown publisher state';

  if (params.source === 'OMAHA_ACCELA_CODE_ENFORCEMENT') {
    upstreamDataFreshness = 'STATIC_BASELINE';
    upstreamStatusMessage = 'Static 2024 Baseline (Final extract)';
  } else if (daysSinceUpstreamUpdate !== null) {
    if (daysSinceUpstreamUpdate <= 7) {
      upstreamDataFreshness = 'FRESH';
      upstreamStatusMessage = `Fresh (updated ${daysSinceUpstreamUpdate}d ago)`;
    } else if (daysSinceUpstreamUpdate > 30) {
      upstreamDataFreshness = 'STAGNANT';
      upstreamStatusMessage = `WARNING: Stagnant (${daysSinceUpstreamUpdate}d without publisher update)`;
    } else {
      upstreamDataFreshness = 'FRESH';
      upstreamStatusMessage = `Current (${daysSinceUpstreamUpdate}d ago)`;
    }
  }

  return { daysSinceUpstreamUpdate, upstreamDataFreshness, upstreamStatusMessage };
}

export async function checkIngestionHealth(options: {
  skipPreflight?: boolean;
  prismaClient?: PrismaClient;
  now?: number;
  quiet?: boolean;
} = {}): Promise<{
  allHealthy: boolean;
  sources: SourceHealthMetrics[];
}> {
  const db = options.prismaClient ?? defaultPrisma;

  if (!options.skipPreflight) {
    verifyNeonDevEndpoints({
      expectedEndpointId: process.env.NEON_DEV_ENDPOINT_ID || AUTHORIZED_NEON_DEV_ENDPOINT,
    });
  }

  if (!options.quiet) {
    console.log('===================================================================================================================');
    console.log('  DEALBEACON CLOUD INGESTION HEALTH, FRESHNESS & CADENCE MONITOR                                                   ');
    console.log('===================================================================================================================\n');
  }

  const sourcesToCheck = [
    'OMAHA_CODE_VIOLATIONS_ACTIVE',
    'OMAHA_ACCELA_CODE_ENFORCEMENT',
    'OMAHA_HOTLINE',
    'DOUGLAS_COUNTY_TAX_LIEN',
    'DOUGLAS_COUNTY_ASSESSOR',
  ];

  const now = options.now ?? Date.now();
  const results: SourceHealthMetrics[] = [];
  let allHealthy = true;

  for (const source of sourcesToCheck) {
    let displayName = source;
    let totalSourceRecords = 0;
    let totalDomainRecords = 0;
    let linkedCount = 0;
    let unmatchedCount = 0;
    let latestUpstreamUpdateAt: Date | null = null;
    let cadenceRecommendation = '';

    // 1. Source-specific counts and upstream timestamps
    if (source === 'OMAHA_CODE_VIOLATIONS_ACTIVE') {
      displayName = 'Active Code Violations';
      cadenceRecommendation = 'Daily Full Sync / In-Place State Reconciliation (24-48h threshold)';
      totalSourceRecords = await db.sourceRecord.count({ where: { sourceName: source } });

      // In-place SourceRecord updates reflect current active cases; not immutable historical snapshots.
      // Represents all 1,175 active cases, including the 245 cases whose CodeViolation.sourceName remains historical
      const activeViolations = await db.codeViolation.findMany({
        where: {
          latestSourceRecord: { sourceName: source },
        },
        select: {
          id: true,
          propertyId: true,
          lastUpdatedSource: true,
        },
      });

      totalDomainRecords = activeViolations.length;
      linkedCount = activeViolations.filter((v) => v.propertyId !== null).length;
      unmatchedCount = activeViolations.filter((v) => v.propertyId === null).length;

      for (const v of activeViolations) {
        if (v.lastUpdatedSource) {
          if (!latestUpstreamUpdateAt || v.lastUpdatedSource > latestUpstreamUpdateAt) {
            latestUpstreamUpdateAt = v.lastUpdatedSource;
          }
        }
      }
    } else if (source === 'OMAHA_ACCELA_CODE_ENFORCEMENT') {
      displayName = 'Historical Accela (2024)';
      cadenceRecommendation = 'Static Baseline (No recurring polling required)';
      totalSourceRecords = await db.sourceRecord.count({ where: { sourceName: source } });
      totalDomainRecords = await (db as any).codeViolation.count({ where: { sourceName: source } });

      const linked = await (db as any).codeViolation.count({
        where: { sourceName: source, propertyId: { not: null } },
      });
      const unmatched = await (db as any).codeViolation.count({
        where: { sourceName: source, propertyId: null },
      });
      linkedCount = linked;
      unmatchedCount = unmatched;

      const maxUpdated = await (db as any).codeViolation.aggregate({
        where: { sourceName: source },
        _max: { lastUpdatedSource: true },
      });
      latestUpstreamUpdateAt = maxUpdated._max?.lastUpdatedSource || null;
    } else if (source === 'OMAHA_HOTLINE') {
      displayName = "Mayor's Hotline (Complaints)";
      cadenceRecommendation = 'Weekly Incremental Sync (168h threshold)';
      totalSourceRecords = await db.sourceRecord.count({ where: { sourceName: source } });
      totalDomainRecords = await db.hotlineReport.count();

      linkedCount = await db.hotlineReport.count({ where: { propertyId: { not: null } } });
      unmatchedCount = await db.hotlineReport.count({ where: { propertyId: null } });

      const maxReport = await db.hotlineReport.aggregate({
        _max: { sourceEditedAt: true, sourceCreatedAt: true },
      });
      latestUpstreamUpdateAt = maxReport._max?.sourceEditedAt || maxReport._max?.sourceCreatedAt || null;
    } else if (source === 'DOUGLAS_COUNTY_TAX_LIEN') {
      displayName = 'Tax Delinquencies & Liens';
      cadenceRecommendation = 'Monthly Ingestion (720h / 30-day threshold)';
      totalSourceRecords = await db.sourceRecord.count({ where: { sourceName: source } });
      totalDomainRecords = await db.taxLienRecord.count();

      linkedCount = await db.taxLienRecord.count({ where: { propertyId: { not: null } } });
      unmatchedCount = await db.taxLienRecord.count({ where: { propertyId: null } });

      const maxTax = await db.taxLienRecord.aggregate({
        _max: { lastObservedAt: true },
      });
      latestUpstreamUpdateAt = maxTax._max?.lastObservedAt || null;
    } else if (source === 'DOUGLAS_COUNTY_ASSESSOR') {
      displayName = 'County Assessor Parcels';
      cadenceRecommendation = 'Monthly Refresh (720h / 30-day threshold)';
      totalSourceRecords = await db.sourceRecord.count({ where: { sourceName: source } });
      totalDomainRecords = await db.property.count();
      linkedCount = totalDomainRecords; // All Property records are canonical
      unmatchedCount = 0;

      const maxProp = await db.property.aggregate({
        _max: { updatedAt: true },
      });
      latestUpstreamUpdateAt = maxProp._max?.updatedAt || null;
    }

    // 2. IngestionRun Lifecycle Metrics
    const latestRun = await db.ingestionRun.findFirst({
      where: { sourceName: source },
      orderBy: { startedAt: 'desc' },
    });

    const lastSuccessRun = await db.ingestionRun.findFirst({
      where: { sourceName: source, status: 'SUCCESS' },
      orderBy: { completedAt: 'desc' },
    });

    // 3. Independent Evaluation: Pipeline Status vs. Upstream Publisher Freshness
    const pipelineEval = evaluatePipelineHealth({
      source,
      latestRun: latestRun ? { id: latestRun.id, status: latestRun.status, startedAt: latestRun.startedAt } : null,
      lastSuccessRun: lastSuccessRun ? { id: lastSuccessRun.id, completedAt: lastSuccessRun.completedAt } : null,
      now,
    });

    const upstreamEval = evaluateUpstreamFreshness({
      source,
      latestUpstreamUpdateAt,
      now,
    });

    if (pipelineEval.pipelineHealth === 'STUCK' || pipelineEval.pipelineHealth === 'FAILED' || pipelineEval.pipelineHealth === 'STALE') {
      allHealthy = false;
    }

    results.push({
      sourceName: source,
      displayName,
      totalSourceRecords,
      totalDomainRecords,
      linkedCount,
      unmatchedCount,
      latestRunId: latestRun?.id || null,
      latestStatus: latestRun?.status || null,
      lastSuccessAt: lastSuccessRun?.completedAt?.toISOString() || null,
      hoursSinceLastSuccess: pipelineEval.hoursSinceLastSuccess,
      latestUpstreamUpdateAt: latestUpstreamUpdateAt?.toISOString() || null,
      daysSinceUpstreamUpdate: upstreamEval.daysSinceUpstreamUpdate,
      pipelineHealth: pipelineEval.pipelineHealth,
      upstreamDataFreshness: upstreamEval.upstreamDataFreshness,
      upstreamStatusMessage: upstreamEval.upstreamStatusMessage,
      cadenceRecommendation,
      alert: pipelineEval.alert,
    });
  }

  // Formatted Console Reporting Table
  if (!options.quiet) {
    console.table(
      results.map((r) => ({
        Source: r.displayName,
        'Source Records': r.totalSourceRecords,
        'Domain Records': r.totalDomainRecords,
        Linked: r.linkedCount,
        Unmatched: r.unmatchedCount,
        'Pipeline Sync': r.hoursSinceLastSuccess !== null ? `${r.hoursSinceLastSuccess}h ago` : 'N/A',
        'Pipeline Health': r.alert,
        'Publisher Date': r.latestUpstreamUpdateAt ? r.latestUpstreamUpdateAt.split('T')[0] : 'N/A',
        'Publisher Freshness': r.upstreamStatusMessage,
      }))
    );
  }

  return { allHealthy, sources: results };
}

if (require.main === module) {
  checkIngestionHealth()
    .then(({ allHealthy }) => {
      if (!allHealthy) {
        console.warn('\n⚠ One or more sources require operational attention.');
      } else {
        console.log('\n✔ All active ingestion pipelines are healthy and meeting freshness SLAs.');
      }
    })
    .catch((err) => {
      console.error('Fatal health check error:', err);
      process.exit(1);
    })
    .finally(() => defaultPrisma.$disconnect());
}
