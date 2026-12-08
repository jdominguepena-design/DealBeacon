import crypto from 'crypto';
import { NEBRASKAMAP_PARCEL_CONFIG } from './config';
import {
  ConsiderationStatus,
  InstrumentReferenceFormat,
  NebraskaMapRawAttributes,
  NormalizationOutcome,
  NormalizedNebraskaMapSnapshot,
  OfficialInstrumentLookup,
  TransferDateStatus,
  ValuationState,
} from './types';

const TEN_DIGIT_PIN_RE = /^\d{10}$/;
const TEN_DIGIT_YYYY_INSTRUMENT_RE = /^(19|20)\d{8}$/;
const LEGACY_NUMERIC_INSTRUMENT_RE = /^\d{5,9}$/;

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value * 100) / 100;
}

function epochMsToUtcDateParts(ms: unknown): { date: Date; iso: string } | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const iso = d.toISOString().slice(0, 10);
  // Normalize to UTC midnight for deterministic calendar-date comparisons and unique keys
  return { date: new Date(`${iso}T00:00:00.000Z`), iso };
}

/**
 * Validates and preserves leading zeros on an authoritative 10-digit Douglas County PIN.
 * Returns null if blank, whitespace, non-numeric, or not exactly 10 digits.
 */
export function normalizeAuthoritativeDouglasPin(raw: unknown): string | null {
  const s = cleanString(raw);
  if (!s) return null;
  if (!TEN_DIGIT_PIN_RE.test(s)) return null;
  return s;
}

/**
 * Classifies a verbatim `Source_Document` instrument reference without assuming deed type.
 */
export function classifyInstrumentReferenceFormat(
  instrumentReference: string | null
): InstrumentReferenceFormat | null {
  if (!instrumentReference) return null;
  if (TEN_DIGIT_YYYY_INSTRUMENT_RE.test(instrumentReference)) {
    return 'TEN_DIGIT_YYYY_INSTRUMENT';
  }
  if (LEGACY_NUMERIC_INSTRUMENT_RE.test(instrumentReference)) {
    return 'LEGACY_NUMERIC_REF';
  }
  return 'OTHER';
}

/**
 * Pre-scans a collection of Douglas County NebraskaMAP features to detect:
 * 1. Exact duplicate `Parcel_ID` values (rejected conservatively — fail closed).
 * 2. Shared multi-parcel `Source_Document` instrument references (prevents attributing
 *    combined portfolio consideration to a single parcel).
 */
export function buildDouglasSnapshotIndices(rawRecords: NebraskaMapRawAttributes[]): {
  duplicatePins: Set<string>;
  sharedInstrumentCounts: Map<string, number>;
} {
  const pinCounts = new Map<string, number>();
  const sharedInstrumentCounts = new Map<string, number>();

  for (const raw of rawRecords) {
    if (cleanString(raw.County_ID) !== NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId) {
      continue;
    }
    const pin = normalizeAuthoritativeDouglasPin(raw.Parcel_ID);
    if (!pin) continue;

    pinCounts.set(pin, (pinCounts.get(pin) ?? 0) + 1);

    const doc = cleanString(raw.Source_Document);
    if (doc) {
      sharedInstrumentCounts.set(doc, (sharedInstrumentCounts.get(doc) ?? 0) + 1);
    }
  }

  const duplicatePins = new Set<string>();
  for (const [pin, count] of pinCounts.entries()) {
    if (count > 1) duplicatePins.add(pin);
  }

  return { duplicatePins, sharedInstrumentCounts };
}

/**
 * Computes deterministic idempotency key for a specific property + source + effective date + content hash.
 * Supports multiple historical assessment years AND corrected source publications for the same effective
 * date without silently destroying prior snapshots.
 */
export function computeAssessmentSnapshotIdempotencyKey(params: {
  sourceName: string;
  propertyId: string;
  sourceParcelId: string;
  assessmentEffectiveDateIso: string;
  contentSha256: string;
}): string {
  const material = [
    params.sourceName,
    params.propertyId,
    params.sourceParcelId,
    params.assessmentEffectiveDateIso,
    params.contentSha256,
  ].join('|');
  return crypto.createHash('sha256').update(material).digest('hex');
}

/**
 * Safe Tier 1 Recorded Instrument lookup metadata.
 * - Never fabricates direct document PDF URLs.
 * - Never labels an instrument reference as a verified deed.
 * - Routes strictly to verified official Douglas County Register of Deeds portals.
 */
