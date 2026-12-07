import { PrismaClient } from '@prisma/client';
import { OMAHA_HOTLINE_CONFIG } from './config';
import { fetchHotlineFeatures, fetchHotlineEnvelope } from './arcgis-client';
import { evaluateHotlineFeature } from './normalize';
import { NormalizedHotlineRecord } from './types';
import {
  acquireIngestionAdvisoryLock,
  createDedicatedDirectLockClient,
  releaseIngestionAdvisoryLock,
} from '../coordinator';

export type HotlineRecordAction = 'INSERT' | 'UPDATE' | 'UNCHANGED';

export interface ExistingHotlineSnapshot {
  id: string;
  sourceGlobalId: string;
  sourceObjectId: number;
  propertyId?: string | null;
  matchStatus: string;
  latestSourceRecord?: {
    id: string;
    sourceRecordId: string;
  } | null;
}

/**
 * Shared deterministic decision function used by both dry-run and live ingestion paths.
 * Matches existing HotlineReport rows by stable upstream sourceGlobalId and compares
 * the immutable SourceRecord snapshotIdentifier (`${globalid}@${contentHash}`).
 */
export function classifyHotlineAction(
  normalized: NormalizedHotlineRecord,
  existingReport: ExistingHotlineSnapshot | null | undefined
): HotlineRecordAction {
  if (!existingReport) {
    return 'INSERT';
  }
  const existingSnapshotId = existingReport.latestSourceRecord?.sourceRecordId;
  if (existingSnapshotId !== normalized.snapshotIdentifier) {
    return 'UPDATE';
  }
  return 'UNCHANGED';
}

export interface ImportHotlineOptions {
  /**
   * Optional explicit cap on total fetched records.
   * Omit (undefined) to process the complete bounded ArcGIS source without truncation.
   */
  limit?: number;
  pageSize?: number;
  dryRun?: boolean;
  maxObjectId?: number;
  /** Optional dedicated direct PrismaClient for PostgreSQL session advisory locking (live mode). */
  directLockPrisma?: PrismaClient;
  fetchEnvelopeFn?: typeof fetchHotlineEnvelope;
  fetchFeaturesFn?: typeof fetchHotlineFeatures;
  onProgress?: (info: {
    page: number;
    fetched: number;
    inserted: number;
    updated: number;
    unchanged: number;
    excludedSensitive: number;
    skipped: number;
    failed: number;
  }) => void;
}

export interface ImportHotlineStats {
  runId: string;
  sourceName: string;
  dryRun: boolean;
  fetched: number;
  inserted: number;
  updated: number;
  unchanged: number;
  excludedSensitive: number;
  skipped: number;
  failed: number;
  durationMs: number;
  fullSourceCompleted: boolean;
  truncatedByLimit: boolean;
  sourceMinObjectId?: number;
  sourceMaxObjectId?: number;
  totalPublicInSource?: number;
  totalEligibleInSource?: number;
  errors: string[];
}

/**
 * Main importer orchestrator for Omaha Hotline records.
 * Ensures idempotent execution, snapshot provenance in SourceRecord, PostgreSQL advisory
 * locking on live runs, and tracking in IngestionRun.
 * When `limit` is omitted, processes the complete bounded ArcGIS result set up to the
 * captured envelope `maxObjectId` without silent truncation.
 * In dryRun mode, performs read-only database lookups through the exact same identity/hash
 * classification path as live mode with strictly zero database writes.
 */
