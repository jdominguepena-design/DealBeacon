import assert from 'node:assert';
import { PrismaClient } from '@prisma/client';
import {
  classifyHotlineAction,
  importOmahaHotlineRecords,
} from '../importer';
import {
  computeContentFingerprint,
  evaluateHotlineFeature,
  normalizeHotlineFeature,
} from '../normalize';
import { ArcGISFeature } from '../types';
import { OMAHA_HOTLINE_CONFIG } from '../config';

function makeFeature(overrides: Partial<ArcGISFeature['attributes']> & { geometry?: { x: number; y: number } } = {}): ArcGISFeature {
  const { geometry, ...attrOverrides } = overrides;
  return {
    attributes: {
      objectid: 100,
      globalid: '11111111-1111-4111-8111-111111111111',
      RequestID: '650001',
      report_category: 'Code/Housing Violati',
      PROBTYPE: 'Tall Weeds',
      LOCDESC: '2418 N 24th St, Omaha, NE, 68110',
      STATUS: 'IP',
      SUBMITDT: 1775000000000,
      ACTDATE: null,
      CreationDate: 1775000000000,
      EditDate: 1775000000000,
      PUBLICVIEW: 'Yes',
      ...attrOverrides,
    },
    geometry: geometry ?? { x: -95.948, y: 41.281 },
  };
}

interface InMemorySourceRecord {
  id: string;
  sourceName: string;
  sourceRecordId: string;
  rawPayloadJson: any;
  ingestionRunId: string | null;
  matchedStatus: string;
}

interface InMemoryHotlineReport {
  id: string;
  sourceName: string;
  sourceGlobalId: string;
  sourceObjectId: number;
  requestId: string | null;
  reportCategory: string | null;
  problemType: string | null;
  locationText: string | null;
  status: string | null;
  recordKind: string;
  reportedAt: Date | null;
  reportedAtSource: string | null;
  completedAt: Date | null;
  sourceCreatedAt: Date | null;
  sourceEditedAt: Date | null;
  latitude: number | null;
  longitude: number | null;
  publicView: string;
  sourceUrl: string;
  propertyId: string | null;
  matchStatus: string;
  matchMethod: string | null;
  matchConfidence: string | null;
  matchAuditJson: any;
  matchedAt: Date | null;
  latestSourceRecordId: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

function createInMemoryPrisma(initial?: {
  sourceRecords?: InMemorySourceRecord[];
  hotlineReports?: InMemoryHotlineReport[];
}) {
  const sourceRecords = new Map<string, InMemorySourceRecord>();
  const sourceRecordsById = new Map<string, InMemorySourceRecord>();
  const hotlineReportsByGid = new Map<string, InMemoryHotlineReport>();
  const hotlineReportsById = new Map<string, InMemoryHotlineReport>();
  const ingestionRuns: any[] = [];
  const updatePayloads: Array<{ id: string; data: Record<string, any> }> = [];
  const codeViolationCalls: string[] = [];
  let seq = 1;

  for (const sr of initial?.sourceRecords ?? []) {
    sourceRecords.set(`${sr.sourceName}::${sr.sourceRecordId}`, sr);
    sourceRecordsById.set(sr.id, sr);
  }
  for (const hr of initial?.hotlineReports ?? []) {
    hotlineReportsByGid.set(hr.sourceGlobalId, hr);
    hotlineReportsById.set(hr.id, hr);
  }

  const hydrate = (hr: InMemoryHotlineReport) => ({
    ...hr,
    latestSourceRecord: hr.latestSourceRecordId
      ? sourceRecordsById.get(hr.latestSourceRecordId) ?? null
      : null,
  });

  const prisma = {
    ingestionRun: {
      create: async ({ data }: any) => {
        ingestionRuns.push({ ...data });
        return data;
      },
      update: async ({ where, data }: any) => {
        const found = ingestionRuns.find((r) => r.id === where.id);
        if (found) Object.assign(found, data);
        return found ?? { id: where.id, ...data };
      },
    },
    sourceRecord: {
      upsert: async ({ where, create }: any) => {
        const key = `${where.sourceName_sourceRecordId.sourceName}::${where.sourceName_sourceRecordId.sourceRecordId}`;
        const existing = sourceRecords.get(key);
        if (existing) return existing;
        const created: InMemorySourceRecord = {
          id: `sr-${seq++}`,
          sourceName: create.sourceName,
          sourceRecordId: create.sourceRecordId,
          rawPayloadJson: create.rawPayloadJson,
          ingestionRunId: create.ingestionRunId ?? null,
          matchedStatus: create.matchedStatus ?? 'UNMATCHED',
        };
        sourceRecords.set(key, created);
        sourceRecordsById.set(created.id, created);
        return created;
      },
    },
    hotlineReport: {
      findMany: async ({ where }: any) => {
        const gids: string[] = where?.sourceGlobalId?.in ?? [];
        return gids
          .map((gid) => hotlineReportsByGid.get(gid))
          .filter((r): r is InMemoryHotlineReport => Boolean(r))
          .map(hydrate);
      },
      findUnique: async ({ where }: any) => {
        const found = hotlineReportsByGid.get(where.sourceGlobalId);
        return found ? hydrate(found) : null;
      },
      create: async ({ data }: any) => {
        if (hotlineReportsByGid.has(data.sourceGlobalId)) {
          throw new Error(`Unique constraint failed on sourceGlobalId: ${data.sourceGlobalId}`);
        }
        const created: InMemoryHotlineReport = {
          id: `hr-${seq++}`,
          sourceName: data.sourceName,
          sourceGlobalId: data.sourceGlobalId,
          sourceObjectId: data.sourceObjectId,
          requestId: data.requestId ?? null,
          reportCategory: data.reportCategory ?? null,
          problemType: data.problemType ?? null,
          locationText: data.locationText ?? null,
          status: data.status ?? null,
          recordKind: data.recordKind ?? 'UNVERIFIED_COMPLAINT',
          reportedAt: data.reportedAt ?? null,
          reportedAtSource: data.reportedAtSource ?? null,
          completedAt: data.completedAt ?? null,
          sourceCreatedAt: data.sourceCreatedAt ?? null,
          sourceEditedAt: data.sourceEditedAt ?? null,
          latitude: data.latitude ?? null,
          longitude: data.longitude ?? null,
          publicView: data.publicView,
          sourceUrl: data.sourceUrl,
          propertyId: null,
          matchStatus: data.matchStatus ?? 'UNMATCHED',
          matchMethod: null,
          matchConfidence: null,
          matchAuditJson: null,
          matchedAt: null,
          latestSourceRecordId: data.latestSourceRecordId ?? null,
          firstSeenAt: new Date('2026-10-01T00:00:00.000Z'),
          lastSeenAt: data.lastSeenAt ?? new Date(),
        };
        hotlineReportsByGid.set(created.sourceGlobalId, created);
        hotlineReportsById.set(created.id, created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const found = hotlineReportsById.get(where.id);
        if (!found) throw new Error(`HotlineReport not found: ${where.id}`);
        updatePayloads.push({ id: where.id, data: { ...data } });
        Object.assign(found, data);
        return found;
      },
    },
    codeViolation: {
      findMany: async () => {
        codeViolationCalls.push('findMany');
        throw new Error('VIOLATION: Hotline importer must never access codeViolation');
      },
      create: async () => {
        codeViolationCalls.push('create');
        throw new Error('VIOLATION: Hotline importer must never write codeViolation');
      },
      update: async () => {
        codeViolationCalls.push('update');
        throw new Error('VIOLATION: Hotline importer must never write codeViolation');
      },
      upsert: async () => {
        codeViolationCalls.push('upsert');
        throw new Error('VIOLATION: Hotline importer must never write codeViolation');
      },
    },
    $disconnect: async () => {},
  } as unknown as PrismaClient;

  return {
    prisma,
    sourceRecords,
    hotlineReportsByGid,
    ingestionRuns,
    updatePayloads,
    codeViolationCalls,
  };
}

function createMockDirectLockPrisma(acquireSucceeds = true) {
  let lockAttempts = 0;
  let unlockAttempts = 0;
  const client = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('pg_try_advisory_lock')) {
        lockAttempts++;
        return [{ pg_try_advisory_lock: acquireSucceeds }];
      }
      if (sql.includes('pg_advisory_unlock')) {
        unlockAttempts++;
        return [{ pg_advisory_unlock: true }];
      }
      return [];
    },
    $disconnect: async () => {},
  } as unknown as PrismaClient;

  return {
    client,
    getCounts: () => ({ lockAttempts, unlockAttempts }),
  };
}

