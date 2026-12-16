/**
 * Reusable client-side CSV download helper for DealBeacon Stage 20b.3 exports.
 *
 * Security & Reliability Guarantees:
 * - Uses authenticated same-origin fetch (`credentials: 'same-origin'`, `cache: 'no-store'`);
 *   never reads or exposes session tokens in JavaScript or URLs.
 * - Verifies HTTP status and `Content-Type: text/csv` before downloading so JSON/HTML error
 *   responses are never downloaded as broken CSV files.
 * - Preserves raw server CSV bytes (UTF-8 BOM + CRLF + RFC 4180 cells) untouched via `Blob`.
 * - Validates server-provided `Content-Disposition` filenames against a strict safe regex,
 *   falling back to a static filename if absent or unsafe.
 * - Parses `X-Export-Row-Count`, `X-Export-Total-Matches`, `X-Export-Limit`, and
 *   `X-Export-Truncated` response metadata accurately.
 * - Always revokes temporary object URLs after triggering the browser download.
 */

import type { LeadStatus, PriorityLevel } from '@/types';
import type { SavedListSortOption } from '@/lib/research/constants';
import {
  ALL_DISCOVERY_FILTER_KEYS,
  type DiscoveryFilterParams,
} from '@/lib/properties/filter-helpers';
import { sanitizeSortOption } from '@/lib/properties/discovery-constants';
import { normalizeSearchQuery } from '@/lib/ui-helpers';

export const EXCEL_PIN_IMPORT_NOTE =
  'Excel tip: Import via Data → From Text/CSV and set parcel_pin to Text to preserve leading zeros.';

const SAFE_CSV_FILENAME_RE = /^[a-zA-Z0-9._-]+\.csv$/;

export interface CsvExportMetadata {
  rowCount: number | null;
  totalMatches: number | null;
  limit: number | null;
  truncated: boolean;
  filename: string;
}

export type CsvDownloadResult =
  | {
      ok: true;
      meta: CsvExportMetadata;
    }
  | {
      ok: false;
      kind:
        | 'auth_expired'
        | 'validation'
        | 'rate_limited'
        | 'invalid_content_type'
        | 'server_error'
        | 'network';
      status?: number;
      retryAfterSeconds?: number;
      message: string;
    };

/**
 * Builds the `/api/properties/export` URL preserving all 24 active discovery filters
 * and supported sort options while strictly excluding pagination (`page`) parameters.
 */
export function buildPublicExportUrl(filters: DiscoveryFilterParams): string {
  const params = new URLSearchParams();
  for (const key of ALL_DISCOVERY_FILTER_KEYS) {
    const raw = filters[key];
    if (!raw || raw === 'ALL') continue;
    if (key === 'sortBy') {
      const cleanSort = sanitizeSortOption(raw);
      if (cleanSort !== 'pin_asc') {
        params.set(key, cleanSort);
      }
      continue;
    }
    const trimmed = key === 'query' ? normalizeSearchQuery(raw) : raw.trim();
    if (trimmed) {
      params.set(key, trimmed);
    }
  }
  const qs = params.toString();
  return qs ? `/api/properties/export?${qs}` : '/api/properties/export';
}

/**
 * Builds the `/api/saved/export` URL preserving active status, priority, search,
 * and sorting filters while strictly excluding pagination parameters.
 */
export function buildSavedExportUrl(filters: {
  status?: LeadStatus | 'ALL';
  priority?: PriorityLevel | 'ALL';
  q?: string;
  sort?: SavedListSortOption;
}): string {
  const params = new URLSearchParams();
  if (filters.status && filters.status !== 'ALL') {
    params.set('status', filters.status);
  }
  if (filters.priority && filters.priority !== 'ALL') {
    params.set('priority', filters.priority);
  }
  const trimmedQ = filters.q?.trim();
  if (trimmedQ) {
    params.set('q', trimmedQ);
  }
  if (filters.sort && filters.sort !== 'updated_desc') {
    params.set('sort', filters.sort);
  }
  const qs = params.toString();
  return qs ? `/api/saved/export?${qs}` : '/api/saved/export';
}

/**
 * Extracts and strictly validates a `.csv` filename from a `Content-Disposition` header.
 * Rejects path traversal, quotes, whitespace, or non-CSV names and falls back safely.
 */
