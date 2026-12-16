import { PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '../../db';
import {
  acquireIngestionAdvisoryLock,
  releaseIngestionAdvisoryLock,
  createDedicatedDirectLockClient,
} from '../coordinator';
import {
  AccelaRawFeature,
  AccelaCollectorOptions,
  AccelaCollectorResult,
  ActiveViolationFeedStatus,
} from './types';
import {
  areAccelaPayloadsEquivalent,
  buildVersionedAccelaSourceRecordId,
  canonicalizeCountyPin,
  classifyEnforcementStage,
  computeAccelaContentHash,
  deriveViolationSeverity,
  parseAccelaDate,
  resolveCodeViolationPinUpdate,
  resolveExistingSourceContentHash,
  type CodeViolationPinUpdateDecision,
} from './normalize';

export const HISTORICAL_ACCELA_SOURCE = 'OMAHA_ACCELA_CODE_ENFORCEMENT';
export const ACTIVE_CODE_VIOLATIONS_SOURCE = 'OMAHA_CODE_VIOLATIONS_ACTIVE';
export const CODE_ENFORCEMENT_SHARED_LOCK = 'OMAHA_CODE_ENFORCEMENT_SHARED_LOCK';

export const HISTORICAL_ACCELA_FEATURE_SERVER_URL =
  'https://dcgis.org/server/rest/services/Hosted/Accela_Planning_Layers_view/FeatureServer/2/query';
export const ACTIVE_CODE_VIOLATIONS_FEATURE_SERVER_URL =
  'https://dcgis.org/server/rest/services/Hosted/Omaha_Code_Violations_view/FeatureServer/0/query';

async function fetchWithRetry(
  url: string,
  maxRetries: number = 3,
  baseDelayMs: number = 500
): Promise<any> {
  let attempt = 0;
  while (attempt < maxRetries) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json();
        if (json && json.error) {
          throw new Error(`ArcGIS Server Error ${json.error.code}: ${json.error.message}`);
        }
        return json;
      }
      if (res.status >= 500 || res.status === 429) {
        throw new Error(`HTTP Server Error ${res.status}`);
      }
      throw new Error(`HTTP Error ${res.status}`);
    } catch (err: any) {
      attempt++;
      if (attempt >= maxRetries) throw err;
      const delay = baseDelayMs * Math.pow(2, attempt - 1) + Math.random() * 200;
      console.warn(
        `[Retry] Fetch failed (${err.message}). Retrying in ${delay.toFixed(0)}ms (attempt ${attempt}/${maxRetries})...`
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

export function formatArcGisTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const mm = pad(d.getUTCMonth() + 1);
  const dd = pad(d.getUTCDate());
  const hh = pad(d.getUTCHours());
  const mi = pad(d.getUTCMinutes());
  const ss = pad(d.getUTCSeconds());
  return `TIMESTAMP '${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}'`;
}

/**
 * Determines the cutoff date for incremental synchronization.
 * Checks the latest successful IngestionRun for the given source.
 * Uses a 24-hour safety overlap buffer to guarantee no near-boundary upstream edits are missed.
 */
export async function getIncrementalCutoffDate(
  prisma: PrismaClient,
  fallbackDays: number = 2,
  sourceName: string = HISTORICAL_ACCELA_SOURCE
): Promise<Date> {
  const lastSuccess = await prisma.ingestionRun.findFirst({
    where: {
      sourceName,
      status: 'SUCCESS',
    },
    orderBy: { startedAt: 'desc' },
  });

  if (lastSuccess?.startedAt) {
    const bufferMs = 24 * 60 * 60 * 1000;
    return new Date(lastSuccess.startedAt.getTime() - bufferMs);
  }

  const fallbackMs = fallbackDays * 24 * 60 * 60 * 1000;
  return new Date(Date.now() - fallbackMs);
}

interface ExistingViolationLookupRow {
  id: string;
  caseNumber: string;
  sourceName?: string;
  sourcePin?: string;
  propertyId?: string | null;
  property?: { parcelId: string } | null;
  matchStatus?: string;
  accelaUrl?: string | null;
  enforcementStage?: string;
  severity?: string;
  activeFeedStatus?: ActiveViolationFeedStatus | null;
  firstSeenInActiveFeedAt?: Date | null;
  lastSeenInActiveFeedAt?: Date | null;
  absentFromActiveFeedAt?: Date | null;
  lastActiveSnapshotRunId?: string | null;
  latestSourceRecord?: {
    id: string;
    sourceName: string;
    sourceRecordId: string;
    rawPayloadJson?: any;
  } | null;
}

/**
 * Resolves exact 10-digit county PIN match (raw first, then zero-padded to 10 digits).
 * When matched, returns the canonical 10-digit `parcelId` as `sourcePin` so `code_violations.sourcePin`
 * stays consistent with `properties.parcelId` while `source_records.rawPayloadJson` preserves the raw PIN.
 */
export function matchPropertyByPin(
  rawPin: string | undefined | null,
  propertyByPin: Map<string, { id: string; parcelId: string }>
): {
  rawSourcePin: string;
  canonicalPin: string;
  sourcePin: string;
  matchedProp: { id: string; parcelId: string } | undefined;
  matchStatus: 'MATCHED_EXACT_PIN' | 'UNMATCHED_COUNTY_PIN';
} {
  const rawSourcePin = (rawPin || '').trim();
  const canonicalPin = canonicalizeCountyPin(rawSourcePin);
  let matchedProp = rawSourcePin ? propertyByPin.get(rawSourcePin) : undefined;
  if (matchedProp) {
    return {
      rawSourcePin,
      canonicalPin,
      sourcePin: matchedProp.parcelId,
      matchedProp,
      matchStatus: 'MATCHED_EXACT_PIN',
    };
  }
  if (canonicalPin && canonicalPin !== rawSourcePin) {
    const candidate = propertyByPin.get(canonicalPin);
    if (candidate) {
      return {
        rawSourcePin,
        canonicalPin,
        sourcePin: candidate.parcelId,
        matchedProp: candidate,
        matchStatus: 'MATCHED_EXACT_PIN',
      };
    }
  }
  return {
    rawSourcePin,
    canonicalPin,
    sourcePin: rawSourcePin,
    matchedProp: undefined,
    matchStatus: 'UNMATCHED_COUNTY_PIN',
  };
}

/**
 * Fetches authoritative ArcGIS layer metadata (`editingInfo.lastEditDate`) without fabricating timestamps.
 */
async function fetchLayerLastEditDate(
  featureServerUrl: string,
  fetchJson: (url: string) => Promise<any>
): Promise<string | null> {
  const layerMetaUrl = featureServerUrl.replace(/\/query\/?$/, '?f=json');
  if (layerMetaUrl === featureServerUrl) return null;
  try {
    const meta = await fetchJson(layerMetaUrl);
    const editMs = meta?.editingInfo?.lastEditDate;
    if (typeof editMs === 'number' && Number.isFinite(editMs) && editMs > 0) {
      return new Date(editMs).toISOString();
    }
  } catch (err: any) {
    console.warn(`[Metadata Notice] Could not query ArcGIS layer editingInfo (${err.message}).`);
  }
  return null;
}

/**
 * Queries bounded ArcGIS objectid envelope (`min`, `max`, `count`) for deterministic keyset pagination.
 */
async function fetchActiveSnapshotEnvelope(
  featureServerUrl: string,
  fetchJson: (url: string) => Promise<any>
): Promise<{
  minObjectId: number | null;
  maxObjectId: number | null;
  totalCount: number | null;
}> {
  try {
    const statsParams = new URLSearchParams({
      where: '1=1',
      outStatistics: JSON.stringify([
        { statisticType: 'min', onStatisticField: 'objectid', outStatisticFieldName: 'min_oid' },
        { statisticType: 'max', onStatisticField: 'objectid', outStatisticFieldName: 'max_oid' },
        { statisticType: 'count', onStatisticField: 'objectid', outStatisticFieldName: 'total' },
      ]),
      f: 'json',
    });
    const statsData = await fetchJson(`${featureServerUrl}?${statsParams.toString()}`);
    const attrs = statsData?.features?.[0]?.attributes;
    if (attrs && attrs.total !== undefined) {
      const total = Number(attrs.total);
      const minOid = attrs.min_oid !== null && attrs.min_oid !== undefined ? Number(attrs.min_oid) : null;
      const maxOid = attrs.max_oid !== null && attrs.max_oid !== undefined ? Number(attrs.max_oid) : null;
      return {
        minObjectId: Number.isFinite(minOid) ? minOid : null,
        maxObjectId: Number.isFinite(maxOid) ? maxOid : null,
        totalCount: Number.isFinite(total) ? total : null,
      };
    }
  } catch {
    // Fallback to returnCountOnly below
  }

  try {
    const countData = await fetchJson(`${featureServerUrl}?where=1%3D1&returnCountOnly=true&f=json`);
    if (typeof countData?.count === 'number') {
      return { minObjectId: null, maxObjectId: null, totalCount: countData.count };
    }
  } catch (err: any) {
    console.warn(`[Active Snapshot Warning] Count query failed (${err.message}).`);
  }

  return { minObjectId: null, maxObjectId: null, totalCount: null };
}

/**
 * Core collector orchestrator for Omaha Accela / Active Code Enforcement cases.
 *
 * Stage 17m Hardening:
 * - Deterministic keyset pagination (`objectid > lastObjectId`, `orderByFields=objectid ASC`)
 *   bounded by captured envelope `maxObjectId` with duplicate/contradictory identity detection.
 * - Deterministic SHA-256 content hashing distinguishing INSERTED, UPDATED, and UNCHANGED.
 * - Immutable versioned SourceRecord snapshots (`${caseNumber}@${contentHash}`) preserving
 *   legacy in-place records (`${caseNumber}`) and historical baseline provenance.
 * - Active-feed observation state updates (`activeFeedStatus`, `firstSeenInActiveFeedAt`,
 *   `lastSeenInActiveFeedAt`, `absentFromActiveFeedAt`, `lastActiveSnapshotRunId`).
 * - Absence reconciliation strictly gated on validated, complete, full-source active snapshots;
 *   never auto-deletes or marks cases closed upon disappearance.
 * - Authoritative non-fabricated publisher freshness metadata (`upstreamLayerLastEditAt`,
 *   `upstreamMaxCaseUpdatedAt`) persisted in `IngestionRun.statsJson`.
 */
export async function runAccelaCollector(
  options: AccelaCollectorOptions = {},
  prisma: PrismaClient = defaultPrisma
): Promise<AccelaCollectorResult> {
  const source = options.source ?? 'historical';
  const sourceName =
    options.sourceName ??
    (source === 'active' ? ACTIVE_CODE_VIOLATIONS_SOURCE : HISTORICAL_ACCELA_SOURCE);
  const featureServerUrl =
    options.featureServerUrl ??
    (source === 'active'
      ? ACTIVE_CODE_VIOLATIONS_FEATURE_SERVER_URL
      : HISTORICAL_ACCELA_FEATURE_SERVER_URL);
  const mode = options.mode ?? 'incremental';
  const dryRun = options.dryRun ?? false;
  const batchSize = options.batchSize ?? 500;
  const hasExplicitMaxRecords =
    typeof options.maxRecords === 'number' && Number.isFinite(options.maxRecords);
  const maxRecords = hasExplicitMaxRecords
    ? options.maxRecords!
    : source === 'active'
      ? Number.POSITIVE_INFINITY
      : 50000;
  const maxIncrementalThreshold = options.maxIncrementalThreshold ?? 1000;
  const maxSnapshotThreshold = options.maxSnapshotThreshold ?? (source === 'active' ? 2500 : 50000);
  const minSnapshotRatio = options.minSnapshotRatio ?? 0.5;
  const maxAbsenceChangeRatio = options.maxAbsenceChangeRatio ?? 0.25;
  const allowLargeChangeReviewOverride = options.allowLargeChangeReviewOverride ?? false;
  const fetchJson = options.fetchJsonFn ?? fetchWithRetry;
  const runObservedAt = options.now ?? new Date();
  let offset = options.offset ?? 0;

  const startTime = Date.now();
  const runId = `run-accela-${Date.now()}`;

  console.log('========================================================================');
  console.log(`  ACCELA / OMAHA CODE ENFORCEMENT COLLECTOR`);
  console.log(`  Source: ${sourceName} (${source.toUpperCase()})`);
  console.log(`  Mode: ${mode.toUpperCase()} | Dry Run: ${dryRun ? 'YES (0 writes)' : 'NO (live writes)'}`);
  console.log('========================================================================\n');

  // 1. Concurrency Protection via Session-Level Shared Advisory Lock
  let directClient: PrismaClient | null = null;
  let ownsDirectClient = false;
  let lockAcquired = false;
  const lockKey = CODE_ENFORCEMENT_SHARED_LOCK;

  if (options.directLockPrisma) {
    directClient = options.directLockPrisma;
  } else if (process.env.DIRECT_URL) {
    directClient = createDedicatedDirectLockClient();
    ownsDirectClient = true;
  }

  if (directClient) {
    try {
      const lockRes = await acquireIngestionAdvisoryLock(directClient, lockKey);
      if (!lockRes.acquired) {
        console.warn(`[Lock] Skipping collector run: ${lockRes.reason}`);
        throw new Error(`Concurrent job active: ${lockRes.reason}`);
      }
      lockAcquired = true;
      console.log(`✔ Acquired session advisory lock for "${lockKey}".`);
    } catch (err: any) {
      if (ownsDirectClient && directClient) {
        await directClient.$disconnect().catch(() => {});
      }
      throw err;
    }
  } else {
    console.warn('[Lock] DIRECT_URL not set; skipping session advisory lock check.');
  }

  let ingestionRunDbId: string | null = null;
  if (!dryRun) {
    const run = await prisma.ingestionRun.create({
      data: {
        sourceName,
        status: 'RUNNING',
        recordsIngested: 0,
        statsJson: { mode, runId, batchSize, sourceName },
      },
    });
    ingestionRunDbId = run.id;
    console.log(`✔ Created IngestionRun: ${ingestionRunDbId}`);
  }

  const result: AccelaCollectorResult = {
    runId,
    mode,
    dryRun,
    startedAt: new Date(startTime).toISOString(),
    totalFetched: 0,
    totalInserted: 0,
    totalUpdated: 0,
    totalUnchanged: 0,
    absentCount: 0,
    reappearedCount: 0,
    historicalToActiveCount: 0,
    sourceSnapshotsCreated: 0,
    fullSnapshotValidated: false,
    caseWritesCompleted: false,
    absenceReconciled: false,
    truncatedByMaxRecords: false,
    expectedUpstreamCount: null,
    upstreamLayerLastEditAt: null,
    upstreamMaxCaseUpdatedAt: null,
    matchedCount: 0,
    unmatchedCount: 0,
    pinConflictCount: 0,
    pinTransitionPendingCount: 0,
    activeViolationsCount: 0,
    activeCitationsCount: 0,
    pendingInspectionsCount: 0,
    historicalClosedCount: 0,
    activeVacantCount: 0,
    historicalVacantCount: 0,
    activeDemoCount: 0,
    historicalDemoCount: 0,
    batchesCompleted: 0,
    errors: [],
  };

  try {
    // 2. Capture authoritative upstream layer freshness metadata (never fabricated)
    if (source === 'active') {
      result.upstreamLayerLastEditAt = await fetchLayerLastEditDate(featureServerUrl, fetchJson);
    }

    // Query prior active-feed cohort size for collapse / large-change safeguards
    let priorPresentActiveCount = 0;
    if (source === 'active' && mode === 'full' && typeof (prisma as any).codeViolation?.count === 'function') {
      try {
        priorPresentActiveCount = await (prisma as any).codeViolation.count({
          where: { activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED' },
        });
      } catch {
        // Minimal mock client may not support count(where)
        priorPresentActiveCount = 0;
      }
    }

    // 3. Build Query Where Clause & Run Preflight Volume Safeguards
    let whereClause = '1%3D1';
    let envelopeMaxObjectId: number | null = null;
    const useActiveKeysetPaging = source === 'active' && mode === 'full';

    if (mode === 'incremental') {
      const cutoffDate = options.sinceDate || (await getIncrementalCutoffDate(prisma, 2, sourceName));
      const timestampExpr = formatArcGisTimestamp(cutoffDate);
      console.log(`[Incremental] Querying cases updated since: ${cutoffDate.toISOString()} (${timestampExpr})`);
      whereClause = encodeURIComponent(`lastupdated >= ${timestampExpr}`);

      try {
        const countUrl = `${featureServerUrl}?where=${whereClause}&returnCountOnly=true&f=json`;
        const countData = await fetchJson(countUrl);
        if (typeof countData?.count === 'number') {
          result.expectedUpstreamCount = countData.count;
          console.log(`[Incremental] Upstream reports ${countData.count} eligible records (threshold: ${maxIncrementalThreshold})`);
          if (countData.count > maxIncrementalThreshold) {
            throw new Error(
              `SAFEGUARD ABORT: Incremental ingestion upstream count is ${countData.count} records, exceeding safe incremental threshold of ${maxIncrementalThreshold}. If full reconciliation is intended, run with mode='full'.`
            );
          }
        }
      } catch (err: any) {
        if (err.message && err.message.includes('SAFEGUARD ABORT:')) {
          throw err;
        }
        console.warn(`[Incremental Preflight Warning] Count query failed (${err.message}). Proceeding with in-loop threshold checks.`);
      }
    } else {
      console.log(`[Full Reconciliation] Querying all records (1=1)...`);
      if (source === 'active') {
        const envelope = await fetchActiveSnapshotEnvelope(featureServerUrl, fetchJson);
        envelopeMaxObjectId = envelope.maxObjectId;
        result.expectedUpstreamCount = envelope.totalCount;

        if (envelope.totalCount !== null) {
          console.log(
            `[Active Snapshot Preflight] Upstream reports ${envelope.totalCount} active records ` +
              `(oid ${envelope.minObjectId ?? '?'}..${envelope.maxObjectId ?? '?'}, threshold: ${maxSnapshotThreshold})`
          );

          if (envelope.totalCount === 0) {
            throw new Error(
              `SAFEGUARD ABORT: Active code violations snapshot is empty (0 records); refusing to process or reconcile absence.`
            );
          }

          if (envelope.totalCount > maxSnapshotThreshold) {
            throw new Error(
              `SAFEGUARD ABORT: Active code violations snapshot count is ${envelope.totalCount} records, exceeding safe threshold of ${maxSnapshotThreshold}.`
            );
          }

          if (
            priorPresentActiveCount > 0 &&
            envelope.totalCount / priorPresentActiveCount < minSnapshotRatio &&
            !allowLargeChangeReviewOverride
          ) {
            const dropPct = (((priorPresentActiveCount - envelope.totalCount) / priorPresentActiveCount) * 100).toFixed(1);
            throw new Error(
              `SAFEGUARD ABORT: Active code violations snapshot collapsed from ${priorPresentActiveCount} to ${envelope.totalCount} ` +
                `(${dropPct}% drop, min allowed ratio ${(minSnapshotRatio * 100).toFixed(0)}%). Review upstream dataset before proceeding.`
            );
          }
        }
      }
    }

    // 4. Deterministic Paging & Complete Snapshot Buffering (for full active mode,
    //    fetch and validate ALL pages BEFORE executing any database writes so a failed
    //    or incomplete pagination can never leave partial writes or reconcile absence).
    let lastObjectId = 0;
    let reachedSourceEnd = false;
    let maxCaseUpdatedDate: Date | null = null;
    const seenObjectIds = new Set<number>();
    const seenCaseNumbers = new Map<string, { objectid?: number; contentHash: string }>();
    const pagedFeatureBatches: Array<{
      batchNum: number;
      batchLabel: string;
      features: AccelaRawFeature[];
    }> = [];

    while (result.totalFetched < maxRecords) {
      const fetchCount = Number.isFinite(maxRecords)
        ? Math.min(batchSize, maxRecords - result.totalFetched)
        : batchSize;

      let queryUrl: string;
      if (useActiveKeysetPaging) {
        let keysetWhere = '1=1';
        if (lastObjectId > 0) {
          keysetWhere = `objectid > ${lastObjectId}`;
        }
        if (envelopeMaxObjectId !== null) {
          keysetWhere = keysetWhere === '1=1'
            ? `objectid <= ${envelopeMaxObjectId}`
            : `${keysetWhere} AND objectid <= ${envelopeMaxObjectId}`;
        }
        const params = new URLSearchParams({
          where: keysetWhere,
          outFields: '*',
          orderByFields: 'objectid ASC',
          resultRecordCount: String(fetchCount),
          f: 'json',
        });
        queryUrl = `${featureServerUrl}?${params.toString()}`;
      } else {
        queryUrl = `${featureServerUrl}?where=${whereClause}&outFields=*&orderByFields=objectid%20ASC&resultOffset=${offset}&resultRecordCount=${fetchCount}&f=json`;
      }

      const data = await fetchJson(queryUrl);
      const features: AccelaRawFeature[] = (data?.features || []).map((f: any) => f.attributes);
      const exceededTransferLimit = Boolean(data?.exceededTransferLimit);

      if (features.length === 0) {
        reachedSourceEnd = true;
        break;
      }

      // Identity integrity & deterministic cursor verification
      const prevLastObjectId = lastObjectId;
      for (const raw of features) {
        const oid = raw.objectid;
        if (typeof oid === 'number' && Number.isFinite(oid)) {
          if (seenObjectIds.has(oid)) {
            throw new Error(
              `SAFEGUARD ABORT: Duplicate ArcGIS objectid ${oid} detected across pages; refusing to reconcile incomplete/duplicated snapshot.`
            );
          }
          seenObjectIds.add(oid);
          lastObjectId = Math.max(lastObjectId, oid);
        }

        const caseNumber = (raw.permitnum || '').trim();
        if (!caseNumber) continue;

        const contentHash = computeAccelaContentHash(raw);
        const priorSeen = seenCaseNumbers.get(caseNumber);
        if (priorSeen) {
          throw new Error(
            `SAFEGUARD ABORT: Duplicate/contradictory ArcGIS identity detected for caseNumber "${caseNumber}" ` +
              `(previous objectid=${priorSeen.objectid ?? '?'}, current objectid=${oid ?? '?'}).`
          );
        }
        seenCaseNumbers.set(caseNumber, { objectid: oid, contentHash });

        const lu = parseAccelaDate(raw.lastupdated);
        if (lu && (!maxCaseUpdatedDate || lu > maxCaseUpdatedDate)) {
          maxCaseUpdatedDate = lu;
        }
      }

      result.totalFetched += features.length;
      result.batchesCompleted++;

      if (mode === 'incremental' && result.totalFetched > maxIncrementalThreshold) {
        throw new Error(
          `SAFEGUARD ABORT: Incremental ingestion fetched ${result.totalFetched} records, exceeding safe incremental threshold of ${maxIncrementalThreshold}. If full reconciliation is intended, run with mode='full'.`
        );
      }

      pagedFeatureBatches.push({
        batchNum: result.batchesCompleted,
        batchLabel: useActiveKeysetPaging
          ? `OID <= ${String(lastObjectId).padStart(6)}`
          : `Offset ${offset.toString().padStart(5)}..${(offset + features.length).toString().padStart(5)}`,
        features,
      });

      if (useActiveKeysetPaging) {
        if (envelopeMaxObjectId !== null && lastObjectId >= envelopeMaxObjectId) {
          reachedSourceEnd = true;
          break;
        }
        if (!exceededTransferLimit && features.length < fetchCount) {
          reachedSourceEnd = true;
          break;
        }
        if (lastObjectId <= prevLastObjectId) {
          throw new Error(
            `SAFEGUARD ABORT: Incomplete ArcGIS snapshot pagination: objectid cursor did not advance past ${prevLastObjectId}.`
          );
        }
      } else {
        if (!exceededTransferLimit && features.length < fetchCount) {
          reachedSourceEnd = true;
          break;
        }
        offset += features.length;
      }
    }

    if (maxCaseUpdatedDate) {
      result.upstreamMaxCaseUpdatedAt = maxCaseUpdatedDate.toISOString();
    }

    // 5. Validate Complete Upstream Snapshot & Pre-Check Absence Ratio BEFORE Any DB Writes
    let newlyAbsentRows: Array<{ id: string; caseNumber: string }> = [];
    if (source === 'active' && mode === 'full') {
      const hitExplicitCap =
        hasExplicitMaxRecords &&
        result.totalFetched >= maxRecords &&
        (result.expectedUpstreamCount === null || result.totalFetched < result.expectedUpstreamCount);

      if (hitExplicitCap) {
        result.truncatedByMaxRecords = true;
        result.fullSnapshotValidated = false;
      } else {
        if (result.totalFetched === 0) {
          throw new Error(
            `SAFEGUARD ABORT: Active code violations snapshot returned 0 features; refusing to reconcile absence.`
          );
        }
        if (!reachedSourceEnd) {
          throw new Error(
            `SAFEGUARD ABORT: Incomplete ArcGIS snapshot pagination: paging terminated before reaching the end of the active result set.`
          );
        }
        if (
          result.expectedUpstreamCount !== null &&
          result.totalFetched !== result.expectedUpstreamCount
        ) {
          throw new Error(
            `SAFEGUARD ABORT: Incomplete ArcGIS snapshot pagination: expected ${result.expectedUpstreamCount} records, fetched ${result.totalFetched}.`
          );
        }
        result.fullSnapshotValidated = true;
      }

      if (result.fullSnapshotValidated) {
        const priorPresentRows: Array<{ id: string; caseNumber: string }> =
          await (prisma as any).codeViolation.findMany({
            where: { activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED' },
            select: { id: true, caseNumber: true },
          });

        newlyAbsentRows = priorPresentRows.filter((r) => !seenCaseNumbers.has(r.caseNumber));

        if (
          priorPresentRows.length > 0 &&
          newlyAbsentRows.length / priorPresentRows.length > maxAbsenceChangeRatio &&
          !allowLargeChangeReviewOverride
        ) {
          const pct = ((newlyAbsentRows.length / priorPresentRows.length) * 100).toFixed(1);
          throw new Error(
            `SAFEGUARD ABORT: Unexpected large active-feed absence change detected (${newlyAbsentRows.length} of ${priorPresentRows.length} active cases absent = ${pct}%, threshold ${(maxAbsenceChangeRatio * 100).toFixed(0)}%). Review upstream feed before reconciling.`
          );
        }
      }
    }

    // 6. Classify & Execute Case Writes (ONLY after snapshot validation passes)
    for (const batch of pagedFeatureBatches) {
      const { features, batchNum, batchLabel } = batch;

      const rawPins = features.map((f) => (f.pin || '').trim()).filter((p) => p.length > 0);
      const candidatePins = new Set<string>();
      for (const p of rawPins) {
        candidatePins.add(p);
        if (/^\d{1,9}$/.test(p)) {
          candidatePins.add(p.padStart(10, '0'));
        }
      }

      const matchedProps =
        candidatePins.size > 0
          ? await prisma.property.findMany({
              where: { parcelId: { in: Array.from(candidatePins) } },
              select: { id: true, parcelId: true },
            })
          : [];
      const propertyByPin = new Map(matchedProps.map((p) => [p.parcelId, p]));

      const caseNumbers = features.map((f) => (f.permitnum || '').trim()).filter(Boolean);
      const existingRecords: ExistingViolationLookupRow[] =
        caseNumbers.length > 0
          ? await (prisma as any).codeViolation.findMany({
              where: { caseNumber: { in: caseNumbers } },
              select: {
                id: true,
                caseNumber: true,
                sourceName: true,
                sourcePin: true,
                propertyId: true,
                property: {
                  select: {
                    parcelId: true,
                  },
                },
                matchStatus: true,
                accelaUrl: true,
                enforcementStage: true,
                severity: true,
                activeFeedStatus: true,
                firstSeenInActiveFeedAt: true,
                lastSeenInActiveFeedAt: true,
                absentFromActiveFeedAt: true,
                lastActiveSnapshotRunId: true,
                latestSourceRecord: {
                  select: {
                    id: true,
                    sourceName: true,
                    sourceRecordId: true,
                    rawPayloadJson: true,
                  },
                },
              },
            })
          : [];
      const existingByCase = new Map<string, ExistingViolationLookupRow>(
        existingRecords.map((r) => [r.caseNumber, r])
      );

      let batchMatched = 0;
      let batchUnmatched = 0;
      let batchInserted = 0;
      let batchUpdated = 0;
      let batchUnchanged = 0;

      interface PlannedRecordWork {
        raw: AccelaRawFeature;
        caseNumber: string;
        sourcePin: string;
        matchedProp: { id: string; parcelId: string } | undefined;
        matchStatus: 'MATCHED_EXACT_PIN' | 'UNMATCHED_COUNTY_PIN';
        pinDecision?: CodeViolationPinUpdateDecision;
        stage: ReturnType<typeof classifyEnforcementStage>;
        isVacant: boolean;
        hasDemoOrder: boolean;
        severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
        contentHash: string;
        versionedSourceRecordId: string;
        existing: ExistingViolationLookupRow | undefined;
        action: 'INSERT' | 'UPDATE';
        needsNewSourceSnapshot: boolean;
      }

      const plannedWork: PlannedRecordWork[] = [];
      const unchangedActiveRowIds: string[] = [];

      for (const raw of features) {
        const caseNumber = (raw.permitnum || '').trim();
        if (!caseNumber) continue;

        const { rawSourcePin, canonicalPin, sourcePin, matchedProp, matchStatus } = matchPropertyByPin(
          raw.pin,
          propertyByPin
        );

        const stage = classifyEnforcementStage(raw.statuscurrentmapped, raw.statuscurrent);
        const isVacant = String(raw.vacant || '').trim().toLowerCase() === 'yes';
        const hasDemoOrder = String(raw.demo_order || '').trim().toLowerCase() === 'yes';
        const severity = deriveViolationSeverity(isVacant, hasDemoOrder);
        const isActiveStage = stage === 'ACTIVE_CONFIRMED_VIOLATION' || stage === 'ACTIVE_LEGAL_CITATION';

        if (stage === 'ACTIVE_CONFIRMED_VIOLATION') result.activeViolationsCount++;
        else if (stage === 'ACTIVE_LEGAL_CITATION') result.activeCitationsCount++;
        else if (stage === 'INSPECTION_PENDING') result.pendingInspectionsCount++;
        else result.historicalClosedCount++;

        if (isVacant) {
          if (isActiveStage) result.activeVacantCount++;
          else result.historicalVacantCount++;
        }
        if (hasDemoOrder) {
          if (isActiveStage) result.activeDemoCount++;
          else result.historicalDemoCount++;
        }

        const contentHash = computeAccelaContentHash(raw);
        const versionedSourceRecordId = buildVersionedAccelaSourceRecordId(caseNumber, contentHash);
        const existing = existingByCase.get(caseNumber);

        if (!existing) {
          if (matchedProp) {
            result.matchedCount++;
            batchMatched++;
          } else {
            result.unmatchedCount++;
            batchUnmatched++;
          }
          result.totalInserted++;
          result.sourceSnapshotsCreated++;
          batchInserted++;
          plannedWork.push({
            raw,
            caseNumber,
            sourcePin,
            matchedProp,
            matchStatus,
            stage,
            isVacant,
            hasDemoOrder,
            severity,
            contentHash,
            versionedSourceRecordId,
            existing: undefined,
            action: 'INSERT',
            needsNewSourceSnapshot: true,
          });
        } else {
          const pinDecision = resolveCodeViolationPinUpdate(
            {
              propertyId: existing.propertyId,
              sourcePin: existing.sourcePin,
              matchStatus: existing.matchStatus,
              linkedParcelId: existing.property?.parcelId ?? null,
            },
            {
              rawSourcePin,
              canonicalPin,
              matchedProp,
            }
          );

          if (pinDecision.quarantineKind === 'PIN_CONFLICT_REVIEW_REQUIRED') {
            result.pinConflictCount++;
          } else if (pinDecision.quarantineKind === 'PIN_TRANSITION_PENDING_VERIFICATION') {
            result.pinTransitionPendingCount++;
          }

          if (pinDecision.isMatched) {
            result.matchedCount++;
            batchMatched++;
          } else {
            result.unmatchedCount++;
            batchUnmatched++;
          }

          const existingSameSourceRecord =
            existing.latestSourceRecord?.sourceName === sourceName
              ? existing.latestSourceRecord
              : null;
          const existingSameSourceHash = existingSameSourceRecord
            ? resolveExistingSourceContentHash(existingSameSourceRecord)
            : null;

          // Collision safeguard: if versioned hash matches existing snapshot ID, verify full canonical content matches
          if (
            existingSameSourceRecord &&
            existingSameSourceHash === contentHash &&
            existingSameSourceRecord.rawPayloadJson &&
            !areAccelaPayloadsEquivalent(existingSameSourceRecord.rawPayloadJson, raw)
          ) {
            throw new Error(
              `SAFEGUARD ABORT: Immutable SourceRecord hash collision or contradictory snapshot identity detected for ` +
                `(${sourceName}, ${existingSameSourceRecord.sourceRecordId}). Refusing to reuse mismatched snapshot.`
            );
          }

          const isHistoricalToActive =
            source === 'active' &&
            (existing.activeFeedStatus === 'HISTORICAL_BASELINE_ONLY' ||
              (!existing.activeFeedStatus &&
                existing.latestSourceRecord?.sourceName !== ACTIVE_CODE_VIOLATIONS_SOURCE));

          const isReappearing =
            source === 'active' && existing.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE';

          const contentChanged =
            existingSameSourceHash !== null ? existingSameSourceHash !== contentHash : true;

          const severityChanged = Boolean(existing.severity && existing.severity !== severity);
          const stageChanged = Boolean(existing.enforcementStage && existing.enforcementStage !== stage);
          const missingInitialObservation =
            source === 'active' && !existing.firstSeenInActiveFeedAt;

          const needsNewSourceSnapshot = contentChanged || isHistoricalToActive;
          const needsRowUpdate =
            contentChanged ||
            pinDecision.needsRowUpdate ||
            severityChanged ||
            stageChanged ||
            isHistoricalToActive ||
            isReappearing ||
            missingInitialObservation;

          if (isHistoricalToActive) {
            result.historicalToActiveCount++;
          }
          if (isReappearing) {
            result.reappearedCount++;
          }

          if (needsRowUpdate) {
            result.totalUpdated++;
            batchUpdated++;
            if (needsNewSourceSnapshot) {
              result.sourceSnapshotsCreated++;
            }
            plannedWork.push({
              raw,
              caseNumber,
              sourcePin,
              matchedProp,
              matchStatus,
              pinDecision,
              stage,
              isVacant,
              hasDemoOrder,
              severity,
              contentHash,
              versionedSourceRecordId,
              existing,
              action: 'UPDATE',
              needsNewSourceSnapshot,
            });
          } else {
            result.totalUnchanged++;
            batchUnchanged++;
            if (source === 'active' && existing.id) {
              unchangedActiveRowIds.push(existing.id);
            }
          }
        }
      }

      // Collision pre-check for all planned SourceRecord snapshots (works in both dry-run and live mode!)
      if (
        plannedWork.some((w) => w.needsNewSourceSnapshot) &&
        typeof (prisma as any).sourceRecord?.findUnique === 'function'
      ) {
        for (const item of plannedWork) {
          if (!item.needsNewSourceSnapshot) continue;
          const existingSnap = await (prisma as any).sourceRecord.findUnique({
            where: {
              sourceName_sourceRecordId: {
                sourceName,
                sourceRecordId: item.versionedSourceRecordId,
              },
            },
            select: { id: true, rawPayloadJson: true },
          });
          if (
            existingSnap?.rawPayloadJson &&
            !areAccelaPayloadsEquivalent(existingSnap.rawPayloadJson, item.raw)
          ) {
            throw new Error(
              `SAFEGUARD ABORT: Immutable SourceRecord hash collision or contradictory snapshot identity detected for ` +
                `(${sourceName}, ${item.versionedSourceRecordId}). Refusing to reuse mismatched snapshot.`
            );
          }
        }
      }

      if (!dryRun) {
        const CHUNK_SIZE = 25;
        for (let i = 0; i < plannedWork.length; i += CHUNK_SIZE) {
          const chunk = plannedWork.slice(i, i + CHUNK_SIZE);
          await Promise.all(
            chunk.map(async (item) => {
              const {
                raw,
                caseNumber,
                sourcePin,
                matchedProp,
                matchStatus,
                pinDecision,
                stage,
                isVacant,
                hasDemoOrder,
                severity,
                versionedSourceRecordId,
                existing,
                action,
                needsNewSourceSnapshot,
              } = item;

              const openedDate =
                parseAccelaDate(raw.first_process_date) || parseAccelaDate(raw.initial_inspection);
              const initialInspectionDate = parseAccelaDate(raw.initial_inspection);
              const lastReInspectionDate = parseAccelaDate(raw.last_re_inspection);
              const complianceDeadline =
                parseAccelaDate(raw.extended_compliance_deadline) ||
                parseAccelaDate(raw.first_compliance_deadline);
              const complianceDate = parseAccelaDate(raw.compliance_date);
              const demoIssuedDate = parseAccelaDate(raw.demo_issued_date);
              const lastUpdatedSource = parseAccelaDate(raw.lastupdated);

              // Collision-verified immutable versioned SourceRecord snapshot
              let latestSourceRecordId: string | undefined;
              if (needsNewSourceSnapshot) {
                const srPropertyId =
                  action === 'UPDATE' && pinDecision
                    ? pinDecision.sourceRecordPropertyId
                    : matchedProp
                    ? matchedProp.id
                    : null;
                const srMatchedStatus =
                  action === 'UPDATE' && pinDecision
                    ? pinDecision.sourceRecordMatchedStatus
                    : matchedProp
                    ? 'MATCHED'
                    : 'UNMATCHED';

                const sourceRecord = await (prisma as any).sourceRecord.upsert({
                  where: {
                    sourceName_sourceRecordId: {
                      sourceName,
                      sourceRecordId: versionedSourceRecordId,
                    },
                  },
                  create: {
                    sourceName,
                    sourceRecordId: versionedSourceRecordId,
                    propertyId: srPropertyId,
                    rawPayloadJson: raw as any,
                    ingestionRunId: ingestionRunDbId,
                    matchedStatus: srMatchedStatus,
                  },
                  update: {},
                });
                if (
                  sourceRecord?.rawPayloadJson &&
                  !areAccelaPayloadsEquivalent(sourceRecord.rawPayloadJson, raw)
                ) {
                  throw new Error(
                    `SAFEGUARD ABORT: Immutable SourceRecord hash collision or contradictory snapshot identity detected for ` +
                      `(${sourceName}, ${versionedSourceRecordId}). Refusing to reuse mismatched snapshot.`
                  );
                }
                latestSourceRecordId = sourceRecord.id;
              }

              if (action === 'INSERT') {
                await (prisma as any).codeViolation.upsert({
                  where: { caseNumber },
                  create: {
                    sourceName,
                    sourceObjectId: raw.objectid ?? null,
                    sourceGlobalId: raw.globalid ? String(raw.globalid) : null,
                    caseNumber,
                    sourcePin,
                    propertyId: matchedProp ? matchedProp.id : null,
                    matchStatus,
                    caseType: raw.casetype || 'Housing Inspection Case',
                    caseRecordClassMapped: raw.caserecordclassmapped || null,
                    statusCurrent: raw.statuscurrent || 'Unknown',
                    statusCurrentMapped: raw.statuscurrentmapped || 'Unknown',
                    enforcementStage: stage,
                    violationType: raw.casetype || 'HOUSING_CODE_INSPECTION',
                    severity,
                    status: raw.statuscurrentmapped || 'OPEN',
                    description: `Housing Inspection Case: ${raw.statuscurrent || 'In Progress'}`,
                    inspectorNotes: raw.vacate_reason ? `Vacate reason: ${raw.vacate_reason}` : null,
                    violationDate: openedDate || initialInspectionDate || new Date(),
                    isVacant,
                    vacateReason: raw.vacate_reason || null,
                    hasDemoOrder,
                    demoIssuedDate,
                    openedDate,
                    initialInspectionDate,
                    lastReInspectionDate,
                    complianceDeadline,
                    complianceDate,
                    lastUpdatedSource,
                    originalAddress: raw.originaladdress1?.trim() || null,
                    originalCity: raw.originalcity?.trim() || null,
                    originalState: raw.originalstate?.trim() || null,
                    originalZip: raw.originalzip?.trim() || null,
                    accelaUrl: raw.link || null,
                    latestSourceRecordId: latestSourceRecordId ?? null,
                    ...(source === 'active'
                      ? {
                          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
                          firstSeenInActiveFeedAt: runObservedAt,
                          lastSeenInActiveFeedAt: runObservedAt,
                          absentFromActiveFeedAt: null,
                          lastActiveSnapshotRunId: ingestionRunDbId,
                        }
                      : {}),
                  },
                  update: {},
                });
              } else if (existing) {
                const preservedFirstSeen = existing.firstSeenInActiveFeedAt ?? runObservedAt;
                await (prisma as any).codeViolation.upsert({
                  where: { caseNumber },
                  create: {
                    caseNumber,
                    sourceName,
                    sourcePin,
                    statusCurrent: raw.statuscurrent || 'Unknown',
                    statusCurrentMapped: raw.statuscurrentmapped || 'Unknown',
                    enforcementStage: stage,
                    severity,
                  },
                  update: {
                    ...(pinDecision?.violationUpdate ?? {}),
                    ...(raw.objectid !== undefined ? { sourceObjectId: raw.objectid } : {}),
                    ...(raw.globalid ? { sourceGlobalId: String(raw.globalid) } : {}),
                    ...(raw.casetype ? { caseType: raw.casetype } : {}),
                    ...(raw.caserecordclassmapped
                      ? { caseRecordClassMapped: raw.caserecordclassmapped }
                      : {}),
                    ...(raw.link && raw.link.trim() ? { accelaUrl: raw.link.trim() } : {}),
                    statusCurrent: raw.statuscurrent || 'Unknown',
                    statusCurrentMapped: raw.statuscurrentmapped || 'Unknown',
                    enforcementStage: stage,
                    severity,
                    status: raw.statuscurrentmapped || 'OPEN',
                    description: `Housing Inspection Case: ${raw.statuscurrent || 'In Progress'}`,
                    ...(raw.vacate_reason
                      ? {
                          inspectorNotes: `Vacate reason: ${raw.vacate_reason}`,
                          vacateReason: raw.vacate_reason,
                        }
                      : {}),
                    isVacant,
                    hasDemoOrder,
                    ...(demoIssuedDate !== null ? { demoIssuedDate } : {}),
                    ...(lastReInspectionDate !== null ? { lastReInspectionDate } : {}),
                    ...(complianceDeadline !== null ? { complianceDeadline } : {}),
                    ...(complianceDate !== null ? { complianceDate } : {}),
                    ...(lastUpdatedSource !== null ? { lastUpdatedSource } : {}),
                    ...(latestSourceRecordId ? { latestSourceRecordId } : {}),
                    ...(source === 'active'
                      ? {
                          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
                          firstSeenInActiveFeedAt: preservedFirstSeen,
                          lastSeenInActiveFeedAt: runObservedAt,
                          absentFromActiveFeedAt: null,
                          lastActiveSnapshotRunId: ingestionRunDbId,
                        }
                      : {}),
                  },
                });
              }
            })
          );
        }

        // Batched observation-heartbeat touch ONLY for unchanged active rows
        // (0 SourceRecord writes, 0 content field rewrites, updates ONLY lastSeenInActiveFeedAt & lastActiveSnapshotRunId)
        if (
          source === 'active' &&
          unchangedActiveRowIds.length > 0 &&
          typeof (prisma as any).codeViolation?.updateMany === 'function'
        ) {
          await (prisma as any).codeViolation.updateMany({
            where: { id: { in: unchangedActiveRowIds } },
            data: {
              lastSeenInActiveFeedAt: runObservedAt,
              lastActiveSnapshotRunId: ingestionRunDbId,
            },
          });
        }
      }

      console.log(
        `[Batch ${batchNum.toString().padStart(2)}] ${batchLabel}: ` +
          `${features.length} features (Matched: ${batchMatched}, Unmatched: ${batchUnmatched}, ` +
          `New: ${batchInserted}, Updated: ${batchUpdated}, Unchanged: ${batchUnchanged})`
      );
    }

    result.caseWritesCompleted = true;

    // 7. Absence Reconciliation (ONLY after full snapshot validation AND all case writes succeeded!)
    if (source === 'active' && mode === 'full' && result.fullSnapshotValidated) {
      if (options.beforeAbsenceReconciliationHook) {
        await options.beforeAbsenceReconciliationHook();
      }

      result.absentCount = newlyAbsentRows.length;

      if (!dryRun) {
        if (newlyAbsentRows.length > 0) {
          // Strictly update ONLY active-feed membership & absence metadata.
          // NEVER modify enforcementStage, statusCurrent, statusCurrentMapped, complianceDate, or propertyId.
          await (prisma as any).codeViolation.updateMany({
            where: { id: { in: newlyAbsentRows.map((r) => r.id) } },
            data: {
              activeFeedStatus: 'ABSENT_FROM_LATEST_ACTIVE',
              absentFromActiveFeedAt: runObservedAt,
              lastActiveSnapshotRunId: ingestionRunDbId,
            },
          });
        }
        result.absenceReconciled = true;
      }
    }

    const duration = Date.now() - startTime;
    result.completedAt = new Date().toISOString();
    result.durationMs = duration;

    if (!dryRun && ingestionRunDbId) {
      await prisma.ingestionRun.update({
        where: { id: ingestionRunDbId },
        data: {
          status: 'SUCCESS',
          completedAt: new Date(),
          recordsIngested: result.totalInserted + result.totalUpdated,
          statsJson: result as any,
        },
      });
      console.log(`✔ Marked IngestionRun ${ingestionRunDbId} as SUCCESS.`);
    }

    console.log('\n========================================================================');
    console.log('  COLLECTOR RUN SUMMARY                                                 ');
    console.log('========================================================================');
    console.log(`Mode:                     ${mode.toUpperCase()}`);
    console.log(`Dry Run:                  ${dryRun ? 'YES (0 writes)' : 'NO'}`);
    console.log(`Full Snapshot Validated:  ${result.fullSnapshotValidated ? 'YES' : result.truncatedByMaxRecords ? 'NO (truncated by maxRecords)' : 'NO'}`);
    console.log(`Features Processed:       ${result.totalFetched}${result.expectedUpstreamCount !== null ? ` / ${result.expectedUpstreamCount}` : ''}`);
    console.log(`Net New Cases (Inserted): ${result.totalInserted}`);
    console.log(`Changed Cases (Updated):  ${result.totalUpdated}`);
    console.log(`Unchanged Cases:          ${result.totalUnchanged}`);
    console.log(`Historical -> Active:     ${result.historicalToActiveCount}`);
    console.log(`Reappeared After Absence: ${result.reappearedCount}`);
    console.log(`Newly Absent From Feed:   ${result.absentCount}`);
    console.log(`Source Snapshots Created: ${result.sourceSnapshotsCreated}`);
    console.log(`Matched to Properties:    ${result.matchedCount}`);
    console.log(`Unmatched County Cases:   ${result.unmatchedCount}`);
    console.log(`PIN Conflicts (Quar.):    ${result.pinConflictCount}`);
    console.log(`PIN Transitions (Quar.):  ${result.pinTransitionPendingCount}`);
    console.log(`Active Violations:        ${result.activeViolationsCount}`);
    if (source === 'active') {
      console.log(`Publisher Layer Edit At:  ${result.upstreamLayerLastEditAt ?? 'Unavailable'}`);
      console.log(`Publisher Max Case At:    ${result.upstreamMaxCaseUpdatedAt ?? 'Unavailable'}`);
    }
    console.log(`Duration:                 ${(duration / 1000).toFixed(1)}s\n`);

    return result;
  } catch (err: any) {
    console.error('❌ Collector error:', err);
    result.errors.push(err.message);
    if (!dryRun && ingestionRunDbId) {
      await prisma.ingestionRun.update({
        where: { id: ingestionRunDbId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorsJson: { error: err.message, stack: err.stack },
          statsJson: result as any,
        },
      });
    }
    throw err;
  } finally {
    if (directClient && lockAcquired) {
      await releaseIngestionAdvisoryLock(directClient, lockKey).catch(() => {});
      console.log(`✔ Released advisory lock for "${lockKey}".`);
    }
    if (directClient && ownsDirectClient) {
      await directClient.$disconnect().catch(() => {});
    }
  }
}