export function buildOfficialInstrumentLookup(
  instrumentReference: string | null,
  format?: InstrumentReferenceFormat | null
): OfficialInstrumentLookup | null {
  const cleanRef = cleanString(instrumentReference);
  if (!cleanRef) return null;

  const resolvedFormat = format ?? classifyInstrumentReferenceFormat(cleanRef) ?? 'OTHER';
  const portals = NEBRASKAMAP_PARCEL_CONFIG.officialDocumentPortals;

  if (resolvedFormat === 'LEGACY_NUMERIC_REF') {
    return {
      instrumentReference: cleanRef,
      format: resolvedFormat,
      label: 'Recorded Instrument Reference',
      portalUrl: portals.registerOfDeedsIndexBookUrl,
      portalLabel: portals.registerOfDeedsIndexBookLabel,
      secondaryPortalUrl: portals.registerOfDeedsPortalUrl,
      secondaryPortalLabel: portals.registerOfDeedsLabel,
      accessDisclosure: portals.accessDisclosure,
    };
  }

  return {
    instrumentReference: cleanRef,
    format: resolvedFormat,
    label: 'Recorded Instrument Reference',
    portalUrl: portals.registerOfDeedsPortalUrl,
    portalLabel: portals.registerOfDeedsLabel,
    accessDisclosure: portals.accessDisclosure,
  };
}

export interface NormalizeNebraskaMapOptions {
  /** Pre-computed count of Douglas County parcels sharing each Source_Document reference. */
  sharedInstrumentCounts?: Map<string, number>;
  /** Pre-computed set of duplicate source PINs to fail closed on. */
  duplicatePins?: Set<string>;
  /** Optional DealBeacon Property.countyClass for exempt zero-assessment flagging. */
  existingCountyClass?: string | null;
  /** Reference current calendar date YYYY-MM-DD (defaults to UTC today). */
  referenceTodayIso?: string;
  /** Extraction timestamp (defaults to now). */
  extractedAt?: Date;
}

/**
 * Pure, deterministic normalizer for a single NebraskaMAP Statewide Parcels record.
 * Enforces all Stage 19c financial, date, multi-parcel, and provenance guardrails.
 */