export function extractSafeCsvFilename(
  contentDisposition: string | null,
  fallbackFilename: string
): string {
  if (!contentDisposition) return fallbackFilename;

  const quotedMatch = /filename\s*=\s*"([^"]+)"/i.exec(contentDisposition);
  const unquotedMatch = !quotedMatch
    ? /filename\s*=\s*([^;\s]+)/i.exec(contentDisposition)
    : null;
  const candidate = (quotedMatch?.[1] ?? unquotedMatch?.[1] ?? '').trim();

  if (
    candidate.length > 0 &&
    candidate.length <= 120 &&
    !candidate.includes('..') &&
    SAFE_CSV_FILENAME_RE.test(candidate)
  ) {
    return candidate;
  }
  return fallbackFilename;
}

function parseOptionalHeaderInt(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function defaultTriggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    // Revoke temporary object URL after the browser initiates the download
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 0);
  }
}

async function extractJsonErrorMessage(
  res: Response,
  fallback: string
): Promise<string> {
  try {
    const ct = res.headers.get('content-type') ?? '';
    if (ct.toLowerCase().includes('application/json')) {
      const json = (await res.json()) as { error?: unknown };
      if (typeof json.error === 'string' && json.error.trim().length > 0) {
        return json.error.trim();
      }
    }
  } catch {
    // Fall back to generic message
  }
  return fallback;
}

export interface DownloadCsvOptions {
  fallbackFilename: string;
  fetchFn?: typeof fetch;
  triggerBlobDownload?: (blob: Blob, filename: string) => void;
}

/**
 * Performs an authenticated same-origin CSV download while verifying status codes,
 * `text/csv` MIME type, safe filenames, and export metadata headers.
 */
export async function downloadCsvFromEndpoint(
  url: string,
  options: DownloadCsvOptions
): Promise<CsvDownloadResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const triggerDownload = options.triggerBlobDownload ?? defaultTriggerBlobDownload;

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'text/csv',
      },
    });
  } catch {
    return {
      ok: false,
      kind: 'network',
      message: 'Network error while exporting CSV. Please check your connection and try again.',
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      kind: 'auth_expired',
      status: 401,
      message: 'Your session expired. Please sign in again to export CSV files.',
    };
  }

  if (res.status === 429) {
    const retryAfterSeconds = parseOptionalHeaderInt(res.headers.get('retry-after')) ?? undefined;
    return {
      ok: false,
      kind: 'rate_limited',
      status: 429,
      retryAfterSeconds,
      message: retryAfterSeconds
        ? `Export rate limit reached. Please wait ${retryAfterSeconds} seconds before exporting again.`
        : 'Export rate limit reached. Please wait a few minutes before exporting again.',
    };
  }

  if (res.status === 400) {
    const message = await extractJsonErrorMessage(
      res,
      'Invalid export filter or limit parameters. Adjust your filters and try again.'
    );
    return {
      ok: false,
      kind: 'validation',
      status: 400,
      message,
    };
  }

  if (!res.ok) {
    const message = await extractJsonErrorMessage(
      res,
      'Unable to generate CSV export right now. Please try again shortly.'
    );
    return {
      ok: false,
      kind: 'server_error',
      status: res.status,
      message,
    };
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.startsWith('text/csv')) {
    return {
      ok: false,
      kind: 'invalid_content_type',
      status: res.status,
      message: 'Unexpected server response format. CSV download was cancelled.',
    };
  }

  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    return {
      ok: false,
      kind: 'network',
      message: 'Export download was interrupted before finishing. Please try again.',
    };
  }

  const filename = extractSafeCsvFilename(
    res.headers.get('content-disposition'),
    options.fallbackFilename
  );

  const meta: CsvExportMetadata = {
    rowCount: parseOptionalHeaderInt(res.headers.get('x-export-row-count')),
    totalMatches: parseOptionalHeaderInt(res.headers.get('x-export-total-matches')),
    limit: parseOptionalHeaderInt(res.headers.get('x-export-limit')),
    truncated: (res.headers.get('x-export-truncated') ?? '').toLowerCase() === 'true',
    filename,
  };

  triggerDownload(blob, filename);

  return {
    ok: true,
    meta,
  };
}
