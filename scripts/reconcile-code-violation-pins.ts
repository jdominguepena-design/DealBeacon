/**
 * Stage 20b.4 — Code Violation PIN Reconciliation Script (Dry-Run by Default)
 *
 * Classifies and reconciles existing `code_violations` rows where `propertyId IS NOT NULL`
 * and `code_violations.sourcePin <> properties.parcelId`:
 *   1. Leading-zero formatting differences (expected: 303 rows) -> canonicalizes
 *      `code_violations.sourcePin` to the matched 10-digit `properties.parcelId` while
 *      leaving immutable `source_records.rawPayloadJson` completely untouched.
 *   2. Live cross-parcel conflicts (expected: 1 row, CASE-24-00372) -> fail-closed quarantine
 *      (`propertyId = null`, `matchStatus = 'PIN_CONFLICT_REVIEW_REQUIRED'`), preserving
 *      historical `sourcePin`, `originalAddress`, and all immutable `source_records`.
 *   3. Unverified historical-to-active PIN transitions (expected: 4 rows) -> fail-closed
 *      quarantine (`propertyId = null`, `matchStatus = 'PIN_TRANSITION_PENDING_VERIFICATION'`),
 *      preserving historical `sourcePin`, `originalAddress`, and all immutable `source_records`.
 *
 * SAFETY:
 *   - Dry-run by default (0 database writes).
 *   - Requires explicit `--apply` flag for any write.
 *   - Verifies Neon DEV endpoint (`ep-restless-bonus-b4xv9ig1`) before connecting or writing.
 *   - Fails closed if database state differs from expected preconditions.
 *   - NEVER writes to `source_records`, `properties`, `ownership_records`, or any other table.
 */

import fs from 'node:fs';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { verifyNeonDevEndpoints } from '../src/lib/neon-preflight';
import {
  canonicalizeCountyPin,
  isUsableCountyPin,
} from '../src/lib/ingestion/accela-code-enforcement/normalize';

export const AUTHORIZED_NEON_DEV_ENDPOINT = 'ep-restless-bonus-b4xv9ig1';
export const AUTHORIZED_NEON_DEV_DATABASE = 'dealbeacon';
export const RECONCILIATION_TX_OPTIONS = {
  maxWait: 10_000,
  timeout: 30_000,
} as const;

export const EXPECTED_PRECONDITIONS = {
  totalDivergentRows: 308,
  leadingZeroFormattingCount: 303,
  liveCrossParcelConflictCount: 1,
  unverifiedPinTransitionCount: 4,
  expectedLiveConflictCases: ['CASE-24-00372'],
  expectedTransitionCases: [
    'CASE-19-00277',
    'CASE-20-01694',
    'CASE-21-00710',
    'CASE-22-00817',
  ],
} as const;

export type PinDivergenceBucket =
  | 'LEADING_ZERO_FORMATTING'
  | 'LIVE_CROSS_PARCEL_CONFLICT'
  | 'UNVERIFIED_PIN_TRANSITION'
  | 'UNCLASSIFIED_ABORT';

export interface DivergentViolationInput {
  id: string;
  caseNumber: string;
  sourceName: string;
  sourcePin: string;
  originalAddress: string | null;
  matchStatus: string;
  activeFeedStatus: string;
  enforcementStage: string;
  propertyId: string;
  linkedParcelId: string;
  linkedAddress: string;
  linkedAssessorUrl: string | null;
  historicalPinPropertyId: string | null;
  historicalPinAddress: string | null;
  latestSourceRecordId: string | null;
  latestSourcePayloadPin: string | null;
  latestSourcePayloadLink: string | null;
}

export interface ClassifiedPinDivergence {
  bucket: PinDivergenceBucket;
  caseNumber: string;
  violationId: string;
  currentPropertyId: string;
  currentMatchStatus: string;
  currentSourcePin: string;
  linkedParcelId: string;
  latestSourcePayloadPin: string | null;
  historicalPinExistsInProperties: boolean;
  proposedAction: string;
  proposedUpdate: {
    sourcePin?: string;
    propertyId?: string | null;
    matchStatus?: string;
  } | null;
  verificationLinks: {
    accelaUrl: string | null;
    linkedAssessorUrl: string | null;
  };
  reason: string;
}

