import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { verifyNeonDevEndpoints } from '@/lib/neon-preflight';
import { NEBRASKAMAP_PARCEL_CONFIG } from './config';
import { fetchAllNebraskaMapDouglasFeatures } from './client';
import {
  buildDouglasSnapshotIndices,
  computeAssessmentSnapshotIdempotencyKey,
  normalizeNebraskaMapParcel,
} from './normalize';
import {
  NebraskaMapBatchTelemetry,
  NebraskaMapFeature,
  NebraskaMapImportOptions,
  NebraskaMapImportStats,
  NormalizedNebraskaMapSnapshot,
} from './types';

const NEBRASKAMAP_ADVISORY_LOCK_KEY = 1903055; // Dedicated PostgreSQL advisory lock key for NebraskaMAP Douglas County ingestion

export class ConcurrentImportLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConcurrentImportLockError';
  }
}

async function acquireNebraskaMapAdvisoryLock(prisma: PrismaClient): Promise<boolean> {
  if (typeof prisma.$queryRawUnsafe !== 'function') return true;
  const rows = await prisma.$queryRawUnsafe<Array<{ locked: boolean }>>(
    `SELECT pg_try_advisory_lock(${NEBRASKAMAP_ADVISORY_LOCK_KEY}) AS locked`
  );
  return Boolean(rows?.[0]?.locked);
}

async function releaseNebraskaMapAdvisoryLock(prisma: PrismaClient): Promise<void> {
  if (typeof prisma.$queryRawUnsafe !== 'function') return;
  try {
    await prisma.$queryRawUnsafe(
      `SELECT pg_advisory_unlock(${NEBRASKAMAP_ADVISORY_LOCK_KEY})`
    );
  } catch {
    // Best-effort unlock; session termination also releases session advisory locks
  }
}

interface ExistingSnapshotSummary {
  id: string;
  propertyId: string;
  idempotencyKey: string;
  assessmentEffectiveDate: Date;
  snapshotRevision: number;
  isLatest: boolean;
  contentSha256: string;
}

export type PlannedSnapshotAction =
  | { kind: 'UNCHANGED'; existingSnapshotId: string }
  | {
      kind: 'INSERT_FIRST';
      propertyId: string;
      idempotencyKey: string;
      snapshot: NormalizedNebraskaMapSnapshot;
    }
  | {
      kind: 'INSERT_CORRECTION_REVISION';
      propertyId: string;
      idempotencyKey: string;
      nextRevision: number;
      supersededSnapshotId: string;
      snapshot: NormalizedNebraskaMapSnapshot;
    }
  | {
      kind: 'INSERT_NEW_EFFECTIVE_DATE';
      propertyId: string;
      idempotencyKey: string;
      supersededLatestSnapshotId: string | null;
      snapshot: NormalizedNebraskaMapSnapshot;
    };

/**
 * Pure append-only versioning planner.
 * Guarantees:
 * - Identical idempotencyKey -> pure no-op (`UNCHANGED`).
 * - Source correction for same `assessmentEffectiveDate` with changed `contentSha256` ->
 *   appends new `snapshotRevision = prev + 1` and marks prior snapshot superseded (`isLatest = false`)
 *   instead of silently destroying the earlier publication.
 * - New `assessmentEffectiveDate` (e.g. next statutory year) ->
 *   appends new `snapshotRevision = 1` and marks prior latest `isLatest = false`.
 */
export function planSnapshotPersistenceAction(
  propertyId: string,
  snapshot: NormalizedNebraskaMapSnapshot,
  existingForProperty: ExistingSnapshotSummary[]
): PlannedSnapshotAction {
  const idempotencyKey = computeAssessmentSnapshotIdempotencyKey({
    sourceName: snapshot.sourceName,
    propertyId,
    sourceParcelId: snapshot.sourceParcelId,
    assessmentEffectiveDateIso: snapshot.assessmentEffectiveDateIso,
    contentSha256: snapshot.contentSha256,
  });

  // 1. Exact idempotency match anywhere in history -> pure no-op
  const exactMatch = existingForProperty.find((e) => e.idempotencyKey === idempotencyKey);
  if (exactMatch) {
    return { kind: 'UNCHANGED', existingSnapshotId: exactMatch.id };
  }

  // 2. Same effective date with different content hash -> append corrected revision (never overwrite!)
  const sameDateRows = existingForProperty.filter(
    (e) => e.assessmentEffectiveDate.toISOString().slice(0, 10) === snapshot.assessmentEffectiveDateIso
  );
  if (sameDateRows.length > 0) {
    const latestSameDate = sameDateRows.reduce((best, cur) =>
      cur.snapshotRevision > best.snapshotRevision ? cur : best
    );
    return {
      kind: 'INSERT_CORRECTION_REVISION',
      propertyId,
      idempotencyKey,
      nextRevision: latestSameDate.snapshotRevision + 1,
      supersededSnapshotId: latestSameDate.id,
      snapshot,
    };
  }

  // 3. Brand new property or newer statutory effective date
  const currentLatest = existingForProperty.find((e) => e.isLatest) ?? null;
  if (!currentLatest && existingForProperty.length === 0) {
    return {
      kind: 'INSERT_FIRST',
      propertyId,
      idempotencyKey,
      snapshot,
    };
  }

  return {
    kind: 'INSERT_NEW_EFFECTIVE_DATE',
    propertyId,
    idempotencyKey,
    supersededLatestSnapshotId: currentLatest?.id ?? null,
    snapshot,
  };
}