export function normalizeNebraskaMapParcel(
  raw: NebraskaMapRawAttributes,
  options: NormalizeNebraskaMapOptions = {}
): NormalizationOutcome {
  const rawCounty = cleanString(raw.County_ID);
  const rawPin = cleanString(raw.Parcel_ID);
  const oid = typeof raw.OBJECTID === 'number' && Number.isFinite(raw.OBJECTID) ? raw.OBJECTID : null;

  // 1. Strict Douglas County filter (`County_ID = '055'`)
  if (rawCounty !== NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId) {
    return {
      ok: false,
      rejected: {
        sourceObjectId: oid,
        rawParcelId: rawPin,
        rawCountyId: rawCounty,
        reasonCode: 'REJECT_NON_DOUGLAS_COUNTY',
        detail: `County_ID "${rawCounty ?? ''}" is not Douglas County ("055").`,
      },
    };
  }

  // 2. Exact 10-digit PIN validation preserving leading zeros
  if (!rawPin) {
    return {
      ok: false,
      rejected: {
        sourceObjectId: oid,
        rawParcelId: null,
        rawCountyId: rawCounty,
        reasonCode: 'REJECT_BLANK_PIN',
        detail: 'Blank Parcel_ID (unparcelled polygon/roadway/water feature).',
      },
    };
  }

  const parcelId = normalizeAuthoritativeDouglasPin(rawPin);
  if (!parcelId) {
    return {
      ok: false,
      rejected: {
        sourceObjectId: oid,
        rawParcelId: rawPin,
        rawCountyId: rawCounty,
        reasonCode: 'REJECT_INVALID_PIN_FORMAT',
        detail: `Parcel_ID "${rawPin}" is not a valid 10-digit Douglas County PIN.`,
      },
    };
  }

  // 3. Fail closed on duplicate source PINs
  if (options.duplicatePins?.has(parcelId)) {
    return {
      ok: false,
      rejected: {
        sourceObjectId: oid,
        rawParcelId: parcelId,
        rawCountyId: rawCounty,
        reasonCode: 'REJECT_DUPLICATE_SOURCE_PIN',
        detail: `Duplicate Parcel_ID "${parcelId}" encountered in NebraskaMAP source stream; rejected conservatively.`,
      },
    };
  }

  // 4. Authoritative assessment effective date (`CAMAUpdate`)
  const camaParts = epochMsToUtcDateParts(raw.CAMAUpdate);
  if (!camaParts) {
    return {
      ok: false,
      rejected: {
        sourceObjectId: oid,
        rawParcelId: parcelId,
        rawCountyId: rawCounty,
        reasonCode: 'REJECT_MISSING_EFFECTIVE_DATE',
        detail: `Missing or invalid CAMAUpdate effective date on Parcel_ID "${parcelId}".`,
      },
    };
  }
  const shapeParts = epochMsToUtcDateParts(raw.ShapeUpdate);
  const assessmentYear = Number(camaParts.iso.slice(0, 4));
  const extractedAt = options.extractedAt ?? new Date();
  const referenceTodayIso = options.referenceTodayIso ?? extractedAt.toISOString().slice(0, 10);

  const dataQualityFlags: string[] = [];
  const quarantineReasons: string[] = [];

  // 5. Assessed valuations (never market value) + Total = Land + Improvements check
  const totalAssessedValue = cleanNonNegativeNumber(raw.Total_Assessed_Value);
  const landAssessedValue = cleanNonNegativeNumber(raw.Land_Value);
  const improvementsAssessedValue = cleanNonNegativeNumber(raw.Improvements_Value);
  const otherImprRaw = cleanNonNegativeNumber(raw.Other_Impr_Value);
  const agLandRaw = cleanNonNegativeNumber(raw.Ag_Land_Value);
  const rcnRaw = cleanNonNegativeNumber(raw.RCN);

  const otherImprovementsValue = otherImprRaw !== null && otherImprRaw > 0 ? otherImprRaw : null;
  const agLandValue = agLandRaw !== null && agLandRaw > 0 ? agLandRaw : null;
  const replacementCostNew = rcnRaw !== null && rcnRaw > 0 ? rcnRaw : null;

  let valuationState: ValuationState = 'UNAVAILABLE';
  if (totalAssessedValue !== null) {
    if (totalAssessedValue > 0) {
      valuationState = 'ASSESSED_POSITIVE';
      if (totalAssessedValue > 10_000_000) {
        dataQualityFlags.push('HIGH_ASSESSED_VALUE_OVER_10M');
      }
    } else {
      valuationState = 'ZERO_ASSESSED_OR_EXEMPT';
      dataQualityFlags.push('ZERO_ASSESSED_VALUE');
      const cls = cleanString(options.existingCountyClass)?.toUpperCase();
      if (cls === 'E') {
        dataQualityFlags.push('TAX_EXEMPT_COUNTY_CLASS_E');
      } else if (cls === 'U') {
        dataQualityFlags.push('UTILITY_OR_ROW_COUNTY_CLASS_U');
      }
    }
  } else {
    dataQualityFlags.push('ASSESSED_VALUE_UNAVAILABLE');
  }

  let valuationSumMatches: boolean | null = null;
  let valuationSumDelta: number | null = null;
  if (
    totalAssessedValue !== null &&
    landAssessedValue !== null &&
    improvementsAssessedValue !== null
  ) {
    const sum = Math.round((landAssessedValue + improvementsAssessedValue) * 100) / 100;
    const delta = Math.round((totalAssessedValue - sum) * 100) / 100;
    valuationSumDelta = delta;
    valuationSumMatches = Math.abs(delta) === 0;
    if (!valuationSumMatches) {
      dataQualityFlags.push(`VALUATION_SUM_MISMATCH:${delta}`);
    }
  }

  // 6. Recorded transfer date validation & chronological quarantine
  const transferParts = epochMsToUtcDateParts(raw.Sales_Date);
  let recordedTransferDate: Date | null = null;
  let recordedTransferDateIso: string | null = null;
  let rawRecordedTransferDate: string | null = null;
  let transferDateStatus: TransferDateStatus = 'MISSING';

  if (transferParts) {
    if (transferParts.iso < '1900-01-01') {
      transferDateStatus = 'QUARANTINED_PRE_1900';
      rawRecordedTransferDate = transferParts.iso;
      dataQualityFlags.push(`PRE_1900_TRANSFER_DATE_QUARANTINED:${transferParts.iso}`);
      quarantineReasons.push(`Transfer date ${transferParts.iso} precedes 1900-01-01.`);
    } else if (transferParts.iso > camaParts.iso || transferParts.iso > referenceTodayIso) {
      transferDateStatus = 'QUARANTINED_FUTURE_OR_POST_SNAPSHOT';
      rawRecordedTransferDate = transferParts.iso;
      dataQualityFlags.push(`POST_SNAPSHOT_OR_FUTURE_TRANSFER_DATE_QUARANTINED:${transferParts.iso}`);
      quarantineReasons.push(
        `Transfer date ${transferParts.iso} exceeds snapshot effective date ${camaParts.iso} or current date ${referenceTodayIso}.`
      );
    } else {
      transferDateStatus = 'VALID';
      recordedTransferDate = transferParts.date;
      recordedTransferDateIso = transferParts.iso;
    }
  }

  // 7. Recorded instrument reference & multi-parcel shared instrument detection
  const instrumentReference = cleanString(raw.Source_Document);
  const instrumentReferenceFormat = classifyInstrumentReferenceFormat(instrumentReference);
  const sharedCount = instrumentReference
    ? (options.sharedInstrumentCounts?.get(instrumentReference) ?? 1)
    : 0;
  const isMultiParcelInstrument = sharedCount > 1;
  const sharedInstrumentParcelCount = isMultiParcelInstrument ? sharedCount : null;

  if (isMultiParcelInstrument) {
    dataQualityFlags.push(`SHARED_MULTI_PARCEL_INSTRUMENT:${sharedCount}_PARCELS`);
  }

  // 8. Recorded consideration guardrails
  //    - Never interpret $0 as a verified $0 market sale (store NULL + ZERO_OR_NON_MONETARY)
  //    - Never attribute a shared multi-parcel instrument's full consideration to one parcel
  //      (store recordedConsideration = NULL, sharedInstrumentConsideration = rawPositive)
  const rawPrice =
    typeof raw.Sales_Value === 'number' && Number.isFinite(raw.Sales_Value)
      ? Math.round(raw.Sales_Value * 100) / 100
      : null;

  let recordedConsideration: number | null = null;
  let sharedInstrumentConsideration: number | null = null;
  let considerationStatus: ConsiderationStatus = 'UNAVAILABLE';

  const hasTransferEvidence = Boolean(transferParts || instrumentReference || (rawPrice !== null && rawPrice > 0));
  if (hasTransferEvidence) {
    if (rawPrice !== null && rawPrice < 0) {
      considerationStatus = 'UNAVAILABLE';
      dataQualityFlags.push('NEGATIVE_CONSIDERATION_QUARANTINED');
      quarantineReasons.push(`Negative Sales_Value (${rawPrice}) quarantined.`);
    } else if (rawPrice === null || rawPrice === 0) {
      recordedConsideration = null;
      considerationStatus = 'ZERO_OR_NON_MONETARY';
      dataQualityFlags.push('NON_MONETARY_OR_ZERO_CONSIDERATION');
    } else if (isMultiParcelInstrument) {
      // Critical guardrail (#26): never attribute combined portfolio price to individual parcel
      recordedConsideration = null;
      sharedInstrumentConsideration = rawPrice;
      considerationStatus = 'MULTI_PARCEL_COMBINED_UNALLOCATED';
      if (rawPrice > 10_000_000) {
        dataQualityFlags.push('HIGH_MULTI_PARCEL_CONSIDERATION_OVER_10M');
      }
    } else if (rawPrice < 100) {
      recordedConsideration = rawPrice;
      considerationStatus = 'NOMINAL_UNDER_100';
      dataQualityFlags.push('NOMINAL_CONSIDERATION_UNDER_100');
    } else {
      recordedConsideration = rawPrice;
      considerationStatus = 'POSITIVE_SINGLE_PARCEL';
      if (rawPrice > 10_000_000) {
        dataQualityFlags.push('HIGH_RECORDED_CONSIDERATION_OVER_10M');
      }
    }
  }

  // 9. Sale_Useability — blank in Douglas County => NEVER classify as arm's-length
  const saleUseabilityCode = cleanString(raw.Sale_Useability);
  if (hasTransferEvidence && !saleUseabilityCode) {
    dataQualityFlags.push('SALE_USEABILITY_UNSPECIFIED');
  }

  // 10. School District & Raw CAMA Context (no unverified code translation)
  const schoolDistrictCode = cleanString(raw.School_District);
  const schoolDistrictName = cleanString(raw.School_District_Name);
  const taxDistrictCode = cleanString(raw.TAXDIST);
  const zoningCode = cleanString(raw.Zoning);
  const classificationCode = cleanString(raw.Classification_Code);
  const neighborhoodCode = cleanString(raw.Neighborhood);

  // 11. Sanitized allowlisted payload (excludes truncated Parcel_URL, broken State_PID, geometry)
  const sanitizedSourcePayload: Record<string, unknown> = {
    OBJECTID: oid,
    County_ID: NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId,
    Parcel_ID: parcelId,
    Total_Assessed_Value: raw.Total_Assessed_Value ?? null,
    Land_Value: raw.Land_Value ?? null,
    Improvements_Value: raw.Improvements_Value ?? null,
    Other_Impr_Value: raw.Other_Impr_Value ?? null,
    Ag_Land_Value: raw.Ag_Land_Value ?? null,
    RCN: raw.RCN ?? null,
    Sales_Date: raw.Sales_Date ?? null,
    Sales_Value: raw.Sales_Value ?? null,
    Sale_Useability: saleUseabilityCode,
    Source_Document: instrumentReference,
    School_District: schoolDistrictCode,
    School_District_Name: schoolDistrictName,
    TAXDIST: taxDistrictCode,
    Zoning: zoningCode,
    Classification_Code: classificationCode,
    Neighborhood: neighborhoodCode,
    CAMAUpdate: raw.CAMAUpdate ?? null,
    ShapeUpdate: raw.ShapeUpdate ?? null,
  };

  // Deterministic content hash over normalized authoritative fields
  const hashInput = {
    parcelId,
    countyId: NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId,
    assessmentEffectiveDateIso: camaParts.iso,
    shapeUpdateDateIso: shapeParts?.iso ?? null,
    totalAssessedValue,
    landAssessedValue,
    improvementsAssessedValue,
    otherImprovementsValue,
    agLandValue,
    replacementCostNew,
    valuationState,
    recordedTransferDateIso,
    rawRecordedTransferDate,
    transferDateStatus,
    recordedConsideration,
    sharedInstrumentConsideration,
    considerationStatus,
    instrumentReference,
    isMultiParcelInstrument,
    sharedInstrumentParcelCount,
    saleUseabilityCode,
    schoolDistrictCode,
    schoolDistrictName,
    taxDistrictCode,
    zoningCode,
    classificationCode,
    neighborhoodCode,
  };

  const contentSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify(hashInput))
    .digest('hex');

  const sourceVersionKey = `NEBRASKAMAP:${NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId}:${camaParts.iso}:${contentSha256.slice(0, 16)}`;

  const snapshot: NormalizedNebraskaMapSnapshot = {
    sourceName: NEBRASKAMAP_PARCEL_CONFIG.sourceName,
    sourceObjectId: oid ?? 0,
    sourceParcelId: parcelId,
    countyId: NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId,
    assessmentEffectiveDate: camaParts.date,
    assessmentEffectiveDateIso: camaParts.iso,
    shapeUpdateDate: shapeParts?.date ?? null,
    shapeUpdateDateIso: shapeParts?.iso ?? null,
    assessmentYear,
    sourcePublishedAt: null,
    extractedAt,
    totalAssessedValue,
    landAssessedValue,
    improvementsAssessedValue,
    otherImprovementsValue,
    agLandValue,
    replacementCostNew,
    valuationState,
    valuationSumMatches,
    valuationSumDelta,
    recordedTransferDate,
    recordedTransferDateIso,
    rawRecordedTransferDate,
    transferDateStatus,
    recordedConsideration,
    sharedInstrumentConsideration,
    considerationStatus,
    instrumentReference,
    instrumentReferenceFormat,
    isMultiParcelInstrument,
    sharedInstrumentParcelCount,
    saleUseabilityCode,
    armsLengthVerified: false,
    schoolDistrictCode,
    schoolDistrictName,
    taxDistrictCode,
    zoningCode,
    classificationCode,
    neighborhoodCode,
    dataQualityFlags,
    quarantineReason: quarantineReasons.length > 0 ? quarantineReasons.join(' ') : null,
    contentSha256,
    sourceVersionKey,
    sanitizedSourcePayload,
  };

  return { ok: true, snapshot };
}
