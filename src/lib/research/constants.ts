import type { LeadStatus, PriorityLevel } from '@/types';

export const LEAD_STATUS_VALUES = [
  'NEW',
  'RESEARCHING',
  'CONTACTING',
  'FOLLOW_UP',
  'INTERESTED',
  'NOT_INTERESTED',
  'CLOSED_DEAL',
] as const satisfies readonly LeadStatus[];

export const PRIORITY_LEVEL_VALUES = [
  'LOW',
  'NORMAL',
  'HIGH',
  'URGENT',
] as const satisfies readonly PriorityLevel[];

export const SAVED_LIST_SORT_VALUES = [
  'updated_desc',
  'created_desc',
  'assessed_desc',
] as const;

export type SavedListSortOption = (typeof SAVED_LIST_SORT_VALUES)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  NEW: 'New',
  RESEARCHING: 'Researching',
  CONTACTING: 'Contacting',
  FOLLOW_UP: 'Follow Up',
  INTERESTED: 'Interested',
  NOT_INTERESTED: 'Not Interested',
  CLOSED_DEAL: 'Closed Deal',
};

export const PRIORITY_LEVEL_LABELS: Record<PriorityLevel, string> = {
  LOW: 'Low',
  NORMAL: 'Normal',
  HIGH: 'High',
  URGENT: 'Urgent',
};

export const MAX_NOTE_CONTENT_LENGTH = 2_000;
export const MAX_SAVED_SEARCH_QUERY_LENGTH = 120;
export const MAX_SAVED_PROPERTIES_PER_USER = 500;
export const MAX_NOTES_PER_PROPERTY_PER_USER = 50;
export const MAX_SAVED_LIST_PAGE_SIZE = 50;
export const DEFAULT_SAVED_LIST_PAGE_SIZE = 25;
export const MAX_PUBLIC_EXPORT_ROWS = 1_000;
export const MAX_SAVED_EXPORT_ROWS = MAX_SAVED_PROPERTIES_PER_USER;
export const MAX_SAVE_BODY_BYTES = 2_048; // 2 KB
export const MAX_NOTE_BODY_BYTES = 8_192; // 8 KB

export const ALLOWED_SAVE_BODY_KEYS = ['status', 'priority'] as const;
export const ALLOWED_NOTE_BODY_KEYS = ['content'] as const;
export const ALLOWED_SAVED_LIST_QUERY_PARAMS = [
  'status',
  'priority',
  'q',
  'query',
  'sort',
  'sortBy',
  'page',
  'pageSize',
] as const;
export const ALLOWED_SAVED_EXPORT_QUERY_PARAMS = [
  'status',
  'priority',
  'q',
  'query',
  'sort',
  'sortBy',
  'limit',
] as const;

export class ResearchValidationError extends Error {
  readonly status = 400;
  readonly code = 'VALIDATION_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'ResearchValidationError';
  }
}

export class ResearchPayloadTooLargeError extends Error {
  readonly status = 413;
  readonly code = 'PAYLOAD_TOO_LARGE';
  constructor(message = 'Request payload exceeds maximum allowed size.') {
    super(message);
    this.name = 'ResearchPayloadTooLargeError';
  }
}

export class ResearchNotFoundError extends Error {
  readonly status = 404;
  readonly code = 'NOT_FOUND';
  constructor(message = 'Requested resource was not found.') {
    super(message);
    this.name = 'ResearchNotFoundError';
  }
}

export class ResearchLimitReachedError extends Error {
  readonly status = 409;
  readonly code = 'LIMIT_REACHED';
  constructor(message: string) {
    super(message);
    this.name = 'ResearchLimitReachedError';
  }
}

