import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { UnauthenticatedError, type AuthenticatedUser } from '@/lib/auth';
import {
  CSV_CRLF,
  CSV_UTF8_BOM,
  buildUtcExportFilename,
  formatCsvCell,
  sanitizeCsvString,
  serializeToCsv,
} from '@/lib/export/csv';
import {
  PUBLIC_PROPERTY_CSV_COLUMNS,
  SAVED_PROPERTY_CSV_COLUMNS,
  serializePublicPropertiesToCsv,
} from '@/lib/export/property-csv';
import {
  handleExportPublicProperties,
  handleExportSavedProperties,
} from '@/lib/export/route-handlers';
import { parseDiscoveryFilterParams } from '@/lib/properties/discovery-query';
import type { RealPropertySummaryDTO } from '@/lib/repositories/property-repository';

interface MockPropertyRow {
  id: string;
  parcelId: string;
  address: string;
  hasAuthoritativeAddress: boolean;
  city: string;
  state: string;
  zip: string;
  propertyType: string;
  countyClass: string | null;
  dcaAccountType: string | null;
  yearBuilt: number | null;
  squareFeet: number | null;
  lotSizeSqFt: number | null;
  condition: string | null;
  quality: string | null;
  latitude: number | null;
  longitude: number | null;
  municipalJurisdiction: 'INSIDE_OMAHA' | 'OUTSIDE_OMAHA' | 'CROSSES_BOUNDARY';
  assessorUrl: string | null;
  treasurerUrl: string | null;
  taxLienRecords: Array<{ matchStatus: string }>;
  hotlineReports: Array<{
    id: string;
    requestId: string | null;
    reportCategory: string | null;
    problemType: string | null;
    matchAuditJson: Record<string, unknown> | null;
  }>;
  codeViolations: Array<Record<string, unknown>>;
  ownershipRecords: Array<{
    ownerName: string | null;
    mailingAddress: string | null;
    isAbsentee: boolean | null;
    isCorporate: boolean;
    absenteeStatus: string | null;
    corporateStatus: string | null;
    outOfStateStatus: string | null;
  }>;
  sourceRecords: Array<{
    sourceName: string;
    sourceRecordId: string;
    ingestedAt: Date;
  }>;
}

interface MockSnapshotRow {
  propertyId: string;
  assessmentYear: number;
  totalAssessedValue: number | null;
  valuationState: string;
  schoolDistrictCode: string | null;
  schoolDistrictName: string | null;
  recordedTransferDate: Date | null;
  transferDateStatus: string;
  recordedConsideration: number | null;
  considerationStatus: string;
  isMultiParcelInstrument: boolean;
  isLatest: boolean;
  assessmentEffectiveDate: Date;
  extractedAt: Date;
}

interface MockSavedRow {
  id: string;
  userId: string;
  propertyId: string;
  status: string;
  priority: string;
  createdAt: Date;
  updatedAt: Date;
}

interface MockNoteRow {
  id: string;
  userId: string;
  propertyId: string;
  content: string;
}

interface MockRateLimitRow {
  id: string;
  key: string;
  count: number;
  lastRequest: bigint;
}

