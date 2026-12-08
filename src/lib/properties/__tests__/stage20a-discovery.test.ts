import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Prisma } from '@prisma/client';
import {
  computeTenureCutoffDateIso,
  excludesZeroAssessedByDefault,
  parseAssessedValueBound,
  parseIsoCalendarDate,
  resolveEffectiveTransferBounds,
  sanitizeAuthoritativeZip,
  sanitizeOutOfStateStatus,
  sanitizeSchoolDistrictCode,
  sanitizeSortOption,
  sanitizeTenureYears,
} from '../discovery-constants';
import {
  buildActiveFilterChips,
  buildDiscoveryUrl,
  countActiveDrawerFilters,
} from '../filter-helpers';
import {
  buildPrismaWhere,
  buildPropertyNativeOrderBy,
  buildSnapshotSortSqlQueries,
  isPrismaMissingTableError,
  listEligibleProperties,
  loadLatestAssessmentSnapshotsForIdsSafe,
  RealPropertySummaryDTO,
  sanitizePagination,
} from '@/lib/repositories/property-repository';
import { PropertyTable } from '@/components/properties/PropertyTable';
import { summarizePropertyCodeEnforcement } from '@/lib/code-enforcement/freshness';

async function runTests() {
  console.log('--- STAGE 20A: INVESTOR PROPERTY DISCOVERY REGRESSION SUITE ---');

  // 1. Phase 1 Fix: buildPrismaWhere composes query + hasBuilding=true inside AND (never merging into a single OR)
  {
    const where = buildPrismaWhere({
      query: 'DODGE',
      hasBuilding: true,
      propertyType: 'RESIDENTIAL',
      codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
    });

    assert.equal(where.municipalJurisdiction, 'INSIDE_OMAHA', 'Omaha-only invariant must remain enforced');
    assert.equal(where.OR, undefined, 'Top-level where.OR must not be used when composing query + hasBuilding');
    assert.ok(Array.isArray(where.AND), 'Disjunctive filters must compose inside where.AND');

    const andList = where.AND as Prisma.PropertyWhereInput[];
    const queryClause = andList.find(
      (c) => Array.isArray(c.OR) && c.OR.some((branch: any) => branch.parcelId?.contains === 'DODGE')
    );
    const buildingClause = andList.find(
      (c) => Array.isArray(c.OR) && c.OR.some((branch: any) => branch.squareFeet?.gt === 0)
    );
    assert.ok(queryClause, 'Search query OR group must be isolated in where.AND');
    assert.ok(buildingClause, 'hasBuilding=true OR group must be isolated in where.AND');
    assert.notEqual(queryClause, buildingClause, 'Query and hasBuilding must be separate AND-joined clauses');
    assert.equal(where.propertyType, 'RESIDENTIAL');
    console.log('  ✔ PASS [1]: buildPrismaWhere composes query + hasBuilding=true strictly via AND without OR collision');
  }

  // 2. Assessed value bounds & $0 tax-exempt default exclusion policy
  {
    assert.equal(parseAssessedValueBound('0'), 0, 'Explicit $0 must parse as 0');
    assert.equal(parseAssessedValueBound('$150,000'), 150000);
    assert.equal(parseAssessedValueBound('-500'), undefined);
    assert.equal(parseAssessedValueBound('999999999999'), undefined);
    assert.equal(parseAssessedValueBound('not-a-number'), undefined);

    assert.equal(excludesZeroAssessedByDefault({ maxAssessedValue: 150000 }), true);
    assert.equal(excludesZeroAssessedByDefault({ minAssessedValue: 0, maxAssessedValue: 150000 }), false);
    assert.equal(excludesZeroAssessedByDefault({ minAssessedValue: 50000, maxAssessedValue: 150000 }), false);

    // Max only -> excludes $0 by default (gt: 0, lte: 150000)
    const whereMaxOnly = buildPrismaWhere({ maxAssessedValue: 150000 });
    const snapMaxOnly = (whereMaxOnly.AND as any[])[0].parcelAssessmentSnapshots.some;
    assert.equal(snapMaxOnly.isLatest, true);
    assert.deepEqual(snapMaxOnly.totalAssessedValue, { not: null, gt: 0, lte: 150000 });

    // Explicit min=0 + max=150000 -> includes $0 rolls (gte: 0, lte: 150000)
    const whereWithZero = buildPrismaWhere({ minAssessedValue: 0, maxAssessedValue: 150000 });
    const snapWithZero = (whereWithZero.AND as any[])[0].parcelAssessmentSnapshots.some;
    assert.deepEqual(snapWithZero.totalAssessedValue, { not: null, gte: 0, lte: 150000 });

    console.log('  ✔ PASS [2]: Assessed value bounds and $0 default-exclusion vs explicit min=0 policy verified');
  }

  // 3. ZIP code, school district, and out-of-state mailing validation
  {
    assert.equal(sanitizeAuthoritativeZip('68104'), '68104');
    assert.equal(sanitizeAuthoritativeZip(' 68132 '), '68132');
    assert.equal(sanitizeAuthoritativeZip('0'), undefined, 'Sentinel ZIP "0" rejected');
    assert.equal(sanitizeAuthoritativeZip('00000'), undefined, 'Sentinel ZIP "00000" rejected');
    assert.equal(sanitizeAuthoritativeZip('68000'), undefined, 'Sentinel ZIP "68000" rejected');
    assert.equal(sanitizeAuthoritativeZip('68104; DROP TABLE properties'), undefined);

    assert.equal(sanitizeSchoolDistrictCode('280001'), '280001');
    assert.equal(sanitizeSchoolDistrictCode('280017'), '280017');
    assert.equal(sanitizeSchoolDistrictCode('999999'), undefined);

    assert.equal(sanitizeOutOfStateStatus('OUT_OF_STATE'), 'OUT_OF_STATE');
    assert.equal(sanitizeOutOfStateStatus('IN_STATE'), 'IN_STATE');
    assert.equal(sanitizeOutOfStateStatus('UNKNOWN'), 'UNKNOWN');
    assert.equal(sanitizeOutOfStateStatus('INVALID'), undefined);

    const where = buildPrismaWhere({
      zip: '68104',
      schoolDistrictCode: '280001',
      outOfStateStatus: 'OUT_OF_STATE',
    });
    assert.equal(where.zip, '68104');
    assert.equal((where.ownershipRecords as any).some.outOfStateStatus, 'OUT_OF_STATE');
    assert.equal((where.AND as any[])[0].parcelAssessmentSnapshots.some.schoolDistrictCode, '280001');

    // IN_STATE must never conflate with UNKNOWN
    const whereInState = buildPrismaWhere({ outOfStateStatus: 'IN_STATE' });
    assert.equal((whereInState.ownershipRecords as any).some.outOfStateStatus, 'IN_STATE');
    assert.equal((whereInState.ownershipRecords as any).some.isOutOfState, undefined);
    console.log('  ✔ PASS [3]: ZIP sentinel rejection, school district allowlist, and outOfStateStatus precision verified');
  }

  // 4. Recorded transfer date & estimated ownership tenure guardrails
  {
    assert.equal(parseIsoCalendarDate('2024-02-29', '2026-12-07'), '2024-02-29');
    assert.equal(parseIsoCalendarDate('2024-02-31', '2026-12-07'), undefined, 'Impossible calendar date rejected');
    assert.equal(parseIsoCalendarDate('2052-11-17', '2026-12-07'), undefined, 'Future date rejected');
    assert.equal(parseIsoCalendarDate('1899-12-31', '2026-12-07'), undefined, 'Pre-1900 date rejected');

    assert.equal(computeTenureCutoffDateIso(10, '2026-12-07'), '2016-12-07');
    assert.equal(computeTenureCutoffDateIso(5, '2024-02-29'), '2019-02-28', 'Leap-day cutoff clamps cleanly');
    assert.equal(sanitizeTenureYears('15'), 15);
    assert.equal(sanitizeTenureYears('7'), undefined, 'Only curated presets accepted');

    // Composing tenure=10y (<=2016-12-07) with transferredBefore=2020-01-01 uses stricter 2016-12-07
    const resolved = resolveEffectiveTransferBounds({
      transferredAfter: '2000-01-01',
      transferredBefore: '2020-01-01',
      minTransferTenureYears: 10,
      referenceDateIso: '2026-12-07',
    });
    assert.equal(resolved.effectiveTransferredAfter, '2000-01-01');
    assert.equal(resolved.effectiveTransferredBefore, '2016-12-07');

    const whereTenure = buildPrismaWhere({
      minTransferTenureYears: 10,
      referenceDateIso: '2026-12-07',
    });
    const snapTenure = (whereTenure.AND as any[])[0].parcelAssessmentSnapshots.some;
    assert.equal(snapTenure.transferDateStatus, 'VALID', 'Must strictly require VALID transfer date');
    assert.equal(snapTenure.recordedTransferDate.not, null, 'Must strictly exclude NULL transfer dates');
    assert.equal(snapTenure.recordedTransferDate.lte.toISOString(), '2016-12-07T23:59:59.999Z');
    console.log('  ✔ PASS [4]: Transfer date validation and VALID-only tenure cutoff guardrails verified');
  }

  // 5. Parameterized SQL snapshot-sort builder (SQL injection proof, LEFT vs INNER JOIN, NULLS LAST, Omaha-only)
  {
    // Unfiltered sort uses LEFT JOIN so all 931 unmatched Omaha parcels remain accessible
    const unfiltered = buildSnapshotSortSqlQueries(undefined, 'assessed_desc', {
      skip: 0,
      pageSize: 25,
    });
    const unfilteredText = unfiltered.idsSql.strings.join('?');
    assert.ok(unfilteredText.includes('LEFT JOIN "parcel_assessment_snapshots"'), 'Unfiltered sort must LEFT JOIN snapshots');
    assert.ok(unfilteredText.includes(`p."municipalJurisdiction" = 'INSIDE_OMAHA'`), 'SQL path must enforce INSIDE_OMAHA');
    assert.ok(unfilteredText.includes('DESC NULLS LAST'), 'Sort must place NULL/unmatched last');
    assert.ok(unfilteredText.includes('p."parcelId" ASC, p."id" ASC'), 'Deterministic tie-breakers required');

    // Filtered sort upgrades to INNER JOIN and binds malicious query string safely as a parameter
    const evilInput = `'; DROP TABLE properties; --`;
    const filtered = buildSnapshotSortSqlQueries(
      {
        query: evilInput,
        schoolDistrictCode: '280001',
        maxAssessedValue: 200000,
        minTransferTenureYears: 10,
        outOfStateStatus: 'OUT_OF_STATE',
        referenceDateIso: '2026-12-07',
      },
      'transfer_asc',
      { skip: 25, pageSize: 25 }
    );
    const filteredText = filtered.idsSql.strings.join('?');
    assert.ok(filteredText.includes('INNER JOIN "parcel_assessment_snapshots"'), 'Snapshot filter upgrades to INNER JOIN');
    assert.ok(!filteredText.includes('DROP TABLE'), 'User input must NEVER be interpolated into SQL text');
    assert.ok(filtered.idsSql.values.includes(`%${evilInput}%`), 'Search pattern must be passed as bound SQL parameter');
    assert.ok(filteredText.includes(`s."transferDateStatus" = 'VALID'`), 'Transfer filter must enforce VALID in SQL');
    assert.ok(filteredText.includes('ASC NULLS LAST'), 'transfer_asc must place NULL/quarantined dates last');
    assert.ok(filteredText.includes('s."totalAssessedValue" > 0'), 'Max-only assessed must exclude $0 by default in SQL');

    // Property-native orderBy options
    assert.deepEqual(buildPropertyNativeOrderBy('year_built_desc')[0], {
      yearBuilt: { sort: 'desc', nulls: 'last' },
    });
    assert.deepEqual(buildPropertyNativeOrderBy('address_asc')[0], {
      hasAuthoritativeAddress: 'desc',
    });
    assert.equal(sanitizeSortOption('invalid_sort'), 'pin_asc');
    console.log('  ✔ PASS [5]: Parameterized SQL snapshot sorting, LEFT/INNER JOIN switching, and injection safety verified');
  }

  // 6. Strict P2021 / P2010+42P01 missing-table handling, error propagation, and zero N+1 batch hydration
  {
    const p2021 = new Prisma.PrismaClientKnownRequestError(
      'The table `public.parcel_assessment_snapshots` does not exist.',
      { code: 'P2021', clientVersion: '6.4.1' }
    );
    const p2010MissingTable = new Prisma.PrismaClientKnownRequestError(
      'Raw query failed. Code: `42P01`.',
      { code: 'P2010', clientVersion: '6.4.1', meta: { code: '42P01' } }
    );
    const p2010PermDenied = new Prisma.PrismaClientKnownRequestError(
      'Raw query failed on parcel_assessment_snapshots. Code: `42501`.',
      { code: 'P2010', clientVersion: '6.4.1', meta: { code: '42501' } }
    );
    const p2024Timeout = new Prisma.PrismaClientKnownRequestError(
      'Connection pool timeout querying parcel_assessment_snapshots.',
      { code: 'P2024', clientVersion: '6.4.1' }
    );

    assert.equal(isPrismaMissingTableError(p2021), true);
    assert.equal(isPrismaMissingTableError(p2010MissingTable), true);
    assert.equal(isPrismaMissingTableError(p2010PermDenied), false, 'Non-42P01 raw error must NOT be treated as missing table');
    assert.equal(isPrismaMissingTableError(p2024Timeout), false, 'P2024 mentioning table name must propagate');
    assert.equal(
      isPrismaMissingTableError(new Error('permission denied for table parcel_assessment_snapshots')),
      false
    );

    // Batched snapshot hydration: P2021 -> migrationPending=true; unrelated error -> throws
    const mockDbP2021: any = {
      parcelAssessmentSnapshot: { findMany: async () => { throw p2021; } },
    };
    const resMissing = await loadLatestAssessmentSnapshotsForIdsSafe(mockDbP2021, ['p1', 'p2']);
    assert.equal(resMissing.migrationPending, true);
    assert.equal(resMissing.byPropertyId.size, 0);

    const mockDbTimeout: any = {
      parcelAssessmentSnapshot: { findMany: async () => { throw p2024Timeout; } },
    };
    await assert.rejects(
      () => loadLatestAssessmentSnapshotsForIdsSafe(mockDbTimeout, ['p1']),
      (e: unknown) => e === p2024Timeout
    );

    // Zero N+1 verification: 25 properties trigger at most 1 parcelAssessmentSnapshot.findMany call
    let snapshotBatchCalls = 0;
    const sampleRows = Array.from({ length: 25 }, (_, i) => ({
      id: `prop-${i}`,
      parcelId: String(1000000000 + i),
      address: `${100 + i} DODGE ST`,
      hasAuthoritativeAddress: true,
      city: 'Omaha',
      state: 'NE',
      zip: '68104',
      propertyType: 'RESIDENTIAL',
      countyClass: 'R',
      dcaAccountType: 'Residential',
      yearBuilt: 1960 + i,
      squareFeet: 1500,
      lotSizeSqFt: BigInt(6000),
      condition: 'Average',
      quality: 'Average',
      latitude: 41.26,
      longitude: -95.95,
      municipalJurisdiction: 'INSIDE_OMAHA',
      assessorUrl: null,
      treasurerUrl: null,
      taxLienRecords: [],
      hotlineReports: [],
      codeViolations: [],
      ownershipRecords: [],
      sourceRecords: [],
    }));
    const mockBatchDb: any = {
      property: {
        count: async () => 25,
        findMany: async () => sampleRows,
      },
      ingestionRun: { findFirst: async () => null },
      parcelAssessmentSnapshot: {
        findMany: async () => {
          snapshotBatchCalls++;
          return [];
        },
      },
    };
    const listRes = await listEligibleProperties({}, { page: 1, pageSize: 25 }, mockBatchDb);
    assert.equal(listRes.properties.length, 25);
    assert.equal(snapshotBatchCalls, 1, 'Must execute exactly 1 batched snapshot query per page (zero N+1)');

    // Snapshot sort graceful fallback on unmigrated DB (P2010 + 42P01 -> degrades to pin_asc)
    const mockUnmigratedSortDb: any = {
      ...mockBatchDb,
      $queryRaw: async () => { throw p2010MissingTable; },
      parcelAssessmentSnapshot: { findMany: async () => { throw p2021; } },
    };
    const degraded = await listEligibleProperties(
      { sortBy: 'assessed_desc' },
      { page: 1, pageSize: 25 },
      mockUnmigratedSortDb
    );
    assert.equal(degraded.assessmentMigrationPending, true);
    assert.equal(degraded.properties.length, 25);

    // Unrelated raw error (P2010 + 42501 permission denied) MUST propagate
    const mockPermDeniedSortDb: any = {
      ...mockBatchDb,
      $queryRaw: async () => { throw p2010PermDenied; },
    };
    await assert.rejects(
      () => listEligibleProperties({ sortBy: 'assessed_desc' }, { page: 1, pageSize: 25 }, mockPermDeniedSortDb),
      (e: unknown) => e === p2010PermDenied
    );
    console.log('  ✔ PASS [6]: Strict P2021/42P01 fallback, unrelated error propagation, and zero N+1 hydration verified');
  }

  // 7. URL serialization, active chips, sort preservation, and pagination clamping
  {
    assert.deepEqual(sanitizePagination({ page: 9999999, pageSize: 500 }), {
      page: 10000,
      pageSize: 100,
      skip: 999900,
    });

    const url = buildDiscoveryUrl(
      {
        zip: '68104',
        schoolDistrict: '280001',
        maxAssessedValue: '150000',
        outOfStateStatus: 'OUT_OF_STATE',
        minTransferTenureYears: '10',
        sortBy: 'assessed_desc',
      },
      { page: 3 }
    );
    assert.ok(url.includes('zip=68104'));
    assert.ok(url.includes('schoolDistrict=280001'));
    assert.ok(url.includes('maxAssessedValue=150000'));
    assert.ok(url.includes('outOfStateStatus=OUT_OF_STATE'));
    assert.ok(url.includes('minTransferTenureYears=10'));
    assert.ok(url.includes('sortBy=assessed_desc'), 'sortBy must be preserved across pagination');
    assert.ok(url.includes('page=3'));

    // Default sort pin_asc is omitted cleanly
    const defaultSortUrl = buildDiscoveryUrl({ sortBy: 'assessed_desc' }, { sortBy: 'pin_asc' });
    assert.equal(defaultSortUrl, '/properties');

    const chipsMaxOnly = buildActiveFilterChips({
      zip: '68104',
      schoolDistrict: '280001',
      maxAssessedValue: '150000',
      outOfStateStatus: 'OUT_OF_STATE',
      minTransferTenureYears: '10',
      sortBy: 'assessed_desc',
    });
    assert.equal(chipsMaxOnly.length, 5, 'sortBy must not produce a filter chip');
    assert.ok(
      chipsMaxOnly.some((c) => c.label.includes('excl. $0')),
      'Max-only assessed chip must clearly indicate $0 exclusion'
    );
    assert.equal(countActiveDrawerFilters({ zip: '68104', sortBy: 'assessed_desc' }), 1);

    const chipsInclZero = buildActiveFilterChips({
      minAssessedValue: '0',
      maxAssessedValue: '150000',
    });
    assert.ok(
      chipsInclZero.some((c) => c.label.includes('incl. $0')),
      'Explicit min=0 chip must clearly indicate $0 inclusion'
    );
    console.log('  ✔ PASS [7]: URL state, sortBy pagination preservation, chips, and clamping verified');
  }

  // 8. PropertyTable SSR rendering guardrails (assessed != market, multi-parcel suppressed, $0 exempt, unmatched, dirty ZIP)
  {
    const baseSummary = (overrides: Partial<RealPropertySummaryDTO>): RealPropertySummaryDTO => ({
      id: 'p-1',
      parcelId: '0128810002',
      address: '653 DILLON DR',
      hasAuthoritativeAddress: true,
      city: 'Omaha',
      state: 'NE',
      zip: '68132',
      propertyType: 'RESIDENTIAL',
      countyClass: 'R',
      yearBuilt: 1928,
      squareFeet: 2200,
      lotSizeSqFt: 7500,
      condition: 'Good',
      quality: 'Good',
      latitude: 41.26,
      longitude: -95.98,
      municipalJurisdiction: 'INSIDE_OMAHA',
      assessorUrl: 'https://www.dcassessor.org/',
      treasurerUrl: 'https://www.dctreasurer.org/',
      hasTaxSaleRecord: false,
      hasPropertyConditionComplaint: false,
      codeEnforcementSummary: summarizePropertyCodeEnforcement([]),
      assessmentSummary: null,
      owner: {
        ownerName: 'GREEN JOHN T',
        ownerClassification: 'PROBABLE_INDIVIDUAL',
        isAbsentee: false,
        isCorporate: false,
        absenteeStatus: 'OWNER_OCCUPIED_ESTIMATED',
        corporateStatus: 'INDIVIDUAL',
        outOfStateStatus: 'IN_STATE',
        hasSeparateMailingAddress: false,
      },
      provenance: null,
      ...overrides,
    });

    const props: RealPropertySummaryDTO[] = [
      // Standard single-parcel
      baseSummary({
        id: 'p-std',
        assessmentSummary: {
          assessmentYear: 2026,
          totalAssessedValue: 490900,
          valuationState: 'ASSESSED_POSITIVE',
          schoolDistrictCode: '280001',
          schoolDistrictName: 'OMAHA PUBLIC SCHOOL DISTRICT',
          recordedTransferDate: '1994-04-01',
          transferDateStatus: 'VALID',
          recordedConsideration: 170000,
          considerationStatus: 'POSITIVE_SINGLE_PARCEL',
          isMultiParcelInstrument: false,
        },
      }),
      // Multi-parcel suppressed price + Tax-Exempt $0
      baseSummary({
        id: 'p-mp',
        parcelId: '0124440009',
        address: '6936 L ST',
        zip: '00000', // Dirty sentinel ZIP must be suppressed in render
        assessmentSummary: {
          assessmentYear: 2026,
          totalAssessedValue: 0,
          valuationState: 'ZERO_ASSESSED_OR_EXEMPT',
          schoolDistrictCode: '280054',
          schoolDistrictName: 'RALSTON PUBLIC SCHOOL DISTRICT',
          recordedTransferDate: '2004-03-30',
          transferDateStatus: 'VALID',
          recordedConsideration: null,
          considerationStatus: 'MULTI_PARCEL_COMBINED_UNALLOCATED',
          isMultiParcelInstrument: true,
        },
      }),
      // Unmatched parcel (one of the 931)
      baseSummary({
        id: 'p-unmatched',
        parcelId: '2008230300',
        address: '20220 HARNEY ST',
        assessmentSummary: null,
      }),
    ];

    const html = renderToStaticMarkup(React.createElement(PropertyTable, { properties: props }));
    assert.ok(html.includes('Assessed (Not Market)'), 'Table header must qualify assessed as not market value');
    assert.ok(!html.includes('Market Value'), 'Table must NEVER label assessed value as Market Value');
    assert.ok(html.includes('$490,900'), 'Positive assessed value rendered');
    assert.ok(html.includes('$170,000') && html.includes('rec. unverified'), 'Single-parcel consideration qualified');
    assert.ok(html.includes('$0 · Exempt'), 'Zero/exempt assessed badge rendered');
    assert.ok(html.includes('Multi-parcel (price suppressed)'), 'Multi-parcel per-parcel price suppressed');
    assert.ok(html.includes('Unmatched'), 'Unmatched parcel rendered honestly');
    assert.ok(html.includes('OPS') && html.includes('Ralston'), 'Official short school district badges rendered');
    assert.ok(!html.includes('00000'), 'Dirty sentinel ZIP 00000 must not be rendered');
    console.log('  ✔ PASS [8]: PropertyTable SSR rendering guardrails verified across all states');
  }

  console.log('\nSTAGE 20A INVESTOR DISCOVERY REGRESSION SUITE: ALL 8/8 CHECKS PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
