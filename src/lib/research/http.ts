import { NextResponse } from 'next/server';
import { ForbiddenError, UnauthenticatedError } from '@/lib/auth';
import {
  ResearchLimitReachedError,
  ResearchNotFoundError,
  ResearchPayloadTooLargeError,
  ResearchRateLimitError,
  ResearchValidationError,
} from '@/lib/research/constants';
import { isPrismaMissingTableError } from '@/lib/repositories/property-repository';

export const PRIVATE_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
} as const;

export function privateJsonResponse(
  body: unknown,
  init?: { status?: number; headers?: Record<string, string> }
): NextResponse {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: {
      ...PRIVATE_NO_STORE_HEADERS,
      ...(init?.headers ?? {}),
    },
  });
}

/**
 * Safely reads and parses a JSON object body while strictly enforcing a byte cap
 * against both Content-Length and actual UTF-8 payload length.
 *
 * When `allowEmpty` is true, an empty body returns `{}`.
 */
export async function parseBoundedJsonObject(
  req: Request,
  maxBytes: number,
  options?: { allowEmpty?: boolean }
): Promise<Record<string, unknown>> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new ResearchPayloadTooLargeError(
        `Request body exceeds the ${maxBytes}-byte limit.`
      );
    }
  }

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    throw new ResearchValidationError('Unable to read request body.');
  }

  const byteLength = Buffer.byteLength(rawText, 'utf8');
  if (byteLength > maxBytes) {
    throw new ResearchPayloadTooLargeError(
      `Request body exceeds the ${maxBytes}-byte limit.`
    );
  }

  if (rawText.trim().length === 0) {
    if (options?.allowEmpty) {
      return {};
    }
    throw new ResearchValidationError('Request body must be a JSON object.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ResearchValidationError('Request body must be valid JSON.');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ResearchValidationError('Request body must be a JSON object.');
  }

  return parsed as Record<string, unknown>;
}

/**
 * Maps known domain/auth errors to clean, minimal HTTP JSON responses with
 * `Cache-Control: private, no-store`. Never exposes stack traces, DB internals,
 * or private user identifiers.
 */
export function handleResearchApiError(err: unknown): NextResponse {
  if (err instanceof UnauthenticatedError) {
    return privateJsonResponse(
      { error: err.message, code: err.code },
      { status: 401 }
    );
  }
  if (err instanceof ForbiddenError) {
    return privateJsonResponse(
      { error: err.message, code: err.code },
      { status: 403 }
    );
  }
  if (err instanceof ResearchValidationError) {
    return privateJsonResponse(
      { error: err.message, code: err.code },
      { status: 400 }
    );
  }
  if (err instanceof ResearchNotFoundError) {
    return privateJsonResponse(
      { error: err.message, code: err.code },
      { status: 404 }
    );
  }
  if (err instanceof ResearchLimitReachedError) {
    return privateJsonResponse(
      { error: err.message, code: err.code },
      { status: 409 }
    );
  }
  if (err instanceof ResearchPayloadTooLargeError) {
    return privateJsonResponse(
      { error: err.message, code: err.code },
      { status: 413 }
    );
  }
  if (err instanceof ResearchRateLimitError) {
    return privateJsonResponse(
      { error: err.message, code: err.code },
      {
        status: 429,
        headers: { 'Retry-After': String(err.retryAfterSeconds) },
      }
    );
  }
  if (isPrismaMissingTableError(err)) {
    return privateJsonResponse(
      {
        error: 'Database schema setup is pending on this environment.',
        code: 'MIGRATION_PENDING',
      },
      { status: 503 }
    );
  }

  console.error('[DealBeacon Research API] Unexpected error:', err);
  return privateJsonResponse(
    {
      error: 'An unexpected error occurred while processing your request.',
      code: 'INTERNAL_ERROR',
    },
    { status: 500 }
  );
}
