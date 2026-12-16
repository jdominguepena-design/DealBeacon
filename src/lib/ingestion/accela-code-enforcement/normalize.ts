import { createHash } from 'crypto';
import { AccelaRawFeature, CodeViolationMatchStatus, EnforcementStage } from './types';

export const QUARANTINED_CODE_VIOLATION_MATCH_STATUSES = [
  'PIN_CONFLICT_REVIEW_REQUIRED',
  'PIN_TRANSITION_PENDING_VERIFICATION',
] as const;

export function isQuarantinedCodeViolationMatchStatus(
  matchStatus?: string | null
): boolean {
  return (
    matchStatus === 'PIN_CONFLICT_REVIEW_REQUIRED' ||
    matchStatus === 'PIN_TRANSITION_PENDING_VERIFICATION'
  );
}

/**
 * Canonicalizes a Douglas County numeric PIN to 10 digits with leading zeros restored
 * when the trimmed upstream token consists strictly of 1–9 digits.
 * Non-numeric or empty inputs are returned trimmed without fabrication.
 *
 * NOTE: Raw upstream payloads stored in `source_records.rawPayloadJson` are never mutated.
 */
export function canonicalizeCountyPin(rawPin?: string | null): string {
  const trimmed = (rawPin || '').trim();
  if (!trimmed) return '';
  if (/^\d{1,9}$/.test(trimmed)) {
    return trimmed.padStart(10, '0');
  }
  return trimmed;
}

/**
 * Returns true only when an upstream PIN looks like a usable 9- or 10-digit Douglas County
 * parcel identifier (excluding blanks, placeholders, and non-zero/all-zero sentinels).
 */
export function isUsableCountyPin(rawPin?: string | null): boolean {
  const trimmed = (rawPin || '').trim();
  if (!/^\d{9,10}$/.test(trimmed)) return false;
  return !/^0+$/.test(trimmed);
}

export interface ExistingPinReconciliationState {
  propertyId?: string | null;
  sourcePin?: string | null;
  matchStatus?: string | null;
  linkedParcelId?: string | null;
}

export interface IncomingPinMatchState {
  rawSourcePin: string;
  canonicalPin: string;
  matchedProp?: { id: string; parcelId: string };
}

export interface CodeViolationPinUpdateDecision {
  /** Fields to apply to `code_violations` update payload (only keys that should change). */
  violationUpdate: {
    propertyId?: string | null;
    matchStatus?: CodeViolationMatchStatus;
    sourcePin?: string;
  };
  /** Target `propertyId` for any newly created immutable `SourceRecord`. */
  sourceRecordPropertyId: string | null;
  /** Target `matchedStatus` for any newly created immutable `SourceRecord`. */
  sourceRecordMatchedStatus: string;
  /** Effective matched state for collector run telemetry. */
  isMatched: boolean;
  /** Non-null when this record is quarantined (either newly or persistently). */
  quarantineKind: 'PIN_CONFLICT_REVIEW_REQUIRED' | 'PIN_TRANSITION_PENDING_VERIFICATION' | null;
  /** True when the `code_violations` row must be updated to persist a link/quarantine/PIN change. */
  needsRowUpdate: boolean;
}

/**
 * Fail-closed PIN reconciliation guardrail for updating an existing CodeViolation row.
 *
 * Invariants enforced:
 * 1. Quarantined rows NEVER auto-promote to `MATCHED_EXACT_PIN` or auto-attach a `propertyId`.
 * 2. Missing/unusable incoming PINs NEVER clear an existing valid `propertyId`.
 * 3. Live cross-parcel reassignments (existing `propertyId` != incoming matched parcel, or
 *    existing valid parcel vs conflicting usable incoming PIN) fail closed to
 *    `PIN_CONFLICT_REVIEW_REQUIRED` (`propertyId = null`) while preserving historical `sourcePin`.
 * 4. Previously unmatched historical rows whose incoming active PIN differs from the historical
 *    `sourcePin` fail closed to `PIN_TRANSITION_PENDING_VERIFICATION` (`propertyId = null`) until
 *    authoritatively verified (never assuming replat without evidence).
 * 5. Same-parcel matches canonicalize 9-digit `sourcePin` to the exact 10-digit `parcelId`.
 */