function createInMemoryExportPrisma(seed?: {
  properties?: MockPropertyRow[];
  snapshots?: MockSnapshotRow[];
  saved?: MockSavedRow[];
  notes?: MockNoteRow[];
  simulateMissingSnapshotTable?: boolean;
  simulateDbFailure?: boolean;
}) {
  const properties = new Map<string, MockPropertyRow>(
    (seed?.properties ?? []).map((p) => [p.id, p])
  );
  const snapshots = [...(seed?.snapshots ?? [])];
  const saved = [...(seed?.saved ?? [])];
  const notes = [...(seed?.notes ?? [])];
  const rateLimits = new Map<string, MockRateLimitRow>();

  let noteGroupByCalled = false;
  let noteContentSelected = false;
  let propertyCountCalls = 0;
  let propertyFindManyCalls = 0;

  function matchesPropertyWhere(p: MockPropertyRow, where: any): boolean {
    if (!where) return true;
    if (where.municipalJurisdiction && p.municipalJurisdiction !== where.municipalJurisdiction) {
      return false;
    }
    if (where.id?.in && !where.id.in.includes(p.id)) {
      return false;
    }
    if (where.zip && p.zip !== where.zip) {
      return false;
    }
    if (where.propertyType && p.propertyType !== where.propertyType) {
      return false;
    }
    if (where.OR && Array.isArray(where.OR)) {
      const anyMatch = where.OR.some((clause: any) => {
        if (clause.address?.contains) {
          return p.address.toLowerCase().includes(clause.address.contains.toLowerCase());
        }
        if (clause.parcelId?.contains) {
          return p.parcelId.toLowerCase().includes(clause.parcelId.contains.toLowerCase());
        }
        if (clause.ownershipRecords?.some?.ownerName?.contains) {
          const q = clause.ownershipRecords.some.ownerName.contains.toLowerCase();
          return p.ownershipRecords.some((o) => (o.ownerName ?? '').toLowerCase().includes(q));
        }
        return false;
      });
      if (!anyMatch) return false;
    }
    if (where.AND && Array.isArray(where.AND)) {
      for (const sub of where.AND) {
        if (!matchesPropertyWhere(p, sub)) return false;
      }
    }
    return true;
  }

  function matchesSavedWhere(r: MockSavedRow, where: any): boolean {
    if (!where) return true;
    if (where.userId && r.userId !== where.userId) return false;
    if (where.status && r.status !== where.status) return false;
    if (where.priority && r.priority !== where.priority) return false;
    const prop = properties.get(r.propertyId);
    if (!prop) return false;
    if (where.property && !matchesPropertyWhere(prop, where.property)) return false;
    return true;
  }

  const db = {
    ingestionRun: {
      async findFirst() {
        return null;
      },
    },
    property: {
      async count({ where }: any) {
        if (seed?.simulateDbFailure) {
          throw new Error('Simulated PostgreSQL connection drop');
        }
        if (
          seed?.simulateMissingSnapshotTable &&
          JSON.stringify(where ?? {}).includes('parcelAssessmentSnapshots')
        ) {
          const err = new Error('Table parcel_assessment_snapshots does not exist') as Error & {
            code: string;
          };
          err.code = 'P2021';
          throw err;
        }
        propertyCountCalls += 1;
        return Array.from(properties.values()).filter((p) =>
          matchesPropertyWhere(p, where)
        ).length;
      },
      async findMany({ where, skip = 0, take, orderBy }: any) {
        if (seed?.simulateDbFailure) {
          throw new Error('Simulated PostgreSQL connection drop');
        }
        if (
          seed?.simulateMissingSnapshotTable &&
          JSON.stringify(where ?? {}).includes('parcelAssessmentSnapshots')
        ) {
          const err = new Error('Table parcel_assessment_snapshots does not exist') as Error & {
            code: string;
          };
          err.code = 'P2021';
          throw err;
        }
        propertyFindManyCalls += 1;
        let rows = Array.from(properties.values()).filter((p) =>
          matchesPropertyWhere(p, where)
        );
        if (Array.isArray(orderBy) && orderBy.length > 0) {
          const first = orderBy[0];
          if (first.parcelId) {
            rows.sort((a, b) => a.parcelId.localeCompare(b.parcelId));
          } else if (first.address) {
            const dir = first.address === 'desc' ? -1 : 1;
            rows.sort((a, b) => a.address.localeCompare(b.address) * dir);
          }
        }
        if (typeof take === 'number') {
          rows = rows.slice(skip, skip + take);
        }
        return rows;
      },
    },
    parcelAssessmentSnapshot: {
      async findMany({ where }: any) {
        if (seed?.simulateMissingSnapshotTable) {
          const err = new Error('Table parcel_assessment_snapshots does not exist') as Error & {
            code: string;
          };
          err.code = 'P2021';
          throw err;
        }
        const ids = new Set<string>(where?.propertyId?.in ?? []);
        return snapshots.filter(
          (s) => (!where?.isLatest || s.isLatest) && (ids.size === 0 || ids.has(s.propertyId))
        );
      },
    },
    savedProperty: {
      async count({ where }: any) {
        return saved.filter((r) => matchesSavedWhere(r, where)).length;
      },
      async findMany({ where, skip = 0, take, orderBy }: any) {
        let rows = saved.filter((r) => matchesSavedWhere(r, where));
        if (Array.isArray(orderBy) && orderBy[0]?.createdAt) {
          rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        } else {
          rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
        }
        if (typeof take === 'number') {
          rows = rows.slice(skip, skip + take);
        }
        return rows.map((r) => ({
          ...r,
          property: properties.get(r.propertyId)!,
        }));
      },
    },
    propertyNote: {
      async groupBy({ where }: any) {
        noteGroupByCalled = true;
        const ids = new Set<string>(where?.propertyId?.in ?? []);
        const counts = new Map<string, number>();
        for (const n of notes) {
          if (where?.userId && n.userId !== where.userId) continue;
          if (ids.size > 0 && !ids.has(n.propertyId)) continue;
          counts.set(n.propertyId, (counts.get(n.propertyId) ?? 0) + 1);
        }
        return Array.from(counts.entries()).map(([propertyId, count]) => ({
          propertyId,
          _count: { _all: count },
        }));
      },
      async findMany({ where, select }: any) {
        if (select?.content) {
          noteContentSelected = true;
        }
        const ids = new Set<string>(where?.propertyId?.in ?? []);
        return notes.filter(
          (n) =>
            (!where?.userId || n.userId === where.userId) &&
            (ids.size === 0 || ids.has(n.propertyId))
        );
      },
    },
    authRateLimit: {
      async findUnique({ where }: any) {
        return rateLimits.get(where.key) ?? null;
      },
      async create({ data }: any) {
        if (rateLimits.has(data.key)) {
          const err = new Error('Unique violation') as Error & { code: string };
          err.code = 'P2002';
          throw err;
        }
        const row: MockRateLimitRow = {
          id: `rl-${rateLimits.size + 1}`,
          key: data.key,
          count: data.count,
          lastRequest: data.lastRequest,
        };
        rateLimits.set(data.key, row);
        return row;
      },
      async updateMany({ where, data }: any) {
        const existing = rateLimits.get(where.key);
        if (!existing) return { count: 0 };
        if (where.lastRequest?.lte !== undefined && existing.lastRequest > where.lastRequest.lte) {
          return { count: 0 };
        }
        if (where.lastRequest?.gt !== undefined && existing.lastRequest <= where.lastRequest.gt) {
          return { count: 0 };
        }
        if (where.count?.lt !== undefined && existing.count >= where.count.lt) {
          return { count: 0 };
        }
        const nextCount =
          typeof data.count === 'number'
            ? data.count
            : existing.count + (data.count?.increment ?? 0);
        rateLimits.set(where.key, {
          ...existing,
          count: nextCount,
          lastRequest: data.lastRequest ?? existing.lastRequest,
        });
        return { count: 1 };
      },
    },
    $queryRaw: async (sqlObj: any) => {
      if (seed?.simulateMissingSnapshotTable) {
        const err = new Error('relation "parcel_assessment_snapshots" does not exist') as Error & {
          code: string;
          meta: { code: string };
        };
        err.code = 'P2010';
        err.meta = { code: '42P01' };
        throw err;
      }
      const sqlText = Array.isArray(sqlObj?.strings) ? sqlObj.strings.join('?') : '';
      const eligible = Array.from(properties.values()).filter(
        (p) => p.municipalJurisdiction === 'INSIDE_OMAHA'
      );
      if (sqlText.includes('COUNT(*)')) {
        return [{ total: BigInt(eligible.length) }];
      }
      // Snapshot assessed_desc sort
      const snapById = new Map(snapshots.map((s) => [s.propertyId, s]));
      const sorted = [...eligible].sort((a, b) => {
        const av = snapById.get(a.id)?.totalAssessedValue ?? -1;
        const bv = snapById.get(b.id)?.totalAssessedValue ?? -1;
        if (bv !== av) return bv - av;
        return a.parcelId.localeCompare(b.parcelId);
      });
      const limitVal =
        Array.isArray(sqlObj?.values) && typeof sqlObj.values[sqlObj.values.length - 2] === 'number'
          ? sqlObj.values[sqlObj.values.length - 2]
          : sorted.length;
      return sorted.slice(0, limitVal).map((p) => ({ id: p.id }));
    },
    _inspect: () => ({
      rateLimitKeys: Array.from(rateLimits.keys()),
      noteGroupByCalled,
      noteContentSelected,
      propertyCountCalls,
      propertyFindManyCalls,
    }),
  };

  return db as unknown as PrismaClient & {
    _inspect: () => {
      rateLimitKeys: string[];
      noteGroupByCalled: boolean;
      noteContentSelected: boolean;
      propertyCountCalls: number;
      propertyFindManyCalls: number;
    };
  };
}

