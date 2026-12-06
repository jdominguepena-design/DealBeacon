import { prisma } from '../src/lib/db';
import { verifyNeonDevEndpoints, NeonEndpointVerificationResult } from '../src/lib/neon-preflight';
import { runAccelaCollector } from '../src/lib/ingestion/accela-code-enforcement';

export const AUTHORIZED_NEON_DEV_ENDPOINT = 'ep-restless-bonus-b4xv9ig1';
export const REQUIRED_LIVE_CONFIRMATION_TOKEN = 'CONFIRM_DEV_LIVE';

export interface AccelaCliConfig {
  source: 'active' | 'historical';
  mode: 'full' | 'incremental';
  dryRun: boolean;
  batchSize: number;
  sinceDate?: Date;
  maxIncrementalThreshold?: number;
  maxSnapshotThreshold?: number;
  allowLargeChangeReviewOverride: boolean;
}

/**
 * Verifies that both DATABASE_URL and DIRECT_URL strictly target the authorized Neon DEV branch.
 * Fails closed on Neon TEST, production, backup endpoints, localhost, or missing NEON_DEV_ENDPOINT_ID.
 */
export function verifyAuthorizedAccelaDevTarget(
  env: Record<string, string | undefined> = process.env
): NeonEndpointVerificationResult {
  const configuredEndpoint = (env.NEON_DEV_ENDPOINT_ID || '').trim();
  if (!configuredEndpoint) {
    throw new Error(
      `FAIL CLOSED: NEON_DEV_ENDPOINT_ID must be explicitly set to "${AUTHORIZED_NEON_DEV_ENDPOINT}".`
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

/**
 * Parses CLI flags for the Accela / Active Code Violations collector.
 * Dry-run is strictly the default; live execution requires explicit flags AND CONFIRM_DEV_LIVE.
 */
export function parseAccelaCliArgs(
  args: string[],
  env: Record<string, string | undefined> = process.env
): AccelaCliConfig {
  const isFull =
    args.includes('--full') ||
    args.some((a) => a === '--mode=full') ||
    (args.includes('--mode') && args[args.indexOf('--mode') + 1] === 'full');
  const mode: 'full' | 'incremental' = isFull ? 'full' : 'incremental';

  const isLiveFlag = args.includes('--live') || args.includes('--execute-live');
  const isExplicitDryRun = args.includes('--dry-run');

  let dryRun = true;
  if (isLiveFlag && !isExplicitDryRun) {
    const confirmArgIdx = args.findIndex(
      (a) => a.startsWith('--confirm-live=') || a === '--confirm-live'
    );
    const confirmArgVal =
      confirmArgIdx !== -1
        ? args[confirmArgIdx].startsWith('--confirm-live=')
          ? args[confirmArgIdx].split('=')[1]
          : args[confirmArgIdx + 1]
        : env.CONFIRM_LIVE;

    if (confirmArgVal !== REQUIRED_LIVE_CONFIRMATION_TOKEN) {
      throw new Error(
        `SAFEGUARD ERROR: Live execution requires explicit confirmation (--confirm-live=${REQUIRED_LIVE_CONFIRMATION_TOKEN} or CONFIRM_LIVE=${REQUIRED_LIVE_CONFIRMATION_TOKEN}).`
      );
    }
    dryRun = false;
  }

  const sourceIdx = args.findIndex((a) => a.startsWith('--source=') || a === '--source');
  const sourceVal =
    sourceIdx !== -1
      ? args[sourceIdx].startsWith('--source=')
        ? args[sourceIdx].split('=')[1]
        : args[sourceIdx + 1]
      : 'historical';
  const source: 'active' | 'historical' = sourceVal === 'active' ? 'active' : 'historical';

  const batchSizeIdx = args.indexOf('--batch-size');
  const batchSize = batchSizeIdx !== -1 ? parseInt(args[batchSizeIdx + 1], 10) : 500;

  const sinceIdx = args.indexOf('--since');
  const sinceDate = sinceIdx !== -1 ? new Date(args[sinceIdx + 1]) : undefined;

  const thresholdIdx = args.indexOf('--max-incremental-threshold');
  const maxIncrementalThreshold =
    thresholdIdx !== -1 ? parseInt(args[thresholdIdx + 1], 10) : undefined;

  const snapshotThresholdIdx = args.indexOf('--max-snapshot-threshold');
  const maxSnapshotThreshold =
    snapshotThresholdIdx !== -1 ? parseInt(args[snapshotThresholdIdx + 1], 10) : undefined;

  const allowLargeChangeReviewOverride = args.includes('--allow-large-change-override');

  return {
    source,
    mode,
    dryRun,
    batchSize,
    sinceDate,
    maxIncrementalThreshold,
    maxSnapshotThreshold,
    allowLargeChangeReviewOverride,
  };
}

async function main() {
  try {
    process.loadEnvFile('.env');
  } catch {
    // env vars may already be set
  }

  const args = process.argv.slice(2);

  // 1. Preflight Safety Check: Fail closed if not pointing strictly to authorized Neon DEV
  verifyAuthorizedAccelaDevTarget(process.env);

  // 2. Parse Execution Mode & Safeguards
  const cfg = parseAccelaCliArgs(args, process.env);

  console.log(`Starting Accela / Omaha Code Enforcement Collector...`);
  console.log(
    `Configuration: source=${cfg.source}, mode=${cfg.mode}, dryRun=${cfg.dryRun}, batchSize=${cfg.batchSize}`
  );
  if (cfg.sinceDate) console.log(`Custom cutoff date: ${cfg.sinceDate.toISOString()}`);
  if (cfg.dryRun) {
    console.log(`✔ DRY-RUN SAFEGUARD ACTIVE: Zero database writes will be executed.`);
  } else {
    console.log(
      `⚠ LIVE EXECUTION: Writes authorized strictly against Neon DEV (${AUTHORIZED_NEON_DEV_ENDPOINT}).`
    );
  }

  const result = await runAccelaCollector({
    source: cfg.source,
    mode: cfg.mode,
    dryRun: cfg.dryRun,
    batchSize: cfg.batchSize,
    sinceDate: cfg.sinceDate,
    maxIncrementalThreshold: cfg.maxIncrementalThreshold,
    maxSnapshotThreshold: cfg.maxSnapshotThreshold,
    allowLargeChangeReviewOverride: cfg.allowLargeChangeReviewOverride,
  });

  if (result.errors.length > 0) {
    console.error('Collector completed with errors:', result.errors);
    process.exit(1);
  }
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('Fatal CLI execution error:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
