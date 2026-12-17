/**
 * Stage 20b.4 Phase 2C.1 — Controlled Omaha Opportunity Scoring v2 CLI (Dry-Run by Default)
 *
 * Evaluates calibrated Opportunity Scoring Engine v2 (`SCORING_CONFIG_V2`, v2.0.0) across
 * eligible Omaha (`INSIDE_OMAHA`) properties in bounded, keyset-paginated batches and,
 * ONLY when explicitly invoked with `--apply` against verified Neon DEV, persists compact
 * versioned breakdowns to existing `properties` scoring columns (`opportunityScore`,
 * `dataConfidence`, `scoreBreakdownJson`, `lastScoredAt`).
 *
 * SAFETY SAFEGUARDS:
 *   - Dry-run is the default (0 database writes without explicit `--apply`).
 *   - Enforces Neon DEV endpoint (`ep-restless-bonus-b4xv9ig1`) and database (`dealbeacon`).
 *   - Never accesses Neon TEST or production; fails closed on any non-DEV endpoint.
 *   - Parameterized bulk `UPDATE ... FROM UNNEST(...)` enforces `WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'`.
 *   - Verifies exact affected-row count per write chunk inside a bounded transaction.
 *   - Zero Prisma schema changes; zero writes to `source_records`, `code_violations`,
 *     `tax_lien_records`, `ownership_records`, `parcel_assessment_snapshots`, or `score_history`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import type { CodeEnforcementPublisherContext, CodeViolationDTO } from '../src/types';
import { verifyNeonDevEndpoints } from '../src/lib/neon-preflight';
import {
  buildPropertyScorePersistenceRow,
  calculateOpportunityScoreV2,
  SCORING_CONFIG_V2,
  type OpportunityHotlineReportInput,
  type OpportunityScoreV2Input,
  type OpportunityTaxLienInput,
  type PersistedScoreBreakdownV2,
} from '../src/lib/scoring/v2';

export const AUTHORIZED_NEON_DEV_ENDPOINT = 'ep-restless-bonus-b4xv9ig1';
export const AUTHORIZED_NEON_DEV_DATABASE = 'dealbeacon';
export const DEFAULT_READ_BATCH_SIZE = 5_000;
export const DEFAULT_WRITE_CHUNK_SIZE = 1_000;
export const SCORE_WRITE_TX_OPTIONS = {
  maxWait: 10_000,
  timeout: 30_000,
} as const;

export type ScoreCliMode = 'full' | 'active-code' | 'pins';

export interface ScoreCliOptions {
  apply: boolean;
  mode: ScoreCliMode;
  pins: string[];
  readBatchSize: number;
  writeChunkSize: number;
  referenceDate: Date;
}

export interface BulkScoreUpdateInput {
  propertyId: string;
  opportunityScore: number;
  dataConfidence: 'HIGH' | 'MEDIUM' | 'LOW';
  scoreBreakdownJson: PersistedScoreBreakdownV2;
  lastScoredAt: Date;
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
 * Pure CLI argument parser with fail-closed validation.
 * Dry-run is ALWAYS the default unless `--apply` is explicitly supplied.
 */