function makeSampleProperty(overrides: Partial<MockPropertyRow> & { id: string; parcelId: string }): MockPropertyRow {
  return {
    address: '1234 DODGE ST',
    hasAuthoritativeAddress: true,
    city: 'OMAHA',
    state: 'NE',
    zip: '68102',
    propertyType: 'RESIDENTIAL',
    countyClass: 'R',
    dcaAccountType: 'Residential',
    yearBuilt: 1954,
    squareFeet: 1850,
    lotSizeSqFt: 6500,
    condition: 'Average',
    quality: 'Average',
    latitude: 41.2565,
    longitude: -95.9345,
    municipalJurisdiction: 'INSIDE_OMAHA',
    assessorUrl: 'https://douglascountyassessor.org/parcel/1',
    treasurerUrl: 'https://treasurer.org/parcel/1',
    taxLienRecords: [],
    hotlineReports: [],
    codeViolations: [],
    ownershipRecords: [
      {
        ownerName: 'OMAHA OWNER LLC',
        mailingAddress: '999 SECRET MAILING LN, DENVER, CO 80202',
        isAbsentee: true,
        isCorporate: true,
        absenteeStatus: 'LIKELY_ABSENTEE_ESTIMATED',
        corporateStatus: 'PROBABLE_CORPORATE_NAME',
        outOfStateStatus: 'OUT_OF_STATE',
      },
    ],
    sourceRecords: [
      {
        sourceName: 'DOUGLAS_COUNTY_GIS',
        sourceRecordId: 'INTERNAL-SRC-99999',
        ingestedAt: new Date('2026-11-01T00:00:00.000Z'),
      },
    ],
    ...overrides,
  };
}

const USER_A: AuthenticatedUser = {
  id: 'user-investor-a',
  email: 'investor-a@example.com',
  name: 'Investor A',
  role: 'INVESTOR',
  emailVerified: true,
};

const USER_B: AuthenticatedUser = {
  id: 'user-investor-b',
  email: 'investor-b@example.com',
  name: 'Investor B',
  role: 'INVESTOR',
  emailVerified: true,
};

