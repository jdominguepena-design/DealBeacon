import { createHash } from 'crypto';
import { AccelaRawFeature, EnforcementStage } from './types';

export function deriveViolationSeverity(isVacant: boolean, hasDemoOrder: boolean): 'CRITICAL' | 'HIGH' | 'MEDIUM' {
  if (hasDemoOrder) return 'CRITICAL';
  if (isVacant) return 'HIGH';
  return 'MEDIUM';
}

function normalizeDateToken(val?: number | string | null): string {
  const parsed = parseAccelaDate(val);
  return parsed ? String(parsed.getTime()) : '';
}

function normalizeTextToken(val?: string | null): string {
  return (val || '').trim();
}

/**
 * Builds the deterministic canonical representation of authoritative Accela / Omaha
 * Code Violation fields. Used both as the SHA-256 hash preimage and for full-content
 * collision verification before reusing any existing immutable SourceRecord snapshot.
 */
export function canonicalizeAccelaPayload(raw: Partial<AccelaRawFeature> | Record<string, any>): string {
  return [
    `permit:${normalizeTextToken(raw.permitnum)}`,
    `pin:${normalizeTextToken(raw.pin)}`,
    `type:${normalizeTextToken(raw.casetype)}`,
    `class:${normalizeTextToken(raw.caserecordclassmapped)}`,
    `status:${normalizeTextToken(raw.statuscurrent)}`,
    `mapped:${normalizeTextToken(raw.statuscurrentmapped)}`,
    `vacant:${normalizeTextToken(raw.vacant).toLowerCase()}`,
    `vacateReason:${normalizeTextToken(raw.vacate_reason)}`,
    `demo:${normalizeTextToken(raw.demo_order).toLowerCase()}`,
    `demoDate:${normalizeDateToken(raw.demo_issued_date)}`,
    `firstProc:${normalizeDateToken(raw.first_process_date)}`,
    `initInsp:${normalizeDateToken(raw.initial_inspection)}`,
    `lastReInsp:${normalizeDateToken(raw.last_re_inspection)}`,
    `firstDead:${normalizeDateToken(raw.first_compliance_deadline)}`,
    `extDead:${normalizeDateToken(raw.extended_compliance_deadline)}`,
    `compDate:${normalizeDateToken(raw.compliance_date)}`,
    `lastUpd:${normalizeDateToken(raw.lastupdated)}`,
    `addr:${normalizeTextToken(raw.originaladdress1)}`,
    `city:${normalizeTextToken(raw.originalcity)}`,
    `state:${normalizeTextToken(raw.originalstate)}`,
    `zip:${normalizeTextToken(raw.originalzip)}`,
    `link:${normalizeTextToken(raw.link)}`,
  ].join('|');
}

/**
 * Full-content equivalence check guarding against truncated SHA-256 hash collisions
 * or contradictory SourceRecord payloads sharing the same versioned identifier.
 */
export function areAccelaPayloadsEquivalent(
  a: Partial<AccelaRawFeature> | Record<string, any> | null | undefined,
  b: Partial<AccelaRawFeature> | Record<string, any> | null | undefined
): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return canonicalizeAccelaPayload(a) === canonicalizeAccelaPayload(b);
}

/**
 * Computes a deterministic 16-hex-char SHA-256 content fingerprint over authoritative
 * Accela / Omaha Code Violation fields so repeated imports can distinguish INSERTED,
 * UPDATED, and UNCHANGED records without creating duplicate SourceRecord snapshots.
 */
export function computeAccelaContentHash(raw: Partial<AccelaRawFeature> | Record<string, any>): string {
  return createHash('sha256').update(canonicalizeAccelaPayload(raw)).digest('hex').substring(0, 16);
}

/**
 * Builds an immutable versioned SourceRecord identifier (`${caseNumber}@${contentHash}`).
 */
export function buildVersionedAccelaSourceRecordId(caseNumber: string, contentHash: string): string {
  return `${caseNumber.trim()}@${contentHash}`;
}

/**
 * Extracts the content hash from an existing versioned SourceRecord.sourceRecordId (`caseNumber@hash`),
 * or computes it from rawPayloadJson for legacy in-place SourceRecord identifiers (`caseNumber`).
 */
export function resolveExistingSourceContentHash(sourceRecord?: {
  sourceRecordId?: string | null;
  rawPayloadJson?: any;
} | null): string | null {
  if (!sourceRecord) return null;
  const srId = (sourceRecord.sourceRecordId || '').trim();
  const atIdx = srId.indexOf('@');
  if (atIdx !== -1 && srId.length > atIdx + 1) {
    return srId.slice(atIdx + 1);
  }
  if (sourceRecord.rawPayloadJson && typeof sourceRecord.rawPayloadJson === 'object') {
    return computeAccelaContentHash(sourceRecord.rawPayloadJson);
  }
  return null;
}

export function classifyEnforcementStage(
  statusCurrentMapped?: string,
  statusCurrent?: string
): EnforcementStage {
  const mapped = (statusCurrentMapped || '').trim().toLowerCase();
  const raw = (statusCurrent || '').trim().toLowerCase();

  // 1. Legal citation issued
  if (mapped === 'citation issued' || raw.includes('citation')) {
    return 'ACTIVE_LEGAL_CITATION';
  }

  // 2. Closed with no violation verified / unfounded (check before generic violation check)
  if (raw.includes('no violation') || raw.includes('unfounded')) {
    return 'CLOSED_UNFOUNDED';
  }

  // 3. Active confirmed violation
  if (
    mapped === 'active violation' ||
    raw === 'in violation' ||
    raw === 'in violation/notices to be sent' ||
    raw.includes('violation')
  ) {
    return 'ACTIVE_CONFIRMED_VIOLATION';
  }

  // 4. Inspection scheduled or pending review
  if (
    mapped === 'inspection scheduled' ||
    raw.includes('scheduled') ||
    raw.includes('awaiting') ||
    raw.includes('review')
  ) {
    return 'INSPECTION_PENDING';
  }

  // 5. Closed complied
  if (raw.includes('complied') || raw.includes('compliance')) {
    return 'CLOSED_COMPLIED';
  }

  // 6. Generic closed or historical dismissal
  if (
    mapped === 'closed' ||
    mapped === 'citation record closed' ||
    raw.includes('closed') ||
    raw.includes('dismissed') ||
    raw.includes('void')
  ) {
    return 'CLOSED_HISTORICAL';
  }

  return 'UNKNOWN_STAGE';
}

export function parseAccelaDate(val?: number | string | null): Date | null {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    if (val <= 0) return null;
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
  }
  const parsedInt = parseInt(val, 10);
  if (!isNaN(parsedInt) && String(parsedInt) === String(val).trim()) {
    if (parsedInt <= 0) return null;
    const d = new Date(parsedInt);
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}
