import assert from 'node:assert';
import { PrismaClient } from '@prisma/client';
import {
  ACTIVE_CODE_VIOLATIONS_FEATURE_SERVER_URL,
  ACTIVE_CODE_VIOLATIONS_SOURCE,
  HISTORICAL_ACCELA_SOURCE,
  runAccelaCollector,
} from '../collector';
import {
  buildVersionedAccelaSourceRecordId,
  computeAccelaContentHash,
  deriveViolationSeverity,
  resolveExistingSourceContentHash,
} from '../normalize';
import { AccelaRawFeature, ActiveViolationFeedStatus } from '../types';
import {
  AUTHORIZED_NEON_DEV_ENDPOINT,
  parseAccelaCliArgs,
  REQUIRED_LIVE_CONFIRMATION_TOKEN,
  verifyAuthorizedAccelaDevTarget,
} from '../../../../../scripts/run-accela-collector';

function makeRawFeature(overrides: Partial<AccelaRawFeature> = {}): AccelaRawFeature {
  return {
    objectid: 100,
    globalid: '',
    permitnum: 'CASE-25-00100',
    pin: '0754120000',
    casetype: 'Housing Inspection Case',
    caserecordclassmapped: 'Code Case',
    statuscurrent: 'In Violation',
    statuscurrentmapped: 'Active Violation',
    first_process_date: 1740000000000,
    initial_inspection: 1740100000000,
    last_re_inspection: 1785000000000,
    first_compliance_deadline: 1745000000000,
    vacant: 'No',
    demo_order: 'No',
    originaladdress1: '2418 N 24TH ST',
    originalcity: 'OMAHA',
    originalstate: 'NE',
    originalzip: '68110',
    link: 'https://www.omahapermits.com/case/CASE-25-00100',
    lastupdated: 1785167148000, // 2026-07-27T15:45:48Z
    ...overrides,
  };
}

interface MemSourceRecord {
  id: string;
  sourceName: string;
  sourceRecordId: string;
  propertyId: string | null;
  rawPayloadJson: any;
  ingestionRunId: string | null;
  matchedStatus: string;
}

interface MemCodeViolation {
  id: string;
  caseNumber: string;
  sourceName: string;
  sourceObjectId: number | null;
  sourceGlobalId: string | null;
  sourcePin: string;
  propertyId: string | null;
  matchStatus: string;
  enforcementStage: string;
  statusCurrent: string;
  statusCurrentMapped: string;
  severity: string;
  isVacant: boolean;
  hasDemoOrder: boolean;
  complianceDate: Date | null;
  openedDate: Date | null;
  lastUpdatedSource: Date | null;
  latestSourceRecordId: string | null;
  activeFeedStatus: ActiveViolationFeedStatus;
  firstSeenInActiveFeedAt: Date | null;
  lastSeenInActiveFeedAt: Date | null;
  absentFromActiveFeedAt: Date | null;
  lastActiveSnapshotRunId: string | null;
}

function createMockDirectLock(acquireSucceeds = true) {
  let locks = 0;
  let unlocks = 0;
  const client = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('pg_try_advisory_lock')) {
        locks++;
        return [{ pg_try_advisory_lock: acquireSucceeds }];
      }
      if (sql.includes('pg_advisory_unlock')) {
        unlocks++;
        return [{ pg_advisory_unlock: true }];
      }
      return [];
    },
    $disconnect: async () => {},
  } as unknown as PrismaClient;
  return { client, counts: () => ({ locks, unlocks }) };
}

