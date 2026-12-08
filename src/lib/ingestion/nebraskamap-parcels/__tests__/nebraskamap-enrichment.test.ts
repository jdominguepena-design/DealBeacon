import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Prisma } from '@prisma/client';
import { NEBRASKAMAP_PARCEL_CONFIG } from '../config';
import { buildDouglasCountyWhereClause } from '../client';
import {
  buildDouglasSnapshotIndices,
  buildOfficialInstrumentLookup,
  computeAssessmentSnapshotIdempotencyKey,
  normalizeAuthoritativeDouglasPin,
  normalizeNebraskaMapParcel,
} from '../normalize';
import {
  ConcurrentImportLockError,
  importNebraskaMapParcelEnrichment,
  planSnapshotPersistenceAction,
} from '../importer';
import type {
  NebraskaMapRawAttributes,
  PropertyAssessmentTransferDTO,
} from '../types';
import { AssessmentTransferCard } from '@/components/detail/AssessmentTransferCard';
import { loadLatestAssessmentSnapshotSafe } from '@/lib/repositories/property-repository';

const CAMA_2026_01_01 = Date.UTC(2026, 0, 1, 0, 0, 1);
const CAMA_2027_01_01 = Date.UTC(2027, 0, 1, 0, 0, 1);

function makeRaw(overrides: Partial<NebraskaMapRawAttributes> = {}): NebraskaMapRawAttributes {
  return {
    OBJECTID: 2078968,
    County_ID: '055',
    Parcel_ID: '0107520006',
    Total_Assessed_Value: 511100,
    Land_Value: 422200,
    Improvements_Value: 88900,
    Other_Impr_Value: 0,
    Ag_Land_Value: 0,
    RCN: 101193,
    Sales_Date: Date.UTC(2024, 2, 15),
    Sales_Value: 1550000,
    Sale_Useability: '',
    Source_Document: '2024016448',
    School_District: '280010',
    School_District_Name: 'ELKHORN PUBLIC SCHOOL DISTRICT',
    TAXDIST: '1001',
    Zoning: '05',
    Classification_Code: '010105010107',
    Neighborhood: '18',
    CAMAUpdate: CAMA_2026_01_01,
    ShapeUpdate: CAMA_2026_01_01,
    Parcel_URL:
      'https://beacon.schneidercorp.com/Application.aspx?App=DouglasCountyNE&PageTypeID=4&searchparcelid=01',
    State_PID: '055107520006',
    Ownership_Type: 'Unknown',
    ...overrides,
  };
}

function toDto(snap: NonNullable<ReturnType<typeof normalizeNebraskaMapParcel>['snapshot']>): PropertyAssessmentTransferDTO {
  return {
    snapshotId: 'snap-sample-1',
    sourceName: snap.sourceName,
    sourceLabel: NEBRASKAMAP_PARCEL_CONFIG.datasetTitle,
    sourceParcelId: snap.sourceParcelId,
    assessmentEffectiveDate: snap.assessmentEffectiveDateIso,
    shapeUpdateDate: snap.shapeUpdateDateIso,
    assessmentYear: snap.assessmentYear,
    sourcePublishedAt: null,
    extractedAt: snap.extractedAt.toISOString(),
    snapshotRevision: 1,
    historicalSnapshotCount: 1,
    sourceVersionKey: snap.sourceVersionKey,
    totalAssessedValue: snap.totalAssessedValue,
    landAssessedValue: snap.landAssessedValue,
    improvementsAssessedValue: snap.improvementsAssessedValue,
    otherImprovementsValue: snap.otherImprovementsValue,
    agLandValue: snap.agLandValue,
    replacementCostNew: snap.replacementCostNew,
    valuationState: snap.valuationState,
    valuationSumMatches: snap.valuationSumMatches,
    recordedTransferDate: snap.recordedTransferDateIso,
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
    dataQualityFlags: snap.dataQualityFlags,
    quarantineReason: snap.quarantineReason,
  };
}