function makeSeededExistingReport(
  feature: ArcGISFeature,
  overrides: Partial<InMemoryHotlineReport> = {}
): { sr: InMemorySourceRecord; hr: InMemoryHotlineReport } {
  const norm = normalizeHotlineFeature(feature)!;
  const sr: InMemorySourceRecord = {
    id: `sr-seed-${norm.sourceObjectId}`,
    sourceName: norm.sourceName,
    sourceRecordId: norm.snapshotIdentifier,
    rawPayloadJson: norm.sanitizedPayload,
    ingestionRunId: 'run-seed',
    matchedStatus: overrides.matchStatus ?? 'UNMATCHED',
  };
  const hr: InMemoryHotlineReport = {
    id: `hr-seed-${norm.sourceObjectId}`,
    sourceName: norm.sourceName,
    sourceGlobalId: norm.sourceGlobalId,
    sourceObjectId: norm.sourceObjectId,
    requestId: norm.requestId,
    reportCategory: norm.reportCategory,
    problemType: norm.problemType,
    locationText: norm.locationText,
    status: norm.status,
    recordKind: 'UNVERIFIED_COMPLAINT',
    reportedAt: norm.reportedAt,
    reportedAtSource: norm.reportedAtSource,
    completedAt: norm.completedAt,
    sourceCreatedAt: norm.sourceCreatedAt,
    sourceEditedAt: norm.sourceEditedAt,
    latitude: norm.latitude,
    longitude: norm.longitude,
    publicView: norm.publicView,
    sourceUrl: norm.sourceUrl,
    propertyId: null,
    matchStatus: 'UNMATCHED',
    matchMethod: null,
    matchConfidence: null,
    matchAuditJson: null,
    matchedAt: null,
    latestSourceRecordId: sr.id,
    firstSeenAt: new Date('2026-06-01T00:00:00.000Z'),
    lastSeenAt: new Date('2026-10-09T03:33:27.486Z'),
    ...overrides,
  };
  return { sr, hr };
}