export function parseScoreCliArgs(argv: string[]): ScoreCliOptions {
  let apply = false;
  let mode: ScoreCliMode = 'full';
  let pins: string[] = [];
  let readBatchSize = DEFAULT_READ_BATCH_SIZE;
  let writeChunkSize = DEFAULT_WRITE_CHUNK_SIZE;
  let referenceDate = new Date();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--dry-run') {
      apply = false;
    } else if (arg.startsWith('--mode=')) {
      const val = arg.slice('--mode='.length).trim();
      if (val !== 'full' && val !== 'active-code' && val !== 'pins') {
        throw new Error(`Invalid --mode="${val}". Allowed: full, active-code, pins.`);
      }
      mode = val;
    } else if (arg.startsWith('--pins=')) {
      const raw = arg.slice('--pins='.length).trim();
      pins = raw
        .split(',')
        .map((p) => p.trim())
        .filter((p) => /^\d{10}$/.test(p));
      if (pins.length === 0) {
        throw new Error('Invalid --pins value. Provide comma-separated 10-digit Omaha PINs.');
      }
      mode = 'pins';
    } else if (arg.startsWith('--read-batch=')) {
      const n = Number.parseInt(arg.slice('--read-batch='.length), 10);
      if (!Number.isInteger(n) || n < 100 || n > 10_000) {
        throw new Error('--read-batch must be an integer between 100 and 10000.');
      }
      readBatchSize = n;
    } else if (arg.startsWith('--write-chunk=')) {
      const n = Number.parseInt(arg.slice('--write-chunk='.length), 10);
      if (!Number.isInteger(n) || n < 50 || n > 2_000) {
        throw new Error('--write-chunk must be an integer between 50 and 2000.');
      }
      writeChunkSize = n;
    } else if (arg.startsWith('--ref-date=')) {
      const iso = arg.slice('--ref-date='.length).trim();
      const parsed = new Date(iso);
      if (Number.isNaN(parsed.getTime())) {
        throw new Error(`Invalid --ref-date="${iso}". Expected ISO-8601 timestamp.`);
      }
      referenceDate = parsed;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown CLI flag: "${arg}".`);
    }
  }

  if (mode === 'pins' && pins.length === 0) {
    throw new Error('--mode=pins requires --pins=<comma-separated-10-digit-PINs>.');
  }

  return { apply, mode, pins, readBatchSize, writeChunkSize, referenceDate };
}

/**
 * Fail-closed Neon DEV guard ensuring this CLI can NEVER target Neon TEST,
 * production, or any unverified database endpoint.
 */
export function assertAuthorizedNeonDevTarget(
  env: Record<string, string | undefined>,
  observedDatabaseName?: string
): { endpoint: string; database: string } {
  const preflight = verifyNeonDevEndpoints({
    databaseUrl: env.DATABASE_URL,
    directUrl: env.DIRECT_URL,
    expectedEndpointId: AUTHORIZED_NEON_DEV_ENDPOINT,
  });
  if (!preflight.valid) {
    throw new Error(
      `ABORT: Neon DEV endpoint preflight failed for ${AUTHORIZED_NEON_DEV_ENDPOINT}.`
    );
  }
  const dbUrl = env.DATABASE_URL || '';
  if (!dbUrl.includes(AUTHORIZED_NEON_DEV_ENDPOINT)) {
    throw new Error(
      `ABORT: DATABASE_URL does not match authorized Neon DEV endpoint ${AUTHORIZED_NEON_DEV_ENDPOINT}.`
    );
  }
  if (observedDatabaseName && observedDatabaseName !== AUTHORIZED_NEON_DEV_DATABASE) {
    throw new Error(
      `ABORT: Connected database "${observedDatabaseName}" does not match "${AUTHORIZED_NEON_DEV_DATABASE}".`
    );
  }
  return {
    endpoint: AUTHORIZED_NEON_DEV_ENDPOINT,
    database: observedDatabaseName ?? AUTHORIZED_NEON_DEV_DATABASE,
  };
}

/**
 * Builds a single strictly parameterized PostgreSQL bulk UPDATE using UNNEST
 * to persist v2 scoring results onto existing `properties` columns.
 *
 * Security & Integrity Guarantees:
 * - Zero raw string interpolation of property IDs, scores, or JSON payloads.
 * - Unconditionally enforces `p."municipalJurisdiction" = 'INSIDE_OMAHA'` in the UPDATE WHERE clause.
 * - Rejects empty or non-finite inputs fail-closed.
 */
export function buildBulkScoreUpdateSql(rows: BulkScoreUpdateInput[]): Prisma.Sql {
  if (rows.length === 0) {
    throw new Error('Cannot build bulk score UPDATE for empty row set.');
  }

  const ids: string[] = [];
  const scores: number[] = [];
  const confidences: string[] = [];
  const breakdowns: string[] = [];
  const scoredAts: Date[] = [];

  for (const r of rows) {
    if (!r.propertyId || typeof r.propertyId !== 'string') {
      throw new Error('Invalid propertyId in bulk score update.');
    }
    if (!Number.isInteger(r.opportunityScore) || r.opportunityScore < 0 || r.opportunityScore > 100) {
      throw new Error(`Invalid opportunityScore (${r.opportunityScore}) for ${r.propertyId}.`);
    }
    if (r.dataConfidence !== 'HIGH' && r.dataConfidence !== 'MEDIUM' && r.dataConfidence !== 'LOW') {
      throw new Error(`Invalid dataConfidence (${r.dataConfidence}) for ${r.propertyId}.`);
    }
    ids.push(r.propertyId);
    scores.push(r.opportunityScore);
    confidences.push(r.dataConfidence);
    breakdowns.push(JSON.stringify(r.scoreBreakdownJson));
    scoredAts.push(r.lastScoredAt);
  }

  return Prisma.sql`
    UPDATE "properties" AS p
    SET
      "opportunityScore" = v.score,
      "dataConfidence" = v.confidence::"ConfidenceLevel",
      "scoreBreakdownJson" = v.breakdown::jsonb,
      "lastScoredAt" = v.scored_at
    FROM UNNEST(
      ${ids}::text[],
      ${scores}::int4[],
      ${confidences}::text[],
      ${breakdowns}::text[],
      ${scoredAts}::timestamptz[]
    ) AS v(id, score, confidence, breakdown, scored_at)
    WHERE p."id" = v.id
      AND p."municipalJurisdiction" = 'INSIDE_OMAHA'
  `;
}

async function runScoreCli(options: ScoreCliOptions) {
  const tStart = performance.now();
  loadEnvFileIfNeeded('.env');
  assertAuthorizedNeonDevTarget(process.env);

  const prisma = new PrismaClient();
  try {
    // 1. Verify live database identity & baseline counts
    const dbMeta = await prisma.$queryRaw<
      Array<{ db: string; inside_omaha: bigint; total_props: bigint; already_scored: bigint }>
    >`
      SELECT
        current_database() AS db,
        COUNT(*) FILTER (WHERE "municipalJurisdiction" = 'INSIDE_OMAHA') AS inside_omaha,
        COUNT(*) AS total_props,
        COUNT(*) FILTER (WHERE "lastScoredAt" IS NOT NULL) AS already_scored
      FROM properties
    `;
    const meta = dbMeta[0];
    assertAuthorizedNeonDevTarget(process.env, meta.db);

    // 2. Load active code publisher context + small auxiliary tables (read-only)
    const tAuxStart = performance.now();
    const latestActiveRun = await prisma.ingestionRun.findFirst({
      where: { sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE', status: 'SUCCESS' },
      orderBy: [{ completedAt: 'desc' }, { startedAt: 'desc' }],
      select: { id: true, sourceName: true, completedAt: true, statsJson: true },
    });
    const runStats = (latestActiveRun?.statsJson as Record<string, unknown> | null) ?? {};
    const publisherCtx: CodeEnforcementPublisherContext | null = latestActiveRun
      ? {
          sourceName: latestActiveRun.sourceName,
          latestRunId: latestActiveRun.id,
          lastObservedAt: latestActiveRun.completedAt?.toISOString() ?? null,
          upstreamLayerLastEditAt:
            typeof runStats.upstreamLayerLastEditAt === 'string'
              ? runStats.upstreamLayerLastEditAt
              : null,
          upstreamMaxCaseUpdatedAt:
            typeof runStats.upstreamMaxCaseUpdatedAt === 'string'
              ? runStats.upstreamMaxCaseUpdatedAt
              : null,
        }
      : null;

    const rawViolations = await prisma.$queryRaw<
      Array<{
        id: string;
        propertyId: string;
        caseNumber: string;
        sourceName: string;
        matchStatus: string;
        enforcementStage: string;
        statusCurrent: string;
        statusCurrentMapped: string;
        status: string;
        severity: string;
        violationType: string;
        description: string;
        isVacant: boolean;
        vacateReason: string | null;
        hasDemoOrder: boolean;
        demoIssuedDate: Date | null;
        openedDate: Date | null;
        initialInspectionDate: Date | null;
        lastReInspectionDate: Date | null;
        complianceDate: Date | null;
        lastUpdatedSource: Date | null;
        violationDate: Date | null;
        latestSourceRecordId: string | null;
        activeFeedStatus: string;
        firstSeenInActiveFeedAt: Date | null;
        lastSeenInActiveFeedAt: Date | null;
        absentFromActiveFeedAt: Date | null;
        createdAt: Date;
      }>
    >`
      SELECT
        cv.id, cv."propertyId", cv."caseNumber", cv."sourceName", cv."matchStatus",
        cv."enforcementStage", cv."statusCurrent", cv."statusCurrentMapped", cv.status,
        cv.severity::text AS severity, cv."violationType", cv.description,
        cv."isVacant", cv."vacateReason", cv."hasDemoOrder", cv."demoIssuedDate",
        cv."openedDate", cv."initialInspectionDate", cv."lastReInspectionDate",
        cv."complianceDate", cv."lastUpdatedSource", cv."violationDate",
        cv."latestSourceRecordId", cv."activeFeedStatus"::text AS "activeFeedStatus",
        cv."firstSeenInActiveFeedAt", cv."lastSeenInActiveFeedAt", cv."absentFromActiveFeedAt",
        cv."createdAt"
      FROM code_violations cv
      INNER JOIN properties p ON p.id = cv."propertyId"
      WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
    `;

    const violationsByProp = new Map<string, Partial<CodeViolationDTO>[]>();
    const activeCodePropertyIds = new Set<string>();
    for (const v of rawViolations) {
      if (v.activeFeedStatus === 'PRESENT_IN_ACTIVE_FEED') {
        activeCodePropertyIds.add(v.propertyId);
      }
      const dto: Partial<CodeViolationDTO> = {
        id: v.id,
        propertyId: v.propertyId,
        caseNumber: v.caseNumber,
        sourceName: v.sourceName,
        matchStatus: v.matchStatus,
        enforcementStage: v.enforcementStage,
        statusCurrent: v.statusCurrent,
        statusCurrentMapped: v.statusCurrentMapped,
        status: v.status,
        severity: v.severity as CodeViolationDTO['severity'],
        violationType: v.violationType,
        description: v.description,
        isVacant: v.isVacant,
        vacateReason: v.vacateReason,
        hasDemoOrder: v.hasDemoOrder,
        demoIssuedDate: v.demoIssuedDate?.toISOString() ?? null,
        openedDate: v.openedDate?.toISOString() ?? null,
        initialInspectionDate: v.initialInspectionDate?.toISOString() ?? null,
        lastReInspectionDate: v.lastReInspectionDate?.toISOString() ?? null,
        complianceDate: v.complianceDate?.toISOString() ?? null,
        lastUpdatedSource: v.lastUpdatedSource?.toISOString() ?? null,
        violationDate: v.violationDate?.toISOString() ?? null,
        latestSourceRecordId: v.latestSourceRecordId,
        activeFeedStatus: v.activeFeedStatus as CodeViolationDTO['activeFeedStatus'],
        firstSeenInActiveFeedAt: v.firstSeenInActiveFeedAt?.toISOString() ?? null,
        lastSeenInActiveFeedAt: v.lastSeenInActiveFeedAt?.toISOString() ?? null,
        absentFromActiveFeedAt: v.absentFromActiveFeedAt?.toISOString() ?? null,
        createdAt: v.createdAt.toISOString(),
      };
      const arr = violationsByProp.get(v.propertyId);
      if (arr) arr.push(dto);
      else violationsByProp.set(v.propertyId, [dto]);
    }

    const rawTaxLiens = await prisma.$queryRaw<
      Array<{
        id: string;
        propertyId: string;
        sourceName: string;
        sourceObjectId: number;
        sourcePin: string;
        taxYear: string | null;
        amountCents: number;
        amountFormatted: string;
        matchStatus: string;
        observationStatus: string;
        firstObservedAt: Date;
        lastObservedAt: Date;
        latestSourceRecordId: string | null;
      }>
    >`
      SELECT
        tl.id, tl."propertyId", tl."sourceName", tl."sourceObjectId", tl."sourcePin",
        tl."taxYear", tl."amountCents", tl."amountFormatted",
        tl."matchStatus"::text AS "matchStatus",
        tl."observationStatus"::text AS "observationStatus",
        tl."firstObservedAt", tl."lastObservedAt", tl."latestSourceRecordId"
      FROM tax_lien_records tl
      INNER JOIN properties p ON p.id = tl."propertyId"
      WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
    `;
    const taxLiensByProp = new Map<string, OpportunityTaxLienInput[]>();
    for (const tl of rawTaxLiens) {
      const item: OpportunityTaxLienInput = {
        id: tl.id,
        sourceName: tl.sourceName,
        sourceObjectId: tl.sourceObjectId,
        sourcePin: tl.sourcePin,
        taxYear: tl.taxYear,
        amountCents: tl.amountCents,
        amountFormatted: tl.amountFormatted,
        matchStatus: tl.matchStatus,
        observationStatus: tl.observationStatus,
        firstObservedAt: tl.firstObservedAt.toISOString(),
        lastObservedAt: tl.lastObservedAt.toISOString(),
        latestSourceRecordId: tl.latestSourceRecordId,
      };
      const arr = taxLiensByProp.get(tl.propertyId);
      if (arr) arr.push(item);
      else taxLiensByProp.set(tl.propertyId, [item]);
    }

    const rawHotlines = await prisma.$queryRaw<
      Array<{
        id: string;
        propertyId: string;
        requestId: string | null;
        reportCategory: string | null;
        problemType: string | null;
        status: string | null;
        recordKind: string;
        reportedAt: Date | null;
        matchStatus: string;
      }>
    >`
      SELECT
        hr.id, hr."propertyId", hr."requestId", hr."reportCategory", hr."problemType",
        hr.status, hr."recordKind", hr."reportedAt", hr."matchStatus"
      FROM hotline_reports hr
      INNER JOIN properties p ON p.id = hr."propertyId"
      WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
    `;
    const hotlinesByProp = new Map<string, OpportunityHotlineReportInput[]>();
    for (const hr of rawHotlines) {
      const item: OpportunityHotlineReportInput = {
        id: hr.id,
        requestId: hr.requestId,
        reportCategory: hr.reportCategory,
        problemType: hr.problemType,
        status: hr.status,
        recordKind: hr.recordKind,
        reportedAt: hr.reportedAt?.toISOString() ?? null,
        matchStatus: hr.matchStatus,
      };
      const arr = hotlinesByProp.get(hr.propertyId);
      if (arr) arr.push(item);
      else hotlinesByProp.set(hr.propertyId, [item]);
    }
    const auxPreloadMs = Math.round(performance.now() - tAuxStart);

    // 3. Stream target INSIDE_OMAHA parcels in bounded keyset batches
    let cursorId = '';
    let readBatchCount = 0;
    let totalDbReadMs = 0;
    let totalScoreCpuMs = 0;
    let totalDbWriteMs = 0;
    let totalEvaluated = 0;
    let totalPersisted = 0;
    let writeChunksExecuted = 0;

    let totalPayloadBytes = 0;
    let minPayloadBytes = Infinity;
    let maxPayloadBytes = 0;

    const tierCounts: Record<string, number> = {};
    const confidenceCounts: Record<string, number> = {};
    const eligibilityCounts: Record<string, number> = {};

    const activeCodeIdList =
      options.mode === 'active-code' ? Array.from(activeCodePropertyIds) : [];

    while (true) {
      const tReadStart = performance.now();
      const extraFilter =
        options.mode === 'pins'
          ? Prisma.sql`AND p."parcelId" = ANY(${options.pins}::text[])`
          : options.mode === 'active-code'
          ? Prisma.sql`AND p."id" = ANY(${activeCodeIdList}::text[])`
          : Prisma.empty;

      const rows = await prisma.$queryRaw<
        Array<{
          id: string;
          parcelId: string;
          address: string;
          municipalJurisdiction: string;
          propertyType: string;
          countyClass: string | null;
          dcaAccountType: string | null;
          yearBuilt: number | null;
          squareFeet: number | null;
          hasAuthoritativeAddress: boolean;
          ownId: string | null;
          ownerName: string | null;
          absenteeStatus: string | null;
          outOfStateStatus: string | null;
          corporateStatus: string | null;
          mailingCity: string | null;
          mailingState: string | null;
          snapId: string | null;
          snapSourceName: string | null;
          snapSourceParcelId: string | null;
          snapAssessmentYear: number | null;
          snapEffectiveDate: Date | null;
          snapPublishedAt: Date | null;
          snapExtractedAt: Date | null;
          snapValuationState: string | null;
          snapTotalAssessedValue: string | null;
          snapTransferDateStatus: string | null;
          snapRecordedTransferDate: Date | null;
          snapRawTransferDate: string | null;
          snapSourceRecordId: string | null;
        }>
      >`
        SELECT
          p.id,
          p."parcelId",
          p.address,
          p."municipalJurisdiction"::text AS "municipalJurisdiction",
          p."propertyType",
          p."countyClass",
          p."dcaAccountType",
          p."yearBuilt",
          p."squareFeet",
          p."hasAuthoritativeAddress",
          o.id AS "ownId",
          o."ownerName",
          o."absenteeStatus",
          o."outOfStateStatus",
          o."corporateStatus",
          o."mailingCity",
          o."mailingState",
          s.id AS "snapId",
          s."sourceName" AS "snapSourceName",
          s."sourceParcelId" AS "snapSourceParcelId",
          s."assessmentYear" AS "snapAssessmentYear",
          s."assessmentEffectiveDate" AS "snapEffectiveDate",
          s."sourcePublishedAt" AS "snapPublishedAt",
          s."extractedAt" AS "snapExtractedAt",
          s."valuationState" AS "snapValuationState",
          s."totalAssessedValue"::text AS "snapTotalAssessedValue",
          s."transferDateStatus" AS "snapTransferDateStatus",
          s."recordedTransferDate" AS "snapRecordedTransferDate",
          s."rawRecordedTransferDate" AS "snapRawTransferDate",
          s."latestSourceRecordId" AS "snapSourceRecordId"
        FROM properties p
        LEFT JOIN LATERAL (
          SELECT id, "ownerName", "absenteeStatus", "outOfStateStatus", "corporateStatus", "mailingCity", "mailingState"
          FROM ownership_records
          WHERE "propertyId" = p.id
          ORDER BY "isCurrent" DESC, "createdAt" DESC
          LIMIT 1
        ) o ON true
        LEFT JOIN parcel_assessment_snapshots s
          ON s."propertyId" = p.id AND s."isLatest" = true
        WHERE p."municipalJurisdiction" = 'INSIDE_OMAHA'
          AND p.id > ${cursorId}
          ${extraFilter}
        ORDER BY p.id ASC
        LIMIT ${options.readBatchSize}
      `;
      totalDbReadMs += performance.now() - tReadStart;
      if (rows.length === 0) break;

      readBatchCount++;
      cursorId = rows[rows.length - 1].id;

      const tCpuStart = performance.now();
      const pendingUpdates: BulkScoreUpdateInput[] = [];

      for (const r of rows) {
        totalEvaluated++;
        const input: OpportunityScoreV2Input = {
          property: {
            id: r.id,
            parcelId: r.parcelId,
            address: r.address,
            municipalJurisdiction: r.municipalJurisdiction,
            propertyType: r.propertyType,
            countyClass: r.countyClass,
            dcaAccountType: r.dcaAccountType,
            yearBuilt: r.yearBuilt,
            squareFeet: r.squareFeet,
            hasAuthoritativeAddress: r.hasAuthoritativeAddress,
          },
          ownership: r.ownId
            ? {
                id: r.ownId,
                ownerName: r.ownerName,
                absenteeStatus: r.absenteeStatus,
                outOfStateStatus: r.outOfStateStatus,
                corporateStatus: r.corporateStatus,
                mailingCity: r.mailingCity,
                mailingState: r.mailingState,
              }
            : null,
          assessmentSnapshot: r.snapId
            ? {
                id: r.snapId,
                sourceName: r.snapSourceName,
                sourceParcelId: r.snapSourceParcelId,
                assessmentYear: r.snapAssessmentYear,
                assessmentEffectiveDate: r.snapEffectiveDate,
                sourcePublishedAt: r.snapPublishedAt,
                extractedAt: r.snapExtractedAt,
                valuationState: r.snapValuationState,
                totalAssessedValue:
                  r.snapTotalAssessedValue !== null ? Number(r.snapTotalAssessedValue) : null,
                transferDateStatus: r.snapTransferDateStatus,
                recordedTransferDate: r.snapRecordedTransferDate,
                rawRecordedTransferDate: r.snapRawTransferDate,
                latestSourceRecordId: r.snapSourceRecordId,
              }
            : null,
          taxLiens: taxLiensByProp.get(r.id) ?? [],
          codeViolations: violationsByProp.get(r.id) ?? [],
          hotlineReports: hotlinesByProp.get(r.id) ?? [],
          codeEnforcementPublisherContext: publisherCtx,
          referenceDate: options.referenceDate,
        };

        const scoreResult = calculateOpportunityScoreV2(input, SCORING_CONFIG_V2);
        const persisted = buildPropertyScorePersistenceRow(scoreResult);

        const byteLen = Buffer.byteLength(JSON.stringify(persisted.scoreBreakdownJson), 'utf8');
        totalPayloadBytes += byteLen;
        if (byteLen < minPayloadBytes) minPayloadBytes = byteLen;
        if (byteLen > maxPayloadBytes) maxPayloadBytes = byteLen;

        tierCounts[scoreResult.tier] = (tierCounts[scoreResult.tier] || 0) + 1;
        confidenceCounts[scoreResult.dataConfidence] =
          (confidenceCounts[scoreResult.dataConfidence] || 0) + 1;
        eligibilityCounts[scoreResult.eligibilityStatus] =
          (eligibilityCounts[scoreResult.eligibilityStatus] || 0) + 1;

        if (options.apply) {
          pendingUpdates.push({
            propertyId: r.id,
            opportunityScore: persisted.opportunityScore,
            dataConfidence: persisted.dataConfidence,
            scoreBreakdownJson: persisted.scoreBreakdownJson,
            lastScoredAt: persisted.lastScoredAt,
          });
        }
      }
      totalScoreCpuMs += performance.now() - tCpuStart;

      // Guarded bulk persistence ONLY when `--apply` was explicitly provided
      if (options.apply && pendingUpdates.length > 0) {
        const tWriteStart = performance.now();
        for (let offset = 0; offset < pendingUpdates.length; offset += options.writeChunkSize) {
          const chunk = pendingUpdates.slice(offset, offset + options.writeChunkSize);
          const bulkSql = buildBulkScoreUpdateSql(chunk);
          await prisma.$transaction(
            async (tx) => {
              const affected = await tx.$executeRaw(bulkSql);
              if (affected !== chunk.length) {
                throw new Error(
                  `ABORT: Bulk score UPDATE affected ${affected} rows, expected ${chunk.length}. Rolling back chunk.`
                );
              }
            },
            SCORE_WRITE_TX_OPTIONS
          );
          totalPersisted += chunk.length;
          writeChunksExecuted++;
        }
        totalDbWriteMs += performance.now() - tWriteStart;
      }

      if (options.mode === 'pins') break;
    }

    const totalWallMs = Math.round(performance.now() - tStart);
    const avgPayloadBytes =
      totalEvaluated > 0 ? Math.round(totalPayloadBytes / totalEvaluated) : 0;
    const totalPayloadMb = Number((totalPayloadBytes / (1024 * 1024)).toFixed(2));
    const estimatedChunks = Math.ceil(totalEvaluated / options.writeChunkSize);

    const summary = {
      dryRun: !options.apply,
      mode: options.mode,
      scoreVersion: SCORING_CONFIG_V2.scoreVersion,
      referenceDate: options.referenceDate.toISOString(),
      target: {
        endpoint: AUTHORIZED_NEON_DEV_ENDPOINT,
        database: meta.db,
        totalInsideOmahaInDb: Number(meta.inside_omaha),
        alreadyScoredBeforeRun: Number(meta.already_scored),
      },
      counts: {
        totalEvaluated,
        totalPersisted,
        writeChunksExecuted,
        eligibilityCounts,
        tierCounts,
        confidenceCounts,
      },
      payloadSizeEstimate: {
        minBytes: totalEvaluated > 0 ? minPayloadBytes : 0,
        avgBytes: avgPayloadBytes,
        maxBytes: maxPayloadBytes,
        rawJsonTotalMb: totalPayloadMb,
        estimatedPlannedWriteChunks: estimatedChunks,
      },
      timingMs: {
        auxPreloadMs,
        readBatchCount,
        totalDbReadMs: Math.round(totalDbReadMs),
        totalScoreCpuMs: Math.round(totalScoreCpuMs),
        totalDbWriteMs: Math.round(totalDbWriteMs),
        totalWallMs,
      },
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join('scripts', 'score-omaha-properties-v2.ts'));

if (isDirectExecution) {
  const opts = parseScoreCliArgs(process.argv.slice(2));
  runScoreCli(opts).catch((err) => {
    console.error('Opportunity scoring CLI failed:', err);
    process.exit(1);
  });
}