async function runStage20b3ExportTests() {
  console.log('Running Stage 20b.3 CSV Export Security & Regression Suite...');
  let passed = 0;

  // 1. CSV serializer: BOM, CRLF, RFC 4180 quoting, leading-zero PIN, missing != 0, static headers
  {
    assert.equal(formatCsvCell(null), '');
    assert.equal(formatCsvCell(undefined), '');
    assert.equal(formatCsvCell(Number.NaN), '');
    assert.equal(formatCsvCell(0), '0');
    assert.equal(formatCsvCell(215000), '215000');
    assert.equal(formatCsvCell(true), 'true');
    assert.equal(formatCsvCell(false), 'false');
    assert.equal(formatCsvCell('0105440004'), '"0105440004"', 'Leading-zero PIN must be quoted plain text, not a formula');
    assert.doesNotMatch(formatCsvCell('0105440004'), /^"=/, 'Must never emit Excel formula for PIN');
    assert.equal(formatCsvCell('He said "Hi", Omaha\r\nLine 2'), '"He said ""Hi"", Omaha\nLine 2"');

    const csv = serializeToCsv(
      [
        { key: 'parcel_pin', value: (r: { pin: string; val: number | null }) => r.pin },
        { key: 'assessed_value_usd_not_market', value: (r: { pin: string; val: number | null }) => r.val },
      ],
      [{ pin: '0105440004', val: null }]
    );
    assert.ok(csv.startsWith(CSV_UTF8_BOM), 'CSV must prepend UTF-8 BOM');
    assert.ok(csv.includes(CSV_CRLF), 'CSV must use CRLF row endings');
    assert.equal(
      csv,
      `${CSV_UTF8_BOM}parcel_pin,assessed_value_usd_not_market${CSV_CRLF}"0105440004",${CSV_CRLF}`
    );

    assert.throws(
      () => serializeToCsv([{ key: '=BAD_HEADER', value: () => 'x' }], []),
      /Invalid static CSV column header key/
    );
    assert.equal(
      buildUtcExportFilename('dealbeacon-omaha-properties', new Date('2026-12-14T23:55:00Z')),
      'dealbeacon-omaha-properties-2026-12-14.csv'
    );
    assert.throws(
      () => buildUtcExportFilename('bad/../../name'),
      /Invalid CSV filename prefix/
    );
    passed++;
    console.log('  [PASS] 1. CSV serializer enforces BOM, CRLF, RFC 4180 quoting, plain leading-zero PIN & static headers');
  }

  // 2. Comprehensive spreadsheet formula injection neutralization
  {
    const adversarialPayloads = [
      "=CMD|' /C calc'!A0",
      '+2+3',
      '-2+3',
      '@SUM(1+1)',
      '   =HYPERLINK("http://evil.example","Click")',
      '\t=1+1',
      '\tRegular text with leading tab',
      '\r=1+1',
      '\n=1+1',
      '\u00A0=1+1',       // Non-breaking space + =
      '\u3000+1+1',       // Ideographic space + +
      '\u200B@SUM(A1)',   // Zero-width space + @
      '\uFEFF-1+1',       // Leading BOM + -
      '\uFF1D1+1',        // Fullwidth ＝
      '\uFF0B1+1',        // Fullwidth ＋
      '\uFF0D1+1',        // Fullwidth －
      '\uFF20SUM(1)',     // Fullwidth ＠
      ' \u0000\u0007=1+1', // Control chars stripped before formula detection
    ];

    for (const payload of adversarialPayloads) {
      const sanitized = sanitizeCsvString(payload);
      assert.ok(
        sanitized.startsWith("'"),
        `Formula payload must be neutralized with leading single quote: ${JSON.stringify(payload)} -> ${JSON.stringify(sanitized)}`
      );
      assert.doesNotMatch(
        sanitized,
        /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/,
        'Unsafe ASCII control chars must be stripped'
      );
      const cell = formatCsvCell(payload);
      assert.ok(cell.startsWith(`"'`) && cell.endsWith('"'));
    }

    // Benign text must NOT be altered with a spurious apostrophe
    assert.equal(sanitizeCsvString('1234 DODGE ST'), '1234 DODGE ST');
    assert.equal(sanitizeCsvString('OMAHA-NORTH LLC'), 'OMAHA-NORTH LLC');
    assert.equal(sanitizeCsvString('0105440004'), '0105440004');
    passed++;
    console.log('  [PASS] 2. Formula injection defense neutralizes ASCII/Unicode whitespace, control chars, tabs, fullwidth & DDE triggers');
  }

  // 3. Public CSV schema: provenance labels, $0/unmatched/sentinel ZIP, and excluded fields
  {
    const headerKeys = PUBLIC_PROPERTY_CSV_COLUMNS.map((c) => c.key);
    assert.ok(headerKeys.includes('assessed_value_usd_not_market'));
    assert.ok(!headerKeys.some((k) => k.includes('market_value')));
    assert.ok(!headerKeys.some((k) => k.includes('consideration')));
    assert.ok(!headerKeys.some((k) => k.includes('mailing_address')));
    assert.ok(!headerKeys.some((k) => k.includes('source_record_id')));

    const dtoZero: RealPropertySummaryDTO = {
      id: 'p-zero',
      parcelId: '0105440004',
      address: '20500 WEST MAPLE RD',
      hasAuthoritativeAddress: true,
      city: 'OMAHA',
      state: 'NE',
      zip: '00000', // sentinel -> must become blank!
      propertyType: 'TAX_EXEMPT',
      countyClass: 'E',
      yearBuilt: null,
      squareFeet: null,
      lotSizeSqFt: 45000,
      condition: null,
      quality: null,
      latitude: 41.29,
      longitude: -96.23,
      municipalJurisdiction: 'INSIDE_OMAHA',
      assessorUrl: 'https://assessor.example/0105440004',
      treasurerUrl: 'https://treasurer.example/0105440004',
      hasTaxSaleRecord: false,
      hasPropertyConditionComplaint: false,
      codeEnforcementSummary: {
        totalCases: 0,
        inLatestActiveFeedCount: 0,
        absentFromLatestActiveCount: 0,
        historicalUnconfirmedStageCount: 0,
        officiallyClosedCount: 0,
        otherHistoricalCount: 0,
        hasLatestActiveFeedCase: false,
        hasAbsentFromActiveFeedCase: false,
        hasHistoricalOnlyCase: false,
        hasHistoricalUnconfirmedOpenCase: false,
        hasLatestActiveFeedVacancy: false,
        hasHistoricalOrUnconfirmedVacancy: false,
        hasLatestActiveFeedDemoOrder: false,
        hasHistoricalOrUnconfirmedDemoOrder: false,
        latestPublisherUpdateAt: null,
        publisherLayerLastEditAt: null,
        publisherMaxCaseUpdatedAt: null,
        latestObservedInActiveFeedAt: null,
        publisherFreshnessState: 'UNKNOWN',
        daysSincePublisherUpdate: null,
        primaryBadge: null,
      },
      assessmentSummary: {
        assessmentYear: 2026,
        totalAssessedValue: 0,
        valuationState: 'ZERO_ASSESSED_OR_EXEMPT',
        schoolDistrictCode: '280010',
        schoolDistrictName: 'ELKHORN PUBLIC SCHOOL DISTRICT',
        recordedTransferDate: '1899-01-01',
        transferDateStatus: 'QUARANTINED_PRE_1900',
        recordedConsideration: 9999999, // MUST NOT APPEAR IN CSV
        considerationStatus: 'MULTI_PARCEL_COMBINED_UNALLOCATED',
        isMultiParcelInstrument: true,
      },
      owner: {
        ownerName: '=EVIL OWNER LLC',
        ownerClassification: 'PROBABLE_BUSINESS',
        isAbsentee: null,
        isCorporate: true,
        absenteeStatus: 'UNKNOWN',
        corporateStatus: 'PROBABLE_CORPORATE_NAME',
        outOfStateStatus: 'IN_STATE',
        hasSeparateMailingAddress: false,
      },
      provenance: {
        sourceName: 'DOUGLAS_COUNTY_GIS',
        sourceRecordId: 'INTERNAL-DO-NOT-EXPORT',
        ingestedAt: '2026-11-01T00:00:00.000Z',
      },
    };

    const dtoUnmatched: RealPropertySummaryDTO = {
      ...dtoZero,
      id: 'p-unmatched',
      parcelId: '0200000001',
      address: '',
      hasAuthoritativeAddress: false,
      zip: '68000', // sentinel -> blank
      assessmentSummary: null, // unmatched -> blank assessed value (NEVER 0) + UNMATCHED status
      owner: null,
    };

    const csv = serializePublicPropertiesToCsv([dtoZero, dtoUnmatched]);
    assert.ok(csv.includes('"\'=EVIL OWNER LLC"'), 'Malicious owner name must be formula-neutralized');
    assert.ok(csv.includes('2026,0,"ZERO_ASSESSED_OR_EXEMPT"'), '$0 exempt roll must export 0 + ZERO_ASSESSED_OR_EXEMPT');
    assert.ok(csv.includes(',,"UNMATCHED",'), 'Unmatched parcel must leave assessment year & value blank with UNMATCHED');
    assert.ok(csv.includes('"Address not assigned"'));
    assert.doesNotMatch(csv, /"00000"|"68000"/, 'Sentinel ZIPs must never be exported');
    assert.ok(csv.includes('"OMAHA","NE",,"Tax-Exempt"'), 'Sentinel ZIP columns must render blank');
    assert.doesNotMatch(csv, /1899-01-01/, 'Quarantined/invalid transfer dates must never be exported');
    assert.doesNotMatch(csv, /9999999/, 'Multi-parcel recorded consideration must never be exported');
    assert.doesNotMatch(csv, /INTERNAL-DO-NOT-EXPORT/, 'Internal sourceRecordId must never be exported');
    passed++;
    console.log('  [PASS] 3. Public CSV preserves $0 vs unmatched semantics, drops sentinel ZIPs/invalid dates, excludes consideration & internals');
  }

  // 4. Authentication required on both export endpoints (401 + private, no-store + JSON error)
  {
    const rejectUnauth = async (): Promise<AuthenticatedUser> => {
      throw new UnauthenticatedError();
    };
    const db = createInMemoryExportPrisma();

    for (const [label, handler, url] of [
      ['public', handleExportPublicProperties, 'http://localhost:3000/api/properties/export'],
      ['saved', handleExportSavedProperties, 'http://localhost:3000/api/saved/export'],
    ] as const) {
      const res = await handler(new Request(url), { db, requireUser: rejectUnauth });
      assert.equal(res.status, 401, `${label} export must return 401 when unauthenticated`);
      assert.match(res.headers.get('cache-control') ?? '', /private, no-store/i);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/i);
      const body = await res.json();
      assert.equal(body.code, 'UNAUTHENTICATED');
    }
    passed++;
    console.log('  [PASS] 4. Unauthenticated public and saved export requests fail closed with HTTP 401 JSON & no-store');
  }

  // 5. Strict validation: reject unsupported params, duplicate params, and out-of-range/malformed limits (no silent clamping)
  {
    const db = createInMemoryExportPrisma();
    const deps = { db, requireUser: async () => USER_A, referenceDateIso: '2026-12-14' };

    const badPublicUrls = [
      'http://localhost:3000/api/properties/export?page=2',
      'http://localhost:3000/api/properties/export?offset=100',
      'http://localhost:3000/api/properties/export?userId=user-investor-b',
      'http://localhost:3000/api/properties/export?ownerId=user-investor-b',
      'http://localhost:3000/api/properties/export?fields=parcel_pin',
      'http://localhost:3000/api/properties/export?includeNotes=true',
      'http://localhost:3000/api/properties/export?limit=0',
      'http://localhost:3000/api/properties/export?limit=-5',
      'http://localhost:3000/api/properties/export?limit=1001',
      'http://localhost:3000/api/properties/export?limit=10.5',
      'http://localhost:3000/api/properties/export?limit=abc',
      'http://localhost:3000/api/properties/export?limit=10&limit=500',
      'http://localhost:3000/api/properties/export?zip=00000',
      'http://localhost:3000/api/properties/export?schoolDistrict=999999',
      'http://localhost:3000/api/properties/export?sortBy=drop_table',
      'http://localhost:3000/api/properties/export?transferredAfter=2024-02-31',
      'http://localhost:3000/api/properties/export?minAssessedValue=300000&maxAssessedValue=100000',
      `http://localhost:3000/api/properties/export?query=${'a'.repeat(121)}`,
    ];

    for (const url of badPublicUrls) {
      const res = await handleExportPublicProperties(new Request(url), deps);
      assert.equal(res.status, 400, `Expected 400 for invalid public export URL: ${url}`);
      const json = await res.json();
      assert.equal(json.code, 'VALIDATION_ERROR');
    }

    const badSavedUrls = [
      'http://localhost:3000/api/saved/export?page=1',
      'http://localhost:3000/api/saved/export?pageSize=25',
      'http://localhost:3000/api/saved/export?offset=10',
      'http://localhost:3000/api/saved/export?userId=user-investor-b',
      'http://localhost:3000/api/saved/export?ownerId=user-investor-b',
      'http://localhost:3000/api/saved/export?fields=all',
      'http://localhost:3000/api/saved/export?includeNotes=true',
      'http://localhost:3000/api/saved/export?limit=0',
      'http://localhost:3000/api/saved/export?limit=501',
      'http://localhost:3000/api/saved/export?limit=bad',
      'http://localhost:3000/api/saved/export?status=INVALID_STAGE',
      'http://localhost:3000/api/saved/export?priority=CRITICAL',
      'http://localhost:3000/api/saved/export?status=NEW&status=FOLLOW_UP',
    ];

    for (const url of badSavedUrls) {
      const res = await handleExportSavedProperties(new Request(url), deps);
      assert.equal(res.status, 400, `Expected 400 for invalid saved export URL: ${url}`);
      const json = await res.json();
      assert.equal(json.code, 'VALIDATION_ERROR');
    }

    // Confirm no rate-limit tokens were burned by validation failures
    assert.equal(db._inspect().rateLimitKeys.length, 0);

    // Lenient directory parser preserves non-breaking warning behavior for /properties
    const lenient = parseDiscoveryFilterParams(
      { minAssessedValue: '300000', maxAssessedValue: '100000', zip: '00000' },
      { strict: false }
    );
    assert.equal(lenient.filters.zip, undefined);
    assert.equal(lenient.rangeWarnings.length, 1);
    passed++;
    console.log('  [PASS] 5. Strict query/limit validation rejects unsupported params, duplicates & out-of-range limits (no silent clamping)');
  }

  // 6. Public export: Omaha-only eligibility, truncation metadata, snapshot sorting, mailing address exclusion & atomic error on DB failure
  {
    const p1 = makeSampleProperty({ id: 'omaha-1', parcelId: '0100000001', address: '100 DODGE ST', zip: '68102' });
    const p2 = makeSampleProperty({ id: 'omaha-2', parcelId: '0100000002', address: '200 DODGE ST', zip: '68102' });
    const p3 = makeSampleProperty({ id: 'omaha-3', parcelId: '0100000003', address: '300 DODGE ST', zip: '68102' });
    const outside = makeSampleProperty({
      id: 'outside-1',
      parcelId: '9999999999',
      address: '100 RALSTON AVE',
      municipalJurisdiction: 'OUTSIDE_OMAHA',
    });

    const db = createInMemoryExportPrisma({
      properties: [p1, p2, p3, outside],
      snapshots: [
        {
          propertyId: 'omaha-1',
          assessmentYear: 2026,
          totalAssessedValue: 180000,
          valuationState: 'ASSESSED_POSITIVE',
          schoolDistrictCode: '280001',
          schoolDistrictName: 'OMAHA PUBLIC SCHOOL DISTRICT',
          recordedTransferDate: new Date('2021-05-15T00:00:00Z'),
          transferDateStatus: 'VALID',
          recordedConsideration: 250000,
          considerationStatus: 'VALID_POSITIVE',
          isMultiParcelInstrument: false,
          isLatest: true,
          assessmentEffectiveDate: new Date('2026-01-01T00:00:00Z'),
          extractedAt: new Date('2026-11-01T00:00:00Z'),
        },
        {
          propertyId: 'omaha-2',
          assessmentYear: 2026,
          totalAssessedValue: 420000,
          valuationState: 'ASSESSED_POSITIVE',
          schoolDistrictCode: '280001',
          schoolDistrictName: 'OMAHA PUBLIC SCHOOL DISTRICT',
          recordedTransferDate: new Date('2019-03-10T00:00:00Z'),
          transferDateStatus: 'VALID',
          recordedConsideration: 310000,
          considerationStatus: 'VALID_POSITIVE',
          isMultiParcelInstrument: false,
          isLatest: true,
          assessmentEffectiveDate: new Date('2026-01-01T00:00:00Z'),
          extractedAt: new Date('2026-11-01T00:00:00Z'),
        },
      ],
    });

    const fixedNow = Date.UTC(2026, 11, 14, 18, 0, 0);
    const res = await handleExportPublicProperties(
      new Request('http://localhost:3000/api/properties/export?sortBy=assessed_desc&limit=2'),
      { db, requireUser: async () => USER_A, nowMs: () => fixedNow }
    );

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(
      res.headers.get('content-disposition'),
      'attachment; filename="dealbeacon-omaha-properties-2026-12-14.csv"'
    );
    assert.match(res.headers.get('cache-control') ?? '', /private, no-store/i);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-export-row-count'), '2');
    assert.equal(res.headers.get('x-export-total-matches'), '3');
    assert.equal(res.headers.get('x-export-limit'), '2');
    assert.equal(res.headers.get('x-export-truncated'), 'true');

    const rawBytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(
      Array.from(rawBytes.slice(0, 3)),
      [0xef, 0xbb, 0xbf],
      'CSV HTTP response wire bytes must start with UTF-8 BOM (EF BB BF)'
    );
    const body = new TextDecoder('utf-8').decode(rawBytes);
    assert.doesNotMatch(body, /9999999999|RALSTON AVE/, 'OUTSIDE_OMAHA parcel must never appear');
    assert.doesNotMatch(body, /999 SECRET MAILING LN/, 'Raw owner mailing address must never appear');
    assert.doesNotMatch(body, /INTERNAL-SRC-99999/, 'Internal sourceRecordId must never appear');
    const lines = body.trim().split(CSV_CRLF);
    assert.equal(lines.length, 3, 'Header + 2 truncated rows');
    assert.ok(lines[1].startsWith('"0100000002"'), 'Highest assessed value (420k) must sort first');
    assert.ok(lines[2].startsWith('"0100000001"'), 'Second highest assessed value (180k) must sort second');

    // Failed DB query returns structured JSON 500, NEVER partial CSV
    const failingDb = createInMemoryExportPrisma({ simulateDbFailure: true });
    const errRes = await handleExportPublicProperties(
      new Request('http://localhost:3000/api/properties/export'),
      { db: failingDb, requireUser: async () => USER_A, nowMs: () => fixedNow }
    );
    assert.equal(errRes.status, 500);
    assert.match(errRes.headers.get('content-type') ?? '', /application\/json/i);
    const errBody = await errRes.json();
    assert.equal(errBody.code, 'INTERNAL_ERROR');
    passed++;
    console.log('  [PASS] 6. Public export enforces Omaha-only eligibility, truncation headers, snapshot sorting & atomic errors');
  }

  // 7. Saved export: strict cross-user isolation, note content excluded, note count isolated to userId & filter/sort parity
  {
    const pShared = makeSampleProperty({ id: 'omaha-shared', parcelId: '0100000010', address: '1010 FARNHAM ST' });
    const pOnlyB = makeSampleProperty({ id: 'omaha-b-only', parcelId: '0100000020', address: '2020 LEAVENWORTH ST' });
    const pOutside = makeSampleProperty({
      id: 'outside-saved',
      parcelId: '8888888888',
      address: '888 BELLEVUE BLVD',
      municipalJurisdiction: 'OUTSIDE_OMAHA',
    });

    const db = createInMemoryExportPrisma({
      properties: [pShared, pOnlyB, pOutside],
      snapshots: [
        {
          propertyId: 'omaha-shared',
          assessmentYear: 2026,
          totalAssessedValue: 275000,
          valuationState: 'ASSESSED_POSITIVE',
          schoolDistrictCode: '280001',
          schoolDistrictName: 'OMAHA PUBLIC SCHOOL DISTRICT',
          recordedTransferDate: null,
          transferDateStatus: 'MISSING',
          recordedConsideration: null,
          considerationStatus: 'UNAVAILABLE',
          isMultiParcelInstrument: false,
          isLatest: true,
          assessmentEffectiveDate: new Date('2026-01-01T00:00:00Z'),
          extractedAt: new Date('2026-11-01T00:00:00Z'),
        },
      ],
      saved: [
        {
          id: 'sp-a1',
          userId: USER_A.id,
          propertyId: 'omaha-shared',
          status: 'FOLLOW_UP',
          priority: 'HIGH',
          createdAt: new Date('2026-12-10T10:00:00Z'),
          updatedAt: new Date('2026-12-11T10:00:00Z'),
        },
        {
          id: 'sp-a-outside',
          userId: USER_A.id,
          propertyId: 'outside-saved',
          status: 'FOLLOW_UP',
          priority: 'HIGH',
          createdAt: new Date('2026-12-10T10:00:00Z'),
          updatedAt: new Date('2026-12-11T10:00:00Z'),
        },
        {
          id: 'sp-b1',
          userId: USER_B.id,
          propertyId: 'omaha-shared',
          status: 'CLOSED_DEAL',
          priority: 'URGENT',
          createdAt: new Date('2026-12-10T10:00:00Z'),
          updatedAt: new Date('2026-12-12T10:00:00Z'),
        },
        {
          id: 'sp-b2',
          userId: USER_B.id,
          propertyId: 'omaha-b-only',
          status: 'FOLLOW_UP',
          priority: 'HIGH',
          createdAt: new Date('2026-12-10T10:00:00Z'),
          updatedAt: new Date('2026-12-12T10:00:00Z'),
        },
      ],
      notes: [
        { id: 'n-a1', userId: USER_A.id, propertyId: 'omaha-shared', content: 'USER_A_PRIVATE_OFFER_NOTE_190K' },
        { id: 'n-b1', userId: USER_B.id, propertyId: 'omaha-shared', content: 'USER_B_SECRET_SELLER_PHONE_555' },
        { id: 'n-b2', userId: USER_B.id, propertyId: 'omaha-shared', content: 'USER_B_SECOND_SECRET_NOTE' },
        { id: 'n-b3', userId: USER_B.id, propertyId: 'omaha-shared', content: 'USER_B_THIRD_SECRET_NOTE' },
      ],
    });

    const fixedNow = Date.UTC(2026, 11, 14, 18, 0, 0);
    const res = await handleExportSavedProperties(
      new Request('http://localhost:3000/api/saved/export?status=FOLLOW_UP&sort=assessed_desc'),
      { db, requireUser: async () => USER_A, nowMs: () => fixedNow }
    );

    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get('content-disposition'),
      'attachment; filename="dealbeacon-saved-properties-2026-12-14.csv"'
    );
    assert.equal(res.headers.get('x-export-row-count'), '1');
    assert.equal(res.headers.get('x-export-total-matches'), '1');
    assert.equal(res.headers.get('x-export-truncated'), 'false');

    const savedBytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(
      Array.from(savedBytes.slice(0, 3)),
      [0xef, 0xbb, 0xbf],
      'Saved CSV HTTP response wire bytes must start with UTF-8 BOM (EF BB BF)'
    );
    const csv = new TextDecoder('utf-8').decode(savedBytes);
    const lines = csv.trim().split(CSV_CRLF);
    assert.equal(lines.length, 2, 'Header + User A single eligible row');
    assert.equal(
      lines[0],
      SAVED_PROPERTY_CSV_COLUMNS.map((c) => c.key).join(',')
    );
    assert.ok(lines[1].startsWith('"Follow Up","High","2026-12-10T10:00:00.000Z","2026-12-11T10:00:00.000Z",1,"0100000010"'));
    assert.doesNotMatch(csv, /USER_A_PRIVATE_OFFER_NOTE_190K/, 'Private note text must be excluded');
    assert.doesNotMatch(csv, /USER_B_SECRET/, 'Other user private note text must never leak');
    assert.doesNotMatch(csv, /2020 LEAVENWORTH ST|Closed Deal|user-investor-/, 'Other user rows and internal userIds must never leak');
    assert.doesNotMatch(csv, /8888888888|BELLEVUE BLVD/, 'OUTSIDE_OMAHA saved parcel must be filtered out');
    assert.equal(db._inspect().noteGroupByCalled, true, 'Must aggregate note counts via groupBy');
    assert.equal(db._inspect().noteContentSelected, false, 'Must never select PropertyNote.content');
    passed++;
    console.log('  [PASS] 7. Saved export isolates user rows & note counts, excludes note content & enforces Omaha-only eligibility');
  }

  // 8. Separate per-user PostgreSQL rate-limit namespaces (5/15m public, 10/15m saved) + user isolation
  {
    const db = createInMemoryExportPrisma({
      properties: [makeSampleProperty({ id: 'omaha-rl', parcelId: '0100000099' })],
    });
    const baseMs = Date.UTC(2026, 11, 14, 18, 0, 0);

    // Public export: 5 allowed, 6th -> 429
    for (let i = 1; i <= 5; i++) {
      const res = await handleExportPublicProperties(
        new Request('http://localhost:3000/api/properties/export'),
        { db, requireUser: async () => USER_A, nowMs: () => baseMs + i * 1000 }
      );
      assert.equal(res.status, 200, `Public export #${i} should succeed`);
    }
    const pubBlocked = await handleExportPublicProperties(
      new Request('http://localhost:3000/api/properties/export'),
      { db, requireUser: async () => USER_A, nowMs: () => baseMs + 6000 }
    );
    assert.equal(pubBlocked.status, 429, '6th public export in 15 min must be rate-limited');
    assert.ok(Number(pubBlocked.headers.get('retry-after')) > 0);
    assert.match(pubBlocked.headers.get('content-type') ?? '', /application\/json/i);

    // User B is unaffected by User A's public limit
    const pubUserB = await handleExportPublicProperties(
      new Request('http://localhost:3000/api/properties/export'),
      { db, requireUser: async () => USER_B, nowMs: () => baseMs + 7000 }
    );
    assert.equal(pubUserB.status, 200, 'Rate limits must be isolated per user');

    // User A's saved export uses its own namespace (`export:saved:`) and still allows 10 requests
    for (let i = 1; i <= 10; i++) {
      const res = await handleExportSavedProperties(
        new Request('http://localhost:3000/api/saved/export'),
        { db, requireUser: async () => USER_A, nowMs: () => baseMs + i * 1000 }
      );
      assert.equal(res.status, 200, `Saved export #${i} should succeed independently`);
    }
    const savedBlocked = await handleExportSavedProperties(
      new Request('http://localhost:3000/api/saved/export'),
      { db, requireUser: async () => USER_A, nowMs: () => baseMs + 11_000 }
    );
    assert.equal(savedBlocked.status, 429, '11th saved export in 15 min must be rate-limited');

    const keys = db._inspect().rateLimitKeys;
    assert.ok(keys.includes(`export:public:${USER_A.id}`), 'Expected separate export:public namespace');
    assert.ok(keys.includes(`export:saved:${USER_A.id}`), 'Expected separate export:saved namespace');

    // Window expiry resets cleanly
    const pubAfterWindow = await handleExportPublicProperties(
      new Request('http://localhost:3000/api/properties/export'),
      { db, requireUser: async () => USER_A, nowMs: () => baseMs + 16 * 60 * 1000 }
    );
    assert.equal(pubAfterWindow.status, 200, 'Public export rate limit must reset after 15-minute window');
    passed++;
    console.log('  [PASS] 8. Separate export rate-limit namespaces (5/15m public, 10/15m saved) isolate users & reset after window');
  }

  // 9. Strict P2021 unmigrated-environment fallback on public export
  {
    const dbMissing = createInMemoryExportPrisma({
      properties: [makeSampleProperty({ id: 'omaha-p2021', parcelId: '0100000111' })],
      simulateMissingSnapshotTable: true,
    });
    const res = await handleExportPublicProperties(
      new Request('http://localhost:3000/api/properties/export?sortBy=assessed_desc'),
      { db: dbMissing, requireUser: async () => USER_A }
    );
    assert.equal(res.status, 200, 'Snapshot sort must degrade gracefully to PIN order on P2021');
    assert.equal(res.headers.get('x-export-row-count'), '1');

    const resFiltered = await handleExportPublicProperties(
      new Request('http://localhost:3000/api/properties/export?minAssessedValue=100000'),
      { db: dbMissing, requireUser: async () => USER_A }
    );
    assert.equal(resFiltered.status, 200, 'Snapshot filter must return honest 0-row CSV on P2021');
    assert.equal(resFiltered.headers.get('x-export-row-count'), '0');
    passed++;
    console.log('  [PASS] 9. Public export preserves strict P2021 fallback for unmigrated environments');
  }

  console.log(`\nStage 20b.3 CSV Export Suite: ${passed}/9 passed.`);
}

runStage20b3ExportTests().catch((err) => {
  console.error('Stage 20b.3 CSV Export Suite FAILED:', err);
  process.exit(1);
});