async function runTests() {
  console.log('========================================================================');
  console.log('  OMAHA HOTLINE IMPORTER REGRESSION & DRY-RUN ACCURACY TEST SUITE      ');
  console.log('========================================================================\n');

  let passed = 0;

  // -------------------------------------------------------------------------
  // Test 1: Exclusion & sensitive field stripping in normalizer
  // -------------------------------------------------------------------------
  {
    const sensitiveFeature = makeFeature({
      objectid: 10,
      globalid: 'aaaa0000-0000-4000-8000-000000000010',
      report_category: 'Homeless Encampment',
    });
    const evalSensitive = evaluateHotlineFeature(sensitiveFeature);
    assert.strictEqual(evalSensitive.status, 'EXCLUDED_SENSITIVE');
    assert.strictEqual(normalizeHotlineFeature(sensitiveFeature), null);

    const malformedFeature = {
      attributes: { objectid: 11, globalid: '' } as any,
    } as ArcGISFeature;
    const evalMalformed = evaluateHotlineFeature(malformedFeature);
    assert.strictEqual(evalMalformed.status, 'INVALID');
    assert.strictEqual(normalizeHotlineFeature(malformedFeature), null);

    const featureWithProhibitedFields = makeFeature({
      objectid: 12,
      globalid: 'aaaa0000-0000-4000-8000-000000000012',
    });
    (featureWithProhibitedFields.attributes as any).DETAILS = 'Private citizen commentary';
    (featureWithProhibitedFields.attributes as any).Creator = 'staff_user';
    (featureWithProhibitedFields.attributes as any).Editor = 'staff_editor';
    (featureWithProhibitedFields.attributes as any).GEOGRAPHIC_ASSIGNMENT = 'District 1';
    const normalized = normalizeHotlineFeature(featureWithProhibitedFields)!;
    assert.ok(normalized, 'Eligible feature should normalize');
    assert.strictEqual(normalized.recordKind, 'UNVERIFIED_COMPLAINT');
    assert.strictEqual('DETAILS' in normalized.sanitizedPayload, false);
    assert.strictEqual('Creator' in normalized.sanitizedPayload, false);
    assert.strictEqual('Editor' in normalized.sanitizedPayload, false);
    assert.strictEqual('GEOGRAPHIC_ASSIGNMENT' in normalized.sanitizedPayload, false);

    // Content hash stability
    const hash1 = computeContentFingerprint(normalized.sanitizedPayload);
    const hash2 = computeContentFingerprint({ ...normalized.sanitizedPayload });
    assert.strictEqual(hash1, hash2, 'Content fingerprint must be deterministic');

    passed++;
    console.log('✔ PASS 1: Sensitive category exclusion, malformed detection, and prohibited-field stripping verified');
  }

  // -------------------------------------------------------------------------
  // Test 2: Shared classifyHotlineAction decision helper
  // -------------------------------------------------------------------------
  {
    const baseFeature = makeFeature({
      objectid: 100,
      globalid: 'bbbb0000-0000-4000-8000-000000000100',
      STATUS: 'IP',
    });
    const updatedFeature = makeFeature({
      objectid: 100,
      globalid: 'bbbb0000-0000-4000-8000-000000000100',
      STATUS: 'CLOSED',
      ACTDATE: 1793000000000,
    });
    const normBase = normalizeHotlineFeature(baseFeature)!;
    const normUpdated = normalizeHotlineFeature(updatedFeature)!;
    const seeded = makeSeededExistingReport(baseFeature);

    assert.strictEqual(classifyHotlineAction(normBase, null), 'INSERT');
    assert.strictEqual(
      classifyHotlineAction(normBase, {
        ...seeded.hr,
        latestSourceRecord: { id: seeded.sr.id, sourceRecordId: seeded.sr.sourceRecordId },
      }),
      'UNCHANGED'
    );
    assert.strictEqual(
      classifyHotlineAction(normUpdated, {
        ...seeded.hr,
        latestSourceRecord: { id: seeded.sr.id, sourceRecordId: seeded.sr.sourceRecordId },
      }),
      'UPDATE'
    );

    passed++;
    console.log('✔ PASS 2: classifyHotlineAction accurately distinguishes INSERT, UPDATE, and UNCHANGED');
  }

  // -------------------------------------------------------------------------
  // Test 3: Dry-run classification & strictly zero database writes
  // -------------------------------------------------------------------------
  {
    const unchangedFeature = makeFeature({
      objectid: 101,
      globalid: 'cccc0000-0000-4000-8000-000000000101',
      STATUS: 'CLOSED',
    });
    const changedBefore = makeFeature({
      objectid: 102,
      globalid: 'cccc0000-0000-4000-8000-000000000102',
      STATUS: 'IP',
    });
    const changedAfter = makeFeature({
      objectid: 102,
      globalid: 'cccc0000-0000-4000-8000-000000000102',
      STATUS: 'CLOSED',
      ACTDATE: 1793500000000,
    });
    const newFeature = makeFeature({
      objectid: 103,
      globalid: 'cccc0000-0000-4000-8000-000000000103',
      STATUS: 'Submitted',
    });
    const excludedFeature = makeFeature({
      objectid: 104,
      globalid: 'cccc0000-0000-4000-8000-000000000104',
      report_category: 'Homeless Encampment',
    });
    const malformedFeature = {
      attributes: { objectid: 105, globalid: null } as any,
    } as ArcGISFeature;

    const seedUnchanged = makeSeededExistingReport(unchangedFeature);
    const seedChanged = makeSeededExistingReport(changedBefore);

    const writeOps: string[] = [];
    let readLookups = 0;

    const readOnlyGuardPrisma = {
      ingestionRun: {
        create: async () => {
          writeOps.push('ingestionRun.create');
          throw new Error('VIOLATION: ingestionRun.create called in dry-run');
        },
        update: async () => {
          writeOps.push('ingestionRun.update');
          throw new Error('VIOLATION: ingestionRun.update called in dry-run');
        },
      },
      sourceRecord: {
        create: async () => {
          writeOps.push('sourceRecord.create');
          throw new Error('VIOLATION: sourceRecord.create called in dry-run');
        },
        update: async () => {
          writeOps.push('sourceRecord.update');
          throw new Error('VIOLATION: sourceRecord.update called in dry-run');
        },
        upsert: async () => {
          writeOps.push('sourceRecord.upsert');
          throw new Error('VIOLATION: sourceRecord.upsert called in dry-run');
        },
      },
      hotlineReport: {
        findMany: async ({ where }: any) => {
          readLookups++;
          const gids: string[] = where.sourceGlobalId.in;
          const all = [
            { ...seedUnchanged.hr, latestSourceRecord: seedUnchanged.sr },
            { ...seedChanged.hr, latestSourceRecord: seedChanged.sr },
          ];
          return all.filter((r) => gids.includes(r.sourceGlobalId));
        },
        create: async () => {
          writeOps.push('hotlineReport.create');
          throw new Error('VIOLATION: hotlineReport.create called in dry-run');
        },
        update: async () => {
          writeOps.push('hotlineReport.update');
          throw new Error('VIOLATION: hotlineReport.update called in dry-run');
        },
        upsert: async () => {
          writeOps.push('hotlineReport.upsert');
          throw new Error('VIOLATION: hotlineReport.upsert called in dry-run');
        },
      },
      codeViolation: {
        create: async () => {
          writeOps.push('codeViolation.create');
          throw new Error('VIOLATION: codeViolation.create called in dry-run');
        },
        update: async () => {
          writeOps.push('codeViolation.update');
          throw new Error('VIOLATION: codeViolation.update called in dry-run');
        },
      },
      $executeRaw: async () => {
        writeOps.push('$executeRaw');
        throw new Error('VIOLATION: $executeRaw called in dry-run');
      },
      $disconnect: async () => {},
    } as unknown as PrismaClient;

    const batch = [unchangedFeature, changedAfter, newFeature, excludedFeature, malformedFeature];
    const stats = await importOmahaHotlineRecords(readOnlyGuardPrisma, {
      dryRun: true,
      limit: 100,
      pageSize: 10,
      fetchEnvelopeFn: async () => ({ minObjectId: 101, maxObjectId: 105, totalCount: 5 }),
      fetchFeaturesFn: async ({ afterObjectId = 0 } = {}) => ({
        features: batch.filter((f) => (f.attributes?.objectid ?? 0) > afterObjectId),
        exceededTransferLimit: false,
      }),
    });

    assert.strictEqual(stats.dryRun, true);
    assert.strictEqual(readLookups, 1, 'Dry-run must perform read-only DB lookup');
    assert.strictEqual(writeOps.length, 0, `Dry-run performed writes: ${writeOps.join(', ')}`);
    assert.strictEqual(stats.fetched, 5);
    assert.strictEqual(stats.inserted, 1);
    assert.strictEqual(stats.updated, 1);
    assert.strictEqual(stats.unchanged, 1);
    assert.strictEqual(stats.excludedSensitive, 1);
    assert.strictEqual(stats.skipped, 1);
    assert.strictEqual(stats.failed, 1);
    assert.strictEqual(
      stats.inserted + stats.updated + stats.unchanged + stats.excludedSensitive + stats.failed,
      stats.fetched,
      'Classification buckets must partition fetched records exactly'
    );

    passed++;
    console.log('✔ PASS 3: Dry-run performs read-only lookups, classifies all 5 buckets accurately, and executes 0 writes');
  }

  // -------------------------------------------------------------------------
  // Test 4: Dry-run isolates DB lookup errors into failed count with zero writes
  // -------------------------------------------------------------------------
  {
    const f1 = makeFeature({ objectid: 201, globalid: 'dddd0000-0000-4000-8000-000000000201' });
    const f2 = makeFeature({ objectid: 202, globalid: 'dddd0000-0000-4000-8000-000000000202' });
    const seed1 = makeSeededExistingReport(f1);

    const flakyLookupPrisma = {
      hotlineReport: {
        findMany: async () => {
          throw new Error('Simulated batch lookup timeout');
        },
        findUnique: async ({ where }: any) => {
          if (where.sourceGlobalId === f2.attributes.globalid) {
            throw new Error('Simulated per-record lookup error');
          }
          return { ...seed1.hr, latestSourceRecord: seed1.sr };
        },
      },
      $disconnect: async () => {},
    } as unknown as PrismaClient;

    const stats = await importOmahaHotlineRecords(flakyLookupPrisma, {
      dryRun: true,
      limit: 10,
      pageSize: 10,
      fetchEnvelopeFn: async () => ({ minObjectId: 201, maxObjectId: 202, totalCount: 2 }),
      fetchFeaturesFn: async ({ afterObjectId = 0 } = {}) => ({
        features: [f1, f2].filter((f) => f.attributes.objectid > afterObjectId),
        exceededTransferLimit: false,
      }),
    });

    assert.strictEqual(stats.fetched, 2);
    assert.strictEqual(stats.unchanged, 1);
    assert.strictEqual(stats.failed, 1);
    assert.strictEqual(stats.inserted, 0);
    assert.ok(stats.errors.some((e) => e.includes('Simulated per-record lookup error')));

    passed++;
    console.log('✔ PASS 4: Dry-run gracefully isolates DB lookup errors into failed count without misclassifying');
  }

  // -------------------------------------------------------------------------
  // Test 5: Dry-run vs Live parity, idempotency across repeated runs,
  //         property link preservation, and CodeViolation separation
  // -------------------------------------------------------------------------
  {
    const unchangedFeature = makeFeature({
      objectid: 301,
      globalid: 'eeee0000-0000-4000-8000-000000000301',
      STATUS: 'CLOSED',
    });
    const linkedBefore = makeFeature({
      objectid: 302,
      globalid: 'eeee0000-0000-4000-8000-000000000302',
      STATUS: 'IP',
    });
    const linkedAfter = makeFeature({
      objectid: 302,
      globalid: 'eeee0000-0000-4000-8000-000000000302',
      STATUS: 'CLOSED',
      ACTDATE: 1794000000000,
      EditDate: 1794000005000,
    });
    const newFeature = makeFeature({
      objectid: 303,
      globalid: 'eeee0000-0000-4000-8000-000000000303',
      STATUS: 'IP',
    });
    const excludedFeature = makeFeature({
      objectid: 304,
      globalid: 'eeee0000-0000-4000-8000-000000000304',
      report_category: 'Homeless Encampment',
    });

    const seedUnchanged = makeSeededExistingReport(unchangedFeature);
    const linkedMatchedAt = new Date('2026-10-12T15:00:00.000Z');
    const linkedAudit = { classification: 'DUAL_EVIDENCE_CANDIDATE', candidatePin: '0421000000' };
    const seedLinked = makeSeededExistingReport(linkedBefore, {
      propertyId: 'prop-confirmed-123',
      matchStatus: 'CONFIRMED',
      matchMethod: 'EXACT_ADDR_AND_POLYGON',
      matchConfidence: 'HIGH',
      matchAuditJson: linkedAudit,
      matchedAt: linkedMatchedAt,
    });

    const db = createInMemoryPrisma({
      sourceRecords: [seedUnchanged.sr, seedLinked.sr],
      hotlineReports: [seedUnchanged.hr, seedLinked.hr],
    });

    const upstreamPage = [unchangedFeature, linkedAfter, newFeature, excludedFeature];
    const mockFetchEnvelope = async () => ({ minObjectId: 301, maxObjectId: 304, totalCount: 4 });
    const mockFetchFeatures = async ({ afterObjectId = 0 }: { afterObjectId?: number } = {}) => ({
      features: upstreamPage.filter((f) => f.attributes.objectid > afterObjectId),
      exceededTransferLimit: false,
    });

    // Step A: Dry run predicts exact live counts
    const dryPrediction = await importOmahaHotlineRecords(db.prisma, {
      dryRun: true,
      limit: 100,
      pageSize: 10,
      fetchEnvelopeFn: mockFetchEnvelope,
      fetchFeaturesFn: mockFetchFeatures,
    });

    assert.strictEqual(dryPrediction.inserted, 1);
    assert.strictEqual(dryPrediction.updated, 1);
    assert.strictEqual(dryPrediction.unchanged, 1);
    assert.strictEqual(dryPrediction.excludedSensitive, 1);
    assert.strictEqual(dryPrediction.failed, 0);
    assert.strictEqual(db.hotlineReportsByGid.size, 2, 'Dry-run must not add HotlineReports');
    assert.strictEqual(db.sourceRecords.size, 2, 'Dry-run must not add SourceRecords');
    assert.strictEqual(db.ingestionRuns.length, 0, 'Dry-run must not create IngestionRuns');

    // Step B: Live run produces identical counts to dry-run prediction
    const lock1 = createMockDirectLockPrisma(true);
    const liveRun1 = await importOmahaHotlineRecords(db.prisma, {
      dryRun: false,
      limit: 100,
      pageSize: 10,
      directLockPrisma: lock1.client,
      fetchEnvelopeFn: mockFetchEnvelope,
      fetchFeaturesFn: mockFetchFeatures,
    });
    assert.deepStrictEqual(lock1.getCounts(), { lockAttempts: 1, unlockAttempts: 1 });

    assert.strictEqual(liveRun1.inserted, dryPrediction.inserted);
    assert.strictEqual(liveRun1.updated, dryPrediction.updated);
    assert.strictEqual(liveRun1.unchanged, dryPrediction.unchanged);
    assert.strictEqual(liveRun1.excludedSensitive, dryPrediction.excludedSensitive);
    assert.strictEqual(liveRun1.failed, dryPrediction.failed);
    assert.strictEqual(db.hotlineReportsByGid.size, 3, 'Live run should insert exactly 1 new report (3 total)');
    assert.strictEqual(db.sourceRecords.size, 4, 'Live run should add 2 immutable snapshots (1 new + 1 update)');
    assert.strictEqual(db.codeViolationCalls.length, 0, 'Live run must never touch code_violations');

    // Verify existing property link & match metadata preserved verbatim on UPDATE
    const updatedLinkedRow = db.hotlineReportsByGid.get(linkedAfter.attributes.globalid)!;
    assert.strictEqual(updatedLinkedRow.status, 'CLOSED');
    assert.strictEqual(updatedLinkedRow.propertyId, 'prop-confirmed-123');
    assert.strictEqual(updatedLinkedRow.matchStatus, 'CONFIRMED');
    assert.strictEqual(updatedLinkedRow.matchMethod, 'EXACT_ADDR_AND_POLYGON');
    assert.strictEqual(updatedLinkedRow.matchConfidence, 'HIGH');
    assert.deepStrictEqual(updatedLinkedRow.matchAuditJson, linkedAudit);
    assert.strictEqual(updatedLinkedRow.matchedAt?.toISOString(), linkedMatchedAt.toISOString());
    assert.strictEqual(updatedLinkedRow.recordKind, 'UNVERIFIED_COMPLAINT');

    const linkedUpdatePayload = db.updatePayloads.find((p) => p.id === seedLinked.hr.id)!;
    assert.strictEqual('propertyId' in linkedUpdatePayload.data, false, 'Update must not overwrite propertyId');
    assert.strictEqual('matchStatus' in linkedUpdatePayload.data, false, 'Update must not overwrite matchStatus');
    assert.strictEqual('matchMethod' in linkedUpdatePayload.data, false, 'Update must not overwrite matchMethod');
    assert.strictEqual('matchConfidence' in linkedUpdatePayload.data, false, 'Update must not overwrite matchConfidence');
    assert.strictEqual('matchAuditJson' in linkedUpdatePayload.data, false, 'Update must not overwrite matchAuditJson');
    assert.strictEqual('matchedAt' in linkedUpdatePayload.data, false, 'Update must not overwrite matchedAt');
    assert.strictEqual('recordKind' in linkedUpdatePayload.data, false, 'Update must not overwrite recordKind');

    // Verify new report is UNVERIFIED_COMPLAINT and unlinked
    const insertedRow = db.hotlineReportsByGid.get(newFeature.attributes.globalid)!;
    assert.strictEqual(insertedRow.recordKind, OMAHA_HOTLINE_CONFIG.recordKind);
    assert.strictEqual(insertedRow.propertyId, null);
    assert.strictEqual(insertedRow.matchStatus, 'UNMATCHED');

    // Verify excluded record was never persisted
    assert.strictEqual(db.hotlineReportsByGid.has(excludedFeature.attributes.globalid), false);

    // Step C: Repeated dry-run predicts 0 inserts, 0 updates, 3 unchanged
    const dryRun2 = await importOmahaHotlineRecords(db.prisma, {
      dryRun: true,
      limit: 100,
      pageSize: 10,
      fetchEnvelopeFn: mockFetchEnvelope,
      fetchFeaturesFn: mockFetchFeatures,
    });
    assert.strictEqual(dryRun2.inserted, 0);
    assert.strictEqual(dryRun2.updated, 0);
    assert.strictEqual(dryRun2.unchanged, 3);
    assert.strictEqual(dryRun2.excludedSensitive, 1);

    // Step D: Repeated live run is 100% idempotent (0 inserts, 0 updates, 0 duplicate rows/snapshots)
    const lock2 = createMockDirectLockPrisma(true);
    const liveRun2 = await importOmahaHotlineRecords(db.prisma, {
      dryRun: false,
      limit: 100,
      pageSize: 10,
      directLockPrisma: lock2.client,
      fetchEnvelopeFn: mockFetchEnvelope,
      fetchFeaturesFn: mockFetchFeatures,
    });
    assert.strictEqual(liveRun2.inserted, 0);
    assert.strictEqual(liveRun2.updated, 0);
    assert.strictEqual(liveRun2.unchanged, 3);
    assert.strictEqual(liveRun2.excludedSensitive, 1);
    assert.strictEqual(db.hotlineReportsByGid.size, 3, 'Repeated live run must not duplicate HotlineReports');
    assert.strictEqual(db.sourceRecords.size, 4, 'Repeated live run must not duplicate SourceRecords');
    assert.strictEqual(db.codeViolationCalls.length, 0, 'Repeated live run must never touch code_violations');

    passed++;
    console.log('✔ PASS 5: Dry-run matches live counts, repeated runs are 100% idempotent, property links preserved, CodeViolation untouched');
  }

  // -------------------------------------------------------------------------
  // Test 6: Duplicate globalid within the same run classifies identically
  // -------------------------------------------------------------------------
  {
    const dup1 = makeFeature({
      objectid: 401,
      globalid: 'ffff0000-0000-4000-8000-000000000401',
      STATUS: 'IP',
    });
    const dup2Same = makeFeature({
      objectid: 402,
      globalid: 'ffff0000-0000-4000-8000-000000000401',
      STATUS: 'IP',
    });
    const dup3Changed = makeFeature({
      objectid: 403,
      globalid: 'ffff0000-0000-4000-8000-000000000401',
      STATUS: 'CLOSED',
    });

    const dbDry = createInMemoryPrisma();
    const dbLive = createInMemoryPrisma();
    const fetchOnce = () => {
      let called = false;
      return async () => {
        if (called) return { features: [], exceededTransferLimit: false };
        called = true;
        return { features: [dup1, dup2Same, dup3Changed], exceededTransferLimit: false };
      };
    };

    const dryStats = await importOmahaHotlineRecords(dbDry.prisma, {
      dryRun: true,
      limit: 10,
      pageSize: 10,
      fetchEnvelopeFn: async () => ({ minObjectId: 401, maxObjectId: 403, totalCount: 3 }),
      fetchFeaturesFn: fetchOnce(),
    });
    const lockDup = createMockDirectLockPrisma(true);
    const liveStats = await importOmahaHotlineRecords(dbLive.prisma, {
      dryRun: false,
      limit: 10,
      pageSize: 10,
      directLockPrisma: lockDup.client,
      fetchEnvelopeFn: async () => ({ minObjectId: 401, maxObjectId: 403, totalCount: 3 }),
      fetchFeaturesFn: fetchOnce(),
    });

    assert.strictEqual(dryStats.inserted, 1);
    assert.strictEqual(dryStats.unchanged, 1);
    assert.strictEqual(dryStats.updated, 1);
    assert.strictEqual(liveStats.inserted, 1);
    assert.strictEqual(liveStats.unchanged, 1);
    assert.strictEqual(liveStats.updated, 1);
    assert.strictEqual(dbLive.hotlineReportsByGid.size, 1);

    passed++;
    console.log('✔ PASS 6: Duplicate globalid within same batch classifies identically in dry-run and live mode');
  }

  // -------------------------------------------------------------------------
  // Test 7: Full-source processing beyond 3,000 records (no silent truncation)
  //         + bounded envelope upper limit + exceededTransferLimit handling
  // -------------------------------------------------------------------------
  {
    const TOTAL_BOUNDED = 3525;
    const EXCLUDED_COUNT = 25;
    const EXISTING_UNCHANGED_COUNT = 100;
    const EXISTING_CHANGED_COUNT = 50;
    const EXPECTED_NEW_COUNT =
      TOTAL_BOUNDED - EXCLUDED_COUNT - EXISTING_UNCHANGED_COUNT - EXISTING_CHANGED_COUNT; // 3350

    const allUpstreamFeatures: ArcGISFeature[] = [];
    const seededSourceRecords: InMemorySourceRecord[] = [];
    const seededHotlineReports: InMemoryHotlineReport[] = [];

    for (let oid = 1; oid <= TOTAL_BOUNDED + 5; oid++) {
      const gid = `00000000-0000-4000-8000-${String(oid).padStart(12, '0')}`;
      if (oid <= EXCLUDED_COUNT) {
        allUpstreamFeatures.push(
          makeFeature({
            objectid: oid,
            globalid: gid,
            report_category: 'Homeless Encampment',
          })
        );
      } else if (oid <= EXCLUDED_COUNT + EXISTING_UNCHANGED_COUNT) {
        const feat = makeFeature({ objectid: oid, globalid: gid, STATUS: 'CLOSED' });
        allUpstreamFeatures.push(feat);
        const seeded = makeSeededExistingReport(feat);
        seededSourceRecords.push(seeded.sr);
        seededHotlineReports.push(seeded.hr);
      } else if (oid <= EXCLUDED_COUNT + EXISTING_UNCHANGED_COUNT + EXISTING_CHANGED_COUNT) {
        const beforeFeat = makeFeature({ objectid: oid, globalid: gid, STATUS: 'IP' });
        const afterFeat = makeFeature({
          objectid: oid,
          globalid: gid,
          STATUS: 'CLOSED',
          ACTDATE: 1795000000000,
        });
        allUpstreamFeatures.push(afterFeat);
        const seeded = makeSeededExistingReport(beforeFeat);
        seededSourceRecords.push(seeded.sr);
        seededHotlineReports.push(seeded.hr);
      } else {
        // oid 176..3525 are genuinely new; oid 3526..3530 are outside the captured envelope
        allUpstreamFeatures.push(makeFeature({ objectid: oid, globalid: gid, STATUS: 'IP' }));
      }
    }

    const boundedEnvelope = async () => ({
      minObjectId: 1,
      maxObjectId: TOTAL_BOUNDED,
      totalCount: TOTAL_BOUNDED,
    });

    // Simulate ArcGIS server capping one mid-stream page below requested size with exceededTransferLimit=true
    const makePagedFetcher = () => {
      let pageNum = 0;
      return async ({ afterObjectId = 0, maxObjectId, resultRecordCount = 250 }: any = {}) => {
        pageNum++;
        const matching = allUpstreamFeatures.filter(
          (f) =>
            f.attributes.objectid > afterObjectId &&
            (typeof maxObjectId !== 'number' || f.attributes.objectid <= maxObjectId)
        );
        const serverCap = pageNum === 5 ? 100 : resultRecordCount;
        const page = matching.slice(0, serverCap);
        const exceededTransferLimit = matching.length > page.length;
        return { features: page, exceededTransferLimit };
      };
    };

    // 7a. Default programmatic dry-run (no `limit` option) must process all 3,525 bounded records
    const dbDry = createInMemoryPrisma({
      sourceRecords: [...seededSourceRecords],
      hotlineReports: [...seededHotlineReports],
    });
    const dryFullStats = await importOmahaHotlineRecords(dbDry.prisma, {
      dryRun: true,
      pageSize: 250,
      fetchEnvelopeFn: boundedEnvelope,
      fetchFeaturesFn: makePagedFetcher(),
    });

    assert.strictEqual(dryFullStats.fetched, TOTAL_BOUNDED, 'Must not truncate at 3,000 records');
    assert.strictEqual(dryFullStats.inserted, EXPECTED_NEW_COUNT);
    assert.strictEqual(dryFullStats.updated, EXISTING_CHANGED_COUNT);
    assert.strictEqual(dryFullStats.unchanged, EXISTING_UNCHANGED_COUNT);
    assert.strictEqual(dryFullStats.excludedSensitive, EXCLUDED_COUNT);
    assert.strictEqual(dryFullStats.failed, 0);
    assert.strictEqual(dryFullStats.fullSourceCompleted, true);
    assert.strictEqual(dryFullStats.truncatedByLimit, false);
    assert.strictEqual(dbDry.hotlineReportsByGid.size, EXISTING_UNCHANGED_COUNT + EXISTING_CHANGED_COUNT);

    // 7b. Default programmatic live run (no `limit` option) processes identical 3,525 bounded records
    const dbLive = createInMemoryPrisma({
      sourceRecords: [...seededSourceRecords],
      hotlineReports: [...seededHotlineReports],
    });
    const lockFull = createMockDirectLockPrisma(true);
    const liveFullStats = await importOmahaHotlineRecords(dbLive.prisma, {
      dryRun: false,
      pageSize: 250,
      directLockPrisma: lockFull.client,
      fetchEnvelopeFn: boundedEnvelope,
      fetchFeaturesFn: makePagedFetcher(),
    });

    assert.strictEqual(liveFullStats.fetched, TOTAL_BOUNDED);
    assert.strictEqual(liveFullStats.inserted, EXPECTED_NEW_COUNT);
    assert.strictEqual(liveFullStats.updated, EXISTING_CHANGED_COUNT);
    assert.strictEqual(liveFullStats.unchanged, EXISTING_UNCHANGED_COUNT);
    assert.strictEqual(liveFullStats.excludedSensitive, EXCLUDED_COUNT);
    assert.strictEqual(liveFullStats.failed, 0);
    assert.strictEqual(liveFullStats.fullSourceCompleted, true);
    assert.strictEqual(liveFullStats.truncatedByLimit, false);
    assert.strictEqual(dbLive.hotlineReportsByGid.size, TOTAL_BOUNDED - EXCLUDED_COUNT);
    assert.strictEqual(
      dbLive.hotlineReportsByGid.has('00000000-0000-4000-8000-000000003526'),
      false,
      'Records beyond captured envelope maxObjectId must not be ingested'
    );

    // 7c. Explicit limit flags truncatedByLimit=true and stops at requested limit
    const cappedStats = await importOmahaHotlineRecords(dbDry.prisma, {
      dryRun: true,
      limit: 250,
      pageSize: 250,
      fetchEnvelopeFn: boundedEnvelope,
      fetchFeaturesFn: makePagedFetcher(),
    });
    assert.strictEqual(cappedStats.fetched, 250);
    assert.strictEqual(cappedStats.truncatedByLimit, true);
    assert.strictEqual(cappedStats.fullSourceCompleted, false);

    passed++;
    console.log('✔ PASS 7: Full-source import processes >3,000 records (3,525) across bounded pages without silent truncation');
  }

  // -------------------------------------------------------------------------
  // Test 8: PostgreSQL advisory lock protection (live contention fails closed;
  //         dry-run never acquires write lock)
  // -------------------------------------------------------------------------
  {
    const db = createInMemoryPrisma();
    const dryLock = createMockDirectLockPrisma(false);
    const dryStats = await importOmahaHotlineRecords(db.prisma, {
      dryRun: true,
      directLockPrisma: dryLock.client,
      fetchEnvelopeFn: async () => ({ minObjectId: 1, maxObjectId: 1, totalCount: 0 }),
      fetchFeaturesFn: async () => ({ features: [], exceededTransferLimit: false }),
    });
    assert.strictEqual(dryStats.dryRun, true);
    assert.deepStrictEqual(dryLock.getCounts(), { lockAttempts: 0, unlockAttempts: 0 });

    const contendedLock = createMockDirectLockPrisma(false);
    let blockedError: string | null = null;
    try {
      await importOmahaHotlineRecords(db.prisma, {
        dryRun: false,
        directLockPrisma: contendedLock.client,
        fetchEnvelopeFn: async () => ({ minObjectId: 1, maxObjectId: 1, totalCount: 1 }),
        fetchFeaturesFn: async () => ({ features: [makeFeature()], exceededTransferLimit: false }),
      });
    } catch (err: any) {
      blockedError = err.message;
    }

    assert.ok(blockedError?.includes('Omaha Hotline importer blocked'), `Expected advisory lock block error, got: ${blockedError}`);
    assert.deepStrictEqual(contendedLock.getCounts(), { lockAttempts: 1, unlockAttempts: 0 });
    assert.strictEqual(db.ingestionRuns.length, 0, 'Blocked run must not create an IngestionRun');
    assert.strictEqual(db.hotlineReportsByGid.size, 0, 'Blocked run must not write HotlineReports');

    passed++;
    console.log('✔ PASS 8: Advisory lock blocks concurrent live imports without writes and is skipped in dry-run');
  }

  console.log(`\n========================================================================`);
  console.log(`  ALL ${passed} OMAHA HOTLINE IMPORTER REGRESSION TESTS PASSED!`);
  console.log(`========================================================================\n`);
}

runTests().catch((err) => {
  console.error('Hotline importer regression test failed:', err);
  process.exit(1);
});
