import type { PrismaClient } from '@prisma/client';
import { NextResponse, type NextRequest } from 'next/server';
import { prisma as defaultPrisma } from '@/lib/db';
import { requireAuthenticatedUser, type AuthenticatedUser } from '@/lib/auth';
import {
  ALLOWED_SAVED_EXPORT_QUERY_PARAMS,
  MAX_PUBLIC_EXPORT_ROWS,
  MAX_SAVED_EXPORT_ROWS,
  ResearchValidationError,
  assertAllowedQueryParams,
  parseLeadStatus,
  parsePriorityLevel,
  parseSavedListSort,
  parseStrictExportLimit,
  validateSavedSearchQuery,
} from '@/lib/research/constants';
import {
  PRIVATE_NO_STORE_HEADERS,
  handleResearchApiError,
} from '@/lib/research/http';
import {
  enforceUserWriteRateLimit,
  type ResearchRateLimitConfig,
} from '@/lib/research/rate-limit';
import { ALL_DISCOVERY_FILTER_KEYS } from '@/lib/properties/filter-helpers';
import {
  extractDiscoveryParamsFromSearchParams,
  parseDiscoveryFilterParams,
} from '@/lib/properties/discovery-query';
import { listEligiblePropertiesForExport } from '@/lib/repositories/property-repository';
import { listSavedPropertiesForExport } from '@/lib/repositories/investor-research-repository';
import { buildUtcExportFilename } from '@/lib/export/csv';
import {
  serializePublicPropertiesToCsv,
  serializeSavedPropertiesToCsv,
} from '@/lib/export/property-csv';

/**
 * Allowed query parameters for `GET /api/properties/export`.
 * Explicitly excludes `page`, `offset`, `userId`, `ownerId`, `fields`, `includeNotes`, etc.
 */
export const ALLOWED_PUBLIC_EXPORT_QUERY_PARAMS = [
  ...ALL_DISCOVERY_FILTER_KEYS,
  'limit',
] as const;

export interface ExportRouteDeps {
  db?: PrismaClient;
  requireUser?: () => Promise<AuthenticatedUser>;
  nowMs?: () => number;
  referenceDateIso?: string;
  publicExportRateLimitConfig?: ResearchRateLimitConfig;
  savedExportRateLimitConfig?: ResearchRateLimitConfig;
}

function resolveExportDeps(deps?: ExportRouteDeps) {
  return {
    db: deps?.db ?? defaultPrisma,
    requireUser: deps?.requireUser ?? requireAuthenticatedUser,
    nowMs: deps?.nowMs ?? (() => Date.now()),
    referenceDateIso: deps?.referenceDateIso,
    publicExportRateLimitConfig: deps?.publicExportRateLimitConfig,
    savedExportRateLimitConfig: deps?.savedExportRateLimitConfig,
  };
}

function assertNoDuplicateQueryParams(searchParams: URLSearchParams): void {
  const seen = new Set<string>();
  for (const key of searchParams.keys()) {
    if (seen.has(key)) {
      throw new ResearchValidationError(`Duplicate query parameter: ${key}.`);
    }
    seen.add(key);
  }
}

function buildCsvDownloadResponse(
  csvBody: string,
  meta: {
    filenamePrefix: string;
    exportedCount: number;
    totalMatches: number;
    limit: number;
    truncated: boolean;
    nowMs: number;
  }
): NextResponse {
  const filename = buildUtcExportFilename(meta.filenamePrefix, new Date(meta.nowMs));

  return new NextResponse(csvBody, {
    status: 200,
    headers: {
      ...PRIVATE_NO_STORE_HEADERS,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      Vary: 'Cookie',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-Export-Row-Count': String(meta.exportedCount),
      'X-Export-Total-Matches': String(meta.totalMatches),
      'X-Export-Limit': String(meta.limit),
      'X-Export-Truncated': meta.truncated ? 'true' : 'false',
    },
  });
}

/**
 * GET /api/properties/export
 *
 * Exports up to 1,000 Omaha-eligible public property records matching the active directory
 * filters and sorting. Requires a free authenticated account, validates all parameters
 * strictly (no silent limit clamping), and applies atomic per-user PostgreSQL rate limiting
 * (5 requests / 15 minutes).
 */
