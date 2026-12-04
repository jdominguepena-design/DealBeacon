/**
 * CLI script to execute the Omaha Hotline Importer directly in the foreground.
 *
 * Usage:
 *   npx tsx scripts/import-omaha-hotline.ts [--limit 25|all] [--page-size 250] [--dry-run]
 */
import { PrismaClient } from '@prisma/client';
import { importOmahaHotlineRecords } from '../src/lib/ingestion/omaha-hotline/importer';
import { verifyNeonDevEndpoints } from '../src/lib/neon-preflight';

try {
  process.loadEnvFile('.env');
} catch {
  // variables may already be in process.env
}

async function runCli() {
  const args = process.argv.slice(2);
  let limit: number | undefined = 25; // Default safe CLI limit; pass --limit all for complete bounded source
  let pageSize = 25;
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && args[i + 1]) {
      const val = args[i + 1].toLowerCase();
      if (val === 'all') {
        limit = undefined;
      } else {
        const parsed = parseInt(args[i + 1], 10);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          console.error(`Invalid --limit value "${args[i + 1]}". Use a positive integer or "all".`);
          process.exit(1);
        }
        limit = parsed;
      }
      i++;
    } else if (args[i] === '--page-size' && args[i + 1]) {
      const parsed = parseInt(args[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        console.error(`Invalid --page-size value "${args[i + 1]}". Use a positive integer.`);
        process.exit(1);
      }
      pageSize = parsed;
      i++;
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    }
  }

  // Preflight check: Verify both database URLs strictly target Neon dev branch
  let preflight;
  try {
    preflight = verifyNeonDevEndpoints();
    console.log(`Preflight verified: Neon dev branch "${preflight.expectedEndpointId}" (${preflight.pooledHost})`);
  } catch (err) {
    console.error('Preflight error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const limitDisplay = limit === undefined ? 'ALL (complete bounded source)' : String(limit);
  console.log(`Starting Omaha Hotline import (limit=${limitDisplay}, pageSize=${pageSize}, dryRun=${dryRun})...\n`);

  const prisma = new PrismaClient({ log: ['error', 'warn'] });

  try {
    const stats = await importOmahaHotlineRecords(prisma, {
      limit,
      pageSize,
      dryRun,
      onProgress: (p) => {
        console.log(
          `  [Page ${p.page}] Fetched: ${p.fetched} | Ins: ${p.inserted} | Upd: ${p.updated} | Unchanged: ${p.unchanged} | Excl: ${p.excludedSensitive} | Fail: ${p.failed}`
        );
      },
    });

    console.log('\n--- Omaha Hotline Import Results ---');
    console.log(`Mode        : ${stats.dryRun ? 'DRY RUN (read-only, zero DB writes)' : 'LIVE'}`);
    console.log(`Run ID      : ${stats.runId}`);
    if (stats.sourceMinObjectId !== undefined) {
      console.log(
        `Envelope    : objectid ${stats.sourceMinObjectId} -> ${stats.sourceMaxObjectId} (${stats.totalPublicInSource ?? stats.totalEligibleInSource} public records in source)`
      );
    }
    console.log(`Scope       : ${stats.fullSourceCompleted ? 'FULL BOUNDED SOURCE COMPLETED' : stats.truncatedByLimit ? `BOUNDED BY EXPLICIT LIMIT (${limit})` : 'PARTIAL / INTERRUPTED'}`);
    console.log(`Fetched     : ${stats.fetched}`);
    console.log(`Eligible    : ${stats.fetched - stats.excludedSensitive - stats.failed}`);
    console.log(`Inserted    : ${stats.inserted}`);
    console.log(`Updated     : ${stats.updated}`);
    console.log(`Unchanged   : ${stats.unchanged}`);
    console.log(`Excluded    : ${stats.excludedSensitive} (sensitive categories)`);
    console.log(`Skipped     : ${stats.skipped}`);
    console.log(`Failed      : ${stats.failed}`);
    console.log(`Duration    : ${stats.durationMs}ms`);

    if (stats.errors.length > 0) {
      console.log('\nErrors encountered:');
      stats.errors.forEach((e) => console.log(`  - ${e}`));
    }

    if (stats.failed > 0 && stats.inserted === 0 && stats.updated === 0 && stats.unchanged === 0) {
      process.exitCode = 1;
    } else {
      process.exitCode = 0;
    }
  } catch (err) {
    console.error('Fatal import error:', err);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

runCli();