export function resolveCodeViolationPinUpdate(
  existing: ExistingPinReconciliationState,
  incoming: IncomingPinMatchState
): CodeViolationPinUpdateDecision {
  const existingMatchStatus = existing.matchStatus || 'UNMATCHED_COUNTY_PIN';

  // 1. Persistent quarantine: never auto-promote or re-attach propertyId on repeat imports
  if (isQuarantinedCodeViolationMatchStatus(existingMatchStatus)) {
    const quarantineStatus = existingMatchStatus as
      | 'PIN_CONFLICT_REVIEW_REQUIRED'
      | 'PIN_TRANSITION_PENDING_VERIFICATION';
    const needsUnlink = existing.propertyId !== null && existing.propertyId !== undefined;
    return {
      violationUpdate: needsUnlink
        ? { propertyId: null, matchStatus: quarantineStatus }
        : {},
      sourceRecordPropertyId: null,
      sourceRecordMatchedStatus: quarantineStatus,
      isMatched: false,
      quarantineKind: quarantineStatus,
      needsRowUpdate: needsUnlink,
    };
  }

  const canonicalExistingSourcePin = canonicalizeCountyPin(existing.sourcePin);
  const canonicalExistingLinkedPin = canonicalizeCountyPin(existing.linkedParcelId);
  const existingHasUsableSourcePin = isUsableCountyPin(existing.sourcePin);
  const incomingHasUsablePin = isUsableCountyPin(incoming.rawSourcePin);

  // 2. Missing or unusable incoming PIN: NEVER clear an existing valid property association
  if (!incomingHasUsablePin) {
    const hasExistingLink = Boolean(existing.propertyId);
    return {
      violationUpdate: {},
      sourceRecordPropertyId: existing.propertyId ?? null,
      sourceRecordMatchedStatus: hasExistingLink ? 'MATCHED' : 'UNMATCHED',
      isMatched: hasExistingLink,
      quarantineKind: null,
      needsRowUpdate: false,
    };
  }

  // 3. Existing row already linked to a canonical property
  if (existing.propertyId) {
    // 3a. Incoming matches a DIFFERENT live canonical parcel -> fail-closed cross-parcel conflict
    if (incoming.matchedProp && incoming.matchedProp.id !== existing.propertyId) {
      return {
        violationUpdate: {
          propertyId: null,
          matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
        },
        sourceRecordPropertyId: null,
        sourceRecordMatchedStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
        isMatched: false,
        quarantineKind: 'PIN_CONFLICT_REVIEW_REQUIRED',
        needsRowUpdate: true,
      };
    }

    // 3b. Incoming matches the SAME linked propertyId
    if (incoming.matchedProp && incoming.matchedProp.id === existing.propertyId) {
      // Catch pre-existing corrupted rows where historical sourcePin diverged from linked parcelId
      if (
        existingHasUsableSourcePin &&
        canonicalExistingSourcePin !== incoming.matchedProp.parcelId
      ) {
        return {
          violationUpdate: {
            propertyId: null,
            matchStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
          },
          sourceRecordPropertyId: null,
          sourceRecordMatchedStatus: 'PIN_CONFLICT_REVIEW_REQUIRED',
          isMatched: false,
          quarantineKind: 'PIN_CONFLICT_REVIEW_REQUIRED',
          needsRowUpdate: true,
        };
      }

      const needsPinCanonicalization = existing.sourcePin !== incoming.matchedProp.parcelId;
      const needsStatusFix = existingMatchStatus !== 'MATCHED_EXACT_PIN';
      return {
        violationUpdate:
          needsPinCanonicalization || needsStatusFix
            ? {
                propertyId: incoming.matchedProp.id,
                matchStatus: 'MATCHED_EXACT_PIN',
                ...(needsPinCanonicalization ? { sourcePin: incoming.matchedProp.parcelId } : {}),
              }
            : {},
        sourceRecordPropertyId: incoming.matchedProp.id,
        sourceRecordMatchedStatus: 'MATCHED',
        isMatched: true,
        quarantineKind: null,
        // Pure leading-zero formatting on an already-matched unchanged row does not force
        // an unnecessary rewrite on every sync; canonicalization applies whenever the row
        // is inserted, updated, or reconciled via scripts/reconcile-code-violation-pins.ts.
        needsRowUpdate: needsStatusFix,
      };
    }

    // 3c. Incoming PIN did NOT match any canonical parcel in this batch (unmatched/unusable PIN):
    //     Preserve existing valid parcel association untouched (never clear a valid link solely
    //     because the incoming feed carries an unmatched or missing PIN).
    return {
      violationUpdate: {},
      sourceRecordPropertyId: existing.propertyId,
      sourceRecordMatchedStatus: 'MATCHED',
      isMatched: true,
      quarantineKind: null,
      needsRowUpdate: false,
    };
  }

  // 4. Existing row was previously UNMATCHED (propertyId is null)
  if (incoming.matchedProp) {
    // 4a. Historical sourcePin was a DIFFERENT usable PIN -> unverified PIN transition (Option A: quarantine)
    if (
      existingHasUsableSourcePin &&
      canonicalExistingSourcePin !== incoming.matchedProp.parcelId
    ) {
      return {
        violationUpdate: {
          propertyId: null,
          matchStatus: 'PIN_TRANSITION_PENDING_VERIFICATION',
        },
        sourceRecordPropertyId: null,
        sourceRecordMatchedStatus: 'PIN_TRANSITION_PENDING_VERIFICATION',
        isMatched: false,
        quarantineKind: 'PIN_TRANSITION_PENDING_VERIFICATION',
        needsRowUpdate: true,
      };
    }

    // 4b. Exact same PIN (or historical sourcePin was blank/unusable) -> safe exact match
    return {
      violationUpdate: {
        propertyId: incoming.matchedProp.id,
        matchStatus: 'MATCHED_EXACT_PIN',
        sourcePin: incoming.matchedProp.parcelId,
      },
      sourceRecordPropertyId: incoming.matchedProp.id,
      sourceRecordMatchedStatus: 'MATCHED',
      isMatched: true,
      quarantineKind: null,
      needsRowUpdate: true,
    };
  }

  // 5. Still unmatched
  return {
    violationUpdate: {},
    sourceRecordPropertyId: null,
    sourceRecordMatchedStatus: 'UNMATCHED',
    isMatched: false,
    quarantineKind: null,
    needsRowUpdate: false,
  };
}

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