function loadEnvFileIfNeeded(filename: string) {
  const fullPath = path.resolve(process.cwd(), filename);
  if (!fs.existsSync(fullPath)) return;
  const content = fs.readFileSync(fullPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

/**
 * Pure deterministic classifier for a single divergent `code_violations` row.
 */
export function classifyPinDivergenceRow(
  row: DivergentViolationInput
): ClassifiedPinDivergence {
  const canonicalSourcePin = canonicalizeCountyPin(row.sourcePin);
  const canonicalLinkedPin = canonicalizeCountyPin(row.linkedParcelId);
  const canonicalLatestPayloadPin = canonicalizeCountyPin(row.latestSourcePayloadPin);
  const hasRawSourceRecord = Boolean(row.latestSourceRecordId);

  // Bucket 1: Pure leading-zero formatting difference (e.g. '726560000' vs '0726560000')
  if (
    row.matchStatus === 'MATCHED_EXACT_PIN' &&
    /^\d{1,9}$/.test(row.sourcePin.trim()) &&
    canonicalSourcePin === canonicalLinkedPin &&
    hasRawSourceRecord
  ) {
    return {
      bucket: 'LEADING_ZERO_FORMATTING',
      caseNumber: row.caseNumber,
      violationId: row.id,
      currentPropertyId: row.propertyId,
      currentMatchStatus: row.matchStatus,
      currentSourcePin: row.sourcePin,
      linkedParcelId: row.linkedParcelId,
      latestSourcePayloadPin: row.latestSourcePayloadPin,
      historicalPinExistsInProperties: Boolean(row.historicalPinPropertyId),
      proposedAction: `Canonicalize code_violations.sourcePin from "${row.sourcePin}" to "${row.linkedParcelId}" (keep immutable SourceRecord raw PIN intact)`,
      proposedUpdate: {
        sourcePin: row.linkedParcelId,
      },
      verificationLinks: {
        accelaUrl: row.latestSourcePayloadLink,
        linkedAssessorUrl: row.linkedAssessorUrl,
      },
      reason: '9-digit numeric sourcePin matches 10-digit parcelId after leading-zero restoration.',
    };
  }

  // Bucket 2: Live cross-parcel conflict (BOTH historical sourcePin and linked parcelId exist in `properties`)
  if (
    isUsableCountyPin(row.sourcePin) &&
    canonicalSourcePin !== canonicalLinkedPin &&
    row.historicalPinPropertyId &&
    row.historicalPinPropertyId !== row.propertyId
  ) {
    return {
      bucket: 'LIVE_CROSS_PARCEL_CONFLICT',
      caseNumber: row.caseNumber,
      violationId: row.id,
      currentPropertyId: row.propertyId,
      currentMatchStatus: row.matchStatus,
      currentSourcePin: row.sourcePin,
      linkedParcelId: row.linkedParcelId,
      latestSourcePayloadPin: row.latestSourcePayloadPin,
      historicalPinExistsInProperties: true,
      proposedAction:
        'Fail-closed quarantine: set propertyId = null, matchStatus = PIN_CONFLICT_REVIEW_REQUIRED (preserve historical sourcePin, originalAddress, and all immutable source_records)',
      proposedUpdate: {
        propertyId: null,
        matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
      },
      verificationLinks: {
        accelaUrl: row.latestSourcePayloadLink,
        linkedAssessorUrl: row.linkedAssessorUrl,
      },
      reason: `Both historical PIN ${row.sourcePin} (${row.historicalPinAddress ?? 'unknown'}) and active-feed PIN ${row.linkedParcelId} (${row.linkedAddress}) exist as distinct live parcels.`,
    };
  }

  // Bucket 3: Unverified historical-to-active PIN transition (historical PIN absent from current `properties`,
  // while latest active-feed payload reports the linked 10-digit parcelId)
  if (
    isUsableCountyPin(row.sourcePin) &&
    canonicalSourcePin !== canonicalLinkedPin &&
    !row.historicalPinPropertyId &&
    canonicalLatestPayloadPin === canonicalLinkedPin
  ) {
    return {
      bucket: 'UNVERIFIED_PIN_TRANSITION',
      caseNumber: row.caseNumber,
      violationId: row.id,
      currentPropertyId: row.propertyId,
      currentMatchStatus: row.matchStatus,
      currentSourcePin: row.sourcePin,
      linkedParcelId: row.linkedParcelId,
      latestSourcePayloadPin: row.latestSourcePayloadPin,
      historicalPinExistsInProperties: false,
      proposedAction:
        'Fail-closed quarantine: set propertyId = null, matchStatus = PIN_TRANSITION_PENDING_VERIFICATION (preserve historical sourcePin, originalAddress, and all immutable source_records)',
      proposedUpdate: {
        propertyId: null,
        matchStatus: 'PIN_TRANSITION_PENDING_VERIFICATION',
      },
      verificationLinks: {
        accelaUrl: row.latestSourcePayloadLink,
        linkedAssessorUrl: row.linkedAssessorUrl,
      },
      reason: `Historical sourcePin ${row.sourcePin} is absent from current properties table while active feed sends ${row.linkedParcelId}; county replat/split lineage is not authoritatively verified.`,
    };
  }

  // Anything else fails closed so an operator inspects before any write
  return {
    bucket: 'UNCLASSIFIED_ABORT',
    caseNumber: row.caseNumber,
    violationId: row.id,
    currentPropertyId: row.propertyId,
    currentMatchStatus: row.matchStatus,
    currentSourcePin: row.sourcePin,
    linkedParcelId: row.linkedParcelId,
    latestSourcePayloadPin: row.latestSourcePayloadPin,
    historicalPinExistsInProperties: Boolean(row.historicalPinPropertyId),
    proposedAction: 'ABORT — unclassified PIN divergence requires manual inspection',
    proposedUpdate: null,
    verificationLinks: {
      accelaUrl: row.latestSourcePayloadLink,
      linkedAssessorUrl: row.linkedAssessorUrl,
    },
    reason: 'Row did not match any expected deterministic reconciliation bucket.',
  };
}

export interface PreconditionValidationResult {
  passed: boolean;
  failures: string[];
}

export function validateReconciliationPreconditions(
  classified: ClassifiedPinDivergence[]
): PreconditionValidationResult {
  const failures: string[] = [];

  const formatting = classified.filter((c) => c.bucket === 'LEADING_ZERO_FORMATTING');
  const conflicts = classified.filter((c) => c.bucket === 'LIVE_CROSS_PARCEL_CONFLICT');
  const transitions = classified.filter((c) => c.bucket === 'UNVERIFIED_PIN_TRANSITION');
  const unclassified = classified.filter((c) => c.bucket === 'UNCLASSIFIED_ABORT');

  if (unclassified.length > 0) {
    failures.push(
      `Found ${unclassified.length} unclassified PIN divergence(s): ${unclassified
        .map((u) => u.caseNumber)
        .join(', ')}`
    );
  }
  if (classified.length !== EXPECTED_PRECONDITIONS.totalDivergentRows) {
    failures.push(
      `Expected ${EXPECTED_PRECONDITIONS.totalDivergentRows} total divergent rows, found ${classified.length}.`
    );
  }
  if (formatting.length !== EXPECTED_PRECONDITIONS.leadingZeroFormattingCount) {
    failures.push(
      `Expected ${EXPECTED_PRECONDITIONS.leadingZeroFormattingCount} leading-zero formatting rows, found ${formatting.length}.`
    );
  }
  if (conflicts.length !== EXPECTED_PRECONDITIONS.liveCrossParcelConflictCount) {
    failures.push(
      `Expected ${EXPECTED_PRECONDITIONS.liveCrossParcelConflictCount} live cross-parcel conflict row, found ${conflicts.length}.`
    );
  }
  if (transitions.length !== EXPECTED_PRECONDITIONS.unverifiedPinTransitionCount) {
    failures.push(
      `Expected ${EXPECTED_PRECONDITIONS.unverifiedPinTransitionCount} unverified PIN transition rows, found ${transitions.length}.`
    );
  }

  const conflictCases = conflicts.map((c) => c.caseNumber).sort();
  if (
    JSON.stringify(conflictCases) !==
    JSON.stringify([...EXPECTED_PRECONDITIONS.expectedLiveConflictCases].sort())
  ) {
    failures.push(
      `Live conflict case mismatch: expected [${EXPECTED_PRECONDITIONS.expectedLiveConflictCases.join(
        ', '
      )}], found [${conflictCases.join(', ')}].`
    );
  }

  const transitionCases = transitions.map((c) => c.caseNumber).sort();
  if (
    JSON.stringify(transitionCases) !==
    JSON.stringify([...EXPECTED_PRECONDITIONS.expectedTransitionCases].sort())
  ) {
    failures.push(
      `Unverified transition case mismatch: expected [${EXPECTED_PRECONDITIONS.expectedTransitionCases.join(
        ', '
      )}], found [${transitionCases.join(', ')}].`
    );
  }

  return {
    passed: failures.length === 0,
    failures,
  };
}

/**
 * Builds a single parameterized PostgreSQL bulk UPDATE for exclusively the classified
 * leading-zero formatting rows. Every row is guarded by exact (id, propertyId, sourcePin),
 * `matchStatus = 'MATCHED_EXACT_PIN'`, valid linked property, canonicalized PIN equality,
 * and presence of an immutable `latestSourceRecordId`. Never modifies `propertyId` or `matchStatus`.
 */
export function buildFormattingBulkUpdateSql(
  formattingRows: ClassifiedPinDivergence[]
): Prisma.Sql {
  if (formattingRows.length === 0) {
    throw new Error('Cannot construct bulk formatting UPDATE for 0 rows.');
  }

  const seenIds = new Set<string>();
  const valueTuples = formattingRows.map((row) => {
    if (row.bucket !== 'LEADING_ZERO_FORMATTING') {
      throw new Error(
        `Refusing to include non-formatting case ${row.caseNumber} (${row.bucket}) in bulk formatting UPDATE.`
      );
    }
    if (row.currentMatchStatus !== 'MATCHED_EXACT_PIN') {
      throw new Error(
        `Refusing to include ${row.caseNumber} with matchStatus="${row.currentMatchStatus}" in bulk formatting UPDATE.`
      );
    }
    if (!row.violationId || !row.currentPropertyId) {
      throw new Error(
        `Missing violationId or propertyId for formatting case ${row.caseNumber}.`
      );
    }
    if (canonicalizeCountyPin(row.currentSourcePin) !== row.linkedParcelId) {
      throw new Error(
        `Canonical PIN mismatch for formatting case ${row.caseNumber}: "${row.currentSourcePin}" vs "${row.linkedParcelId}".`
      );
    }
    if (seenIds.has(row.violationId)) {
      throw new Error(`Duplicate violationId "${row.violationId}" in bulk formatting UPDATE.`);
    }
    seenIds.add(row.violationId);

    return Prisma.sql`(${row.violationId}, ${row.currentPropertyId}, ${row.currentSourcePin})`;
  });

  return Prisma.sql`
    UPDATE "code_violations" AS cv
    SET "sourcePin" = p."parcelId",
        "updatedAt" = NOW()
    FROM "properties" AS p,
         (VALUES ${Prisma.join(valueTuples, ', ')}) AS target(id, expected_property_id, expected_source_pin)
    WHERE cv."id" = target.id
      AND cv."propertyId" = target.expected_property_id
      AND cv."sourcePin" = target.expected_source_pin
      AND cv."propertyId" = p."id"
      AND cv."propertyId" IS NOT NULL
      AND cv."matchStatus" = 'MATCHED_EXACT_PIN'
      AND cv."sourcePin" <> p."parcelId"
      AND TRIM(cv."sourcePin") ~ '^[0-9]{1,9}$'
      AND LPAD(TRIM(cv."sourcePin"), 10, '0') = p."parcelId"
      AND cv."latestSourceRecordId" IS NOT NULL
  `;
}

export interface GuardedQuarantineUpdateArgs {
  where: {
    id: string;
    propertyId: string;
    sourcePin: string;
    matchStatus: string;
  };
  data: {
    propertyId: null;
    matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED' | 'PIN_TRANSITION_PENDING_VERIFICATION';
  };
}

/**
 * Builds a guarded Prisma `updateMany` payload for a single quarantine case, requiring
 * exact pre-classified (id, propertyId, sourcePin, matchStatus) preconditions and
 * updating strictly `propertyId = null` + the target quarantine status while preserving
 * historical `sourcePin` and `originalAddress`.
 */
export function buildGuardedQuarantineUpdateArgs(
  row: ClassifiedPinDivergence
): GuardedQuarantineUpdateArgs {
  const targetStatus = row.proposedUpdate?.matchStatus;
  if (
    row.bucket !== 'LIVE_CROSS_PARCEL_CONFLICT' &&
    row.bucket !== 'UNVERIFIED_PIN_TRANSITION'
  ) {
    throw new Error(
      `Refusing to build quarantine update for non-quarantine case ${row.caseNumber} (${row.bucket}).`
    );
  }
  if (
    targetStatus !== 'PIN_CONFLICT_REVIEW_REQUIRED' &&
    targetStatus !== 'PIN_TRANSITION_PENDING_VERIFICATION'
  ) {
    throw new Error(
      `Invalid target quarantine matchStatus "${String(targetStatus)}" for ${row.caseNumber}.`
    );
  }
  if (!row.violationId || !row.currentPropertyId || !row.currentSourcePin || !row.currentMatchStatus) {
    throw new Error(
      `Incomplete row-state preconditions for quarantine case ${row.caseNumber}.`
    );
  }

  return {
    where: {
      id: row.violationId,
      propertyId: row.currentPropertyId,
      sourcePin: row.currentSourcePin,
      matchStatus: row.currentMatchStatus,
    },
    data: {
      propertyId: null,
      matchStatus: targetStatus,
    },
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const applyMode = args.has('--apply');
  const jsonOutput = args.has('--json');

  loadEnvFileIfNeeded('.env.local');
  loadEnvFileIfNeeded('.env');

  // 1. Strict Neon DEV Endpoint Verification (fail closed before connecting or writing)
  const configuredEndpoint = (
    process.env.NEON_DEV_ENDPOINT_ID || AUTHORIZED_NEON_DEV_ENDPOINT
  ).trim();
  if (configuredEndpoint !== AUTHORIZED_NEON_DEV_ENDPOINT) {
    throw new Error(
      `FAIL CLOSED: NEON_DEV_ENDPOINT_ID "${configuredEndpoint}" does not match authorized Neon DEV endpoint "${AUTHORIZED_NEON_DEV_ENDPOINT}".`
    );
  }

  const verifiedEndpoint = verifyNeonDevEndpoints({
    expectedEndpointId: AUTHORIZED_NEON_DEV_ENDPOINT,
  });
  if (verifiedEndpoint.database !== AUTHORIZED_NEON_DEV_DATABASE) {
    throw new Error(
      `FAIL CLOSED: Verified database "${verifiedEndpoint.database}" does not match authorized Neon DEV database "${AUTHORIZED_NEON_DEV_DATABASE}".`
    );
  }

  const prisma = new PrismaClient();
  try {
    // 2. Read-only bounded query for all linked code_violations where sourcePin <> parcelId
    const rawDivergentRows = await prisma.$queryRaw<
      Array<{
        id: string;
        caseNumber: string;
        sourceName: string;
        sourcePin: string;
        originalAddress: string | null;
        matchStatus: string;
        activeFeedStatus: string;
        enforcementStage: string;
        propertyId: string;
        linkedParcelId: string;
        linkedAddress: string;
        linkedAssessorUrl: string | null;
        latestSourceRecordId: string | null;
        latestSourcePayloadPin: string | null;
        latestSourcePayloadLink: string | null;
      }>
    >`
      SELECT
        cv."id",
        cv."caseNumber",
        cv."sourceName",
        cv."sourcePin",
        cv."originalAddress",
        cv."matchStatus",
        cv."activeFeedStatus"::text AS "activeFeedStatus",
        cv."enforcementStage",
        cv."propertyId",
        p."parcelId" AS "linkedParcelId",
        p."address" AS "linkedAddress",
        p."assessorUrl" AS "linkedAssessorUrl",
        cv."latestSourceRecordId",
        sr."rawPayloadJson"->>'pin' AS "latestSourcePayloadPin",
        sr."rawPayloadJson"->>'link' AS "latestSourcePayloadLink"
      FROM "code_violations" cv
      INNER JOIN "properties" p ON p."id" = cv."propertyId"
      LEFT JOIN "source_records" sr ON sr."id" = cv."latestSourceRecordId"
      WHERE cv."propertyId" IS NOT NULL
        AND cv."sourcePin" <> p."parcelId"
      ORDER BY cv."caseNumber" ASC
    `;

    // Lookup whether any divergent row's historical sourcePin exists as a live parcel
    const historicalCandidatePins = Array.from(
      new Set(
        rawDivergentRows
          .map((r) => canonicalizeCountyPin(r.sourcePin))
          .filter((pin) => isUsableCountyPin(pin))
      )
    );

    const historicalMatchingProps =
      historicalCandidatePins.length > 0
        ? await prisma.property.findMany({
            where: { parcelId: { in: historicalCandidatePins } },
            select: { id: true, parcelId: true, address: true },
          })
        : [];
    const propByParcelId = new Map(
      historicalMatchingProps.map((p) => [p.parcelId, p])
    );

    const classified = rawDivergentRows.map((row) => {
      const histProp = propByParcelId.get(canonicalizeCountyPin(row.sourcePin)) ?? null;
      return classifyPinDivergenceRow({
        ...row,
        historicalPinPropertyId: histProp?.id ?? null,
        historicalPinAddress: histProp?.address ?? null,
      });
    });

    const preconditionCheck = validateReconciliationPreconditions(classified);

    const formattingRows = classified.filter((c) => c.bucket === 'LEADING_ZERO_FORMATTING');
    const conflictRows = classified.filter((c) => c.bucket === 'LIVE_CROSS_PARCEL_CONFLICT');
    const transitionRows = classified.filter((c) => c.bucket === 'UNVERIFIED_PIN_TRANSITION');
    const unclassifiedRows = classified.filter((c) => c.bucket === 'UNCLASSIFIED_ABORT');

    const report = {
      mode: applyMode ? 'APPLY' : 'DRY_RUN',
      verifiedNeonDevEndpoint: verifiedEndpoint.expectedEndpointId,
      database: verifiedEndpoint.database,
      preconditionsPassed: preconditionCheck.passed,
      preconditionFailures: preconditionCheck.failures,
      summaryCounts: {
        totalDivergentRows: classified.length,
        leadingZeroFormattingCount: formattingRows.length,
        liveCrossParcelConflictCount: conflictRows.length,
        unverifiedPinTransitionCount: transitionRows.length,
        unclassifiedCount: unclassifiedRows.length,
      },
      immutableSourceRecordsModified: 0,
      propertiesModified: 0,
      quarantineDetails: [...conflictRows, ...transitionRows].map((c) => ({
        bucket: c.bucket,
        caseNumber: c.caseNumber,
        currentSourcePin: c.currentSourcePin,
        linkedParcelId: c.linkedParcelId,
        latestSourcePayloadPin: c.latestSourcePayloadPin,
        historicalPinExistsInProperties: c.historicalPinExistsInProperties,
        proposedUpdate: c.proposedUpdate,
        verificationLinks: c.verificationLinks,
        reason: c.reason,
      })),
      sampleFormattingRows: formattingRows.slice(0, 5).map((f) => ({
        caseNumber: f.caseNumber,
        fromSourcePin: f.currentSourcePin,
        toSourcePin: f.linkedParcelId,
      })),
      writesExecuted: 0,
    };

    if (!preconditionCheck.passed) {
      if (jsonOutput) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.error('❌ PRECONDITION CHECK FAILED — ABORTING WITH 0 WRITES:');
        for (const f of preconditionCheck.failures) {
          console.error(`   - ${f}`);
        }
      }
      process.exitCode = 1;
      return;
    }

    if (!applyMode) {
      if (jsonOutput) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log('========================================================================');
        console.log('  STAGE 20B.4 — CODE VIOLATION PIN RECONCILIATION (DRY RUN — 0 WRITES)  ');
        console.log('========================================================================');
        console.log(`Verified Neon DEV Endpoint: ${report.verifiedNeonDevEndpoint}`);
        console.log(`Database:                   ${report.database}`);
        console.log(`Preconditions Passed:       YES`);
        console.log(`Total Divergent Rows:       ${report.summaryCounts.totalDivergentRows}`);
        console.log(`  - Leading-Zero Format:    ${report.summaryCounts.leadingZeroFormattingCount} (canonicalize sourcePin)`);
        console.log(`  - Live Parcel Conflicts:  ${report.summaryCounts.liveCrossParcelConflictCount} (quarantine: PIN_CONFLICT_REVIEW_REQUIRED)`);
        console.log(`  - Unverified Transitions: ${report.summaryCounts.unverifiedPinTransitionCount} (quarantine: PIN_TRANSITION_PENDING_VERIFICATION)`);
        console.log(`  - Unclassified:           ${report.summaryCounts.unclassifiedCount}`);
        console.log(`Immutable SourceRecords:    0 modified (strictly preserved)`);
        console.log(`Writes Executed:            0 (pass --apply when authorized)\n`);
        console.log('Quarantine Targets:');
        for (const q of report.quarantineDetails) {
          console.log(
            `  - ${q.caseNumber} [${q.bucket}]: historical sourcePin=${q.currentSourcePin} vs linked=${q.linkedParcelId} -> ${JSON.stringify(q.proposedUpdate)}`
          );
          if (q.verificationLinks.accelaUrl) {
            console.log(`      Accela:   ${q.verificationLinks.accelaUrl}`);
          }
          if (q.verificationLinks.linkedAssessorUrl) {
            console.log(`      Assessor: ${q.verificationLinks.linkedAssessorUrl}`);
          }
        }
      }
      return;
    }

    // --apply path: single atomic transaction (1 parameterized bulk UPDATE for 303 formatting rows
    // + 5 guarded updateMany calls for quarantine rows + in-transaction post-apply invariant check).
    // Never automatically retries on failure; any mismatch rolls back cleanly.
    const bulkFormattingSql = buildFormattingBulkUpdateSql(formattingRows);
    const quarantineTargets = [...conflictRows, ...transitionRows];
    const guardedQuarantinePlans = quarantineTargets.map((row) => ({
      caseNumber: row.caseNumber,
      bucket: row.bucket,
      args: buildGuardedQuarantineUpdateArgs(row),
    }));

    let formattingUpdatedCount = 0;
    let quarantineUpdatedCount = 0;

    await prisma.$transaction(
      async (tx) => {
        const bulkAffected = Number(await tx.$executeRaw(bulkFormattingSql));
        if (bulkAffected !== formattingRows.length) {
          throw new Error(
            `PRECONDITION/COUNT MISMATCH: Bulk formatting UPDATE affected ${bulkAffected} rows, expected exactly ${formattingRows.length}; rolling back transaction.`
          );
        }
        formattingUpdatedCount = bulkAffected;

        for (const plan of guardedQuarantinePlans) {
          const res = await tx.codeViolation.updateMany(plan.args);
          if (res.count !== 1) {
            throw new Error(
              `PRECONDITION/COUNT MISMATCH: Guarded quarantine update for ${plan.caseNumber} (${plan.bucket}) affected ${res.count} rows, expected exactly 1; rolling back transaction.`
            );
          }
          quarantineUpdatedCount += res.count;
        }

        const remaining = await tx.$queryRaw<Array<{ cnt: bigint }>>`
          SELECT COUNT(*)::bigint AS cnt
          FROM "code_violations" cv
          INNER JOIN "properties" p ON p."id" = cv."propertyId"
          WHERE cv."matchStatus" = 'MATCHED_EXACT_PIN'
            AND cv."sourcePin" <> p."parcelId"
        `;
        if (Number(remaining[0]?.cnt ?? 0) !== 0) {
          throw new Error(
            `POST-APPLY INVARIANT FAILED: ${remaining[0]?.cnt} MATCHED_EXACT_PIN rows still diverge from parcelId; rolling back transaction.`
          );
        }
      },
      RECONCILIATION_TX_OPTIONS
    );

    const writesExecuted = formattingUpdatedCount + quarantineUpdatedCount;
    report.writesExecuted = writesExecuted;
    console.log(
      JSON.stringify(
        {
          ...report,
          formattingUpdatedCount,
          quarantineUpdatedCount,
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ PIN reconciliation failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