export interface SnapshotIntegrityReport {
  totalSnapshots: number;
  totalNebraskaMapSourceRecords: number;
  duplicateLatestCount: number;
  supersededStillLatestCount: number;
  cycleCount: number;
  maxChainDepth: number;
  orphanedSnapshotsWithoutSourceRecord: number;
  crossPropertySourceMismatches: number;
  unreferencedNebraskaMapSourceRecords: number;
  healthy: boolean;
}

/**
 * Recursive PostgreSQL integrity audit for `parcel_assessment_snapshots`:
 * - Detects multi-row supersession cycles via `WITH RECURSIVE`
 * - Detects duplicate `isLatest = true` rows per `(propertyId, sourceName)`
 * - Detects superseded rows still marked `isLatest = true`
 * - Detects orphaned snapshots lacking a valid linked `SourceRecord` or pointing cross-property
 * - Detects unreferenced `NEBRASKAMAP_STATEWIDE_PARCELS` provenance rows
 */
export async function verifyParcelAssessmentSnapshotIntegrity(
  prisma: PrismaClient
): Promise<SnapshotIntegrityReport> {
  const rows = await prisma.$queryRawUnsafe<Array<Record<string, bigint | number>>>(`
    WITH RECURSIVE chain AS (
      SELECT
        id,
        "supersededBySnapshotId" AS next_id,
        ARRAY[id] AS path,
        false AS is_cycle,
        1 AS depth
      FROM parcel_assessment_snapshots
      WHERE "supersededBySnapshotId" IS NOT NULL
      UNION ALL
      SELECT
        c.id,
        p."supersededBySnapshotId" AS next_id,
        c.path || p.id,
        (p."supersededBySnapshotId" = ANY(c.path || p.id)) AS is_cycle,
        c.depth + 1
      FROM chain c
      JOIN parcel_assessment_snapshots p ON p.id = c.next_id
      WHERE NOT c.is_cycle AND c.depth < 100
    )
    SELECT
      (SELECT COUNT(*) FROM parcel_assessment_snapshots) AS total_snapshots,
      (SELECT COUNT(*) FROM source_records WHERE "sourceName" = 'NEBRASKAMAP_STATEWIDE_PARCELS') AS total_nm_sources,
      (SELECT COUNT(*) FROM (
        SELECT "propertyId", "sourceName"
        FROM parcel_assessment_snapshots
        WHERE "isLatest" = true
        GROUP BY "propertyId", "sourceName"
        HAVING COUNT(*) > 1
      ) dup) AS dup_latest,
      (SELECT COUNT(*) FROM parcel_assessment_snapshots WHERE "isLatest" = true AND "supersededBySnapshotId" IS NOT NULL) AS superseded_still_latest,
      (SELECT COUNT(*) FROM chain WHERE is_cycle = true) AS cycle_count,
      COALESCE((SELECT MAX(depth) FROM chain), 0) AS max_chain_depth,
      (SELECT COUNT(*) FROM parcel_assessment_snapshots s
       LEFT JOIN source_records sr ON sr.id = s."latestSourceRecordId"
       WHERE s."latestSourceRecordId" IS NULL OR sr.id IS NULL) AS orphaned_snapshots,
      (SELECT COUNT(*) FROM parcel_assessment_snapshots s
       JOIN source_records sr ON sr.id = s."latestSourceRecordId"
       WHERE sr."propertyId" IS DISTINCT FROM s."propertyId") AS cross_prop_source_mismatches,
      (SELECT COUNT(*) FROM source_records sr
       LEFT JOIN parcel_assessment_snapshots s ON s."latestSourceRecordId" = sr.id
       WHERE sr."sourceName" = 'NEBRASKAMAP_STATEWIDE_PARCELS' AND s.id IS NULL) AS unreferenced_nm_sources
  `);

  const r = rows[0];
  const report: SnapshotIntegrityReport = {
    totalSnapshots: Number(r.total_snapshots),
    totalNebraskaMapSourceRecords: Number(r.total_nm_sources),
    duplicateLatestCount: Number(r.dup_latest),
    supersededStillLatestCount: Number(r.superseded_still_latest),
    cycleCount: Number(r.cycle_count),
    maxChainDepth: Number(r.max_chain_depth),
    orphanedSnapshotsWithoutSourceRecord: Number(r.orphaned_snapshots),
    crossPropertySourceMismatches: Number(r.cross_prop_source_mismatches),
    unreferencedNebraskaMapSourceRecords: Number(r.unreferenced_nm_sources),
    healthy: false,
  };

  report.healthy =
    report.duplicateLatestCount === 0 &&
    report.supersededStillLatestCount === 0 &&
    report.cycleCount === 0 &&
    report.orphanedSnapshotsWithoutSourceRecord === 0 &&
    report.crossPropertySourceMismatches === 0 &&
    report.unreferencedNebraskaMapSourceRecords === 0;

  return report;
}

