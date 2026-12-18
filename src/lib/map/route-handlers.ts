import type { PrismaClient } from '@prisma/client';
import { NextResponse, type NextRequest } from 'next/server';
import { prisma as defaultPrisma } from '@/lib/db';
import {
  ResearchNotFoundError,
  ResearchValidationError,
} from '@/lib/research/constants';
import { handleResearchApiError } from '@/lib/research/http';
import {
  parseMapPreviewQuery,
  parseMapPropertiesQuery,
} from '@/lib/map/validation';
import {
  getMapPropertyPreviewById,
  queryMapProperties,
} from '@/lib/repositories/map-repository';
import {
  defaultMapRateLimiter,
  extractMapClientIpKey,
  MAP_CORE_RATE_LIMIT,
  type InMemorySlidingWindowLimiter,
  type MapRateLimitRule,
} from '@/lib/map/rate-limit';

/**
 * Public-data-only response headers for Stage 20b.5 Map Explorer endpoints.
 * These routes NEVER read session cookies or query private investor tables
 * (`saved_properties`, `property_notes`), so short public caching is strictly safe.
 */
export const PUBLIC_MAP_HEADERS = {
  'Cache-Control': 'public, max-age=30, stale-while-revalidate=60',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-DealBeacon-Data-Scope': 'PUBLIC_OMAHA_RECORDS_ONLY',
} as const;

const PROPERTY_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

export interface MapRouteDeps {
  db?: PrismaClient;
  referenceDateIso?: string;
  rateLimiter?: InMemorySlidingWindowLimiter;
  skipRateLimit?: boolean;
}

export function enforcePublicMapRateLimit(
  req: Request,
  rule: MapRateLimitRule,
  deps?: MapRouteDeps
): NextResponse | null {
  if (deps?.skipRateLimit) return null;
  const limiter = deps?.rateLimiter ?? defaultMapRateLimiter;
  const clientKey = extractMapClientIpKey(req);
  const verdict = limiter.check(clientKey, rule);
  if (!verdict.allowed) {
    return NextResponse.json(
      {
        error: 'Too many map requests. Please pause briefly and try again.',
        code: 'RATE_LIMITED',
        retryAfterSeconds: verdict.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(verdict.retryAfterSeconds),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      }
    );
  }
  return null;
}

function resolveMapDeps(deps?: MapRouteDeps) {
  return {
    db: deps?.db ?? defaultPrisma,
    referenceDateIso: deps?.referenceDateIso,
  };
}

/**
 * GET /api/map/properties
 *
 * Public Omaha-only viewport query supporting:
 * - Server-side zoom-scaled grid clustering (zoom < 14.5 or dense viewport)
 * - Bounded compact point markers (<= 400) + explicit stacked-coordinate metadata
 * - 100% discovery filter parity + optional score/tax-sale map refinements
 * - Deterministically paginated sidebar list synced to the active query
 *
 * Strictly public-data-only: never reads session state or private investor tables.
 */
export async function handleGetMapProperties(
  req: NextRequest | Request,
  deps?: MapRouteDeps
): Promise<NextResponse> {
  try {
    const limited = enforcePublicMapRateLimit(req, MAP_CORE_RATE_LIMIT, deps);
    if (limited) return limited;

    const { db, referenceDateIso } = resolveMapDeps(deps);
    const url = new URL(req.url);
    const parsed = parseMapPropertiesQuery(url.searchParams, {
      referenceDateIso,
    });

    const data = await queryMapProperties(parsed, db);
    return NextResponse.json(data, {
      status: 200,
      headers: PUBLIC_MAP_HEADERS,
    });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * GET /api/map/preview/[id]
 *
 * Public Omaha-only property preview payload for clicked map markers and
 * stacked-coordinate parcel selectors.
 *
 * Returns HTTP 400 on malformed IDs/query params and HTTP 404 when the parcel
 * does not exist or is outside City of Omaha municipal limits.
 * Strictly public-data-only: never reads or exposes private saved/note records.
 */
export async function handleGetMapPropertyPreview(
  req: NextRequest | Request,
  rawId: string,
  deps?: MapRouteDeps
): Promise<NextResponse> {
  try {
    const limited = enforcePublicMapRateLimit(req, MAP_CORE_RATE_LIMIT, deps);
    if (limited) return limited;

    const { db } = resolveMapDeps(deps);
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || !PROPERTY_ID_RE.test(id)) {
      throw new ResearchValidationError('Invalid property identifier.');
    }

    const url = new URL(req.url);
    const previewOptions = parseMapPreviewQuery(url.searchParams);

    const preview = await getMapPropertyPreviewById(id, previewOptions, db);
    if (!preview) {
      throw new ResearchNotFoundError(
        'Eligible Omaha property not found.'
      );
    }

    return NextResponse.json(preview, {
      status: 200,
      headers: PUBLIC_MAP_HEADERS,
    });
  } catch (err) {
    return handleResearchApiError(err);
  }
}