async function runTests() {
  console.log('--- STAGE 19C.2: NEBRASKAMAP ENRICHMENT & GUARDRAIL UNIT TESTS ---');

  // 1. Strict Douglas County query filter & non-Douglas rejection
  {
    assert.equal(buildDouglasCountyWhereClause(0), "County_ID='055'");
    assert.equal(buildDouglasCountyWhereClause(2500), "County_ID='055' AND OBJECTID>2500");
    assert.throws(() => buildDouglasCountyWhereClause(0, '153'), /not authorized/i);

    const nonDouglas = normalizeNebraskaMapParcel(makeRaw({ County_ID: '153' }));
    assert.equal(nonDouglas.ok, false);
    assert.equal(nonDouglas.rejected?.reasonCode, 'REJECT_NON_DOUGLAS_COUNTY');
    console.log('  ✔ PASS [1]: Strict County_ID=055 filter and non-Douglas rejection verified');
  }

  // 2. Leading-zero 10-digit PIN preservation & invalid/blank rejection
  {
    assert.equal(normalizeAuthoritativeDouglasPin('0107520006'), '0107520006');
    assert.equal(normalizeAuthoritativeDouglasPin(' 0000123456 '), '0000123456');
    assert.equal(normalizeAuthoritativeDouglasPin(''), null);
    assert.equal(normalizeAuthoritativeDouglasPin('107520006'), null); // 9 digits rejected
    assert.equal(normalizeAuthoritativeDouglasPin('010752000A'), null); // non-numeric rejected

    const blankRes = normalizeNebraskaMapParcel(makeRaw({ Parcel_ID: '' }));
    assert.equal(blankRes.ok, false);
    assert.equal(blankRes.rejected?.reasonCode, 'REJECT_BLANK_PIN');

    const invalidRes = normalizeNebraskaMapParcel(makeRaw({ Parcel_ID: '12345' }));
    assert.equal(invalidRes.ok, false);
    assert.equal(invalidRes.rejected?.reasonCode, 'REJECT_INVALID_PIN_FORMAT');

    const okRes = normalizeNebraskaMapParcel(makeRaw({ Parcel_ID: '0107520006' }));
    assert.equal(okRes.ok, true);
    assert.equal(okRes.snapshot?.sourceParcelId, '0107520006');
    assert.equal('Parcel_URL' in (okRes.snapshot?.sanitizedSourcePayload ?? {}), false);
    assert.equal('State_PID' in (okRes.snapshot?.sanitizedSourcePayload ?? {}), false);
    console.log('  ✔ PASS [2]: Leading-zero PIN preservation, invalid PIN rejection, and Parcel_URL exclusion verified');
  }

  // 3. Duplicate source PIN detection fails closed
  {
    const rows = [
      makeRaw({ OBJECTID: 1, Parcel_ID: '0107520006' }),
      makeRaw({ OBJECTID: 2, Parcel_ID: '0107520006' }),
      makeRaw({ OBJECTID: 3, Parcel_ID: '0229410000' }),
    ];
    const { duplicatePins } = buildDouglasSnapshotIndices(rows);
    assert.equal(duplicatePins.has('0107520006'), true);
    assert.equal(duplicatePins.has('0229410000'), false);

    const dupOutcome = normalizeNebraskaMapParcel(rows[0], { duplicatePins });
    assert.equal(dupOutcome.ok, false);
    assert.equal(dupOutcome.rejected?.reasonCode, 'REJECT_DUPLICATE_SOURCE_PIN');
    console.log('  ✔ PASS [3]: Duplicate source PIN fails closed without guessing');
  }

  // 4. Financial guardrails: Total = Land + Impr, $0 exempt, $0 transfer, nominal <$100, armsLengthVerified=false
  {
    // Sum mismatch detection
    const mismatch = normalizeNebraskaMapParcel(
      makeRaw({ Total_Assessed_Value: 250000, Land_Value: 100000, Improvements_Value: 120000 })
    );
    assert.equal(mismatch.snapshot?.valuationSumMatches, false);
    assert.equal(mismatch.snapshot?.valuationSumDelta, 30000);
    assert.ok(mismatch.snapshot?.dataQualityFlags.includes('VALUATION_SUM_MISMATCH:30000'));

    // Zero assessed + tax-exempt class E
    const exempt = normalizeNebraskaMapParcel(
      makeRaw({
        Total_Assessed_Value: 0,
        Land_Value: 0,
        Improvements_Value: 0,
        RCN: 17268882,
        Sales_Date: null,
        Sales_Value: 0,
        Source_Document: '',
      }),
      { existingCountyClass: 'E' }
    );
    assert.equal(exempt.snapshot?.valuationState, 'ZERO_ASSESSED_OR_EXEMPT');
    assert.equal(exempt.snapshot?.totalAssessedValue, 0);
    assert.equal(exempt.snapshot?.replacementCostNew, 17268882);
    assert.ok(exempt.snapshot?.dataQualityFlags.includes('TAX_EXEMPT_COUNTY_CLASS_E'));
    assert.equal(exempt.snapshot?.considerationStatus, 'UNAVAILABLE');

    // $0 transfer never treated as $0 market sale
    const zeroSale = normalizeNebraskaMapParcel(
      makeRaw({ Sales_Date: Date.UTC(2018, 11, 13), Sales_Value: 0, Source_Document: '2018100536' })
    );
    assert.equal(zeroSale.snapshot?.recordedConsideration, null);
    assert.equal(zeroSale.snapshot?.considerationStatus, 'ZERO_OR_NON_MONETARY');
    assert.equal(zeroSale.snapshot?.armsLengthVerified, false);

    // Nominal <$100 transfer
    const nominal = normalizeNebraskaMapParcel(makeRaw({ Sales_Value: 10 }));
    assert.equal(nominal.snapshot?.recordedConsideration, 10);
    assert.equal(nominal.snapshot?.considerationStatus, 'NOMINAL_UNDER_100');
    console.log('  ✔ PASS [4]: Financial guardrails (sum math, zero-exempt, $0 non-monetary, nominal, unverified arm-length) verified');
  }

  // 5. Shared multi-parcel instrument NEVER attributes full price to an individual parcel
  {
    const rows = [
      makeRaw({ OBJECTID: 10, Parcel_ID: '0117270045', Source_Document: '2023002549', Sales_Value: 7999999.99 }),
      makeRaw({ OBJECTID: 11, Parcel_ID: '0117270046', Source_Document: '2023002549', Sales_Value: 7999999.99 }),
      makeRaw({ OBJECTID: 12, Parcel_ID: '0117270047', Source_Document: '2023002549', Sales_Value: 7999999.99 }),
    ];
    const { sharedInstrumentCounts } = buildDouglasSnapshotIndices(rows);
    const mp = normalizeNebraskaMapParcel(rows[0], { sharedInstrumentCounts });
    assert.equal(mp.ok, true);
    assert.equal(mp.snapshot?.isMultiParcelInstrument, true);
    assert.equal(mp.snapshot?.sharedInstrumentParcelCount, 3);
    assert.equal(mp.snapshot?.recordedConsideration, null, 'Per-parcel consideration MUST be null for shared instruments');
    assert.equal(mp.snapshot?.sharedInstrumentConsideration, 7999999.99);
    assert.equal(mp.snapshot?.considerationStatus, 'MULTI_PARCEL_COMBINED_UNALLOCATED');
    console.log('  ✔ PASS [5]: Multi-parcel shared instrument suppresses per-parcel price and retains unallocated reference');
  }

  // 6. Invalid, post-snapshot, future, pre-1900, and missing dates
  {
    const future2052 = normalizeNebraskaMapParcel(
      makeRaw({ Sales_Date: Date.UTC(2052, 10, 17), Sales_Value: 0, Source_Document: '2025093799' }),
      { referenceTodayIso: '2026-12-07' }
    );
    assert.equal(future2052.snapshot?.recordedTransferDate, null);
    assert.equal(future2052.snapshot?.rawRecordedTransferDate, '2052-11-17');
    assert.equal(future2052.snapshot?.transferDateStatus, 'QUARANTINED_FUTURE_OR_POST_SNAPSHOT');

    // Post-snapshot date (2026-11-25 > CAMAUpdate 2026-01-01 even when today is 2026-12-07)
    const postSnap2026 = normalizeNebraskaMapParcel(
      makeRaw({ Sales_Date: Date.UTC(2026, 10, 25), Sales_Value: 1200000, Source_Document: '2025097470' }),
      { referenceTodayIso: '2026-12-07' }
    );
    assert.equal(postSnap2026.snapshot?.recordedTransferDate, null);
    assert.equal(postSnap2026.snapshot?.rawRecordedTransferDate, '2026-11-25');
    assert.equal(postSnap2026.snapshot?.transferDateStatus, 'QUARANTINED_FUTURE_OR_POST_SNAPSHOT');

    const pre1900 = normalizeNebraskaMapParcel(makeRaw({ Sales_Date: Date.UTC(1888, 4, 1) }));
    assert.equal(pre1900.snapshot?.recordedTransferDate, null);
    assert.equal(pre1900.snapshot?.transferDateStatus, 'QUARANTINED_PRE_1900');

    const missingCama = normalizeNebraskaMapParcel(makeRaw({ CAMAUpdate: null }));
    assert.equal(missingCama.ok, false);
    assert.equal(missingCama.rejected?.reasonCode, 'REJECT_MISSING_EFFECTIVE_DATE');
    console.log('  ✔ PASS [6]: Future, post-snapshot, pre-1900, and missing-effective-date guardrails verified');
  }

  // 7. Tier 1 Official Document Lookup (never labels Verified Deed, never fabricates direct PDF URLs)
  {
    const modern = buildOfficialInstrumentLookup('2024016448');
    assert.equal(modern?.label, 'Recorded Instrument Reference');
    assert.equal(modern?.portalUrl, 'https://landmarkweb.douglascounty-ne.gov/LandmarkWeb/');
    assert.ok(!modern?.portalUrl.includes('2024016448'), 'Must never fabricate direct document PDF URLs');

    const legacy = buildOfficialInstrumentLookup('2057334');
    assert.equal(legacy?.format, 'LEGACY_NUMERIC_REF');
    assert.equal(
      legacy?.portalUrl,
      'https://landmarkweb.douglascounty-ne.gov/LandmarkWeb/Home/IndexBookSearch'
    );
    console.log('  ✔ PASS [7]: Tier 1 Recorded Instrument Reference lookup rules verified');
  }

  // 8. Append-only versioning, idempotency, and source-correction protection
  {
    const s2026v1 = normalizeNebraskaMapParcel(makeRaw({ Total_Assessed_Value: 511100 })) .snapshot!;
    const key1 = computeAssessmentSnapshotIdempotencyKey({
      sourceName: s2026v1.sourceName,
      propertyId: 'prop-1',
      sourceParcelId: s2026v1.sourceParcelId,
      assessmentEffectiveDateIso: s2026v1.assessmentEffectiveDateIso,
      contentSha256: s2026v1.contentSha256,
    });

    const actFirst = planSnapshotPersistenceAction('prop-1', s2026v1, []);
    assert.equal(actFirst.kind, 'INSERT_FIRST');

    const existingV1 = [
      {
        id: 'snap-v1',
        propertyId: 'prop-1',
        idempotencyKey: key1,
        assessmentEffectiveDate: s2026v1.assessmentEffectiveDate,
        snapshotRevision: 1,
        isLatest: true,
        contentSha256: s2026v1.contentSha256,
      },
    ];

    // Idempotent rerun -> UNCHANGED
    const actRerun = planSnapshotPersistenceAction('prop-1', s2026v1, existingV1);
    assert.equal(actRerun.kind, 'UNCHANGED');

    // Source correction for SAME effective date (2026-01-01) -> revision 2 superseding snap-v1
    const s2026v2 = normalizeNebraskaMapParcel(
      makeRaw({ Total_Assessed_Value: 525000, Improvements_Value: 102800 })
    ).snapshot!;
    const actCorrection = planSnapshotPersistenceAction('prop-1', s2026v2, existingV1);
    assert.equal(actCorrection.kind, 'INSERT_CORRECTION_REVISION');
    if (actCorrection.kind === 'INSERT_CORRECTION_REVISION') {
      assert.equal(actCorrection.nextRevision, 2);
      assert.equal(actCorrection.supersededSnapshotId, 'snap-v1');
    }

    // New annual effective date (2027-01-01) -> preserves 2026 history
    const s2027 = normalizeNebraskaMapParcel(
      makeRaw({ CAMAUpdate: CAMA_2027_01_01, Total_Assessed_Value: 540000, Improvements_Value: 117800 })
    ).snapshot!;
    const actNewYear = planSnapshotPersistenceAction('prop-1', s2027, existingV1);
    assert.equal(actNewYear.kind, 'INSERT_NEW_EFFECTIVE_DATE');
    if (actNewYear.kind === 'INSERT_NEW_EFFECTIVE_DATE') {
      assert.equal(actNewYear.supersededLatestSnapshotId, 'snap-v1');
    }
    console.log('  ✔ PASS [8]: Idempotent no-op, same-date source-correction revisioning, and multi-year history preservation verified');
  }

  // 9. Fail-closed live write authorization safeguard
  {
    const savedDb = process.env.DATABASE_URL;
    const savedDirect = process.env.DIRECT_URL;
    process.env.DATABASE_URL = 'postgresql://u:p@ep-restless-bonus-b4xv9ig1-pooler.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require';
    process.env.DIRECT_URL = 'postgresql://u:p@ep-restless-bonus-b4xv9ig1.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require';
    try {
      await assert.rejects(
        () => importNebraskaMapParcelEnrichment({} as any, { dryRun: false }),
        /explicit authorization required/i
      );
      await assert.rejects(
        () =>
          importNebraskaMapParcelEnrichment({} as any, {
            dryRun: false,
            executeLive: true,
            confirmLive: 'WRONG_TOKEN',
          }),
        /explicit authorization required/i
      );

      // Concurrent advisory lock contention fails closed cleanly
      const mockLockedPrisma: any = {
        property: { findMany: async () => [{ id: 'prop-1', parcelId: '0107520006', countyClass: 'R' }] },
        parcelAssessmentSnapshot: { findMany: async () => [] },
        $queryRawUnsafe: async () => [{ locked: false }],
      };
      await assert.rejects(
        () =>
          importNebraskaMapParcelEnrichment(mockLockedPrisma, {
            dryRun: false,
            executeLive: true,
            confirmLive: NEBRASKAMAP_PARCEL_CONFIG.liveWriteConfirmationToken,
            prefetchedFeatures: [{ attributes: makeRaw() }],
          }),
        (err: unknown) => err instanceof ConcurrentImportLockError
      );
    } finally {
      if (savedDb !== undefined) process.env.DATABASE_URL = savedDb;
      else delete process.env.DATABASE_URL;
      if (savedDirect !== undefined) process.env.DIRECT_URL = savedDirect;
      else delete process.env.DIRECT_URL;
    }
    console.log('  ✔ PASS [9]: Explicit live-write confirmation gate fails closed as expected');
  }

  // 10. Server-side React render verification of AssessmentTransferCard across representative states (0 DB writes)
  {
    // 10a. Standard residential
    const stdSnap = normalizeNebraskaMapParcel(makeRaw()).snapshot!;
    const stdHtml = renderToStaticMarkup(
      React.createElement(AssessmentTransferCard, {
        assessmentTransfer: toDto(stdSnap),
        availability: 'AVAILABLE',
        countyClass: 'R',
        referenceDateIso: '2026-12-07',
      })
    );
    assert.ok(stdHtml.includes('$511,100'), 'Total assessed value rendered');
    assert.ok(stdHtml.includes('$422,200'), 'Land assessed value rendered');
    assert.ok(stdHtml.includes('$88,900'), 'Improvements assessed value rendered');
    assert.ok(stdHtml.includes('$101,193'), 'RCN rendered');
    assert.ok(stdHtml.includes('ELKHORN PUBLIC SCHOOL DISTRICT'), 'School district rendered');
    assert.ok(stdHtml.includes('Recorded Instrument Reference'), 'Must label Recorded Instrument Reference');
    assert.ok(!stdHtml.includes('Verified Deed'), 'Must NEVER label Verified Deed');
    assert.ok(stdHtml.includes('Not Market Value'), 'Must qualify assessed values as not market value');
    assert.ok(stdHtml.includes('2024016448'), 'Instrument reference displayed');
    assert.ok(stdHtml.includes('landmarkweb.douglascounty-ne.gov'), 'Official LandmarkWeb link rendered');

    // 10b. Multi-parcel shared instrument suppresses per-parcel price
    const mpRows = [
      makeRaw({ OBJECTID: 1, Parcel_ID: '0117270045', Source_Document: '2023002549', Sales_Value: 7999999.99 }),
      makeRaw({ OBJECTID: 2, Parcel_ID: '0117270046', Source_Document: '2023002549', Sales_Value: 7999999.99 }),
    ];
    const mpSnap = normalizeNebraskaMapParcel(mpRows[0], buildDouglasSnapshotIndices(mpRows)).snapshot!;
    const mpHtml = renderToStaticMarkup(
      React.createElement(AssessmentTransferCard, {
        assessmentTransfer: toDto(mpSnap),
        availability: 'AVAILABLE',
        countyClass: 'C',
        referenceDateIso: '2026-12-07',
      })
    );
    assert.ok(mpHtml.includes('Per-parcel price suppressed'), 'Must suppress misleading per-parcel price');
    assert.ok(mpHtml.includes('not attributable to this parcel alone'), 'Must disclose unallocated combined price');

    // 10c. Zero-assessed Tax-Exempt + Quarantined future date + Stale snapshot notice
    const anomSnap = normalizeNebraskaMapParcel(
      makeRaw({
        Total_Assessed_Value: 0,
        Land_Value: 0,
        Improvements_Value: 0,
        RCN: 17268882,
        Sales_Date: Date.UTC(2052, 10, 17),
        Sales_Value: 0,
        Source_Document: '2025093799',
      }),
      { existingCountyClass: 'E', referenceTodayIso: '2026-12-07' }
    ).snapshot!;
    const anomHtml = renderToStaticMarkup(
      React.createElement(AssessmentTransferCard, {
        assessmentTransfer: toDto(anomSnap),
        availability: 'AVAILABLE',
        countyClass: 'E',
        referenceDateIso: '2027-06-01', // >400 days after 2026-01-01 triggers stale notice
      })
    );
    assert.ok(anomHtml.includes('Tax-Exempt Class E'), 'Tax-exempt zero-assessed badge rendered');
    assert.ok(anomHtml.includes('Source date quarantined'), 'Quarantined date disclosure rendered');
    assert.ok(anomHtml.includes('Non-monetary / $0 recorded transfer'), '$0 transfer guardrail rendered');
    assert.ok(anomHtml.includes('Older statutory snapshot'), 'Stale snapshot notice rendered');

    // 10d. Unmatched parcel state (never fabricates $0)
    const unmatchedHtml = renderToStaticMarkup(
      React.createElement(AssessmentTransferCard, {
        assessmentTransfer: null,
        availability: 'UNMATCHED_IN_SNAPSHOT',
        assessorUrl: 'https://www.dcassessor.org/',
      })
    );
    assert.ok(unmatchedHtml.includes('Unmatched in Statewide Snapshot'));
    assert.ok(!unmatchedHtml.includes('$0'));
    console.log('  ✔ PASS [10]: AssessmentTransferCard SSR UI rendering verified across all representative states');
  }

  // 11. Bulk INSERT_FIRST createMany fast path, 1:1 SourceRecord linkage, excludeParcelIds, and atomic conflict rejection
  {
    const savedDb = process.env.DATABASE_URL;
    const savedDirect = process.env.DIRECT_URL;
    process.env.DATABASE_URL = 'postgresql://u:p@ep-restless-bonus-b4xv9ig1-pooler.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require';
    process.env.DIRECT_URL = 'postgresql://u:p@ep-restless-bonus-b4xv9ig1.c-6.us-east-2.aws.neon.tech/dealbeacon?sslmode=require';
    try {
      const createdSources: any[] = [];
      const createdSnapshots: any[] = [];
      let unlocked = false;

      const mockBulkPrisma: any = {
        property: {
          findMany: async () => [
            { id: 'prop-a', parcelId: '0107520006', countyClass: 'R' },
            { id: 'prop-b', parcelId: '0108210030', countyClass: 'C' },
            { id: 'prop-c', parcelId: '0109790015', countyClass: 'R' },
          ],
        },
        parcelAssessmentSnapshot: {
          findMany: async () => [],
        },
        ingestionRun: {
          create: async () => ({ id: 'run-bulk-test' }),
          update: async () => ({ id: 'run-bulk-test' }),
        },
        $queryRawUnsafe: async (sql: string) => {
          if (sql.includes('pg_advisory_unlock')) unlocked = true;
          return [{ locked: true }];
        },
        $transaction: async (fn: any) => {
          const tx = {
            sourceRecord: {
              findMany: async () => [],
              createMany: async ({ data }: any) => {
                createdSources.push(...data);
                return { count: data.length };
              },
            },
            parcelAssessmentSnapshot: {
              createMany: async ({ data }: any) => {
                createdSnapshots.push(...data);
                return { count: data.length };
              },
            },
          };
          return fn(tx);
        },
      };

      const res = await importNebraskaMapParcelEnrichment(mockBulkPrisma, {
        dryRun: false,
        executeLive: true,
        confirmLive: NEBRASKAMAP_PARCEL_CONFIG.liveWriteConfirmationToken,
        excludeParcelIds: ['0109790015'],
        batchSize: 500,
        prefetchedFeatures: [
          { attributes: makeRaw({ OBJECTID: 101, Parcel_ID: '0107520006', Source_Document: '2024016448' }) },
          { attributes: makeRaw({ OBJECTID: 102, Parcel_ID: '0108210030', Source_Document: '2024016449' }) },
          { attributes: makeRaw({ OBJECTID: 103, Parcel_ID: '0109790015', Source_Document: '2024016450' }) },
        ],
      });

      assert.equal(res.stats.appliedInserts, 2);
      assert.equal(res.stats.appliedBulkInserts, 2);
      assert.equal(createdSources.length, 2);
      assert.equal(createdSnapshots.length, 2);
      assert.equal(unlocked, true, 'Advisory lock must be released in finally');
      assert.equal(res.stats.batchTelemetry.length, 1);
      assert.equal(res.stats.batchTelemetry[0].bulkInsertFirstCount, 2);

      // Every snapshot points to its exact SourceRecord ID for the same propertyId
      const srcById = new Map(createdSources.map((s) => [s.id, s]));
      for (const snap of createdSnapshots) {
        const linkedSrc = srcById.get(snap.latestSourceRecordId);
        assert.ok(linkedSrc, 'Every bulk snapshot must link to an exact SourceRecord ID');
        assert.equal(linkedSrc.propertyId, snap.propertyId);
      }

      // Cross-property SourceRecord conflict inside bulk transaction fails closed with 0 inserts
      let leakedSources = 0;
      const mockConflictPrisma: any = {
        ...mockBulkPrisma,
        $transaction: async (fn: any) => {
          const tx = {
            sourceRecord: {
              findMany: async () => [
                {
                  id: 'existing-src-1',
                  sourceRecordId: createdSources[0].sourceRecordId,
                  propertyId: 'different-property-id',
                },
              ],
              createMany: async ({ data }: any) => {
                leakedSources += data.length;
                return { count: data.length };
              },
            },
            parcelAssessmentSnapshot: {
              createMany: async () => ({ count: 0 }),
            },
          };
          return fn(tx);
        },
      };

      await assert.rejects(
        () =>
          importNebraskaMapParcelEnrichment(mockConflictPrisma, {
            dryRun: false,
            executeLive: true,
            confirmLive: NEBRASKAMAP_PARCEL_CONFIG.liveWriteConfirmationToken,
            prefetchedFeatures: [{ attributes: makeRaw({ OBJECTID: 101, Parcel_ID: '0107520006' }) }],
          }),
        /Integrity conflict/i
      );
      assert.equal(leakedSources, 0, 'Conflict must abort before writing any SourceRecord');
    } finally {
      if (savedDb !== undefined) process.env.DATABASE_URL = savedDb;
      else delete process.env.DATABASE_URL;
      if (savedDirect !== undefined) process.env.DIRECT_URL = savedDirect;
      else delete process.env.DIRECT_URL;
    }
    console.log('  ✔ PASS [11]: Bulk INSERT_FIRST createMany fast path, 1:1 provenance linking, excludeParcelIds, and conflict abort verified');
  }

  // 12. loadLatestAssessmentSnapshotSafe strictly maps Prisma P2021 to MIGRATION_PENDING and propagates unrelated DB errors
  {
    const makeP2021Error = () =>
      new Prisma.PrismaClientKnownRequestError(
        'The table `public.parcel_assessment_snapshots` does not exist in the current database.',
        { code: 'P2021', clientVersion: '6.4.1', meta: { table: 'public.parcel_assessment_snapshots' } }
      );

    // 12a. Genuine Prisma P2021 on findFirst -> MIGRATION_PENDING
    const mockMissingTableOnFindFirst: any = {
      parcelAssessmentSnapshot: {
        findFirst: async () => {
          throw makeP2021Error();
        },
        count: async () => 0,
      },
    };
    const resFindFirst = await loadLatestAssessmentSnapshotSafe(mockMissingTableOnFindFirst, 'prop-1');
    assert.deepEqual(resFindFirst, {
      assessmentTransfer: null,
      assessmentSnapshotStatus: 'MIGRATION_PENDING',
    });

    // 12b. Genuine Prisma P2021 on count -> MIGRATION_PENDING
    const mockMissingTableOnCount: any = {
      parcelAssessmentSnapshot: {
        findFirst: async () => null,
        count: async () => {
          throw makeP2021Error();
        },
      },
    };
    const resCount = await loadLatestAssessmentSnapshotSafe(mockMissingTableOnCount, 'prop-1');
    assert.deepEqual(resCount, {
      assessmentTransfer: null,
      assessmentSnapshotStatus: 'MIGRATION_PENDING',
    });

    // 12c. Table exists with no matching snapshot -> UNMATCHED_IN_SNAPSHOT
    const mockEmptyTable: any = {
      parcelAssessmentSnapshot: {
        findFirst: async () => null,
        count: async () => 0,
      },
    };
    const resEmpty = await loadLatestAssessmentSnapshotSafe(mockEmptyTable, 'prop-1');
    assert.deepEqual(resEmpty, {
      assessmentTransfer: null,
      assessmentSnapshotStatus: 'UNMATCHED_IN_SNAPSHOT',
    });

    // 12d. Unrelated Prisma errors mentioning `parcel_assessment_snapshots` MUST propagate (never masked)
    const unrelatedErrors: Error[] = [
      new Prisma.PrismaClientKnownRequestError(
        'Timed out fetching a new connection from the connection pool while querying parcel_assessment_snapshots.',
        { code: 'P2024', clientVersion: '6.4.1' }
      ),
      new Prisma.PrismaClientKnownRequestError(
        'The column `parcel_assessment_snapshots.schoolDistrictName` does not exist in the current database.',
        { code: 'P2022', clientVersion: '6.4.1' }
      ),
      new Prisma.PrismaClientKnownRequestError(
        'Can\'t reach database server while reading parcel_assessment_snapshots.',
        { code: 'P1001', clientVersion: '6.4.1' }
      ),
      new Error('permission denied for table parcel_assessment_snapshots'),
    ];

    for (const dbErr of unrelatedErrors) {
      const mockFailingDb: any = {
        parcelAssessmentSnapshot: {
          findFirst: async () => {
            throw dbErr;
          },
          count: async () => 0,
        },
      };
      await assert.rejects(
        () => loadLatestAssessmentSnapshotSafe(mockFailingDb, 'prop-1'),
        (thrown: unknown) => thrown === dbErr,
        `Unrelated DB error "${dbErr.message}" must propagate without being misclassified as MIGRATION_PENDING`
      );
    }

    console.log('  ✔ PASS [12]: loadLatestAssessmentSnapshotSafe restricts MIGRATION_PENDING strictly to Prisma P2021 and propagates unrelated DB errors');
  }

  console.log('\nSTAGE 19C.2 / 19C.4 / 19C.6 NEBRASKAMAP ENRICHMENT TESTS: ALL 12/12 CHECKS PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