export async function importOmahaHotlineRecords(
  prisma: PrismaClient,
  options: ImportHotlineOptions = {}
): Promise<ImportHotlineStats> {
  const {
    limit,
    pageSize = options.pageSize || OMAHA_HOTLINE_CONFIG.defaultPageSize,
    dryRun = false,
    directLockPrisma,
    fetchEnvelopeFn = fetchHotlineEnvelope,
    fetchFeaturesFn = fetchHotlineFeatures,
    onProgress,
  } = options;

  const hasExplicitLimit = typeof limit === 'number' && Number.isFinite(limit);
  if (hasExplicitLimit && limit <= 0) {
    throw new Error(`Invalid Hotline import limit: ${limit}. Must be a positive integer or omitted for full-source import.`);
  }
  if (!Number.isFinite(pageSize) || pageSize <= 0) {
    throw new Error(`Invalid Hotline import pageSize: ${pageSize}. Must be a positive integer.`);
  }

  const startTime = Date.now();
  const runId = `run-hotline-${Date.now()}`;

  const stats: ImportHotlineStats = {
    runId,
    sourceName: OMAHA_HOTLINE_CONFIG.sourceName,
    dryRun,
    fetched: 0,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    excludedSensitive: 0,
    skipped: 0,
    failed: 0,
    durationMs: 0,
    fullSourceCompleted: false,
    truncatedByLimit: false,
    errors: [],
  };

  // Step 1: Concurrency protection via session-level DIRECT_URL advisory lock (live runs only)
  let lockClient: PrismaClient | null = null;
  let ownsLockClient = false;
  let lockAcquired = false;

  const releaseAdvisoryLock = async () => {
    if (lockClient && lockAcquired) {
      await releaseIngestionAdvisoryLock(lockClient, OMAHA_HOTLINE_CONFIG.sourceName).catch(() => {});
      lockAcquired = false;
    }
    if (lockClient && ownsLockClient) {
      await lockClient.$disconnect().catch(() => {});
      lockClient = null;
      ownsLockClient = false;
    }
  };

  if (!dryRun) {
    if (directLockPrisma) {
      lockClient = directLockPrisma;
    } else if (process.env.DIRECT_URL) {
      lockClient = createDedicatedDirectLockClient();
      ownsLockClient = true;
    }

    if (lockClient) {
      const lockResult = await acquireIngestionAdvisoryLock(lockClient, OMAHA_HOTLINE_CONFIG.sourceName);
      if (!lockResult.acquired) {
        if (ownsLockClient) {
          await lockClient.$disconnect().catch(() => {});
        }
        throw new Error(`Omaha Hotline importer blocked: ${lockResult.reason}`);
      }
      lockAcquired = true;
    }
  }

  // Step 2: Capture upper source envelope boundary before querying pages
  let sourceUpperLimit: number | undefined = options.maxObjectId;
  try {
    const envelope = await fetchEnvelopeFn();
    stats.sourceMinObjectId = envelope.minObjectId;
    stats.sourceMaxObjectId = envelope.maxObjectId;
    stats.totalPublicInSource = envelope.totalCount;
    stats.totalEligibleInSource = envelope.totalCount;

    if (!sourceUpperLimit) {
      sourceUpperLimit = envelope.maxObjectId;
    }
  } catch (envError) {
    const msg = envError instanceof Error ? envError.message : String(envError);
    stats.errors.push(`Notice: Could not query initial envelope stats (${msg}). Paging will proceed without fixed upper boundary.`);
  }

  let ingestionRunCreated = false;
  if (!dryRun) {
    try {
      await prisma.ingestionRun.create({
        data: {
          id: runId,
          sourceName: OMAHA_HOTLINE_CONFIG.sourceName,
          status: 'RUNNING',
          recordsIngested: 0,
          signalsCreated: 0,
        },
      });
      ingestionRunCreated = true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      stats.errors.push(`Failed to initialize ingestion run: ${msg}`);
      stats.failed++;
      await releaseAdvisoryLock();
      return stats;
    }
  }

  // Graceful signal handler to prevent orphaned RUNNING state and dangling locks
  let isAborted = false;
  const abortHandler = async (signalName: string) => {
    if (isAborted) return;
    isAborted = true;
    console.log(`\n[Importer] Interruption signal received (${signalName}). Safely concluding IngestionRun in database...`);
    if (!dryRun && ingestionRunCreated) {
      try {
        await prisma.ingestionRun.update({
          where: { id: runId },
          data: {
            status: stats.inserted > 0 || stats.updated > 0 ? 'PARTIAL' : 'FAILED',
            recordsIngested: stats.inserted + stats.updated,
            completedAt: new Date(),
            errorsJson: [`Process interrupted by ${signalName}`],
            statsJson: {
              ...stats,
              interruptedBySignal: signalName,
              interruptedAt: new Date().toISOString(),
            } as any,
          },
        });
      } catch (runAbortError) {
        console.error('Failed to update IngestionRun on abort:', runAbortError);
      }
    }
    await releaseAdvisoryLock();
  };

  const sigintListener = () => {
    abortHandler('SIGINT').finally(() => {
      prisma.$disconnect().finally(() => process.exit(130));
    });
  };
  const sigtermListener = () => {
    abortHandler('SIGTERM').finally(() => {
      prisma.$disconnect().finally(() => process.exit(143));
    });
  };

  process.on('SIGINT', sigintListener);
  process.on('SIGTERM', sigtermListener);

  // Track snapshots observed/applied within this run so duplicate globalids in the same run
  // classify identically in dry-run and live mode.
  const seenSnapshots = new Map<string, ExistingHotlineSnapshot>();

  try {
    let lastObjectId = 0;
    let keepPaging = true;
    let pageCount = 0;
    let reachedSourceEnd = false;

    while (keepPaging && (!hasExplicitLimit || stats.fetched < limit) && !isAborted) {
      pageCount++;
      const recordsToFetch = hasExplicitLimit
        ? Math.min(pageSize, limit - stats.fetched)
        : pageSize;

      const { features, exceededTransferLimit } = await fetchFeaturesFn({
        afterObjectId: lastObjectId,
        maxObjectId: sourceUpperLimit,
        resultRecordCount: recordsToFetch,
      });

      if (!features || features.length === 0) {
        reachedSourceEnd = true;
        break;
      }

      stats.fetched += features.length;

      // Pass 1: Normalize features and separate excluded sensitive / malformed records
      const previousLastObjectId = lastObjectId;
      const eligibleRecords: NormalizedHotlineRecord[] = [];
      for (const feature of features) {
        if (isAborted) break;

        if (feature.attributes?.objectid) {
          lastObjectId = Math.max(lastObjectId, feature.attributes.objectid);
        }

        const evaluated = evaluateHotlineFeature(feature);
        if (evaluated.status === 'EXCLUDED_SENSITIVE') {
          stats.excludedSensitive++;
          stats.skipped++;
          continue;
        }
        if (evaluated.status === 'INVALID') {
          stats.failed++;
          stats.errors.push(
            `Malformed feature (objectid=${feature?.attributes?.objectid ?? 'unknown'}): ${evaluated.reason}`
          );
          continue;
        }

        eligibleRecords.push(evaluated.record);
      }

      // Pass 2: Read-only batch lookup of existing HotlineReports by stable sourceGlobalId
      const existingByGlobalId = new Map<string, ExistingHotlineSnapshot>();
      const idsToLookup = Array.from(
        new Set(
          eligibleRecords
            .map((r) => r.sourceGlobalId)
            .filter((gid) => !seenSnapshots.has(gid))
        )
      );

      let batchLookupSucceeded = false;
      if (idsToLookup.length > 0 && typeof prisma.hotlineReport?.findMany === 'function') {
        try {
          const existingRows = await prisma.hotlineReport.findMany({
            where: { sourceGlobalId: { in: idsToLookup } },
            select: {
              id: true,
              sourceGlobalId: true,
              sourceObjectId: true,
              propertyId: true,
              matchStatus: true,
              latestSourceRecord: {
                select: {
                  id: true,
                  sourceRecordId: true,
                },
              },
            },
          });
          for (const row of existingRows) {
            existingByGlobalId.set(row.sourceGlobalId, row);
          }
          batchLookupSucceeded = true;
        } catch (batchErr) {
          // Fall back to per-record findUnique below so per-record failures are isolated cleanly
          const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
          if (typeof prisma.hotlineReport?.findUnique !== 'function') {
            for (const normalized of eligibleRecords) {
              stats.errors.push(`Record ${normalized.sourceGlobalId} lookup error: ${msg}`);
              stats.failed++;
            }
            eligibleRecords.length = 0;
          }
        }
      }

      // Pass 3: Classify each eligible record using the shared path, and write only when !dryRun
      for (const normalized of eligibleRecords) {
        if (isAborted) break;

        try {
          let existingReport: ExistingHotlineSnapshot | null | undefined =
            seenSnapshots.get(normalized.sourceGlobalId);

          if (!existingReport) {
            if (batchLookupSucceeded) {
              existingReport = existingByGlobalId.get(normalized.sourceGlobalId) ?? null;
            } else {
              existingReport = await prisma.hotlineReport.findUnique({
                where: { sourceGlobalId: normalized.sourceGlobalId },
                select: {
                  id: true,
                  sourceGlobalId: true,
                  sourceObjectId: true,
                  propertyId: true,
                  matchStatus: true,
                  latestSourceRecord: {
                    select: {
                      id: true,
                      sourceRecordId: true,
                    },
                  },
                },
              });
            }
          }

          const action = classifyHotlineAction(normalized, existingReport);

          if (action === 'INSERT') {
            if (dryRun) {
              stats.inserted++;
              seenSnapshots.set(normalized.sourceGlobalId, {
                id: `dry-run-${normalized.sourceGlobalId}`,
                sourceGlobalId: normalized.sourceGlobalId,
                sourceObjectId: normalized.sourceObjectId,
                propertyId: null,
                matchStatus: 'UNMATCHED',
                latestSourceRecord: {
                  id: `dry-run-sr-${normalized.snapshotIdentifier}`,
                  sourceRecordId: normalized.snapshotIdentifier,
                },
              });
              continue;
            }

            // Brand new record: Create SourceRecord snapshot then create HotlineReport
            const sourceRecord = await prisma.sourceRecord.upsert({
              where: {
                sourceName_sourceRecordId: {
                  sourceName: normalized.sourceName,
                  sourceRecordId: normalized.snapshotIdentifier,
                },
              },
              create: {
                sourceName: normalized.sourceName,
                sourceRecordId: normalized.snapshotIdentifier,
                rawPayloadJson: normalized.sanitizedPayload as any,
                ingestionRunId: runId,
                matchedStatus: 'UNMATCHED',
              },
              update: {},
            });

            const createdReport = await prisma.hotlineReport.create({
              data: {
                sourceName: normalized.sourceName,
                sourceGlobalId: normalized.sourceGlobalId,
                sourceObjectId: normalized.sourceObjectId,
                requestId: normalized.requestId,
                reportCategory: normalized.reportCategory,
                problemType: normalized.problemType,
                locationText: normalized.locationText,
                status: normalized.status,
                recordKind: normalized.recordKind,
                reportedAt: normalized.reportedAt,
                reportedAtSource: normalized.reportedAtSource,
                completedAt: normalized.completedAt,
                sourceCreatedAt: normalized.sourceCreatedAt,
                sourceEditedAt: normalized.sourceEditedAt,
                latitude: normalized.latitude,
                longitude: normalized.longitude,
                publicView: normalized.publicView,
                sourceUrl: normalized.sourceUrl,
                latestSourceRecordId: sourceRecord.id,
                matchStatus: 'UNMATCHED',
                lastSeenAt: new Date(),
              },
            });

            seenSnapshots.set(normalized.sourceGlobalId, {
              id: createdReport.id,
              sourceGlobalId: normalized.sourceGlobalId,
              sourceObjectId: normalized.sourceObjectId,
              propertyId: null,
              matchStatus: 'UNMATCHED',
              latestSourceRecord: {
                id: sourceRecord.id,
                sourceRecordId: normalized.snapshotIdentifier,
              },
            });
            stats.inserted++;
          } else if (action === 'UPDATE' && existingReport) {
            if (dryRun) {
              stats.updated++;
              seenSnapshots.set(normalized.sourceGlobalId, {
                ...existingReport,
                sourceObjectId: normalized.sourceObjectId,
                latestSourceRecord: {
                  id: `dry-run-sr-${normalized.snapshotIdentifier}`,
                  sourceRecordId: normalized.snapshotIdentifier,
                },
              });
              continue;
            }

            // Upstream record content changed: create new immutable SourceRecord snapshot
            const sourceRecord = await prisma.sourceRecord.upsert({
              where: {
                sourceName_sourceRecordId: {
                  sourceName: normalized.sourceName,
                  sourceRecordId: normalized.snapshotIdentifier,
                },
              },
              create: {
                sourceName: normalized.sourceName,
                sourceRecordId: normalized.snapshotIdentifier,
                rawPayloadJson: normalized.sanitizedPayload as any,
                ingestionRunId: runId,
                propertyId:
                  existingReport.matchStatus === 'CONFIRMED'
                    ? (existingReport.propertyId ?? null)
                    : null,
                matchedStatus: existingReport.matchStatus,
              },
              update: {},
            });

            // Preserve existing property link & match metadata (propertyId, matchStatus,
            // matchMethod, matchConfidence, matchAuditJson, matchedAt) and recordKind.
            await prisma.hotlineReport.update({
              where: { id: existingReport.id },
              data: {
                sourceObjectId: normalized.sourceObjectId,
                requestId: normalized.requestId,
                reportCategory: normalized.reportCategory,
                problemType: normalized.problemType,
                locationText: normalized.locationText,
                status: normalized.status,
                reportedAt: normalized.reportedAt,
                reportedAtSource: normalized.reportedAtSource,
                completedAt: normalized.completedAt,
                sourceEditedAt: normalized.sourceEditedAt,
                latitude: normalized.latitude,
                longitude: normalized.longitude,
                publicView: normalized.publicView,
                latestSourceRecordId: sourceRecord.id,
                lastSeenAt: new Date(),
              },
            });

            seenSnapshots.set(normalized.sourceGlobalId, {
              ...existingReport,
              sourceObjectId: normalized.sourceObjectId,
              latestSourceRecord: {
                id: sourceRecord.id,
                sourceRecordId: normalized.snapshotIdentifier,
              },
            });
            stats.updated++;
          } else if (existingReport) {
            if (dryRun) {
              stats.unchanged++;
              seenSnapshots.set(normalized.sourceGlobalId, existingReport);
              continue;
            }

            // Record is unchanged: touch lastSeenAt only (preserves all link and snapshot state)
            await prisma.hotlineReport.update({
              where: { id: existingReport.id },
              data: { lastSeenAt: new Date() },
            });

            seenSnapshots.set(normalized.sourceGlobalId, existingReport);
            stats.unchanged++;
          }
        } catch (recordError) {
          const msg = recordError instanceof Error ? recordError.message : String(recordError);
          stats.errors.push(`Record ${normalized.sourceGlobalId} error: ${msg}`);
          stats.failed++;
        }
      }

      // Checkpoint incremental progress to IngestionRun in database
      if (!dryRun && ingestionRunCreated) {
        try {
          await prisma.ingestionRun.update({
            where: { id: runId },
            data: {
              recordsIngested: stats.inserted + stats.updated,
            },
          });
        } catch {
          // Non-fatal checkpoint failure
        }
      }

      onProgress?.({
        page: pageCount,
        fetched: stats.fetched,
        inserted: stats.inserted,
        updated: stats.updated,
        unchanged: stats.unchanged,
        excludedSensitive: stats.excludedSensitive,
        skipped: stats.skipped,
        failed: stats.failed,
      });

      // Determine whether the complete bounded ArcGIS result set has been exhausted
      if (typeof sourceUpperLimit === 'number' && lastObjectId >= sourceUpperLimit) {
        reachedSourceEnd = true;
        keepPaging = false;
      } else if (!exceededTransferLimit && features.length < recordsToFetch) {
        reachedSourceEnd = true;
        keepPaging = false;
      } else if (lastObjectId <= previousLastObjectId) {
        // Defensive guard against a non-advancing cursor on malformed pages
        stats.errors.push(
          `Pagination halted on page ${pageCount}: cursor objectid did not advance past ${previousLastObjectId}.`
        );
        keepPaging = false;
      }
    }

    stats.fullSourceCompleted = reachedSourceEnd && !isAborted;
    stats.truncatedByLimit = hasExplicitLimit && !reachedSourceEnd && stats.fetched >= limit;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    stats.errors.push(`Batch pagination error: ${msg}`);
  } finally {
    process.off('SIGINT', sigintListener);
    process.off('SIGTERM', sigtermListener);

    stats.durationMs = Date.now() - startTime;

    if (!dryRun && ingestionRunCreated && !isAborted) {
      try {
        await prisma.ingestionRun.update({
          where: { id: runId },
          data: {
            completedAt: new Date(),
            status:
              stats.failed > 0
                ? stats.inserted > 0 || stats.updated > 0
                  ? 'PARTIAL'
                  : 'FAILED'
                : 'SUCCESS',
            recordsIngested: stats.inserted + stats.updated,
            statsJson: stats as any,
            errorsJson: stats.errors.length > 0 ? (stats.errors as any) : null,
          },
        });
      } catch (runUpdateError) {
        console.error('Failed to update IngestionRun final status:', runUpdateError);
      }
    }

    await releaseAdvisoryLock();
  }

  return stats;
}