export class ResearchRateLimitError extends Error {
  readonly status = 429;
  readonly code = 'RATE_LIMITED';
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super('Too many requests. Please wait before trying again.');
    this.name = 'ResearchRateLimitError';
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

const LEAD_STATUS_SET = new Set<string>(LEAD_STATUS_VALUES);
const PRIORITY_LEVEL_SET = new Set<string>(PRIORITY_LEVEL_VALUES);
const SORT_SET = new Set<string>(SAVED_LIST_SORT_VALUES);

export function isValidLeadStatus(value: unknown): value is LeadStatus {
  return typeof value === 'string' && LEAD_STATUS_SET.has(value);
}

export function isValidPriorityLevel(value: unknown): value is PriorityLevel {
  return typeof value === 'string' && PRIORITY_LEVEL_SET.has(value);
}

export function parseLeadStatus(value: unknown): LeadStatus {
  if (!isValidLeadStatus(value)) {
    throw new ResearchValidationError(
      `Invalid lead status. Allowed values: ${LEAD_STATUS_VALUES.join(', ')}.`
    );
  }
  return value;
}

export function parsePriorityLevel(value: unknown): PriorityLevel {
  if (!isValidPriorityLevel(value)) {
    throw new ResearchValidationError(
      `Invalid priority level. Allowed values: ${PRIORITY_LEVEL_VALUES.join(', ')}.`
    );
  }
  return value;
}

export function parseSavedListSort(value: string | null | undefined): SavedListSortOption {
  if (!value) return 'updated_desc';
  if (!SORT_SET.has(value)) {
    throw new ResearchValidationError(
      `Invalid sort option. Allowed values: ${SAVED_LIST_SORT_VALUES.join(', ')}.`
    );
  }
  return value as SavedListSortOption;
}

export function validateEntityId(raw: unknown, label = 'ID'): string {
  if (typeof raw !== 'string') {
    throw new ResearchValidationError(`Invalid ${label}.`);
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 128 ||
    /[\u0000-\u001F\u007F\s]/.test(trimmed)
  ) {
    throw new ResearchValidationError(`Invalid ${label}.`);
  }
  return trimmed;
}

/**
 * Normalizes and validates plain-text private investor note content.
 * Strips disallowed ASCII control characters (preserving newlines and tabs),
 * enforces non-empty content and a 2,000-character upper bound.
 */
export function validateNoteContent(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ResearchValidationError('Note content must be a string.');
  }

  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();

  if (normalized.length === 0) {
    throw new ResearchValidationError('Note content cannot be empty.');
  }

  if (normalized.length > MAX_NOTE_CONTENT_LENGTH) {
    throw new ResearchValidationError(
      `Note content must be ${MAX_NOTE_CONTENT_LENGTH.toLocaleString()} characters or fewer.`
    );
  }

  return normalized;
}

export function assertAllowedBodyKeys(
  body: Record<string, unknown>,
  allowedKeys: readonly string[]
): void {
  const allowed = new Set<string>(allowedKeys);
  const unexpected = Object.keys(body).filter((key) => !allowed.has(key));
  if (unexpected.length > 0) {
    throw new ResearchValidationError(
      `Unexpected field(s) in request body: ${unexpected.slice(0, 5).join(', ')}.`
    );
  }
}

export function assertAllowedQueryParams(
  searchParams: URLSearchParams,
  allowedKeys: readonly string[]
): void {
  const allowed = new Set<string>(allowedKeys);
  const unexpected: string[] = [];
  for (const key of searchParams.keys()) {
    if (!allowed.has(key) && !unexpected.includes(key)) {
      unexpected.push(key);
    }
  }
  if (unexpected.length > 0) {
    throw new ResearchValidationError(
      `Unexpected query parameter(s): ${unexpected.slice(0, 5).join(', ')}.`
    );
  }
}

export function validateSavedSearchQuery(
  raw: string | null | undefined
): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (/[\u0000-\u001F\u007F]/.test(raw)) {
    throw new ResearchValidationError('Search query contains invalid control characters.');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > MAX_SAVED_SEARCH_QUERY_LENGTH) {
    throw new ResearchValidationError(
      `Search query must be ${MAX_SAVED_SEARCH_QUERY_LENGTH} characters or fewer.`
    );
  }
  return trimmed;
}

export function parsePositiveIntQueryParam(
  raw: string | null | undefined,
  defaultValue: number,
  maxValue: number,
  label: string
): number {
  if (!raw || raw.trim() === '') return defaultValue;
  if (!/^\d+$/.test(raw.trim())) {
    throw new ResearchValidationError(`Invalid ${label}.`);
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ResearchValidationError(`Invalid ${label}.`);
  }
  return Math.min(parsed, maxValue);
}

/**
 * Strictly validates an optional CSV export row limit WITHOUT silent clamping.
 * Rejects non-integers, 0, negative numbers, decimals, and values above `maxLimit`
 * with HTTP 400 `VALIDATION_ERROR`.
 */
export function parseStrictExportLimit(
  raw: string | null | undefined,
  maxLimit: number
): number {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return maxLimit;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ResearchValidationError(
      `Invalid limit. Expected a whole number between 1 and ${maxLimit}.`
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maxLimit) {
    throw new ResearchValidationError(
      `Export limit must be between 1 and ${maxLimit} rows.`
    );
  }
  return parsed;
}