/**
 * Safely reads existing ParcelAssessmentSnapshot summaries if the table exists.
 * If the Stage 19c migration has not yet been applied (PostgreSQL P2021 / 42P01),
 * returns an empty array strictly for read-only dry-run planning without crashing.
 */
async function loadExistingSnapshotsSafe(
  prisma: PrismaClient,
  propertyIds: string[],
  dryRun: boolean
): Promise<{ rows: ExistingSnapshotSummary[]; tableExists: boolean }> {
  if (propertyIds.length === 0) return { rows: [], tableExists: true };
  try {
    const rows = await prisma.parcelAssessmentSnapshot.findMany({
      where: {
        sourceName: NEBRASKAMAP_PARCEL_CONFIG.sourceName,
        propertyId: { in: propertyIds },
      },
      select: {
        id: true,
        propertyId: true,
        idempotencyKey: true,
        assessmentEffectiveDate: true,
        snapshotRevision: true,
        isLatest: true,
        contentSha256: true,
      },
    });
    return { rows, tableExists: true };
  } catch (err: any) {
    const isMissingTable =
      err?.code === 'P2021' ||
      String(err?.message || '').includes('parcel_assessment_snapshots');
    if (dryRun && isMissingTable) {
      return { rows: [], tableExists: false };
    }
    throw err;
  }
}

/**
 * Idempotent, resumable, dry-run-by-default NebraskaMAP enrichment importer.
 *
 * Hard Safeguards:
 * 1. `dryRun` defaults to `true` (0 database writes).
 * 2. Live writes require BOTH `dryRun: false`, `executeLive: true`, AND exact confirmation token
 *    `confirmLive === 'CONFIRM_DEV_NEBRASKAMAP_WRITE'`.
 * 3. Always verifies Neon DEV endpoint (`ep-restless-bonus-b4xv9ig1`) fail-closed before any DB access.
 * 4. Joins ONLY on exact 10-digit `Property.parcelId` — never creates phantom properties, never
 *    overwrites authoritative Douglas County GIS or Stage 19b ownership/occupancy fields.
 */