export async function handleExportPublicProperties(
  req: NextRequest | Request,
  deps?: ExportRouteDeps
): Promise<NextResponse> {
  try {
    const { db, requireUser, nowMs, referenceDateIso, publicExportRateLimitConfig } =
      resolveExportDeps(deps);
    const user = await requireUser();

    const url = new URL(req.url);
    assertNoDuplicateQueryParams(url.searchParams);
    assertAllowedQueryParams(url.searchParams, ALLOWED_PUBLIC_EXPORT_QUERY_PARAMS);

    const limit = parseStrictExportLimit(
      url.searchParams.get('limit'),
      MAX_PUBLIC_EXPORT_ROWS
    );

    const rawDiscovery = extractDiscoveryParamsFromSearchParams(url.searchParams);
    const { filters } = parseDiscoveryFilterParams(rawDiscovery, {
      strict: true,
      referenceDateIso,
    });

    const currentMs = nowMs();
    await enforceUserWriteRateLimit(user.id, 'export_public', {
      db,
      nowMs: currentMs,
      config: publicExportRateLimitConfig,
    });

    const result = await listEligiblePropertiesForExport(filters, { limit }, db);
    const csv = serializePublicPropertiesToCsv(result.properties);

    return buildCsvDownloadResponse(csv, {
      filenamePrefix: 'dealbeacon-omaha-properties',
      exportedCount: result.exportedCount,
      totalMatches: result.totalMatches,
      limit: result.limit,
      truncated: result.truncated,
      nowMs: currentMs,
    });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * GET /api/saved/export
 *
 * Exports up to 500 saved Omaha-eligible properties owned strictly by the authenticated
 * investor, matching the `/saved` dashboard's filters and sort order. Excludes private
 * note content (includes per-user note counts only) and applies atomic per-user PostgreSQL
 * rate limiting (10 requests / 15 minutes).
 */
export async function handleExportSavedProperties(
  req: NextRequest | Request,
  deps?: ExportRouteDeps
): Promise<NextResponse> {
  try {
    const { db, requireUser, nowMs, savedExportRateLimitConfig } =
      resolveExportDeps(deps);
    const user = await requireUser();

    const url = new URL(req.url);
    assertNoDuplicateQueryParams(url.searchParams);
    assertAllowedQueryParams(url.searchParams, ALLOWED_SAVED_EXPORT_QUERY_PARAMS);

    const rawStatus = url.searchParams.get('status');
    const rawPriority = url.searchParams.get('priority');
    const rawQuery = url.searchParams.get('q') ?? url.searchParams.get('query');
    const rawSort = url.searchParams.get('sort') ?? url.searchParams.get('sortBy');
    const rawLimit = url.searchParams.get('limit');

    const status =
      rawStatus && rawStatus !== 'ALL' ? parseLeadStatus(rawStatus) : undefined;
    const priority =
      rawPriority && rawPriority !== 'ALL' ? parsePriorityLevel(rawPriority) : undefined;
    const sortBy = parseSavedListSort(rawSort);
    const query = validateSavedSearchQuery(rawQuery);
    const limit = parseStrictExportLimit(rawLimit, MAX_SAVED_EXPORT_ROWS);

    const currentMs = nowMs();
    await enforceUserWriteRateLimit(user.id, 'export_saved', {
      db,
      nowMs: currentMs,
      config: savedExportRateLimitConfig,
    });

    const result = await listSavedPropertiesForExport(
      user.id,
      { status, priority, query, sortBy, limit },
      db
    );
    const csv = serializeSavedPropertiesToCsv(result.items);

    return buildCsvDownloadResponse(csv, {
      filenamePrefix: 'dealbeacon-saved-properties',
      exportedCount: result.exportedCount,
      totalMatches: result.totalMatches,
      limit: result.limit,
      truncated: result.truncated,
      nowMs: currentMs,
    });
  } catch (err) {
    return handleResearchApiError(err);
  }
}
