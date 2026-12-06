/**
 * Idempotent CLI script to backfill CodeViolation active-feed observation state
 * after migration `20261204000000_add_code_violation_active_feed_freshness` is applied.
 *
 * Defaults to DRY RUN (0 DB writes). Live writes require explicit
 * `--execute-live --confirm-live=CONFIRM_DEV_LIVE` and verified Neon DEV preflight
 * strictly targeting authorized DEV endpoint `ep-restless-bonus-b4xv9ig1`.
 *
 * Usage:
 *   npx tsx scripts/backfill-active-violation-freshness.ts [--dry-run]
 *   npx tsx scripts/backfill-active-violation-freshness.ts --execute-live --confirm-live=CONFIRM_DEV_LIVE
 */
import { PrismaClient } from '@prisma/client';
import { verifyNeonDevEndpoints, NeonEndpointVerificationResult } from '../src/lib/neon-preflight';
import { runActiveViolationFreshnessBackfill } from '../src/lib/ingestion/accela-code-enforcement/active-freshness-backfill';

export const AUTHORIZED_NEON_DEV_ENDPOINT = 'ep-restless-bonus-b4xv9ig1';
export const REQUIRED_LIVE_CONFIRMATION_TOKEN = 'CONFIRM_DEV_LIVE';

export interface BackfillCliConfig {
  dryRun: boolean;
}

/**
 * Parses CLI flags and enforces fail-closed dry-run default + explicit live confirmation token.
 */
export function parseBackfillCliArgs(
  args: string[],
  env: Record<string, string | undefined> = process.env
): BackfillCliConfig {
  const isLiveFlag = args.includes('--live') || args.includes('--execute-live');
  const isExplicitDryRun = args.includes('--dry-run');

  if (!isLiveFlag || isExplicitDryRun) {
    return { dryRun: true };
  }

  const confirmIdx = args.findIndex(
    (a) => a.startsWith('--confirm-live=') || a === '--confirm-live'
  );
  const confirmVal =
    confirmIdx !== -1
      ? args[confirmIdx].startsWith('--confirm-live=')
        ? args[confirmIdx].split('=')[1]
        : args[confirmIdx + 1]
      : env.CONFIRM_LIVE;

  if (confirmVal !== REQUIRED_LIVE_CONFIRMATION_TOKEN) {
    throw new Error(
      `SAFEGUARD ERROR: Live backfill requires explicit confirmation token --confirm-live=${REQUIRED_LIVE_CONFIRMATION_TOKEN} (or CONFIRM_LIVE=${REQUIRED_LIVE_CONFIRMATION_TOKEN}).`
    );
  }

  return { dryRun: false };
}

/**
 * Verifies that both DATABASE_URL and DIRECT_URL strictly target the authorized Neon DEV branch.
 * Fails closed on Neon TEST, production, localhost, mismatched endpoints, or missing NEON_DEV_ENDPOINT_ID.
 */
export function verifyAuthorizedDevBackfillTarget(
  env: Record<string, string | undefined> = process.env
): NeonEndpointVerificationResult {
  const configuredEndpoint = (env.NEON_DEV_ENDPOINT_ID || '').trim();
  if (!configuredEndpoint) {
    throw new Error(
      `FAIL CLOSED: NEON_DEV_ENDPOINT_ID must be explicitly set to "${AUTHORIZED_NEON_DEV_ENDPOINT}" before running backfill.`
    );
  }
  if (configuredEndpoint !== AUTHORIZED_NEON_DEV_ENDPOINT) {
    throw new Error(
      `FAIL CLOSED: NEON_DEV_ENDPOINT_ID "${configuredEndpoint}" does not match authorized DEV endpoint "${AUTHORIZED_NEON_DEV_ENDPOINT}".`
    );
  }

  return verifyNeonDevEndpoints({
    expectedEndpointId: AUTHORIZED_NEON_DEV_ENDPOINT,
    databaseUrl: env.DATABASE_URL,
    directUrl: env.DIRECT_URL,
  });
}

async function main() {
  try {
    process.loadEnvFile('.env');
  } catch {
    // environment variables may already be loaded
  }

  const args = process.argv.slice(2);

  // 1. Fail-closed Neon DEV preflight (before instantiating PrismaClient)
  const preflight = verifyAuthorizedDevBackfillTarget(process.env);
  console.log(`✔ Preflight verified: Neon DEV "${preflight.expectedEndpointId}" (${preflight.pooledHost})`);

  // 2. Fail-closed CLI mode & confirmation token parsing
  const { dryRun } = parseBackfillCliArgs(args, process.env);

  console.log(
    `Starting CodeViolation active-feed freshness backfill (mode=${dryRun ? 'DRY-RUN / 0 WRITES' : 'LIVE DEV'})...\n`
  );

  const prisma = new PrismaClient({ log: ['error', 'warn'] });
  try {
    const report = await runActiveViolationFreshnessBackfill(prisma, { dryRun });

    console.log('--- Active Violation Freshness Backfill Report ---');
    console.log(`Mode                                : ${report.dryRun ? 'DRY RUN (0 DB writes)' : 'LIVE'}`);
    console.log(`Evaluated At                        : ${report.evaluatedAt}`);
    console.log(`Total CodeViolations Scanned        : ${report.totalViolationsScanned}`);
    console.log(`  PRESENT_IN_ACTIVE_FEED            : ${report.classifiedPresentInActiveFeed}`);
    console.log(`  ABSENT_FROM_LATEST_ACTIVE         : ${report.classifiedAbsentFromLatestActive}`);
    console.log(`  HISTORICAL_BASELINE_ONLY          : ${report.classifiedHistoricalBaselineOnly}`);
    console.log(`  Ambiguous (Skipped / Fail-Closed) : ${report.ambiguousSkippedCount}`);
    console.log(`Rows Needing Update / Updated       : ${report.updatedRowsCount}`);
    console.log(`Rows Already Up-To-Date (Unchanged) : ${report.unchangedRowsCount}`);
    console.log(`Officially Closed Cases (Preserved) : ${report.officiallyClosedCasesCount}`);
    console.log(`Historical Active/Pending Stages    : ${report.historicalActiveOrPendingStagesCount}`);
    console.log(`Latest Active Snapshot Run ID       : ${report.latestActiveRunId ?? 'NONE'}`);
    console.log(`DealBeacon Observed Active Feed At  : ${report.latestActiveRunObservedAt ?? 'NONE'}`);
    console.log(`Actual Publisher Freshness Date     : ${report.latestActivePublisherUpdatedAt ?? 'NONE'}`);
    if (report.publisherFreshnessWarning) {
      console.warn(`\n⚠ ${report.publisherFreshnessWarning}`);
    }
    if (report.ambiguousRecords.length > 0) {
      console.warn('\nAmbiguous records skipped for manual review:');
      for (const rec of report.ambiguousRecords.slice(0, 20)) {
        console.warn(`  - ${rec.caseNumber} (${rec.ambiguityReason}): ${rec.detail}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fatal backfill error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