export async function importNebraskaMapParcelEnrichment(
  prisma: PrismaClient,
  options: NebraskaMapImportOptions = {}
): Promise<{
  stats: NebraskaMapImportStats;
  tableExists: boolean;
  plannedSample: Array<{
    action: PlannedSnapshotAction['kind'];
    parcelId: string;
    propertyId: string;
    totalAssessedValue: number | null;
    valuationState: string;
    considerationStatus: string;
    transferDateStatus: string;
    isMultiParcelInstrument: boolean;
  }>;
}> {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  const dryRun = options.dryRun ?? true;
  const insideOmahaOnly = options.insideOmahaOnly ?? true;
  const batchSize = Math.max(
    1,
    Math.min(options.batchSize ?? NEBRASKAMAP_PARCEL_CONFIG.defaultBatchSize, NEBRASKAMAP_PARCEL_CONFIG.maxBatchSize)
  );

  // Fail-closed Neon DEV branch safeguard (blocks TEST, production, and protected backups)
  const preflight = verifyNeonDevEndpoints({
    expectedEndpointId: NEBRASKAMAP_PARCEL_CONFIG.expectedNeonDevEndpointId,
  });

  // Fail-closed explicit authorization gate for any live database write
  if (!dryRun) {
    if (
      options.executeLive !== true ||
      options.confirmLive !== NEBRASKAMAP_PARCEL_CONFIG.liveWriteConfirmationToken
    ) {
      throw new Error(
        `NebraskaMAP live write blocked: explicit authorization required (executeLive=true and confirmLive="${NEBRASKAMAP_PARCEL_CONFIG.liveWriteConfirmationToken}"). Default dryRun=true performs zero writes.`
      );
    }
  }

  const stats: NebraskaMapImportStats = {
    mode: dryRun ? 'DRY_RUN' : 'LIVE_WRITE',
    neonDevEndpoint: preflight.expectedEndpointId,
    insideOmahaOnly,
    startedAt,
    completedAt: startedAt,
    durationMs: 0,
    totalSourceRowsExamined: 0,
    uniqueValidSourcePins: 0,
    blankOrInvalidSkipped: 0,
    duplicateSourcePinRejected: 0,
    duplicateSourcePinRows: 0,
    nonDouglasRejected: 0,
    matchedProperties: 0,
    unmatchedDealBeaconProperties: 0,
    unmatchedSourcePins: 0,
    unchangedCount: 0,
    proposedInserts: 0,
    proposedCorrectionRevisions: 0,
    proposedNewEffectiveDateSnapshots: 0,
    appliedInserts: 0,
    appliedBulkInserts: 0,
    appliedCorrectionRevisions: 0,
    appliedNewEffectiveDateSnapshots: 0,
    dateAnomaliesQuarantined: 0,
    multiParcelInstrumentsFlagged: 0,
    zeroAssessedFlagged: 0,
    taxExemptZeroAssessedFlagged: 0,
    valuationSumMismatches: 0,
    nominalConsiderationsFlagged: 0,
    zeroDollarTransfersFlagged: 0,
    lastProcessedObjectId: options.startAfterObjectId ?? 0,
    batchesCompleted: 0,
    batchTelemetry: [],
    errors: [],
  };

  // 1. Load source features (prefetched or live keyset stream)
  const features: NebraskaMapFeature[] =
    options.prefetchedFeatures ??
    (await fetchAllNebraskaMapDouglasFeatures({
      startAfterObjectId: options.startAfterObjectId,
    }));

  stats.totalSourceRowsExamined = features.length;
  const rawAttrs = features.map((f) => f.attributes);

  // 2. Build authoritative duplicate-PIN and shared-instrument indices across Douglas County
  const { duplicatePins, sharedInstrumentCounts } = buildDouglasSnapshotIndices(rawAttrs);
  stats.duplicateSourcePinRejected = duplicatePins.size;

  // 3. Load canonical DealBeacon properties (read-only exact PIN map)
  const dbProperties = await prisma.property.findMany({
    where: insideOmahaOnly ? { municipalJurisdiction: 'INSIDE_OMAHA' } : undefined,
    select: {
      id: true,
      parcelId: true,
      countyClass: true,
    },
  });
  const propByPin = new Map(dbProperties.map((p) => [p.parcelId, p]));

  // 4. Normalize all source records deterministically and join strictly by exact 10-digit PIN
  const matchedPairs: Array<{ propertyId: string; snapshot: NormalizedNebraskaMapSnapshot }> = [];
  const matchedPinSet = new Set<string>();
  const validPinSet = new Set<string>();
  const targetPinAllowlist =
    options.targetParcelIds && options.targetParcelIds.length > 0
      ? new Set(options.targetParcelIds.map((p) => p.trim()))
      : null;
  const excludePinSet =
    options.excludeParcelIds && options.excludeParcelIds.length > 0
      ? new Set(options.excludeParcelIds.map((p) => p.trim()))
      : null;

  for (const raw of rawAttrs) {
    if (typeof raw.OBJECTID === 'number' && raw.OBJECTID > stats.lastProcessedObjectId) {
      stats.lastProcessedObjectId = raw.OBJECTID;
    }

    const candidateProp =
      typeof raw.Parcel_ID === 'string' ? propByPin.get(raw.Parcel_ID.trim()) : undefined;

    const outcome = normalizeNebraskaMapParcel(raw, {
      duplicatePins,
      sharedInstrumentCounts,
      existingCountyClass: candidateProp?.countyClass ?? null,
      referenceTodayIso: options.referenceTodayIso,
    });

    if (!outcome.ok || !outcome.snapshot) {
      const code = outcome.rejected?.reasonCode;
      if (code === 'REJECT_NON_DOUGLAS_COUNTY') stats.nonDouglasRejected++;
      else if (code === 'REJECT_DUPLICATE_SOURCE_PIN') stats.duplicateSourcePinRows++;
      else stats.blankOrInvalidSkipped++;
      continue;
    }

    const snap = outcome.snapshot;
    validPinSet.add(snap.sourceParcelId);

    if (!candidateProp) {
      stats.unmatchedSourcePins++;
      continue;
    }

    if (targetPinAllowlist && !targetPinAllowlist.has(snap.sourceParcelId)) {
      continue;
    }

    if (excludePinSet && excludePinSet.has(snap.sourceParcelId)) {
      continue;
    }

    if (options.limit !== undefined && matchedPairs.length >= options.limit) {
      continue;
    }

    matchedPinSet.add(snap.sourceParcelId);
    matchedPairs.push({ propertyId: candidateProp.id, snapshot: snap });

    if (snap.transferDateStatus.startsWith('QUARANTINED_')) stats.dateAnomaliesQuarantined++;
    if (snap.isMultiParcelInstrument) stats.multiParcelInstrumentsFlagged++;
    if (snap.valuationState === 'ZERO_ASSESSED_OR_EXEMPT') {
      stats.zeroAssessedFlagged++;
      if (snap.dataQualityFlags.includes('TAX_EXEMPT_COUNTY_CLASS_E')) {
        stats.taxExemptZeroAssessedFlagged++;
      }
    }
    if (snap.valuationSumMatches === false) stats.valuationSumMismatches++;
    if (snap.considerationStatus === 'NOMINAL_UNDER_100') stats.nominalConsiderationsFlagged++;
    if (snap.considerationStatus === 'ZERO_OR_NON_MONETARY') stats.zeroDollarTransfersFlagged++;
  }

  stats.uniqueValidSourcePins = validPinSet.size;
  stats.matchedProperties = matchedPairs.length;
  stats.unmatchedDealBeaconProperties =
    options.limit !== undefined
      ? Math.max(0, dbProperties.length - matchedPinSet.size)
      : dbProperties.length - matchedPinSet.size;

  // 5. Load existing snapshots (gracefully handles unmigrated table during read-only dry-run)
  const matchedPropertyIds = matchedPairs.map((m) => m.propertyId);
  let tableExists = true;
  const existingByProp = new Map<string, ExistingSnapshotSummary[]>();

  // Query in bounded 5,000-ID chunks to avoid PostgreSQL bind parameter limits
  for (let i = 0; i < matchedPropertyIds.length; i += 5000) {
    const chunkIds = matchedPropertyIds.slice(i, i + 5000);
    const loaded = await loadExistingSnapshotsSafe(prisma, chunkIds, dryRun);
    if (!loaded.tableExists) {
      tableExists = false;
      break;
    }
    for (const row of loaded.rows) {
      const arr = existingByProp.get(row.propertyId);
      if (arr) arr.push(row);
      else existingByProp.set(row.propertyId, [row]);
    }
  }

  // 6. Plan deterministic append-only actions
  const actions: PlannedSnapshotAction[] = [];
  const plannedSample: Array<{
    action: PlannedSnapshotAction['kind'];
    parcelId: string;
    propertyId: string;
    totalAssessedValue: number | null;
    valuationState: string;
    considerationStatus: string;
    transferDateStatus: string;
    isMultiParcelInstrument: boolean;
  }> = [];

  for (const { propertyId, snapshot } of matchedPairs) {
    const existing = existingByProp.get(propertyId) ?? [];
    const action = planSnapshotPersistenceAction(propertyId, snapshot, existing);
    actions.push(action);

    if (action.kind === 'UNCHANGED') stats.unchangedCount++;
    else if (action.kind === 'INSERT_FIRST') stats.proposedInserts++;
    else if (action.kind === 'INSERT_CORRECTION_REVISION') stats.proposedCorrectionRevisions++;
    else if (action.kind === 'INSERT_NEW_EFFECTIVE_DATE') stats.proposedNewEffectiveDateSnapshots++;

    if (plannedSample.length < 25) {
      plannedSample.push({
        action: action.kind,
        parcelId: snapshot.sourceParcelId,
        propertyId,
        totalAssessedValue: snapshot.totalAssessedValue,
        valuationState: snapshot.valuationState,
        considerationStatus: snapshot.considerationStatus,
        transferDateStatus: snapshot.transferDateStatus,
        isMultiParcelInstrument: snapshot.isMultiParcelInstrument,
      });
    }
  }

  // 7. Execute bounded atomic writes ONLY when explicitly authorized (`dryRun === false`)
  if (!dryRun) {
    const lockAcquired = await acquireNebraskaMapAdvisoryLock(prisma);
    if (!lockAcquired) {
      throw new ConcurrentImportLockError(
        `NebraskaMAP live ingestion blocked: PostgreSQL advisory lock ${NEBRASKAMAP_ADVISORY_LOCK_KEY} is already held by another active run.`
      );
    }

    const writeActions = actions.filter((a) => a.kind !== 'UNCHANGED');
    if (writeActions.length === 0) {
      await releaseNebraskaMapAdvisoryLock(prisma);
      stats.completedAt = new Date().toISOString();
      stats.durationMs = Date.now() - startedAtMs;
      return { stats, tableExists, plannedSample };
    }

    const run = await prisma.ingestionRun.create({
      data: {
        sourceName: NEBRASKAMAP_PARCEL_CONFIG.sourceName,
        status: 'RUNNING',
        statsJson: {
          mode: 'LIVE_WRITE',
          insideOmahaOnly,
          plannedWrites: writeActions.length,
        },
      },
      select: { id: true },
    });

    try {
      const totalBatches = Math.ceil(writeActions.length / batchSize);
      for (let i = 0; i < writeActions.length; i += batchSize) {
        const batchStartMs = Date.now();
        const batch = writeActions.slice(i, i + batchSize);
        const batchIndex = Math.floor(i / batchSize) + 1;

        const bulkFirstActions = batch.filter(
          (a): a is Extract<PlannedSnapshotAction, { kind: 'INSERT_FIRST' }> =>
            a.kind === 'INSERT_FIRST'
        );
        const revisionActions = batch.filter(
          (
            a
          ): a is Extract<
            PlannedSnapshotAction,
            { kind: 'INSERT_CORRECTION_REVISION' | 'INSERT_NEW_EFFECTIVE_DATE' }
          > => a.kind !== 'INSERT_FIRST'
        );

        let batchSourceRecordsCreated = 0;

        await prisma.$transaction(
          async (tx) => {
            // FAST PATH: Atomic bulk createMany for INSERT_FIRST actions (2-3 DB round trips per 500 rows).
            // Never uses skipDuplicates: any uniqueness or FK conflict fails closed and rolls back the entire batch.
            if (bulkFirstActions.length > 0) {
              const externalIds = bulkFirstActions.map(
                (act) =>
                  `NEBRASKAMAP-${act.snapshot.sourceParcelId}-${act.snapshot.assessmentEffectiveDateIso}-${act.snapshot.contentSha256.slice(0, 12)}`
              );

              const existingSources = await tx.sourceRecord.findMany({
                where: {
                  sourceName: NEBRASKAMAP_PARCEL_CONFIG.sourceName,
                  sourceRecordId: { in: externalIds },
                },
                select: {
                  id: true,
                  sourceRecordId: true,
                  propertyId: true,
                },
              });
              const existingSourceByExtId = new Map(
                existingSources.map((s) => [s.sourceRecordId, s])
              );

              const newSourceRows: Array<{
                id: string;
                sourceName: string;
                sourceRecordId: string;
                rawPayloadJson: any;
                ingestionRunId: string;
                propertyId: string;
                matchedStatus: string;
              }> = [];

              const newSnapshotRows: Array<any> = [];
              const plannedSourceIdByExtId = new Map<string, string>();

              for (let idx = 0; idx < bulkFirstActions.length; idx++) {
                const act = bulkFirstActions[idx];
                const snap = act.snapshot;
                const extId = externalIds[idx];

                let resolvedSourceId: string;
                const existingSrc = existingSourceByExtId.get(extId);
                if (existingSrc) {
                  if (existingSrc.propertyId && existingSrc.propertyId !== act.propertyId) {
                    throw new Error(
                      `Integrity conflict: SourceRecord "${extId}" already linked to property "${existingSrc.propertyId}", cannot link to "${act.propertyId}".`
                    );
                  }
                  resolvedSourceId = existingSrc.id;
                } else {
                  const plannedId = plannedSourceIdByExtId.get(extId);
                  if (plannedId) {
                    resolvedSourceId = plannedId;
                  } else {
                    resolvedSourceId = randomUUID();
                    plannedSourceIdByExtId.set(extId, resolvedSourceId);
                    newSourceRows.push({
                      id: resolvedSourceId,
                      sourceName: snap.sourceName,
                      sourceRecordId: extId,
                      rawPayloadJson: snap.sanitizedSourcePayload as any,
                      ingestionRunId: run.id,
                      propertyId: act.propertyId,
                      matchedStatus: 'MATCHED',
                    });
                  }
                }

                newSnapshotRows.push({
                  id: randomUUID(),
                  propertyId: act.propertyId,
                  sourceName: snap.sourceName,
                  sourceObjectId: snap.sourceObjectId,
                  sourceParcelId: snap.sourceParcelId,
                  countyId: snap.countyId,
                  assessmentEffectiveDate: snap.assessmentEffectiveDate,
                  shapeUpdateDate: snap.shapeUpdateDate,
                  assessmentYear: snap.assessmentYear,
                  sourcePublishedAt: snap.sourcePublishedAt,
                  extractedAt: snap.extractedAt,
                  sourceVersionKey: snap.sourceVersionKey,
                  idempotencyKey: act.idempotencyKey,
                  snapshotRevision: 1,
                  isLatest: true,
                  totalAssessedValue: snap.totalAssessedValue,
                  landAssessedValue: snap.landAssessedValue,
                  improvementsAssessedValue: snap.improvementsAssessedValue,
                  otherImprovementsValue: snap.otherImprovementsValue,
                  agLandValue: snap.agLandValue,
                  replacementCostNew: snap.replacementCostNew,
                  valuationState: snap.valuationState,
                  valuationSumMatches: snap.valuationSumMatches,
                  valuationSumDelta: snap.valuationSumDelta,
                  recordedTransferDate: snap.recordedTransferDate,
                  rawRecordedTransferDate: snap.rawRecordedTransferDate,
                  transferDateStatus: snap.transferDateStatus,
                  recordedConsideration: snap.recordedConsideration,
                  sharedInstrumentConsideration: snap.sharedInstrumentConsideration,
                  considerationStatus: snap.considerationStatus,
                  instrumentReference: snap.instrumentReference,
                  instrumentReferenceFormat: snap.instrumentReferenceFormat,
                  isMultiParcelInstrument: snap.isMultiParcelInstrument,
                  sharedInstrumentParcelCount: snap.sharedInstrumentParcelCount,
                  saleUseabilityCode: snap.saleUseabilityCode,
                  armsLengthVerified: snap.armsLengthVerified,
                  schoolDistrictCode: snap.schoolDistrictCode,
                  schoolDistrictName: snap.schoolDistrictName,
                  taxDistrictCode: snap.taxDistrictCode,
                  zoningCode: snap.zoningCode,
                  classificationCode: snap.classificationCode,
                  neighborhoodCode: snap.neighborhoodCode,
                  dataQualityFlagsJson: snap.dataQualityFlags as any,
                  quarantineReason: snap.quarantineReason,
                  contentSha256: snap.contentSha256,
                  latestSourceRecordId: resolvedSourceId,
                  ingestionRunId: run.id,
                });
              }

              if (newSourceRows.length > 0) {
                const srcRes = await tx.sourceRecord.createMany({ data: newSourceRows });
                if (srcRes.count !== newSourceRows.length) {
                  throw new Error(
                    `Bulk SourceRecord insert count mismatch: expected ${newSourceRows.length}, inserted ${srcRes.count}.`
                  );
                }
                batchSourceRecordsCreated += srcRes.count;
              }

              const snapRes = await tx.parcelAssessmentSnapshot.createMany({
                data: newSnapshotRows,
              });
              if (snapRes.count !== newSnapshotRows.length) {
                throw new Error(
                  `Bulk ParcelAssessmentSnapshot insert count mismatch: expected ${newSnapshotRows.length}, inserted ${snapRes.count}.`
                );
              }
            }

            // REVISION-SAFE PATH: Exact 3-step constraint-safe supersession for corrections & new effective dates
            for (const act of revisionActions) {
              const snap = act.snapshot;
              const newSnapshotId = randomUUID();
              const sourceRecExternalId = `NEBRASKAMAP-${snap.sourceParcelId}-${snap.assessmentEffectiveDateIso}-${snap.contentSha256.slice(0, 12)}`;

              const srcRecord = await tx.sourceRecord.upsert({
                where: {
                  sourceName_sourceRecordId: {
                    sourceName: snap.sourceName,
                    sourceRecordId: sourceRecExternalId,
                  },
                },
                create: {
                  sourceName: snap.sourceName,
                  sourceRecordId: sourceRecExternalId,
                  rawPayloadJson: snap.sanitizedSourcePayload as any,
                  ingestionRunId: run.id,
                  propertyId: act.propertyId,
                  matchedStatus: 'MATCHED',
                },
                update: {},
                select: { id: true },
              });
              batchSourceRecordsCreated++;

              const now = new Date();
              let snapshotRevision = 1;
              let supersededTargetId: string | null = null;

              if (act.kind === 'INSERT_CORRECTION_REVISION') {
                snapshotRevision = act.nextRevision;
                supersededTargetId = act.supersededSnapshotId;
              } else if (act.kind === 'INSERT_NEW_EFFECTIVE_DATE' && act.supersededLatestSnapshotId) {
                supersededTargetId = act.supersededLatestSnapshotId;
              }

              // Anti-cycle application guard before supersession
              if (supersededTargetId) {
                if (supersededTargetId === newSnapshotId) {
                  throw new Error(`Supersession cycle prevented: target equals new snapshot ID ${newSnapshotId}.`);
                }
                const prior = await tx.parcelAssessmentSnapshot.findUnique({
                  where: { id: supersededTargetId },
                  select: { id: true, isLatest: true, supersededBySnapshotId: true },
                });
                if (!prior || prior.supersededBySnapshotId !== null) {
                  throw new Error(
                    `Supersession integrity violation: target snapshot "${supersededTargetId}" is missing or already superseded.`
                  );
                }

                // Step 1: Clear isLatest=false before inserting new isLatest=true
                await tx.parcelAssessmentSnapshot.update({
                  where: { id: supersededTargetId },
                  data: {
                    isLatest: false,
                    supersededAt: now,
                  },
                });
              }

              // Step 2: Insert new current snapshot
              await tx.parcelAssessmentSnapshot.create({
                data: {
                  id: newSnapshotId,
                  propertyId: act.propertyId,
                  sourceName: snap.sourceName,
                  sourceObjectId: snap.sourceObjectId,
                  sourceParcelId: snap.sourceParcelId,
                  countyId: snap.countyId,
                  assessmentEffectiveDate: snap.assessmentEffectiveDate,
                  shapeUpdateDate: snap.shapeUpdateDate,
                  assessmentYear: snap.assessmentYear,
                  sourcePublishedAt: snap.sourcePublishedAt,
                  extractedAt: snap.extractedAt,
                  sourceVersionKey: snap.sourceVersionKey,
                  idempotencyKey: act.idempotencyKey,
                  snapshotRevision,
                  isLatest: true,
                  totalAssessedValue: snap.totalAssessedValue,
                  landAssessedValue: snap.landAssessedValue,
                  improvementsAssessedValue: snap.improvementsAssessedValue,
                  otherImprovementsValue: snap.otherImprovementsValue,
                  agLandValue: snap.agLandValue,
                  replacementCostNew: snap.replacementCostNew,
                  valuationState: snap.valuationState,
                  valuationSumMatches: snap.valuationSumMatches,
                  valuationSumDelta: snap.valuationSumDelta,
                  recordedTransferDate: snap.recordedTransferDate,
                  rawRecordedTransferDate: snap.rawRecordedTransferDate,
                  transferDateStatus: snap.transferDateStatus,
                  recordedConsideration: snap.recordedConsideration,
                  sharedInstrumentConsideration: snap.sharedInstrumentConsideration,
                  considerationStatus: snap.considerationStatus,
                  instrumentReference: snap.instrumentReference,
                  instrumentReferenceFormat: snap.instrumentReferenceFormat,
                  isMultiParcelInstrument: snap.isMultiParcelInstrument,
                  sharedInstrumentParcelCount: snap.sharedInstrumentParcelCount,
                  saleUseabilityCode: snap.saleUseabilityCode,
                  armsLengthVerified: snap.armsLengthVerified,
                  schoolDistrictCode: snap.schoolDistrictCode,
                  schoolDistrictName: snap.schoolDistrictName,
                  taxDistrictCode: snap.taxDistrictCode,
                  zoningCode: snap.zoningCode,
                  classificationCode: snap.classificationCode,
                  neighborhoodCode: snap.neighborhoodCode,
                  dataQualityFlagsJson: snap.dataQualityFlags as any,
                  quarantineReason: snap.quarantineReason,
                  contentSha256: snap.contentSha256,
                  latestSourceRecordId: srcRecord.id,
                  ingestionRunId: run.id,
                },
              });

              // Step 3: Link supersededBySnapshotId now that newSnapshotId exists
              if (supersededTargetId) {
                await tx.parcelAssessmentSnapshot.update({
                  where: { id: supersededTargetId },
                  data: {
                    supersededBySnapshotId: newSnapshotId,
                  },
                });
              }
            }
          },
          { maxWait: 10000, timeout: 45000 }
        );

        stats.appliedInserts += bulkFirstActions.length;
        stats.appliedBulkInserts += bulkFirstActions.length;
        stats.appliedCorrectionRevisions += revisionActions.filter(
          (a) => a.kind === 'INSERT_CORRECTION_REVISION'
        ).length;
        stats.appliedNewEffectiveDateSnapshots += revisionActions.filter(
          (a) => a.kind === 'INSERT_NEW_EFFECTIVE_DATE'
        ).length;
        stats.batchesCompleted++;

        const batchDurationMs = Math.max(1, Date.now() - batchStartMs);
        const lastOidInBatch = Math.max(
          ...batch.map((a) => a.snapshot.sourceObjectId),
          0
        );
        const telemetry: NebraskaMapBatchTelemetry = {
          batchIndex,
          totalBatches,
          batchRows: batch.length,
          bulkInsertFirstCount: bulkFirstActions.length,
          revisionPathCount: revisionActions.length,
          sourceRecordsCreated: batchSourceRecordsCreated,
          durationMs: batchDurationMs,
          rowsPerSecond: Math.round((batch.length / (batchDurationMs / 1000)) * 10) / 10,
          lastObjectIdInBatch: lastOidInBatch,
        };
        stats.batchTelemetry.push(telemetry);
        options.onBatchComplete?.(telemetry);

        // Durable batch checkpoint on IngestionRun after each committed atomic batch
        await prisma.ingestionRun.update({
          where: { id: run.id },
          data: {
            recordsIngested:
              stats.appliedInserts +
              stats.appliedCorrectionRevisions +
              stats.appliedNewEffectiveDateSnapshots,
            statsJson: {
              mode: 'LIVE_WRITE',
              insideOmahaOnly,
              batchesCompleted: stats.batchesCompleted,
              totalBatches,
              lastCommittedObjectId: lastOidInBatch,
              appliedBulkInserts: stats.appliedBulkInserts,
              appliedCorrectionRevisions: stats.appliedCorrectionRevisions,
              appliedNewEffectiveDateSnapshots: stats.appliedNewEffectiveDateSnapshots,
            } as any,
          },
        });
      }

      stats.completedAt = new Date().toISOString();
      stats.durationMs = Date.now() - startedAtMs;
      await prisma.ingestionRun.update({
        where: { id: run.id },
        data: {
          status: 'SUCCESS',
          completedAt: new Date(),
          recordsIngested:
            stats.appliedInserts +
            stats.appliedCorrectionRevisions +
            stats.appliedNewEffectiveDateSnapshots,
          statsJson: stats as any,
        },
      });
    } catch (err: any) {
      stats.errors.push(err?.message ?? String(err));
      await prisma.ingestionRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorsJson: stats.errors as any,
          statsJson: stats as any,
        },
      });
      throw err;
    } finally {
      await releaseNebraskaMapAdvisoryLock(prisma);
    }
  } else {
    stats.completedAt = new Date().toISOString();
    stats.durationMs = Date.now() - startedAtMs;
  }

  return { stats, tableExists, plannedSample };
}
