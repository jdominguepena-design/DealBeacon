import assert from 'node:assert/strict';
import {
  buildCompleteLegalDescription,
  evaluateAbsenteeStatus,
  extractAuthoritativeGisAttributes,
  normalizeDouglasParcel,
  normalizeOwnerMailingAddress,
  parseStructuredStreetAddress,
} from '../normalize';
import { DOUGLAS_PARCEL_CONFIG } from '../config';
import { DouglasParcelFeature } from '../types';
import { reconcileConfirmedSourceRecordLinkage } from '../../../matching/source-record-linkage';

async function runTests() {
  console.log('--- STAGE 19B: DOUGLAS COUNTY GIS ACCURACY & ENRICHMENT TESTS ---');

  // 1. Config allowlist includes LEGAL2-4, TAX_DIST, SEC_TWN_RN, BLDG_NUMB
  {
    const fields = new Set<string>(DOUGLAS_PARCEL_CONFIG.outFields);
    for (const required of ['ADDRESS1', 'ADDRESS2', 'LEGAL1', 'LEGAL2', 'LEGAL3', 'LEGAL4', 'TAX_DIST', 'SEC_TWN_RN', 'BLDG_NUMB', 'NUMBLDGS', 'BLDG_STORY', 'BLDG_DESC', 'ACRES', 'ADDITION_N']) {
      assert.ok(fields.has(required), `DOUGLAS_PARCEL_CONFIG.outFields must include ${required}`);
    }
    console.log('  ✔ PASS: Config allowlist includes all required Stage 19b Douglas County GIS fields');
  }

  // 2. ADDRESS1 / ADDRESS2 Precedence & Component Preservation
  {
    // Standard Douglas County pattern: ADDRESS1=null, ADDRESS2=street
    const m1 = normalizeOwnerMailingAddress({
      address1: null,
      address2: '19500 PACIFIC ST',
      city: 'OMAHA',
      state: 'NE',
      zip: '68022',
    });
    assert.equal(m1.streetLine, '19500 PACIFIC ST');
    assert.equal(m1.careOfOrSupplementalLine, null);
    assert.equal(m1.formattedMailingAddress, '19500 PACIFIC ST');
    assert.equal(m1.sourceLineUsed, 'ADDRESS2');
    assert.equal(m1.isComplete, true);

    // Care-of in ADDRESS1 + street in ADDRESS2
    const m2 = normalizeOwnerMailingAddress({
      address1: 'C/O REAL ESTATE DEPT',
      address2: '2675 MORGANTOWN RD',
      city: 'READING',
      state: 'PA',
      zip: '19607',
    });
    assert.equal(m2.streetLine, '2675 MORGANTOWN RD');
    assert.equal(m2.careOfOrSupplementalLine, 'C/O REAL ESTATE DEPT');
    assert.equal(m2.formattedMailingAddress, 'C/O REAL ESTATE DEPT, 2675 MORGANTOWN RD');
    assert.equal(m2.hasCareOfLine, true);
    assert.equal(m2.sourceLineUsed, 'ADDRESS1_AND_ADDRESS2');
    assert.equal(m2.isComplete, true);

    // Secondary street in ADDRESS1 + PO Box in ADDRESS2 (e.g., Beth El Synagogue pattern)
    const m3 = normalizeOwnerMailingAddress({
      address1: '14506 CALIFORNIA ST',
      address2: 'P O BOX 540430',
      city: 'OMAHA',
      state: 'NE',
      zip: '68154',
    });
    assert.equal(m3.streetLine, 'P O BOX 540430');
    assert.equal(m3.secondaryStreetLine, '14506 CALIFORNIA ST');
    assert.equal(m3.isPoBox, true);
    assert.equal(m3.hasCareOfLine, false);
    assert.equal(m3.formattedMailingAddress, '14506 CALIFORNIA ST, P O BOX 540430');

    // Defensive: Care-of ONLY in ADDRESS1 with missing ADDRESS2 is NOT a deliverable street
    const m4 = normalizeOwnerMailingAddress({
      address1: 'C/O CITY FINANCE',
      address2: null,
      city: 'OMAHA',
      state: 'NE',
      zip: '68183',
    });
    assert.equal(m4.streetLine, null);
    assert.equal(m4.hasCareOfLine, true);
    assert.equal(m4.isComplete, false);

    // Incomplete city/state fails completeness
    const m5 = normalizeOwnerMailingAddress({
      address1: null,
      address2: '1234 DODGE ST',
      city: '',
      state: 'NE',
      zip: '68102',
    });
    assert.equal(m5.isComplete, false);

    console.log('  ✔ PASS: ADDRESS1/ADDRESS2 precedence preserves care-of lines, PO boxes, and street lines safely');
  }

  // 3. Structured Street Parsing (Douglas County abbreviations, ordinals, fractions, units)
  {
    const p1 = parseStructuredStreetAddress('10710 CORBY CR');
    const p2 = parseStructuredStreetAddress('10710 CORBY CIR');
    assert.deepEqual(p1, p2);

    const p3 = parseStructuredStreetAddress('4125 S 156 ST');
    const p4 = parseStructuredStreetAddress('4125 S 156TH STREET');
    assert.deepEqual(p3, p4);

    const p5 = parseStructuredStreetAddress('3316 N 102 PA');
    const p6 = parseStructuredStreetAddress('3316 N 102ND PLZ');
    assert.deepEqual(p5, p6);

    const p7 = parseStructuredStreetAddress('13710 FNB PKWY #300');
    assert.equal(p7?.unit, '300');
    assert.equal(p7?.streetType, 'PKWY');

    const p8 = parseStructuredStreetAddress('1200 DODGE ST', '204');
    assert.equal(p8?.unit, '204');

    const p9 = parseStructuredStreetAddress('9401 J ST');
    assert.equal(p9?.streetBody, 'J');
    assert.equal(p9?.preDir, null);

    console.log('  ✔ PASS: Structured street parser handles Douglas County abbreviations, ordinals, units, and single-letter streets');
  }

  // 4. Conservative Absentee / Occupancy Estimation (Edge Cases)
  {
    // Individual residential exact match -> OWNER_OCCUPIED_ESTIMATED
    const resMatch = evaluateAbsenteeStatus('19500 PACIFIC ST', '68022', '19500 PACIFIC ST', '68022', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      dcaAccountType: 'Residential',
      hasBuilding: true,
    });
    assert.equal(resMatch.status, 'OWNER_OCCUPIED_ESTIMATED');
    assert.equal(resMatch.isAbsentee, false);

    // Annexed Elkhorn USPS alias with matching street & ZIP -> OWNER_OCCUPIED_ESTIMATED
    const elkhornAlias = evaluateAbsenteeStatus('19500 PACIFIC ST', '68022', '19500 PACIFIC ST', '68022', {
      mailingCity: 'ELKHORN',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(elkhornAlias.status, 'OWNER_OCCUPIED_ESTIMATED');

    // Individual residential with different street in Omaha -> LIKELY_ABSENTEE_ESTIMATED
    const diffStreet = evaluateAbsenteeStatus('2418 N 24 ST', '68110', '9805 W DODGE RD', '68114', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(diffStreet.status, 'LIKELY_ABSENTEE_ESTIMATED');
    assert.equal(diffStreet.isAbsentee, true);

    // Trust matching situs -> MUST stay UNKNOWN (never assume personal occupancy for a trust)
    const trustMatch = evaluateAbsenteeStatus('19500 PACIFIC ST', '68022', '19500 PACIFIC ST', '68022', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'SMITH FAMILY REVOCABLE TRUST',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(trustMatch.status, 'UNKNOWN');
    assert.equal(trustMatch.reasonCode, 'TRUST_OR_ESTATE_MATCH_AMBIGUOUS');

    // Trust mailing to another state -> LIKELY_ABSENTEE_ESTIMATED
    const trustAbsentee = evaluateAbsenteeStatus('19500 PACIFIC ST', '68022', '400 PINE ST', '85251', {
      mailingCity: 'SCOTTSDALE',
      mailingState: 'AZ',
      ownerName: 'SMITH FAMILY REVOCABLE TRUST',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(trustAbsentee.status, 'LIKELY_ABSENTEE_ESTIMATED');

    // LLC + C/O matching situs on Industrial parcel -> MUST stay UNKNOWN
    const llcIndustrialMatch = evaluateAbsenteeStatus('9444 J ST', '68127', '9444 J ST', '68127', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      mailingCareOfLine: 'C/O HOST COFFEE SERVICE',
      hasCareOfLine: true,
      ownerName: 'IPE1031 REV187 LLC',
      countyClass: 'I',
      dcaAccountType: 'Industrial',
      hasBuilding: true,
    });
    assert.equal(llcIndustrialMatch.status, 'UNKNOWN');

    // Government-owned parcel -> ALWAYS UNKNOWN even when mailing differs from situs
    const govOwned = evaluateAbsenteeStatus('4315 PARKVIEW DR', '68134', '1819 FARNAM ST', '68183', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      mailingCareOfLine: 'C/O CITY FINANCE',
      hasCareOfLine: true,
      ownerName: 'CITY OF OMAHA',
      countyClass: 'E',
      dcaAccountType: 'Ex Government',
      hasBuilding: false,
    });
    assert.equal(govOwned.status, 'UNKNOWN');
    assert.equal(govOwned.reasonCode, 'GOVERNMENT_OR_PUBLIC_OWNER');

    // Unimproved vacant residential lot matching situs -> UNKNOWN (cannot occupy unimproved lot)
    const vacantLot = evaluateAbsenteeStatus('2418 N 24 ST', '68110', '2418 N 24 ST', '68110', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: false,
    });
    assert.equal(vacantLot.status, 'UNKNOWN');
    assert.equal(vacantLot.reasonCode, 'NON_RESIDENTIAL_OR_UNIMPROVED_MATCH_AMBIGUOUS');

    // Local Omaha PO Box (different Omaha ZIP) -> UNKNOWN (residents may use downtown Omaha PO Box)
    const localPoBox = evaluateAbsenteeStatus('2418 N 24 ST', '68110', 'P O BOX 139', '68101', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(localPoBox.status, 'UNKNOWN');
    assert.equal(localPoBox.reasonCode, 'LOCAL_PO_BOX_AMBIGUOUS');

    // Out-of-state PO Box -> LIKELY_ABSENTEE_ESTIMATED
    const oosPoBox = evaluateAbsenteeStatus('9345 J ST', '68127', 'P O BOX 800729', '75380', {
      mailingCity: 'DALLAS',
      mailingState: 'TX',
      ownerName: 'W W GRAINGER INC',
      countyClass: 'I',
      hasBuilding: true,
    });
    assert.equal(oosPoBox.status, 'LIKELY_ABSENTEE_ESTIMATED');

    // Apartment/Unit handling: one-sided unit -> UNKNOWN; distinct explicit units -> LIKELY_ABSENTEE_ESTIMATED
    const oneSidedUnit = evaluateAbsenteeStatus('1200 DODGE ST', '68102', '1200 DODGE ST', '68102', {
      situsApartment: '204',
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(oneSidedUnit.status, 'UNKNOWN');
    assert.equal(oneSidedUnit.reasonCode, 'UNIT_MISMATCH_OR_PARTIAL_UNIT_AMBIGUOUS');

    const diffUnit = evaluateAbsenteeStatus('1200 DODGE ST', '68102', '1200 DODGE ST #305', '68102', {
      situsApartment: '204',
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(diffUnit.status, 'LIKELY_ABSENTEE_ESTIMATED');
    assert.equal(diffUnit.reasonCode, 'DIFFERENT_UNIT_MAILING');

    // Similar / ambiguous street (missing directional or truncated street name) -> MUST stay UNKNOWN
    const missingDir = evaluateAbsenteeStatus('4200 W DODGE ST', '68131', '4200 DODGE ST', '68131', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(missingDir.status, 'UNKNOWN');
    assert.equal(missingDir.reasonCode, 'SIMILAR_ADDRESS_AMBIGUOUS');

    const truncatedStreet = evaluateAbsenteeStatus('18440 WEST DODGE HILLS PA', '68154', '18440 WEST DODGE HILLS PKWY', '68154', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(truncatedStreet.status, 'UNKNOWN');
    assert.equal(truncatedStreet.reasonCode, 'SIMILAR_ADDRESS_AMBIGUOUS');

    // Stage 19b.1: Same house number + same ZIP + conflicting numbered street suffix -> UNKNOWN (SIMILAR_ADDRESS_AMBIGUOUS)
    const numberedSuffixPlzVsSt = evaluateAbsenteeStatus('3502 N 216 PA', '68022', '3502 N 216 ST', '68022', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(numberedSuffixPlzVsSt.status, 'UNKNOWN');
    assert.equal(numberedSuffixPlzVsSt.isAbsentee, false);
    assert.equal(numberedSuffixPlzVsSt.reasonCode, 'SIMILAR_ADDRESS_AMBIGUOUS');

    const numberedSuffixStVsAveSameZip = evaluateAbsenteeStatus('1234 N 50 ST', '68104', '1234 N 50 AVE', '68104', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(numberedSuffixStVsAveSameZip.status, 'UNKNOWN');
    assert.equal(numberedSuffixStVsAveSameZip.reasonCode, 'SIMILAR_ADDRESS_AMBIGUOUS');

    // Different ZIPs + different numbered street suffix -> LIKELY_ABSENTEE_ESTIMATED
    const numberedSuffixDiffZip = evaluateAbsenteeStatus('1234 N 50 ST', '68104', '1234 N 50 AVE', '68154', {
      mailingCity: 'OMAHA',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(numberedSuffixDiffZip.status, 'LIKELY_ABSENTEE_ESTIMATED');
    assert.equal(numberedSuffixDiffZip.reasonCode, 'DIFFERENT_STREET_MAILING');

    // Missing mailing city/state -> UNKNOWN
    const missingCity = evaluateAbsenteeStatus('2418 N 24 ST', '68110', '9805 W DODGE RD', '68114', {
      mailingCity: '',
      mailingState: 'NE',
      ownerName: 'DOE JANE',
      countyClass: 'R',
      hasBuilding: true,
    });
    assert.equal(missingCity.status, 'UNKNOWN');
    assert.equal(missingCity.reasonCode, 'INCOMPLETE_MAILING_CITY_OR_STATE');

    console.log('  ✔ PASS: Conservative absentee estimation handles trusts, LLCs, government, PO boxes, units, and ambiguous addresses');
  }

  // 5. Legal Description Completeness (LEGAL1-LEGAL4 preserved without truncation)
  {
    const res = buildCompleteLegalDescription({
      additionName: 'LANDS',
      block: '0',
      lot: '0',
      legal1: 'IRREG S 49.01 E 122.87 FT LOT 5',
      legal2: 'KOCHS SUB & IRREG W 260.94',
      legal3: 'E 1139.13 N 713.76 FT & S 254.04',
      legal4: 'N 260.04 W 441.08 E 877.38 FT',
    });
    assert.equal(res.hadContinuationLines, true);
    assert.equal(res.rawLegalLines.length, 4);
    assert.ok(res.legalDescription?.includes('IRREG S 49.01 E 122.87 FT LOT 5'));
    assert.ok(res.legalDescription?.includes('KOCHS SUB & IRREG W 260.94'));
    assert.ok(res.legalDescription?.includes('E 1139.13 N 713.76 FT & S 254.04'));
    assert.ok(res.legalDescription?.includes('N 260.04 W 441.08 E 877.38 FT'));
    assert.ok(!res.legalDescription?.includes('BLK 0'), 'Must not include noise BLK 0');
    assert.ok(!res.legalDescription?.includes('LOT 0'), 'Must not include noise LOT 0');
    console.log('  ✔ PASS: LEGAL1-LEGAL4 preserved in full without truncation or zero-block noise');
  }

  // 6. Authoritative GIS Field Extraction (Zero vs Missing vs Populated)
  {
    const populated = extractAuthoritativeGisAttributes({
      NUMBLDGS: 2,
      BLDG_STORY: 1.5,
      BLDG_DESC: '1 1/2 Story Fin',
      ACRES: 0.245,
      ADDITION_N: 'DUNDEE PLACE',
      TAX_DIST: '1001',
      SEC_TWN_RN: '19-15-11',
      APARTMENT: ' ',
    });
    assert.equal(populated.buildingCount, 2);
    assert.equal(populated.buildingCountState, 'POPULATED');
    assert.equal(populated.stories, 1.5);
    assert.equal(populated.storiesState, 'POPULATED');
    assert.equal(populated.buildingDescription, '1 1/2 Story Fin');
    assert.equal(populated.acres, 0.245);
    assert.equal(populated.additionName, 'DUNDEE PLACE');
    assert.equal(populated.taxDistrict, '1001');
    assert.equal(populated.sectionTownshipRange, '19-15-11');
    assert.equal(populated.apartmentUnit, null);

    // Zero vs Missing distinction
    const unimproved = extractAuthoritativeGisAttributes({
      NUMBLDGS: 0,
      BLDG_STORY: 0,
      BLDG_DESC: ' ',
      ACRES: 0,
      ADDITION_N: null,
      TAX_DIST: undefined,
      SEC_TWN_RN: '',
    });
    assert.equal(unimproved.buildingCount, null);
    assert.equal(unimproved.buildingCountState, 'ZERO_OR_NOT_APPLICABLE');
    assert.equal(unimproved.stories, null);
    assert.equal(unimproved.storiesState, 'ZERO_OR_NOT_APPLICABLE');
    assert.equal(unimproved.acres, null);
    assert.equal(unimproved.acresState, 'ZERO_OR_NOT_APPLICABLE');
    assert.equal(unimproved.buildingDescriptionState, 'MISSING');
    assert.equal(unimproved.additionNameState, 'MISSING');
    assert.equal(unimproved.taxDistrictState, 'MISSING');
    assert.equal(unimproved.sectionTownshipRangeState, 'MISSING');
    console.log('  ✔ PASS: GIS field extractor strictly separates POPULATED, ZERO_OR_NOT_APPLICABLE, and MISSING');
  }

  // 7. End-to-End normalizeDouglasParcel preserves situs and uses ADDRESS2
  {
    const feature: DouglasParcelFeature = {
      attributes: {
        OBJECTID: 555,
        PIN: '0119300011',
        PROPERTY_A: '19500 PACIFIC ST',
        PROP_CITY: 'OMAHA',
        PROP_ZIP: '68022',
        OWNER_NAME: 'SAMPLE RESIDENT',
        ADDRESS1: null,
        ADDRESS2: '19500 PACIFIC ST',
        OWNER_CITY: 'OMAHA',
        OWNER_STAT: 'NE',
        OWNER_ZIP: '68022',
        CLASS: 'R',
        DCAACCTYPE: 'Residential',
        NUMBLDGS: 2,
        BLDG_SF: 2450,
        BLDG_STORY: 2,
        BLDG_YRBLT: 1998,
        BLDG_DESC: '2 Story',
        ACRES: 3.1,
        SQ_FEET: 135036,
        TAX_DIST: '1001',
        SEC_TWN_RN: '19-15-11',
        ADDITION_N: 'LANDS',
        BLOCK: '0',
        LOT: '0',
        LEGAL1: 'W 225 N 600 S 633 FT SE 1/4 SE 1/4',
        LEGAL2: '3.10 AC',
        LEGAL3: ' ',
        LEGAL4: ' ',
      },
    };
    const normalized = normalizeDouglasParcel(feature);
    assert.ok(normalized);
    assert.equal(normalized.address, '19500 PACIFIC ST', 'Authoritative situs must remain intact');
    assert.equal(normalized.mailingAddress, '19500 PACIFIC ST');
    assert.equal(normalized.mailingStreetLine, '19500 PACIFIC ST');
    assert.equal(normalized.absenteeStatus, 'OWNER_OCCUPIED_ESTIMATED');
    assert.equal(normalized.isAbsentee, false);
    assert.ok(normalized.legalDescription?.includes('3.10 AC'), 'LEGAL2 continuation must be preserved');
    assert.equal(normalized.gisAttributes?.buildingCount, 2);
    assert.equal(normalized.gisAttributes?.stories, 2);
    assert.equal(normalized.gisAttributes?.taxDistrict, '1001');
    console.log('  ✔ PASS: End-to-end normalizeDouglasParcel integrates ADDRESS2, LEGAL1-4, and GIS attributes safely');
  }

  // 8. Deterministic SourceRecord Linkage Reconciliation (Dry-run, Conflict Fail-Closed, Idempotency)
  {
    const updates: any[] = [];
    const mockPrisma: any = {
      hotlineReport: {
        findMany: async () => [
          {
            id: 'hr-1',
            sourceGlobalId: 'gid-1',
            propertyId: 'prop-1',
            latestSourceRecordId: 'sr-hr-latest',
            latestSourceRecord: {
              id: 'sr-hr-latest',
              sourceRecordId: 'gid-1@hash2',
              propertyId: null,
              matchedStatus: 'UNMATCHED',
            },
          },
          {
            id: 'hr-conflict',
            sourceGlobalId: 'gid-conflict',
            propertyId: 'prop-2',
            latestSourceRecordId: 'sr-hr-conflict',
            latestSourceRecord: {
              id: 'sr-hr-conflict',
              sourceRecordId: 'gid-conflict@hash1',
              propertyId: 'prop-OTHER',
              matchedStatus: 'CONFIRMED',
            },
          },
        ],
      },
      sourceRecord: {
        findMany: async () => [
          {
            id: 'sr-hr-hist',
            sourceRecordId: 'gid-1@hash1',
            propertyId: null,
            matchedStatus: 'UNMATCHED',
          },
          {
            id: 'sr-hr-unmatched',
            sourceRecordId: 'gid-unmatched@hash1',
            propertyId: null,
            matchedStatus: 'UNMATCHED',
          },
        ],
        updateMany: async (args: any) => {
          updates.push(args);
          return { count: 1 };
        },
      },
      taxLienRecord: {
        findMany: async () => [
          {
            id: 'tl-1',
            sourcePin: '0123456789',
            propertyId: 'prop-3',
            latestSourceRecordId: 'sr-tl-1',
            latestSourceRecord: {
              id: 'sr-tl-1',
              sourceRecordId: 'TAX_LIEN-0123456789-1',
              propertyId: null,
              matchedStatus: 'UNMATCHED',
            },
          },
        ],
      },
    };

    // Dry-run detects 1 conflict, plans 3 valid updates, performs 0 writes
    const dryReport = await reconcileConfirmedSourceRecordLinkage(mockPrisma, { dryRun: true });
    assert.equal(dryReport.hotlineLatestNeedsRepair, 1);
    assert.equal(dryReport.hotlineHistoricalSnapshotsNeedsRepair, 1);
    assert.equal(dryReport.taxLienLatestNeedsRepair, 1);
    assert.equal(dryReport.conflictsDetected, 1);
    assert.equal(dryReport.appliedUpdates, 0);
    assert.equal(updates.length, 0);
    assert.ok(!dryReport.plannedUpdates.some((p) => p.sourceRecordId === 'sr-hr-unmatched'), 'Must never link unmatched source_records');

    // Apply mode with conflict present MUST fail closed (0 writes!)
    const blockedReport = await reconcileConfirmedSourceRecordLinkage(mockPrisma, { dryRun: false });
    assert.equal(blockedReport.conflictsDetected, 1);
    assert.equal(blockedReport.appliedUpdates, 0);
    assert.equal(updates.length, 0);

    console.log('  ✔ PASS: SourceRecord linkage reconciliation is deterministic, excludes unmatched rows, and fails closed on conflicts');
  }

  console.log('\nSTAGE 19B ACCURACY TESTS: ALL CHECKS PASSED\n');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