function createInMemoryAccelaDb(
  seed?: {
    properties?: Array<{ id: string; parcelId: string }>;
    sourceRecords?: MemSourceRecord[];
    codeViolations?: MemCodeViolation[];
  },
  faults?: {
    failUpsertCases?: Set<string>;
    failAbsenceUpdateMany?: { active: boolean };
  }
) {
  const properties = seed?.properties ?? [
    { id: 'prop-1', parcelId: '0754120000' },
    { id: 'prop-2', parcelId: '1601391658' },
    { id: 'prop-3', parcelId: '0421000000' },
  ];
  const srByKey = new Map<string, MemSourceRecord>();
  const srById = new Map<string, MemSourceRecord>();
  const cvByCase = new Map<string, MemCodeViolation>();
  const cvById = new Map<string, MemCodeViolation>();
  const runs: any[] = [];
  const cvUpsertCalls: any[] = [];
  const cvUpdateManyCalls: any[] = [];
  const srUpsertCalls: any[] = [];
  let seq = 1;

  for (const sr of seed?.sourceRecords ?? []) {
    srByKey.set(`${sr.sourceName}::${sr.sourceRecordId}`, { ...sr });
    srById.set(sr.id, srByKey.get(`${sr.sourceName}::${sr.sourceRecordId}`)!);
  }
  for (const cv of seed?.codeViolations ?? []) {
    const copy = { ...cv };
    cvByCase.set(copy.caseNumber, copy);
    cvById.set(copy.id, copy);
  }

  const hydrateCv = (cv: MemCodeViolation) => ({
    ...cv,
    latestSourceRecord: cv.latestSourceRecordId ? srById.get(cv.latestSourceRecordId) ?? null : null,
  });

  const prisma = {
    property: {
      findMany: async ({ where }: any) => {
        const pins: string[] = where?.parcelId?.in ?? [];
        return properties.filter((p) => pins.includes(p.parcelId));
      },
    },
    ingestionRun: {
      create: async ({ data }: any) => {
        const created = { id: `run-${seq++}`, startedAt: new Date(), ...data };
        runs.push(created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const found = runs.find((r) => r.id === where.id);
        if (found) Object.assign(found, data);
        return found ?? { id: where.id, ...data };
      },
      findFirst: async () => runs[runs.length - 1] ?? null,
    },
    sourceRecord: {
      findUnique: async ({ where }: any) => {
        const key = `${where.sourceName_sourceRecordId.sourceName}::${where.sourceName_sourceRecordId.sourceRecordId}`;
        return srByKey.get(key) ?? null;
      },
      upsert: async ({ where, create }: any) => {
        srUpsertCalls.push({ where, create });
        const key = `${where.sourceName_sourceRecordId.sourceName}::${where.sourceName_sourceRecordId.sourceRecordId}`;
        const existing = srByKey.get(key);
        if (existing) return existing;
        const created: MemSourceRecord = {
          id: `sr-${seq++}`,
          sourceName: create.sourceName,
          sourceRecordId: create.sourceRecordId,
          propertyId: create.propertyId ?? null,
          rawPayloadJson: create.rawPayloadJson,
          ingestionRunId: create.ingestionRunId ?? null,
          matchedStatus: create.matchedStatus ?? 'UNMATCHED',
        };
        srByKey.set(key, created);
        srById.set(created.id, created);
        return created;
      },
    },
    codeViolation: {
      count: async ({ where }: any = {}) => {
        const all = Array.from(cvByCase.values());
        if (where?.activeFeedStatus) {
          return all.filter((v) => v.activeFeedStatus === where.activeFeedStatus).length;
        }
        return all.length;
      },
      findMany: async ({ where }: any = {}) => {
        let rows = Array.from(cvByCase.values());
        if (where?.caseNumber?.in) {
          const set = new Set<string>(where.caseNumber.in);
          rows = rows.filter((v) => set.has(v.caseNumber));
        }
        if (where?.activeFeedStatus) {
          rows = rows.filter((v) => v.activeFeedStatus === where.activeFeedStatus);
        }
        return rows.map(hydrateCv);
      },
      upsert: async ({ where, create, update }: any) => {
        if (faults?.failUpsertCases?.has(where.caseNumber)) {
          throw new Error(`Simulated partial DB-write failure on ${where.caseNumber}`);
        }
        cvUpsertCalls.push({ where, create, update });
        const existing = cvByCase.get(where.caseNumber);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const created: MemCodeViolation = {
          id: `cv-${seq++}`,
          caseNumber: create.caseNumber,
          sourceName: create.sourceName,
          sourceObjectId: create.sourceObjectId ?? null,
          sourceGlobalId: create.sourceGlobalId ?? null,
          sourcePin: create.sourcePin ?? '',
          propertyId: create.propertyId ?? null,
          matchStatus: create.matchStatus ?? 'UNMATCHED_COUNTY_PIN',
          enforcementStage: create.enforcementStage,
          statusCurrent: create.statusCurrent,
          statusCurrentMapped: create.statusCurrentMapped,
          severity: create.severity ?? 'MEDIUM',
          isVacant: Boolean(create.isVacant),
          hasDemoOrder: Boolean(create.hasDemoOrder),
          complianceDate: create.complianceDate ?? null,
          openedDate: create.openedDate ?? null,
          lastUpdatedSource: create.lastUpdatedSource ?? null,
          latestSourceRecordId: create.latestSourceRecordId ?? null,
          activeFeedStatus: create.activeFeedStatus ?? 'HISTORICAL_BASELINE_ONLY',
          firstSeenInActiveFeedAt: create.firstSeenInActiveFeedAt ?? null,
          lastSeenInActiveFeedAt: create.lastSeenInActiveFeedAt ?? null,
          absentFromActiveFeedAt: create.absentFromActiveFeedAt ?? null,
          lastActiveSnapshotRunId: create.lastActiveSnapshotRunId ?? null,
        };
        cvByCase.set(created.caseNumber, created);
        cvById.set(created.id, created);
        return created;
      },
      updateMany: async ({ where, data }: any) => {
        if (
          faults?.failAbsenceUpdateMany?.active &&
          data?.activeFeedStatus === 'ABSENT_FROM_LATEST_ACTIVE'
        ) {
          throw new Error('Simulated DB failure during absence reconciliation');
        }
        cvUpdateManyCalls.push({ where, data });
        const ids = new Set<string>(where?.id?.in ?? []);
        let count = 0;
        for (const id of ids) {
          const row = cvById.get(id);
          if (row) {
            Object.assign(row, data);
            count++;
          }
        }
        return { count };
      },
    },
  } as unknown as PrismaClient;

  return { prisma, srByKey, srById, cvByCase, cvById, runs, cvUpsertCalls, cvUpdateManyCalls, srUpsertCalls };
}

/**
 * Builds an offline mock ArcGIS FeatureServer fetcher supporting layer metadata,
 * outStatistics envelope queries, returnCountOnly, and keyset `objectid > N` pagination.
 */
function createMockArcGisFetcher(params: {
  features: AccelaRawFeature[];
  lastEditDateMs?: number | null;
  reportedCountOverride?: number;
  serverCapOnPage?: Record<number, number>;
  injectDuplicateOnPage2?: AccelaRawFeature;
}) {
  const requestedUrls: string[] = [];
  let dataPageNum = 0;

  const fetchJson = async (url: string) => {
    requestedUrls.push(url);
    const parsed = new URL(url);

    // Layer metadata (?f=json without /query)
    if (!parsed.pathname.endsWith('/query')) {
      return params.lastEditDateMs
        ? { name: 'Code_Violations', editingInfo: { lastEditDate: params.lastEditDateMs } }
        : { name: 'Code_Violations' };
    }

    if (parsed.searchParams.get('outStatistics')) {
      const oids = params.features.map((f) => f.objectid).filter((n) => typeof n === 'number');
      return {
        features: [
          {
            attributes: {
              min_oid: oids.length ? Math.min(...oids) : null,
              max_oid: oids.length ? Math.max(...oids) : null,
              total: params.reportedCountOverride ?? params.features.length,
            },
          },
        ],
      };
    }

    if (parsed.searchParams.get('returnCountOnly') === 'true') {
      return { count: params.reportedCountOverride ?? params.features.length };
    }

    dataPageNum++;
    const where = parsed.searchParams.get('where') || '1=1';
    const limit = parseInt(parsed.searchParams.get('resultRecordCount') || '500', 10);

    let afterOid = 0;
    let maxOid = Number.POSITIVE_INFINITY;
    const gtMatch = where.match(/objectid\s*>\s*(\d+)/i);
    if (gtMatch) afterOid = parseInt(gtMatch[1], 10);
    const lteMatch = where.match(/objectid\s*<=\s*(\d+)/i);
    if (lteMatch) maxOid = parseInt(lteMatch[1], 10);

    const sorted = [...params.features]
      .filter((f) => f.objectid > afterOid && f.objectid <= maxOid)
      .sort((a, b) => a.objectid - b.objectid);

    const effectiveCap = params.serverCapOnPage?.[dataPageNum] ?? limit;
    let page = sorted.slice(0, effectiveCap);
    const exceededTransferLimit = sorted.length > page.length;

    if (dataPageNum === 2 && params.injectDuplicateOnPage2) {
      page = [params.injectDuplicateOnPage2, ...page];
    }

    return {
      features: page.map((attributes) => ({ attributes })),
      exceededTransferLimit,
    };
  };

  return { fetchJson, requestedUrls };
}

async function runHardeningTests() {
  console.log('========================================================================');
  console.log('  STAGE 17M: ACTIVE CODE-VIOLATION COLLECTOR HARDENING OFFLINE SUITE   ');
  console.log('========================================================================\n');

  let passed = 0;

  // -------------------------------------------------------------------------
  // Test 1: Content hashing & legacy in-place SourceRecord compatibility
  // -------------------------------------------------------------------------
  {
    const f = makeRawFeature({ permitnum: 'CASE-25-00100' });
    const h1 = computeAccelaContentHash(f);
    const h2 = computeAccelaContentHash({ ...f });
    assert.strictEqual(h1, h2);
    assert.strictEqual(h1.length, 16);

    const versionedId = buildVersionedAccelaSourceRecordId('CASE-25-00100', h1);
    assert.strictEqual(versionedId, `CASE-25-00100@${h1}`);
    assert.strictEqual(resolveExistingSourceContentHash({ sourceRecordId: versionedId }), h1);
    assert.strictEqual(
      resolveExistingSourceContentHash({ sourceRecordId: 'CASE-25-00100', rawPayloadJson: f }),
      h1,
      'Legacy in-place SourceRecord without @hash must resolve identical content hash from rawPayloadJson'
    );
    assert.strictEqual(deriveViolationSeverity(false, true), 'CRITICAL');
    assert.strictEqual(deriveViolationSeverity(true, false), 'HIGH');
    assert.strictEqual(deriveViolationSeverity(false, false), 'MEDIUM');

    passed++;
    console.log('✔ PASS 1: Deterministic content hashing, versioned IDs, legacy compatibility, and severity derivation verified');
  }

  // -------------------------------------------------------------------------
  // Test 2: Full lifecycle — new, changed, unchanged (legacy & versioned),
  //         historical-to-active, absent (no closure), reappearing (preserves firstSeen),
  //         immutable SourceRecord versioning, repeated import idempotency,
  //         property-link preservation, and non-fabricated publisher metadata
  // -------------------------------------------------------------------------
  {
    const oct28 = new Date('2026-10-28T00:31:29.220Z');
    const dec04 = new Date('2026-12-04T06:00:00.000Z');
    const dec05 = new Date('2026-12-05T06:00:00.000Z');
    const layerEditMs = 1785206656759; // 2026-07-28T02:44:16.759Z

    const unchangedRaw = makeRawFeature({
      objectid: 10,
      permitnum: 'CASE-25-UNCHANGED',
      pin: '754120000', // 9-digit -> restores leading zero -> prop-1
      vacant: 'No',
      demo_order: 'No',
    });
    const changedBeforeRaw = makeRawFeature({
      objectid: 20,
      permitnum: 'CASE-25-CHANGED',
      pin: '1601391658',
      vacant: 'No',
      demo_order: 'No',
    });
    const changedAfterRaw = makeRawFeature({
      objectid: 20,
      permitnum: 'CASE-25-CHANGED',
      pin: '9999999999', // unmatched incoming PIN -> must PRESERVE existing valid prop-2 link!
      vacant: 'Yes',
      demo_order: 'Yes', // flips severity MEDIUM -> CRITICAL
      lastupdated: 1796000000000,
    });
    const absentRaw = makeRawFeature({
      objectid: 30,
      permitnum: 'CASE-25-ABSENT',
      pin: '0421000000',
    });
    const histToActiveRaw = makeRawFeature({
      objectid: 40,
      permitnum: 'CASE-23-HIST2ACT',
      pin: '0754120000',
      globalid: '', // absent in active layer -> must preserve historical sourceGlobalId!
      compliance_date: undefined, // absent in active layer -> must preserve historical complianceDate!
    });
    const reappearingRaw = makeRawFeature({
      objectid: 50,
      permitnum: 'CASE-25-REAPPEAR',
      pin: '1601391658',
    });
    const brandNewRaw = makeRawFeature({
      objectid: 60,
      permitnum: 'CASE-26-NEW',
      pin: '754120000', // 9-digit leading-zero restoration
      vacant: 'Yes',
    });

    const reappearHash = computeAccelaContentHash(reappearingRaw);

    const db = createInMemoryAccelaDb({
      sourceRecords: [
        // Legacy in-place active SourceRecord (no @hash)
        {
          id: 'sr-legacy-unchanged',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: 'CASE-25-UNCHANGED',
          propertyId: 'prop-1',
          rawPayloadJson: unchangedRaw,
          ingestionRunId: 'run-prev',
          matchedStatus: 'MATCHED',
        },
        // Legacy in-place active SourceRecord for case that will change
        {
          id: 'sr-legacy-changed',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: 'CASE-25-CHANGED',
          propertyId: 'prop-2',
          rawPayloadJson: changedBeforeRaw,
          ingestionRunId: 'run-prev',
          matchedStatus: 'MATCHED',
        },
        // Active SourceRecord for case that will become ABSENT
        {
          id: 'sr-absent',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: 'CASE-25-ABSENT',
          propertyId: 'prop-3',
          rawPayloadJson: absentRaw,
          ingestionRunId: 'run-prev',
          matchedStatus: 'MATCHED',
        },
        // Historical baseline SourceRecord for case entering active feed
        {
          id: 'sr-hist-1',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          sourceRecordId: 'CASE-23-HIST2ACT',
          propertyId: 'prop-1',
          rawPayloadJson: { permitnum: 'CASE-23-HIST2ACT', statuscurrent: 'In Violation' },
          ingestionRunId: 'run-hist',
          matchedStatus: 'MATCHED',
        },
        // Historical-only case that must remain HISTORICAL_BASELINE_ONLY
        {
          id: 'sr-hist-only',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          sourceRecordId: 'CASE-22-HISTONLY',
          propertyId: 'prop-3',
          rawPayloadJson: { permitnum: 'CASE-22-HISTONLY', statuscurrent: 'In Violation' },
          ingestionRunId: 'run-hist',
          matchedStatus: 'MATCHED',
        },
        // Previously absent case (versioned snapshot) that will reappear with same content
        {
          id: 'sr-reappear-prev',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: `CASE-25-REAPPEAR@${reappearHash}`,
          propertyId: 'prop-2',
          rawPayloadJson: reappearingRaw,
          ingestionRunId: 'run-old',
          matchedStatus: 'MATCHED',
        },
      ],
      codeViolations: [
        {
          id: 'cv-unchanged',
          caseNumber: 'CASE-25-UNCHANGED',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceObjectId: 10,
          sourceGlobalId: null,
          sourcePin: '754120000',
          propertyId: 'prop-1',
          matchStatus: 'MATCHED_EXACT_PIN',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          severity: 'MEDIUM',
          isVacant: false,
          hasDemoOrder: false,
          complianceDate: null,
          openedDate: null,
          lastUpdatedSource: new Date(1785167148000),
          latestSourceRecordId: 'sr-legacy-unchanged',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          firstSeenInActiveFeedAt: oct28,
          lastSeenInActiveFeedAt: oct28,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: 'run-prev',
        },
        {
          id: 'cv-changed',
          caseNumber: 'CASE-25-CHANGED',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceObjectId: 20,
          sourceGlobalId: null,
          sourcePin: '1601391658',
          propertyId: 'prop-2',
          matchStatus: 'MATCHED_EXACT_PIN',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          severity: 'MEDIUM',
          isVacant: false,
          hasDemoOrder: false,
          complianceDate: null,
          openedDate: null,
          lastUpdatedSource: new Date(1785167148000),
          latestSourceRecordId: 'sr-legacy-changed',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          firstSeenInActiveFeedAt: oct28,
          lastSeenInActiveFeedAt: oct28,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: 'run-prev',
        },
        {
          id: 'cv-absent',
          caseNumber: 'CASE-25-ABSENT',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceObjectId: 30,
          sourceGlobalId: null,
          sourcePin: '0421000000',
          propertyId: 'prop-3',
          matchStatus: 'MATCHED_EXACT_PIN',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          severity: 'MEDIUM',
          isVacant: false,
          hasDemoOrder: false,
          complianceDate: null,
          openedDate: null,
          lastUpdatedSource: new Date(1785167148000),
          latestSourceRecordId: 'sr-absent',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          firstSeenInActiveFeedAt: oct28,
          lastSeenInActiveFeedAt: oct28,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: 'run-prev',
        },
        // Add 3 extra unchanged active cases so 1 absent / 6 prior present = 16.7% (< 25% guard)
        ...[1, 2, 3].map((k) => {
          const r = makeRawFeature({ objectid: 100 + k, permitnum: `CASE-25-STABLE-${k}`, pin: '0754120000' });
          return {
            id: `cv-stable-${k}`,
            caseNumber: `CASE-25-STABLE-${k}`,
            sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
            sourceObjectId: 100 + k,
            sourceGlobalId: null,
            sourcePin: '0754120000',
            propertyId: 'prop-1',
            matchStatus: 'MATCHED_EXACT_PIN',
            enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
            statusCurrent: 'In Violation',
            statusCurrentMapped: 'Active Violation',
            severity: 'MEDIUM',
            isVacant: false,
            hasDemoOrder: false,
            complianceDate: null,
            openedDate: null,
            lastUpdatedSource: new Date(1785167148000),
            latestSourceRecordId: `sr-stable-${k}`,
            activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED' as const,
            firstSeenInActiveFeedAt: oct28,
            lastSeenInActiveFeedAt: oct28,
            absentFromActiveFeedAt: null,
            lastActiveSnapshotRunId: 'run-prev',
          };
        }),
        {
          id: 'cv-hist2act',
          caseNumber: 'CASE-23-HIST2ACT',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          sourceObjectId: 999,
          sourceGlobalId: '{HIST-UUID-999}',
          sourcePin: '0754120000',
          propertyId: 'prop-1',
          matchStatus: 'MATCHED_EXACT_PIN',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          severity: 'MEDIUM',
          isVacant: false,
          hasDemoOrder: false,
          complianceDate: new Date('2023-12-01T00:00:00.000Z'),
          openedDate: new Date('2023-01-01T00:00:00.000Z'),
          lastUpdatedSource: new Date('2024-02-29T06:00:00.000Z'),
          latestSourceRecordId: 'sr-hist-1',
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          firstSeenInActiveFeedAt: null,
          lastSeenInActiveFeedAt: null,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: null,
        },
        {
          id: 'cv-hist-only',
          caseNumber: 'CASE-22-HISTONLY',
          sourceName: HISTORICAL_ACCELA_SOURCE,
          sourceObjectId: 888,
          sourceGlobalId: '{HIST-UUID-888}',
          sourcePin: '0421000000',
          propertyId: 'prop-3',
          matchStatus: 'MATCHED_EXACT_PIN',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          severity: 'MEDIUM',
          isVacant: false,
          hasDemoOrder: false,
          complianceDate: null,
          openedDate: new Date('2022-01-01T00:00:00.000Z'),
          lastUpdatedSource: new Date('2024-02-29T06:00:00.000Z'),
          latestSourceRecordId: 'sr-hist-only',
          activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
          firstSeenInActiveFeedAt: null,
          lastSeenInActiveFeedAt: null,
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: null,
        },
        {
          id: 'cv-reappear',
          caseNumber: 'CASE-25-REAPPEAR',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceObjectId: 50,
          sourceGlobalId: null,
          sourcePin: '1601391658',
          propertyId: 'prop-2',
          matchStatus: 'MATCHED_EXACT_PIN',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          severity: 'MEDIUM',
          isVacant: false,
          hasDemoOrder: false,
          complianceDate: null,
          openedDate: null,
          lastUpdatedSource: new Date(1785167148000),
          latestSourceRecordId: 'sr-reappear-prev',
          activeFeedStatus: 'ABSENT_FROM_LATEST_ACTIVE',
          firstSeenInActiveFeedAt: new Date('2026-09-01T00:00:00.000Z'),
          lastSeenInActiveFeedAt: new Date('2026-10-01T00:00:00.000Z'),
          absentFromActiveFeedAt: oct28,
          lastActiveSnapshotRunId: 'run-prev',
        },
      ],
    });

    // Seed matching SourceRecords for the 3 stable cases
    for (const k of [1, 2, 3]) {
      const r = makeRawFeature({ objectid: 100 + k, permitnum: `CASE-25-STABLE-${k}`, pin: '0754120000' });
      const sr: MemSourceRecord = {
        id: `sr-stable-${k}`,
        sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
        sourceRecordId: `CASE-25-STABLE-${k}`,
        propertyId: 'prop-1',
        rawPayloadJson: r,
        ingestionRunId: 'run-prev',
        matchedStatus: 'MATCHED',
      };
      db.srByKey.set(`${sr.sourceName}::${sr.sourceRecordId}`, sr);
      db.srById.set(sr.id, sr);
    }

    const upstreamSnapshot = [
      unchangedRaw,
      changedAfterRaw,
      histToActiveRaw,
      reappearingRaw,
      brandNewRaw,
      ...[1, 2, 3].map((k) =>
        makeRawFeature({ objectid: 100 + k, permitnum: `CASE-25-STABLE-${k}`, pin: '0754120000' })
      ),
    ];

    // Mock multi-page keyset fetch (batchSize=3, plus server cap on page 2 -> exceededTransferLimit=true)
    const mockFetch1 = createMockArcGisFetcher({
      features: upstreamSnapshot,
      lastEditDateMs: layerEditMs,
      serverCapOnPage: { 2: 2 },
    });
    const lockDry = createMockDirectLock(true);

    // 2a. Dry run must predict exact counts with ZERO DB writes
    const dryRes = await runAccelaCollector(
      {
        source: 'active',
        mode: 'full',
        dryRun: true,
        batchSize: 3,
        now: dec04,
        fetchJsonFn: mockFetch1.fetchJson,
        directLockPrisma: lockDry.client,
      },
      db.prisma
    );

    assert.strictEqual(dryRes.totalFetched, 8);
    assert.strictEqual(dryRes.totalInserted, 1); // CASE-26-NEW
    assert.strictEqual(dryRes.totalUpdated, 3); // CHANGED + HIST2ACT + REAPPEAR
    assert.strictEqual(dryRes.totalUnchanged, 4); // UNCHANGED + 3 STABLE
    assert.strictEqual(dryRes.historicalToActiveCount, 1);
    assert.strictEqual(dryRes.reappearedCount, 1);
    assert.strictEqual(dryRes.absentCount, 1); // CASE-25-ABSENT
    assert.strictEqual(dryRes.sourceSnapshotsCreated, 3); // NEW + CHANGED + HIST2ACT (0 for REAPPEAR same content, 0 for UNCHANGED!)
    assert.strictEqual(dryRes.fullSnapshotValidated, true);
    assert.strictEqual(dryRes.truncatedByMaxRecords, false);
    assert.strictEqual(dryRes.upstreamLayerLastEditAt, new Date(layerEditMs).toISOString());
    assert.strictEqual(dryRes.upstreamMaxCaseUpdatedAt, new Date(1796000000000).toISOString());
    assert.strictEqual(db.cvUpsertCalls.length, 0, 'Dry-run must perform 0 CodeViolation upserts');
    assert.strictEqual(db.cvUpdateManyCalls.length, 0, 'Dry-run must perform 0 updateMany calls');
    assert.strictEqual(db.srUpsertCalls.length, 0, 'Dry-run must perform 0 SourceRecord upserts');
    assert.strictEqual(db.runs.length, 0, 'Dry-run must create 0 IngestionRuns');

    // Verify deterministic keyset URLs used `orderByFields=objectid+ASC` and `objectid >`
    const dataUrls = mockFetch1.requestedUrls.filter((u) => u.includes('orderByFields'));
    assert(dataUrls.length >= 3, 'Must page across multiple batches respecting exceededTransferLimit');
    assert(dataUrls.every((u) => u.includes('orderByFields=objectid+ASC')));
    assert(dataUrls.slice(1).every((u) => u.includes('objectid+%3E+')));

    // 2b. Live run executes identical transitions & verifies all invariants
    const mockFetchLive1 = createMockArcGisFetcher({
      features: upstreamSnapshot,
      lastEditDateMs: layerEditMs,
    });
    const lockLive1 = createMockDirectLock(true);
    const liveRes1 = await runAccelaCollector(
      {
        source: 'active',
        mode: 'full',
        dryRun: false,
        batchSize: 4,
        now: dec04,
        fetchJsonFn: mockFetchLive1.fetchJson,
        directLockPrisma: lockLive1.client,
      },
      db.prisma
    );

    assert.deepStrictEqual(lockLive1.counts(), { locks: 1, unlocks: 1 });
    assert.strictEqual(liveRes1.totalInserted, 1);
    assert.strictEqual(liveRes1.totalUpdated, 3);
    assert.strictEqual(liveRes1.totalUnchanged, 4);
    assert.strictEqual(liveRes1.absentCount, 1);
    assert.strictEqual(liveRes1.reappearedCount, 1);
    assert.strictEqual(liveRes1.historicalToActiveCount, 1);
    assert.strictEqual(liveRes1.sourceSnapshotsCreated, 3);

    // Verify IngestionRun.statsJson persisted non-fabricated publisher timestamps
    const run1 = db.runs[0];
    assert.strictEqual(run1.status, 'SUCCESS');
    assert.strictEqual(run1.statsJson.upstreamLayerLastEditAt, new Date(layerEditMs).toISOString());
    assert.strictEqual(run1.statsJson.upstreamMaxCaseUpdatedAt, new Date(1796000000000).toISOString());

    // Verify NEW case: 10-digit leading-zero PIN matched + severity HIGH (vacant) + active timestamps
    const newCv = db.cvByCase.get('CASE-26-NEW')!;
    assert.strictEqual(newCv.propertyId, 'prop-1');
    assert.strictEqual(newCv.matchStatus, 'MATCHED_EXACT_PIN');
    assert.strictEqual(newCv.severity, 'HIGH');
    assert.strictEqual(newCv.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    assert.strictEqual(newCv.firstSeenInActiveFeedAt?.toISOString(), dec04.toISOString());
    assert.strictEqual(newCv.lastSeenInActiveFeedAt?.toISOString(), dec04.toISOString());
    assert.strictEqual(newCv.absentFromActiveFeedAt, null);

    // Verify CHANGED case: immutable new SourceRecord created while legacy sr-legacy-changed preserved,
    // severity synced to CRITICAL, existing valid prop-2 link PRESERVED despite unmatched incoming PIN!
    const changedCv = db.cvByCase.get('CASE-25-CHANGED')!;
    assert.strictEqual(changedCv.severity, 'CRITICAL');
    assert.strictEqual(changedCv.propertyId, 'prop-2', 'Valid property link must be preserved when incoming PIN is unmatched');
    assert.strictEqual(changedCv.matchStatus, 'MATCHED_EXACT_PIN');
    assert.strictEqual(changedCv.firstSeenInActiveFeedAt?.toISOString(), oct28.toISOString(), 'firstSeenInActiveFeedAt must be preserved');
    assert.strictEqual(changedCv.lastSeenInActiveFeedAt?.toISOString(), dec04.toISOString());
    assert.ok(db.srByKey.has(`${ACTIVE_CODE_VIOLATIONS_SOURCE}::CASE-25-CHANGED`), 'Legacy active SourceRecord must remain untouched');
    const newChangedHash = computeAccelaContentHash(changedAfterRaw);
    assert.ok(
      db.srByKey.has(`${ACTIVE_CODE_VIOLATIONS_SOURCE}::CASE-25-CHANGED@${newChangedHash}`),
      'New immutable versioned SourceRecord must be created'
    );

    // Verify HISTORICAL -> ACTIVE transition preserved historical SourceRecord & historical-only fields
    const hist2ActCv = db.cvByCase.get('CASE-23-HIST2ACT')!;
    assert.strictEqual(hist2ActCv.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    assert.strictEqual(hist2ActCv.firstSeenInActiveFeedAt?.toISOString(), dec04.toISOString());
    assert.strictEqual(hist2ActCv.sourceGlobalId, '{HIST-UUID-999}', 'Historical sourceGlobalId must be preserved');
    assert.strictEqual(hist2ActCv.complianceDate?.toISOString(), '2023-12-01T00:00:00.000Z', 'Historical complianceDate must be preserved');
    assert.ok(db.srByKey.has(`${HISTORICAL_ACCELA_SOURCE}::CASE-23-HIST2ACT`), 'Historical SourceRecord must remain intact');

    // Verify ABSENT case: marked ABSENT_FROM_LATEST_ACTIVE WITHOUT closing official status!
    const absentCv = db.cvByCase.get('CASE-25-ABSENT')!;
    assert.strictEqual(absentCv.activeFeedStatus, 'ABSENT_FROM_LATEST_ACTIVE');
    assert.strictEqual(absentCv.absentFromActiveFeedAt?.toISOString(), dec04.toISOString());
    assert.strictEqual(absentCv.enforcementStage, 'ACTIVE_CONFIRMED_VIOLATION', 'Disappearance must NOT close official enforcementStage');
    assert.strictEqual(absentCv.statusCurrentMapped, 'Active Violation', 'Disappearance must NOT overwrite official status');
    assert.strictEqual(absentCv.complianceDate, null);
    assert.strictEqual(absentCv.propertyId, 'prop-3');

    // Verify HISTORICAL_BASELINE_ONLY case remained untouched
    const histOnlyCv = db.cvByCase.get('CASE-22-HISTONLY')!;
    assert.strictEqual(histOnlyCv.activeFeedStatus, 'HISTORICAL_BASELINE_ONLY');
    assert.strictEqual(histOnlyCv.enforcementStage, 'ACTIVE_CONFIRMED_VIOLATION');
    assert.strictEqual(histOnlyCv.absentFromActiveFeedAt, null);

    // Verify REAPPEARING case returned to PRESENT_IN_ACTIVE_FEED, cleared absentFromActiveFeedAt,
    // preserved original September firstSeenInActiveFeedAt, and did NOT create a duplicate SourceRecord
    const reappearCv = db.cvByCase.get('CASE-25-REAPPEAR')!;
    assert.strictEqual(reappearCv.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    assert.strictEqual(reappearCv.firstSeenInActiveFeedAt?.toISOString(), '2026-09-01T00:00:00.000Z');
    assert.strictEqual(reappearCv.lastSeenInActiveFeedAt?.toISOString(), dec04.toISOString());
    assert.strictEqual(reappearCv.absentFromActiveFeedAt, null);
    assert.strictEqual(reappearCv.latestSourceRecordId, 'sr-reappear-prev');

    // 2c. Repeated live import of identical snapshot creates 0 duplicate SourceRecords & 0 row content upserts!
    const srCountBeforeRepeat = db.srByKey.size;
    db.cvUpsertCalls.length = 0;
    db.srUpsertCalls.length = 0;
    const mockFetchRepeat = createMockArcGisFetcher({
      features: upstreamSnapshot,
      lastEditDateMs: null, // test missing editingInfo -> must stay null (never fabricated!)
    });
    const lockLive2 = createMockDirectLock(true);
    const liveRes2 = await runAccelaCollector(
      {
        source: 'active',
        mode: 'full',
        dryRun: false,
        batchSize: 10,
        now: dec05,
        fetchJsonFn: mockFetchRepeat.fetchJson,
        directLockPrisma: lockLive2.client,
      },
      db.prisma
    );

    assert.strictEqual(liveRes2.totalInserted, 0);
    assert.strictEqual(liveRes2.totalUpdated, 0);
    assert.strictEqual(liveRes2.totalUnchanged, 8);
    assert.strictEqual(liveRes2.absentCount, 0);
    assert.strictEqual(liveRes2.reappearedCount, 0);
    assert.strictEqual(liveRes2.sourceSnapshotsCreated, 0);
    assert.strictEqual(db.srByKey.size, srCountBeforeRepeat, 'Repeated import must create 0 duplicate SourceRecords');
    assert.strictEqual(db.srUpsertCalls.length, 0);
    assert.strictEqual(db.cvUpsertCalls.length, 0, 'Repeated unchanged import must perform 0 CodeViolation content upserts');
    assert.strictEqual(liveRes2.upstreamLayerLastEditAt, null, 'Missing editingInfo.lastEditDate must stay null, never fabricated');

    passed++;
    console.log('✔ PASS 2: Full lifecycle (new/changed/unchanged/hist->active/absent/reappear), immutable versioning, idempotency, link preservation, and publisher metadata verified');
  }

  // -------------------------------------------------------------------------
  // Test 3: Snapshot integrity guards — empty, collapsed, incomplete pagination,
  //         explicit maxRecords truncation, duplicate identities, large absence
  // -------------------------------------------------------------------------
  {
    const seedTenPresent = () => {
      const features = Array.from({ length: 10 }, (_, idx) =>
        makeRawFeature({ objectid: idx + 1, permitnum: `CASE-25-G${idx + 1}`, pin: '0754120000' })
      );
      const db = createInMemoryAccelaDb({
        sourceRecords: features.map((f, idx) => ({
          id: `sr-g-${idx + 1}`,
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: f.permitnum,
          propertyId: 'prop-1',
          rawPayloadJson: f,
          ingestionRunId: 'run-prev',
          matchedStatus: 'MATCHED',
        })),
        codeViolations: features.map((f, idx) => ({
          id: `cv-g-${idx + 1}`,
          caseNumber: f.permitnum,
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceObjectId: f.objectid,
          sourceGlobalId: null,
          sourcePin: '0754120000',
          propertyId: 'prop-1',
          matchStatus: 'MATCHED_EXACT_PIN',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          severity: 'MEDIUM',
          isVacant: false,
          hasDemoOrder: false,
          complianceDate: null,
          openedDate: null,
          lastUpdatedSource: new Date(1785167148000),
          latestSourceRecordId: `sr-g-${idx + 1}`,
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          firstSeenInActiveFeedAt: new Date('2026-10-28T00:31:29.220Z'),
          lastSeenInActiveFeedAt: new Date('2026-10-28T00:31:29.220Z'),
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: 'run-prev',
        })),
      });
      return { db, features };
    };

    // 3a. Empty snapshot rejected
    {
      const { db } = seedTenPresent();
      const emptyFetch = createMockArcGisFetcher({ features: [] });
      await assert.rejects(
        () =>
          runAccelaCollector(
            { source: 'active', mode: 'full', dryRun: false, fetchJsonFn: emptyFetch.fetchJson, directLockPrisma: createMockDirectLock(true).client },
            db.prisma
          ),
        /SAFEGUARD ABORT: Active code violations snapshot is empty/
      );
      assert.strictEqual(db.cvByCase.get('CASE-25-G1')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    }

    // 3b. Collapsed snapshot (>50% drop: 10 -> 3) rejected
    {
      const { db, features } = seedTenPresent();
      const collapsedFetch = createMockArcGisFetcher({ features: features.slice(0, 3) });
      await assert.rejects(
        () =>
          runAccelaCollector(
            { source: 'active', mode: 'full', dryRun: false, fetchJsonFn: collapsedFetch.fetchJson, directLockPrisma: createMockDirectLock(true).client },
            db.prisma
          ),
        /SAFEGUARD ABORT: Active code violations snapshot collapsed/
      );
      assert.strictEqual(db.cvByCase.get('CASE-25-G10')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    }

    // 3c. Incomplete pagination (reported count 10, fetched only 8) rejected without reconciling absence
    {
      const { db, features } = seedTenPresent();
      const incompleteFetch = createMockArcGisFetcher({
        features: features.slice(0, 8),
        reportedCountOverride: 10,
      });
      await assert.rejects(
        () =>
          runAccelaCollector(
            { source: 'active', mode: 'full', dryRun: false, fetchJsonFn: incompleteFetch.fetchJson, directLockPrisma: createMockDirectLock(true).client },
            db.prisma
          ),
        /SAFEGUARD ABORT: Incomplete ArcGIS snapshot pagination/
      );
      assert.strictEqual(db.cvByCase.get('CASE-25-G10')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    }

    // 3d. Explicit maxRecords truncation never reconciles absence
    {
      const { db, features } = seedTenPresent();
      const fullFetch = createMockArcGisFetcher({ features });
      const truncRes = await runAccelaCollector(
        {
          source: 'active',
          mode: 'full',
          dryRun: false,
          maxRecords: 3,
          batchSize: 3,
          fetchJsonFn: fullFetch.fetchJson,
          directLockPrisma: createMockDirectLock(true).client,
        },
        db.prisma
      );
      assert.strictEqual(truncRes.truncatedByMaxRecords, true);
      assert.strictEqual(truncRes.fullSnapshotValidated, false);
      assert.strictEqual(truncRes.absentCount, 0);
      assert.strictEqual(db.cvByCase.get('CASE-25-G10')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    }

    // 3e. Duplicate objectid / contradictory caseNumber rejected
    {
      const { db, features } = seedTenPresent();
      const dupFetch = createMockArcGisFetcher({
        features,
        injectDuplicateOnPage2: features[0],
      });
      await assert.rejects(
        () =>
          runAccelaCollector(
            { source: 'active', mode: 'full', dryRun: true, batchSize: 5, fetchJsonFn: dupFetch.fetchJson, directLockPrisma: createMockDirectLock(true).client },
            db.prisma
          ),
        /SAFEGUARD ABORT: Duplicate ArcGIS objectid/
      );

      const dupCaseFeatures = [
        ...features.slice(0, 9),
        makeRawFeature({ objectid: 99, permitnum: 'CASE-25-G1', pin: '0754120000' }),
      ];
      const dupCaseFetch = createMockArcGisFetcher({ features: dupCaseFeatures });
      await assert.rejects(
        () =>
          runAccelaCollector(
            { source: 'active', mode: 'full', dryRun: true, batchSize: 10, fetchJsonFn: dupCaseFetch.fetchJson, directLockPrisma: createMockDirectLock(true).client },
            db.prisma
          ),
        /SAFEGUARD ABORT: Duplicate\/contradictory ArcGIS identity/
      );
    }

    // 3f. Unexpected large absence delta (>25%: 4 of 10 vanish) requires review override
    {
      const { db, features } = seedTenPresent();
      const sixFeatures = features.slice(0, 6); // 40% drop (passes 50% collapse guard, triggers 25% absence review guard!)
      const dropFetch = createMockArcGisFetcher({ features: sixFeatures });
      await assert.rejects(
        () =>
          runAccelaCollector(
            { source: 'active', mode: 'full', dryRun: false, fetchJsonFn: dropFetch.fetchJson, directLockPrisma: createMockDirectLock(true).client },
            db.prisma
          ),
        /SAFEGUARD ABORT: Unexpected large active-feed absence change/
      );
      assert.strictEqual(db.cvByCase.get('CASE-25-G10')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    }

    passed++;
    console.log('✔ PASS 3: Empty, collapsed, incomplete, truncated, duplicate-identity, and large-absence safeguards verified');
  }

  // -------------------------------------------------------------------------
  // Test 4: Advisory-lock contention & DEV-only branch enforcement
  // -------------------------------------------------------------------------
  {
    const db = createInMemoryAccelaDb();
    const contendedLock = createMockDirectLock(false);
    await assert.rejects(
      () =>
        runAccelaCollector(
          {
            source: 'active',
            mode: 'full',
            dryRun: false,
            directLockPrisma: contendedLock.client,
            fetchJsonFn: createMockArcGisFetcher({ features: [makeRawFeature()] }).fetchJson,
          },
          db.prisma
        ),
      /Concurrent job active/
    );
    assert.strictEqual(db.runs.length, 0, 'Lock contention must prevent IngestionRun creation');

    const validDevEnv = {
      NEON_DEV_ENDPOINT_ID: AUTHORIZED_NEON_DEV_ENDPOINT,
      DATABASE_URL: `postgresql://u:p@${AUTHORIZED_NEON_DEV_ENDPOINT}-pooler.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require`,
      DIRECT_URL: `postgresql://u:p@${AUTHORIZED_NEON_DEV_ENDPOINT}.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require`,
    };
    assert.strictEqual(verifyAuthorizedAccelaDevTarget(validDevEnv).valid, true);

    // Must reject protected backup endpoint ep-still-cherry-b42361rp
    assert.throws(
      () =>
        verifyAuthorizedAccelaDevTarget({
          ...validDevEnv,
          DATABASE_URL: 'postgresql://u:p@ep-still-cherry-b42361rp-pooler.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require',
        }),
      /DATABASE_URL|mismatch|Safety|Preflight/i
    );
    // Must reject Neon TEST branch
    assert.throws(
      () =>
        verifyAuthorizedAccelaDevTarget({
          NEON_DEV_ENDPOINT_ID: 'ep-round-night-b4nshsuz',
          DATABASE_URL: 'postgresql://u:p@ep-round-night-b4nshsuz-pooler.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require',
          DIRECT_URL: 'postgresql://u:p@ep-round-night-b4nshsuz.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require',
        }),
      /does not match authorized DEV endpoint/
    );
    // Must enforce dry-run default and require CONFIRM_DEV_LIVE for live mode
    assert.strictEqual(parseAccelaCliArgs(['--source', 'active', '--full'], {}).dryRun, true);
    assert.throws(
      () => parseAccelaCliArgs(['--source', 'active', '--full', '--execute-live'], {}),
      /SAFEGUARD ERROR: Live execution requires explicit confirmation/
    );
    assert.strictEqual(
      parseAccelaCliArgs(
        ['--source', 'active', '--full', '--execute-live', `--confirm-live=${REQUIRED_LIVE_CONFIRMATION_TOKEN}`],
        {}
      ).dryRun,
      false
    );

    passed++;
    console.log('✔ PASS 4: Shared advisory-lock contention, DEV-only endpoint guard, and live confirmation token verified');
  }

  // -------------------------------------------------------------------------
  // Test 5: Hash collision / contradictory SourceRecord snapshot identity
  // -------------------------------------------------------------------------
  {
    const incomingRaw = makeRawFeature({
      objectid: 501,
      permitnum: 'CASE-26-COLLIDE',
      vacant: 'No',
      demo_order: 'No',
    });
    const hash = computeAccelaContentHash(incomingRaw);
    const collidingSrId = buildVersionedAccelaSourceRecordId('CASE-26-COLLIDE', hash);
    const contradictoryStoredPayload = makeRawFeature({
      objectid: 501,
      permitnum: 'CASE-26-COLLIDE',
      vacant: 'Yes', // Different content claiming the exact same versioned ID!
      demo_order: 'Yes',
    });

    // 5a. Collision on existing latestSourceRecord (unchanged-path guard)
    const dbLatestCollide = createInMemoryAccelaDb({
      sourceRecords: [
        {
          id: 'sr-collide-1',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: collidingSrId,
          propertyId: 'prop-1',
          rawPayloadJson: contradictoryStoredPayload,
          ingestionRunId: 'run-old',
          matchedStatus: 'MATCHED',
        },
      ],
      codeViolations: [
        {
          id: 'cv-collide-1',
          caseNumber: 'CASE-26-COLLIDE',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceObjectId: 501,
          sourceGlobalId: null,
          sourcePin: '0754120000',
          propertyId: 'prop-1',
          matchStatus: 'MATCHED_EXACT_PIN',
          enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
          statusCurrent: 'In Violation',
          statusCurrentMapped: 'Active Violation',
          severity: 'MEDIUM',
          isVacant: false,
          hasDemoOrder: false,
          complianceDate: null,
          openedDate: null,
          lastUpdatedSource: new Date(1785167148000),
          latestSourceRecordId: 'sr-collide-1',
          activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
          firstSeenInActiveFeedAt: new Date('2026-10-28T00:31:29.220Z'),
          lastSeenInActiveFeedAt: new Date('2026-10-28T00:31:29.220Z'),
          absentFromActiveFeedAt: null,
          lastActiveSnapshotRunId: 'run-old',
        },
      ],
    });

    await assert.rejects(
      () =>
        runAccelaCollector(
          {
            source: 'active',
            mode: 'full',
            dryRun: false,
            fetchJsonFn: createMockArcGisFetcher({ features: [incomingRaw] }).fetchJson,
            directLockPrisma: createMockDirectLock(true).client,
          },
          dbLatestCollide.prisma
        ),
      /SAFEGUARD ABORT: Immutable SourceRecord hash collision or contradictory snapshot identity/
    );
    assert.strictEqual(dbLatestCollide.runs[0].status, 'FAILED');

    // 5b. Collision on brand-new case against pre-existing contradictory SourceRecord row
    const dbNewCollide = createInMemoryAccelaDb({
      sourceRecords: [
        {
          id: 'sr-collide-2',
          sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
          sourceRecordId: collidingSrId,
          propertyId: 'prop-1',
          rawPayloadJson: contradictoryStoredPayload,
          ingestionRunId: 'run-old',
          matchedStatus: 'MATCHED',
        },
      ],
      codeViolations: [],
    });

    await assert.rejects(
      () =>
        runAccelaCollector(
          {
            source: 'active',
            mode: 'full',
            dryRun: true, // caught even in dry-run via findUnique pre-check!
            fetchJsonFn: createMockArcGisFetcher({ features: [incomingRaw] }).fetchJson,
            directLockPrisma: createMockDirectLock(true).client,
          },
          dbNewCollide.prisma
        ),
      /SAFEGUARD ABORT: Immutable SourceRecord hash collision or contradictory snapshot identity/
    );

    passed++;
    console.log('✔ PASS 5: Immutable SourceRecord hash collision / contradictory snapshot identity fails closed');
  }

  // -------------------------------------------------------------------------
  // Test 6: Partial DB-write failure, failure immediately before absence
  //         reconciliation, failed absence reconciliation, and safe retry
  // -------------------------------------------------------------------------
  {
    const oct28 = new Date('2026-10-28T00:31:29.220Z');
    const dec04 = new Date('2026-12-04T08:00:00.000Z');
    const dec04Retry = new Date('2026-12-04T08:05:00.000Z');

    const buildFaultScenario = () => {
      // 5 existing present cases: 4 remain in upstream + 1 absent (20% < 25% guard) + 2 new cases
      const stableFeatures = [1, 2, 3, 4].map((k) =>
        makeRawFeature({ objectid: k, permitnum: `CASE-25-S${k}`, pin: '0754120000' })
      );
      const absentFeature = makeRawFeature({ objectid: 5, permitnum: 'CASE-25-VANISHED', pin: '0754120000' });
      const new1 = makeRawFeature({ objectid: 6, permitnum: 'CASE-26-NEW1', pin: '0754120000' });
      const new2 = makeRawFeature({ objectid: 7, permitnum: 'CASE-26-NEW2', pin: '1601391658' });

      const failUpsertCases = new Set<string>();
      const failAbsenceUpdateMany = { active: false };

      const db = createInMemoryAccelaDb(
        {
          sourceRecords: [...stableFeatures, absentFeature].map((f) => ({
            id: `sr-${f.permitnum}`,
            sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
            sourceRecordId: f.permitnum,
            propertyId: 'prop-1',
            rawPayloadJson: f,
            ingestionRunId: 'run-prev',
            matchedStatus: 'MATCHED',
          })),
          codeViolations: [...stableFeatures, absentFeature].map((f) => ({
            id: `cv-${f.permitnum}`,
            caseNumber: f.permitnum,
            sourceName: ACTIVE_CODE_VIOLATIONS_SOURCE,
            sourceObjectId: f.objectid,
            sourceGlobalId: null,
            sourcePin: '0754120000',
            propertyId: 'prop-1',
            matchStatus: 'MATCHED_EXACT_PIN',
            enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
            statusCurrent: 'In Violation',
            statusCurrentMapped: 'Active Violation',
            severity: 'MEDIUM',
            isVacant: false,
            hasDemoOrder: false,
            complianceDate: null,
            openedDate: null,
            lastUpdatedSource: new Date(1785167148000),
            latestSourceRecordId: `sr-${f.permitnum}`,
            activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
            firstSeenInActiveFeedAt: oct28,
            lastSeenInActiveFeedAt: oct28,
            absentFromActiveFeedAt: null,
            lastActiveSnapshotRunId: 'run-prev',
          })),
        },
        { failUpsertCases, failAbsenceUpdateMany }
      );

      const upstream = [...stableFeatures, new1, new2];
      return { db, upstream, failUpsertCases, failAbsenceUpdateMany };
    };

    // 6a. Partial DB-write failure on CASE-26-NEW2 -> run FAILED, absence NOT reconciled, safe retry converges
    {
      const { db, upstream, failUpsertCases } = buildFaultScenario();
      failUpsertCases.add('CASE-26-NEW2');

      await assert.rejects(
        () =>
          runAccelaCollector(
            {
              source: 'active',
              mode: 'full',
              dryRun: false,
              now: dec04,
              fetchJsonFn: createMockArcGisFetcher({ features: upstream }).fetchJson,
              directLockPrisma: createMockDirectLock(true).client,
            },
            db.prisma
          ),
        /Simulated partial DB-write failure on CASE-26-NEW2/
      );

      assert.strictEqual(db.runs[0].status, 'FAILED');
      assert.strictEqual(db.runs[0].statsJson.caseWritesCompleted, false);
      assert.strictEqual(db.runs[0].statsJson.absenceReconciled, false);
      assert.strictEqual(
        db.cvByCase.get('CASE-25-VANISHED')!.activeFeedStatus,
        'PRESENT_IN_ACTIVE_FEED',
        'Absence reconciliation must NOT run after a partial case-write failure'
      );

      // Safe retry: clears fault -> inserts only CASE-26-NEW2, skips CASE-26-NEW1 as unchanged, reconciles CASE-25-VANISHED!
      failUpsertCases.clear();
      const retryRes = await runAccelaCollector(
        {
          source: 'active',
          mode: 'full',
          dryRun: false,
          now: dec04Retry,
          fetchJsonFn: createMockArcGisFetcher({ features: upstream }).fetchJson,
          directLockPrisma: createMockDirectLock(true).client,
        },
        db.prisma
      );
      assert.strictEqual(retryRes.totalInserted, 1, 'Retry must insert only the previously failed case');
      assert.strictEqual(retryRes.totalUpdated, 0);
      assert.strictEqual(retryRes.totalUnchanged, 5);
      assert.strictEqual(retryRes.absentCount, 1);
      assert.strictEqual(retryRes.caseWritesCompleted, true);
      assert.strictEqual(retryRes.absenceReconciled, true);
      assert.strictEqual(db.runs[1].status, 'SUCCESS');
      assert.strictEqual(db.cvByCase.get('CASE-25-VANISHED')!.activeFeedStatus, 'ABSENT_FROM_LATEST_ACTIVE');
      assert.strictEqual(db.cvByCase.get('CASE-25-VANISHED')!.enforcementStage, 'ACTIVE_CONFIRMED_VIOLATION');
    }

    // 6b. Failure immediately before absence reconciliation -> run FAILED, 0 absent updates
    {
      const { db, upstream } = buildFaultScenario();
      await assert.rejects(
        () =>
          runAccelaCollector(
            {
              source: 'active',
              mode: 'full',
              dryRun: false,
              now: dec04,
              fetchJsonFn: createMockArcGisFetcher({ features: upstream }).fetchJson,
              directLockPrisma: createMockDirectLock(true).client,
              beforeAbsenceReconciliationHook: async () => {
                throw new Error('Simulated crash immediately before absence reconciliation');
              },
            },
            db.prisma
          ),
        /Simulated crash immediately before absence reconciliation/
      );
      assert.strictEqual(db.runs[0].status, 'FAILED');
      assert.strictEqual(db.runs[0].statsJson.caseWritesCompleted, true);
      assert.strictEqual(db.runs[0].statsJson.absenceReconciled, false);
      assert.strictEqual(db.cvByCase.get('CASE-25-VANISHED')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    }

    // 6c. Failure DURING absence reconciliation -> run FAILED, safe retry reconciles with 0 duplicate snapshots
    {
      const { db, upstream, failAbsenceUpdateMany } = buildFaultScenario();
      failAbsenceUpdateMany.active = true;

      await assert.rejects(
        () =>
          runAccelaCollector(
            {
              source: 'active',
              mode: 'full',
              dryRun: false,
              now: dec04,
              fetchJsonFn: createMockArcGisFetcher({ features: upstream }).fetchJson,
              directLockPrisma: createMockDirectLock(true).client,
            },
            db.prisma
          ),
        /Simulated DB failure during absence reconciliation/
      );
      assert.strictEqual(db.runs[0].status, 'FAILED');
      assert.strictEqual(db.runs[0].statsJson.absenceReconciled, false);
      assert.strictEqual(db.cvByCase.get('CASE-25-VANISHED')!.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');

      // Retry after absence DB fault clears
      failAbsenceUpdateMany.active = false;
      const srBefore = db.srByKey.size;
      const retryRes = await runAccelaCollector(
        {
          source: 'active',
          mode: 'full',
          dryRun: false,
          now: dec04Retry,
          fetchJsonFn: createMockArcGisFetcher({ features: upstream }).fetchJson,
          directLockPrisma: createMockDirectLock(true).client,
        },
        db.prisma
      );
      assert.strictEqual(retryRes.totalInserted, 0);
      assert.strictEqual(retryRes.totalUpdated, 0);
      assert.strictEqual(retryRes.totalUnchanged, 6);
      assert.strictEqual(retryRes.sourceSnapshotsCreated, 0);
      assert.strictEqual(db.srByKey.size, srBefore, 'Retry after absence failure must create 0 duplicate snapshots');
      assert.strictEqual(retryRes.absentCount, 1);
      assert.strictEqual(retryRes.absenceReconciled, true);
      assert.strictEqual(db.runs[1].status, 'SUCCESS');
      assert.strictEqual(db.cvByCase.get('CASE-25-VANISHED')!.activeFeedStatus, 'ABSENT_FROM_LATEST_ACTIVE');

      // Verify unchanged heartbeat updated lastSeenInActiveFeedAt to dec04Retry without rewriting content or firstSeenInActiveFeedAt
      const s1 = db.cvByCase.get('CASE-25-S1')!;
      assert.strictEqual(s1.firstSeenInActiveFeedAt?.toISOString(), oct28.toISOString());
      assert.strictEqual(s1.lastSeenInActiveFeedAt?.toISOString(), dec04Retry.toISOString());
      assert.strictEqual(s1.lastActiveSnapshotRunId, db.runs[1].id);
    }

    passed++;
    console.log('✔ PASS 6: Partial write failure, pre-absence crash, absence-write failure, safe retry convergence, and unchanged heartbeat verified');
  }

  console.log('\n========================================================================');
  console.log(`  ALL ${passed} STAGE 17M ACTIVE COLLECTOR HARDENING TESTS PASSED!`);
  console.log('========================================================================\n');
}

runHardeningTests().catch((err) => {
  console.error('Stage 17m hardening test failed:', err);
  process.exit(1);
});
