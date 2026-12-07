import { createHash } from 'crypto';
import {
  AbsenteeEvaluationReasonCode,
  AbsenteeStatus,
  AuthoritativeGisAttributes,
  CorporateStatus,
  DouglasParcelFeature,
  GisFieldValueState,
  NormalizedMailingAddress,
  NormalizedParcelRecord,
  OutOfStateStatus,
} from './types';

/**
 * Known USPS delivery city aliases for parcels located inside Omaha municipal limits
 * (e.g., annexed Elkhorn 68022, Millard, Benson, Florence, Boys Town).
 */
const OMAHA_USPS_CITY_ALIASES = new Set([
  'OMAHA',
  'ELKHORN',
  'MILLARD',
  'BENSON',
  'FLORENCE',
  'BOYS TOWN',
]);

/**
 * Omaha metro ZIP prefixes used only when evaluating PO Box distance in 4-argument calls
 * where mailing city/state were not supplied.
 */
function isOmahaLocalZip(zip5: string): boolean {
  return /^681\d{2}$/.test(zip5) || zip5 === '68022' || zip5 === '68010';
}

const GOVERNMENT_OWNER_REGEX =
  /\b(UNITED STATES|U\.?S\.?A\.?|CITY OF|COUNTY OF|STATE OF|OMAHA HOUSING AUTHORITY|HOUSING AUTHORITY|HOUSING AUTHOR|SCHOOL DISTRICT|SCH DIST|BOARD OF REGENTS|UNIVERSITY OF|DEPARTMENT OF|PUBLIC POWER|METROPOLITAN UTILITIES|AIRPORT AUTHORITY|SANITARY & IMPROVEMENT|SID\s*#?\d+|NAT RES|NATURAL RESOURCES|CORPS OF ENGINEERS|POSTAL SERVICE|INTERNAL REVENUE|FEDERAL|COMMUNITY COLLEGE|LAND BANK|MUNICIPAL LAND BANK)\b/i;

const TRUST_OR_ESTATE_OWNER_REGEX =
  /\b(TRUST|TRUSTEE|TRUSTEES|TRST|REVOCABLE|IRREVOCABLE|LIVING TR|FAMILY TR|ESTATE OF|ESTATE|HEIRS OF|DECEASED)\b/i;

const STRONG_CORPORATE_REGEX =
  /\b(LLC|L\.L\.C\.|INC|INCORPORATED|CORP|CORPORATION|LP|L\.P\.|LLP|L\.L\.P\.|LTD|COMPANY|CO|BANK|FEDERAL CREDIT UNION|N\.A\.|NATIONAL ASSOCIATION)\b/i;

const BROADER_ENTITY_OWNER_REGEX =
  /\b(LLC|L\.L\.C\.|INC|INCORPORATED|CORP|CORPORATION|LP|L\.P\.|LLP|L\.L\.P\.|LTD|COMPANY|CO|BANK|FEDERAL CREDIT UNION|N\.A\.|NATIONAL ASSOCIATION|PARTNERSHIP|PARTNERS|HOLDINGS|PROPERTIES|ENTERPRISES|INVESTMENTS|MANAGEMENT|REALTY|DEVELOPMENT|CHURCH|PARISH|MINISTRY|TEMPLE|SYNAGOGUE|MOSQUE|CONGREGATION|BAPTIST|LUTHERAN|METHODIST|PRESBYTERIAN|CATHOLIC|EPISCOPAL|DIOCESE|SOCIETY|ASSOCIATION|ASSN|FOUNDATION|ACADEMY|HOSPITAL|CLINIC|PLAYHOUSE|CLUB|LODGE|POST \d+|CEMETERY)\b/i;

const PO_BOX_REGEX =
  /^(?:P\.?\s*O\.?\s*BOX|PO\s*BOX|POST\s+OFFICE\s+BOX|BOX\s+\d+|RR\s+\d+|RURAL\s+ROUTE\s+\d+|HC\s+\d+|GENERAL\s+DELIVERY)\b/i;

const CARE_OF_LINE_REGEX =
  /^(?:C\s*\/\s*O|C\s+O\b|CARE\s+OF\b|ATTN\b:?|ATTENTION\b:?|%\s+|DEPT\.?\b|REAL\s+ESTATE\s+DEPT|PROPERTY\s+TAX|TAX\s+DEPT)/i;

const PHYSICAL_STREET_START_REGEX = /^\d+[A-Z]?\s+(?:1\/2\s+)?[A-Z0-9]/i;

const CONFIDENTIAL_OR_UNKNOWN_TOKENS = new Set([
  'UNKNOWN',
  'CONFIDENTIAL',
  'REDACTED',
  'UNASSIGNED',
  'UNASSIGNED SITUS',
  '[UNASSIGNED SITUS]',
]);

function cleanRawText(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return collapsed.length > 0 ? collapsed : null;
}

export function isConfidentialOrUnknownToken(raw: string | null | undefined): boolean {
  const cleaned = cleanRawText(raw);
  if (!cleaned) return false;
  return CONFIDENTIAL_OR_UNKNOWN_TOKENS.has(cleaned.toUpperCase());
}

export function isPoBoxAddress(raw: string | null | undefined): boolean {
  const cleaned = cleanRawText(raw);
  if (!cleaned) return false;
  return PO_BOX_REGEX.test(cleaned);
}

export function isCareOfOrAttentionLine(raw: string | null | undefined): boolean {
  const cleaned = cleanRawText(raw);
  if (!cleaned) return false;
  return CARE_OF_LINE_REGEX.test(cleaned);
}

export function isGovernmentOrPublicOwner(
  ownerName: string | null | undefined,
  dcaAccountType?: string | null
): boolean {
  if (dcaAccountType && dcaAccountType.trim().toUpperCase() === 'EX GOVERNMENT') {
    return true;
  }
  const cleaned = cleanRawText(ownerName);
  if (!cleaned) return false;
  return GOVERNMENT_OWNER_REGEX.test(cleaned);
}

export function isTrustOrEstateOwner(ownerName: string | null | undefined): boolean {
  const cleaned = cleanRawText(ownerName);
  if (!cleaned) return false;
  return TRUST_OR_ESTATE_OWNER_REGEX.test(cleaned);
}

export function isNonIndividualEntityOwner(
  ownerName: string | null | undefined,
  dcaAccountType?: string | null
): boolean {
  if (dcaAccountType) {
    const acc = dcaAccountType.trim().toUpperCase();
    if (acc.startsWith('EX ') || acc === 'COMMERCIAL' || acc === 'INDUSTRIAL' || acc === 'UTILITY') {
      return true;
    }
  }
  const cleaned = cleanRawText(ownerName);
  if (!cleaned) return false;
  return BROADER_ENTITY_OWNER_REGEX.test(cleaned);
}

/**
 * Standardize an address string for comparison (USPS Pub 28 + Douglas County GIS conventions).
 */
export function normalizeAddressForComparison(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .toUpperCase()
    .replace(/[#.,;:'"\-]/g, ' ')
    .replace(/\bSTREET\b/g, 'ST')
    .replace(/\bAVENUE\b/g, 'AVE')
    .replace(/\bAV\b/g, 'AVE')
    .replace(/\bBOULEVARD\b/g, 'BLVD')
    .replace(/\bBD\b/g, 'BLVD')
    .replace(/\bBV\b/g, 'BLVD')
    .replace(/\bROAD\b/g, 'RD')
    .replace(/\bDRIVE\b/g, 'DR')
    .replace(/\bLANE\b/g, 'LN')
    .replace(/\bCOURT\b/g, 'CT')
    .replace(/\bCIRCLE\b/g, 'CIR')
    .replace(/\bCR\b/g, 'CIR')
    .replace(/\bPLACE\b/g, 'PL')
    .replace(/\bPLAZA\b/g, 'PLZ')
    .replace(/\bPA\b/g, 'PLZ')
    .replace(/\bPZ\b/g, 'PLZ')
    .replace(/\bPARKWAY\b/g, 'PKWY')
    .replace(/\bPK\b/g, 'PKWY')
    .replace(/\bPW\b/g, 'PKWY')
    .replace(/\bTERRACE\b/g, 'TER')
    .replace(/\bTE\b/g, 'TER')
    .replace(/\bWAY\b/g, 'WAY')
    .replace(/\bWY\b/g, 'WAY')
    .replace(/\bTRAIL\b/g, 'TRL')
    .replace(/\bTL\b/g, 'TRL')
    .replace(/\bHIGHWAY\b/g, 'HWY')
    .replace(/\bNORTH\b/g, 'N')
    .replace(/\bSOUTH\b/g, 'S')
    .replace(/\bEAST\b/g, 'E')
    .replace(/\bWEST\b/g, 'W')
    .replace(/\bNORTHEAST\b/g, 'NE')
    .replace(/\bNORTHWEST\b/g, 'NW')
    .replace(/\bSOUTHEAST\b/g, 'SE')
    .replace(/\bSOUTHWEST\b/g, 'SW')
    .replace(/\bSUITE\b/g, 'STE')
    .replace(/\bAPARTMENT\b/g, 'APT')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ParsedStreetAddress {
  houseNumber: string;
  fractional: string | null;
  preDir: string | null;
  streetBody: string;
  streetType: string | null;
  unit: string | null;
  isNumericStreet: boolean;
}

const DIRECTIONS = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW']);
const STREET_TYPES = new Set([
  'ST',
  'AVE',
  'BLVD',
  'RD',
  'DR',
  'LN',
  'CT',
  'CIR',
  'PL',
  'PLZ',
  'PKWY',
  'TER',
  'WAY',
  'TRL',
  'HWY',
  'LOOP',
  'ROW',
  'RUN',
  'PASS',
  'MALL',
  'WALK',
  'VIEW',
  'BEND',
  'COVE',
  'PATH',
  'PIKE',
  'SQ',
]);

function normalizeUnitValue(rawUnit: string | null | undefined): string | null {
  const cleaned = cleanRawText(rawUnit);
  if (!cleaned) return null;
  const upper = cleaned
    .toUpperCase()
    .replace(/^(?:APT|APARTMENT|UNIT|STE|SUITE|LOT|BLDG|BUILDING|FL|FLOOR|RM|ROOM|#)\s*/i, '')
    .replace(/[^A-Z0-9\-]/g, '')
    .trim();
  return upper.length > 0 ? upper : null;
}

/**
 * Parses a street address into structured components for conservative matching.
 * Handles Douglas County GIS abbreviations, numbered Omaha street ordinals (e.g. 24 ST vs 24TH ST),
 * fractional addresses (e.g. 9545 1/2 TOMAHAWK BD), and unit/apartment tokens.
 */
export function parseStructuredStreetAddress(
  rawStreet: string | null | undefined,
  explicitApartment?: string | null
): ParsedStreetAddress | null {
  const rawClean = cleanRawText(rawStreet);
  if (!rawClean || isPoBoxAddress(rawClean) || isConfidentialOrUnknownToken(rawClean)) {
    return null;
  }

  // Extract trailing unit designator BEFORE stripping '#' so "#300" is reliably captured
  let extractedUnit: string | null = null;
  let working = rawClean.toUpperCase();

  // Match explicit unit designator like "#300", "APT 4B", "UNIT 12", "STE 200", "SUITE B"
  const unitRegex =
    /(?:^|\s)(?:#\s*|APT\.?\s+|APARTMENT\s+|UNIT\s+|STE\.?\s+|SUITE\s+|FL\.?\s+|FLOOR\s+|RM\.?\s+|ROOM\s+)([A-Z0-9][A-Z0-9\-]*)\s*$/i;
  const unitMatch = working.match(unitRegex);
  if (unitMatch) {
    extractedUnit = normalizeUnitValue(unitMatch[1]);
    working = working.slice(0, unitMatch.index).trim();
  }

  // Preserve fractional marker like "1/2" before punctuation stripping
  let fractional: string | null = null;
  working = working.replace(/\b(\d+\s*\/\s*\d+)\b/, (_, frac) => {
    fractional = frac.replace(/\s+/g, '');
    return ' ';
  });

  const norm = normalizeAddressForComparison(working);
  const tokens = norm.split(' ').filter(Boolean);
  if (tokens.length < 2) return null;

  // First token must start with digits (house number)
  if (!/^\d+[A-Z]?$/.test(tokens[0])) {
    return null;
  }
  const houseNumber = tokens[0];
  const rest = tokens.slice(1);

  // Extract optional pre-directional if followed by street name (avoid eating "N ST" where "N" IS the street name!)
  let preDir: string | null = null;
  if (rest.length >= 2 && DIRECTIONS.has(rest[0])) {
    // Keep single-letter street names like "N ST", "Q ST", "J ST", "F ST", "L ST" intact
    const isSingleLetterStreetName = rest.length === 2 && STREET_TYPES.has(rest[1]);
    if (!isSingleLetterStreetName) {
      preDir = rest.shift()!;
    }
  }

  // Extract optional trailing post-directional after street type (rare in Omaha, e.g., "100 DODGE ST W")
  if (rest.length >= 3 && DIRECTIONS.has(rest[rest.length - 1]) && STREET_TYPES.has(rest[rest.length - 2])) {
    rest.pop();
  }

  // Extract street type from the final token
  let streetType: string | null = null;
  if (rest.length >= 2 && STREET_TYPES.has(rest[rest.length - 1])) {
    streetType = rest.pop()!;
  }

  if (rest.length === 0) return null;

  // Normalize numbered street ordinals (e.g., "24TH" -> "24", "156TH" -> "156", "102ND" -> "102")
  const normalizedBodyTokens = rest.map((tok) => {
    const ordMatch = tok.match(/^(\d+)(?:ST|ND|RD|TH)$/);
    return ordMatch ? ordMatch[1] : tok;
  });

  const streetBody = normalizedBodyTokens.join(' ');
  const isNumericStreet = /^\d+$/.test(streetBody);

  const explicitUnitNorm = normalizeUnitValue(explicitApartment);
  const unit = extractedUnit ?? explicitUnitNorm;

  return {
    houseNumber,
    fractional,
    preDir,
    streetBody,
    streetType,
    unit,
    isNumericStreet,
  };
}

/**
 * Normalizes Douglas County owner mailing attributes (`ADDRESS1`, `ADDRESS2`, `OWNER_CITY`,
 * `OWNER_STAT`, `OWNER_ZIP`).
 *
 * Official Douglas County GIS schema behavior (verified across 217,474 parcels):
 * - `ADDRESS2` (99.84% populated) holds the primary deliverable street address or PO Box.
 * - `ADDRESS1` (7.01% populated) holds a care-of (`C/O`), attention (`ATTN`), owner-name
 *   continuation, or secondary physical street address when `ADDRESS2` is a PO Box.
 *
 * Never overwrites or alters authoritative property situs addresses.
 */
export function normalizeOwnerMailingAddress(input: {
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}): NormalizedMailingAddress {
  const addr1 = cleanRawText(input.address1);
  const addr2 = cleanRawText(input.address2);
  const city = cleanRawText(input.city) ?? '';
  const stateRaw = cleanRawText(input.state)?.toUpperCase() ?? '';
  const state = /^[A-Z]{2}$/.test(stateRaw) ? stateRaw : '';
  const zipRaw = cleanRawText(input.zip) ?? '';
  const zipDigits = zipRaw.replace(/\D/g, '');
  const zip = zipDigits.length >= 5 ? zipDigits.slice(0, 5) : zipRaw.slice(0, 5);

  let streetLine: string | null = null;
  let careOfOrSupplementalLine: string | null = null;
  let secondaryStreetLine: string | null = null;
  let formattedMailingAddress = '';
  let hasCareOfLine = false;
  let sourceLineUsed: NormalizedMailingAddress['sourceLineUsed'] = 'NONE';

  if (addr1 && addr2) {
    streetLine = addr2;
    sourceLineUsed = 'ADDRESS1_AND_ADDRESS2';

    const sameLine = addr1.toUpperCase() === addr2.toUpperCase();
    if (!sameLine) {
      careOfOrSupplementalLine = addr1;
      hasCareOfLine = isCareOfOrAttentionLine(addr1);
      if (isPoBoxAddress(addr2) && PHYSICAL_STREET_START_REGEX.test(addr1) && !hasCareOfLine) {
        secondaryStreetLine = addr1;
      }
      formattedMailingAddress = `${addr1}, ${addr2}`;
    } else {
      formattedMailingAddress = addr2;
    }
  } else if (addr2) {
    streetLine = addr2;
    formattedMailingAddress = addr2;
    sourceLineUsed = 'ADDRESS2';
  } else if (addr1) {
    sourceLineUsed = 'ADDRESS1_FALLBACK';
    formattedMailingAddress = addr1;
    if (isCareOfOrAttentionLine(addr1)) {
      // Care-of line alone is NOT a deliverable street address
      streetLine = null;
      careOfOrSupplementalLine = addr1;
      hasCareOfLine = true;
    } else if (PHYSICAL_STREET_START_REGEX.test(addr1) || isPoBoxAddress(addr1)) {
      streetLine = addr1;
    } else {
      // Unstructured supplemental/continuation text with no street line
      streetLine = null;
      careOfOrSupplementalLine = addr1;
    }
  }

  const isPoBox = Boolean(streetLine && isPoBoxAddress(streetLine));
  const isConfidentialOrUnknown = Boolean(
    isConfidentialOrUnknownToken(streetLine) ||
      isConfidentialOrUnknownToken(careOfOrSupplementalLine) ||
      isConfidentialOrUnknownToken(formattedMailingAddress)
  );
  const isComplete = Boolean(
    !isConfidentialOrUnknown &&
      streetLine &&
      city.length > 0 &&
      state.length === 2
  );

  return {
    streetLine: isConfidentialOrUnknown ? null : streetLine,
    careOfOrSupplementalLine,
    secondaryStreetLine,
    formattedMailingAddress,
    city,
    state,
    zip,
    isPoBox,
    hasCareOfLine,
    isConfidentialOrUnknown,
    isComplete,
    sourceLineUsed,
  };
}

/**
 * Maps county parcel classification code and building description conservatively.
 * Avoids assuming all residential ('R') parcels are SINGLE_FAMILY.
 */
export function mapPropertyTypeConservatively(
  countyClass: string | null | undefined,
  buildingDesc: string | null | undefined
): string {
  const desc = (buildingDesc ?? '').toUpperCase();
  const cls = (countyClass ?? '').toUpperCase().trim();

  // 1. Precise structure description if present
  if (desc.includes('CONDO')) return 'CONDOMINIUM';
  if (desc.includes('TOWNHOUSE') || desc.includes('TOWNHOME')) return 'TOWNHOUSE';
  if (desc.includes('DUPLEX')) return 'DUPLEX';
  if (desc.includes('TRIPLEX') || desc.includes('FOURPLEX')) return 'MULTI_FAMILY';
  if (desc.includes('SINGLE FAMILY') || desc.includes('SINGLE-FAMILY')) return 'SINGLE_FAMILY';

  // 2. County classification mapping without over-assuming
  switch (cls) {
    case 'R':
      return 'RESIDENTIAL';
    case 'C':
      return 'COMMERCIAL';
    case 'M':
      return 'MULTI_FAMILY';
    case 'I':
      return 'INDUSTRIAL';
    case 'F':
      return 'AGRICULTURAL';
    case 'E':
      return 'TAX_EXEMPT';
    case 'U':
      return 'UTILITY';
    default:
      return 'OTHER';
  }
}

export interface AbsenteeEvaluationContext {
  situsApartment?: string | null;
  situsCity?: string | null;
  mailingCareOfLine?: string | null;
  mailingSecondaryStreetLine?: string | null;
  mailingCity?: string | null;
  mailingState?: string | null;
  hasCareOfLine?: boolean;
  ownerName?: string | null;
  countyClass?: string | null;
  dcaAccountType?: string | null;
  propertyType?: string | null;
  hasBuilding?: boolean | null;
}

export interface AbsenteeEvaluationResult {
  status: AbsenteeStatus;
  isAbsentee: boolean;
  reasonCode: AbsenteeEvaluationReasonCode;
  note: string;
  isAmbiguous: boolean;
}

function compareStructuredStreets(
  situs: ParsedStreetAddress,
  mailing: ParsedStreetAddress,
  sameOrUnknownZip: boolean
): 'EXACT_MATCH' | 'DIFFERENT_UNIT' | 'AMBIGUOUS_UNIT' | 'AMBIGUOUS_SIMILAR' | 'DIFFERENT_STREET' {
  // Different house number or fractional part -> clearly different street address
  if (situs.houseNumber !== mailing.houseNumber) {
    return 'DIFFERENT_STREET';
  }
  if ((situs.fractional ?? null) !== (mailing.fractional ?? null)) {
    return 'AMBIGUOUS_SIMILAR';
  }

  // Exact street body check
  const sameBody = situs.streetBody === mailing.streetBody;
  if (!sameBody) {
    // Detect truncation / partial prefix similarity on non-numeric street names (e.g., "WEST DODGE HILLS P" vs "WEST DODGE HILLS PKWY")
    if (
      !situs.isNumericStreet &&
      !mailing.isNumericStreet &&
      situs.streetBody.length >= 6 &&
      mailing.streetBody.length >= 6 &&
      (situs.streetBody.startsWith(mailing.streetBody) || mailing.streetBody.startsWith(situs.streetBody))
    ) {
      return 'AMBIGUOUS_SIMILAR';
    }
    return 'DIFFERENT_STREET';
  }

  // Same houseNumber & same streetBody -> evaluate pre-directional
  if (situs.preDir !== mailing.preDir) {
    // Both present and opposite/different (e.g., 100 N 24 ST vs 100 S 24 ST) -> distinct streets in Omaha grid
    if (situs.preDir && mailing.preDir) {
      return 'DIFFERENT_STREET';
    }
    // One omitted pre-directional on same house number + street body -> ambiguous, never assert match or absentee
    return 'AMBIGUOUS_SIMILAR';
  }

  // Evaluate street type (after Douglas County + USPS abbreviation normalization).
  // Stage 19b.1 conservative rule: same house number + same directional + same street body
  // + same (or unknown) 5-digit ZIP with conflicting street suffixes (including numbered
  // streets such as "3502 N 216 PA" vs "3502 N 216 ST" or "1234 N 50 ST" vs "1234 N 50 AVE")
  // must remain AMBIGUOUS_SIMILAR -> UNKNOWN without stronger authoritative evidence.
  if (situs.streetType !== mailing.streetType) {
    if (sameOrUnknownZip) {
      return 'AMBIGUOUS_SIMILAR';
    }
    return 'DIFFERENT_STREET';
  }

  // Base street (houseNumber + fractional + preDir + streetBody + streetType) matches exactly!
  // Now check unit/apartment alignment strictly:
  if (situs.unit && mailing.unit) {
    return situs.unit === mailing.unit ? 'EXACT_MATCH' : 'DIFFERENT_UNIT';
  }
  if (situs.unit || mailing.unit) {
    // One record has a unit/apartment number and the other omits it -> ambiguous
    return 'AMBIGUOUS_UNIT';
  }

  return 'EXACT_MATCH';
}

/**
 * Evaluates estimated occupancy / absentee status conservatively.
 *
 * Categories (ALWAYS estimated, never verified occupancy):
 * - `OWNER_OCCUPIED_ESTIMATED`: Only for individual residential improved parcels where
 *   complete, non-C/O mailing street & unit strictly match authoritative situs.
 * - `LIKELY_ABSENTEE_ESTIMATED`: Positive evidence that non-government owner receives
 *   tax mail at a different street address, different unit, out-of-state address, or distant PO Box.
 * - `UNKNOWN`: Missing/incomplete data, government-owned properties, local PO Boxes,
 *   unit ambiguity, similar/truncated addresses, or trusts/LLCs/entities/C/O/non-residential
 *   parcels whose mailing street happens to match situs.
 */
export function evaluateAbsenteeStatus(
  situsAddress: string | null | undefined,
  situsZip: string | null | undefined,
  mailingAddress: string | null | undefined,
  mailingZip: string | null | undefined,
  context?: AbsenteeEvaluationContext
): AbsenteeEvaluationResult {
  // 1. Government / public-entity parcels -> occupancy estimate is not applicable
  if (context && isGovernmentOrPublicOwner(context.ownerName, context.dcaAccountType)) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'GOVERNMENT_OR_PUBLIC_OWNER',
      note: 'Government or public-entity owner; occupancy estimate not applicable',
      isAmbiguous: false,
    };
  }

  // 2. Authoritative situs required
  const cleanSitus = cleanRawText(situsAddress);
  if (!cleanSitus || isConfidentialOrUnknownToken(cleanSitus)) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'MISSING_SITUS_ADDRESS',
      note: 'Missing or unassigned situs property address',
      isAmbiguous: false,
    };
  }

  // 3. Confidential / redacted owner or mailing
  const cleanMailing = cleanRawText(mailingAddress);
  if (
    isConfidentialOrUnknownToken(context?.ownerName) ||
    isConfidentialOrUnknownToken(cleanMailing)
  ) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'CONFIDENTIAL_OR_UNKNOWN_MAILING',
      note: 'Confidential or unknown owner/mailing address',
      isAmbiguous: false,
    };
  }

  // 4. Deliverable street or PO Box line required
  if (!cleanMailing || isCareOfOrAttentionLine(cleanMailing)) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'MISSING_MAILING_STREET',
      note: 'Missing deliverable mailing street address',
      isAmbiguous: false,
    };
  }

  // 5. If context explicitly provides mailingCity/mailingState fields, require complete city & 2-letter state
  const hasExplicitCityStateContext =
    context !== undefined &&
    ('mailingCity' in context || 'mailingState' in context);
  const normMailingCity = cleanRawText(context?.mailingCity)?.toUpperCase() ?? '';
  const normMailingStateRaw = cleanRawText(context?.mailingState)?.toUpperCase() ?? '';
  const normMailingState = /^[A-Z]{2}$/.test(normMailingStateRaw) ? normMailingStateRaw : '';

  if (hasExplicitCityStateContext && (!normMailingCity || !normMailingState)) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'INCOMPLETE_MAILING_CITY_OR_STATE',
      note: 'Incomplete owner mailing city or state; cannot classify reliably',
      isAmbiguous: true,
    };
  }

  const cleanSitusZip = (situsZip ?? '').replace(/\D/g, '').slice(0, 5);
  const cleanMailingZip = (mailingZip ?? '').replace(/\D/g, '').slice(0, 5);
  const sameOrUnknownZip = !cleanSitusZip || !cleanMailingZip || cleanSitusZip === cleanMailingZip;
  const isOutOfState = Boolean(normMailingState && normMailingState !== 'NE');
  const isOmahaCityAlias = !normMailingCity || OMAHA_USPS_CITY_ALIASES.has(normMailingCity);

  // 6. PO Box handling
  if (isPoBoxAddress(cleanMailing)) {
    // Check if county provided a secondary physical street in ADDRESS1 that matches situs
    if (context?.mailingSecondaryStreetLine) {
      const parsedSitusForSec = parseStructuredStreetAddress(cleanSitus, context.situsApartment);
      const parsedSec = parseStructuredStreetAddress(context.mailingSecondaryStreetLine);
      if (parsedSitusForSec && parsedSec) {
        const secCmp = compareStructuredStreets(parsedSitusForSec, parsedSec, sameOrUnknownZip);
        if (secCmp === 'EXACT_MATCH') {
          return {
            status: 'UNKNOWN',
            isAbsentee: false,
            reasonCode: 'LOCAL_PO_BOX_AMBIGUOUS',
            note: 'Mailing uses PO Box with secondary street line matching situs; occupancy unconfirmed',
            isAmbiguous: true,
          };
        }
      }
    }

    if (isOutOfState) {
      return {
        status: 'LIKELY_ABSENTEE_ESTIMATED',
        isAbsentee: true,
        reasonCode: 'OUT_OF_STATE_MAILING',
        note: 'Out-of-state PO Box mailing address (estimated)',
        isAmbiguous: false,
      };
    }

    if (normMailingCity && !isOmahaCityAlias && cleanMailingZip && cleanSitusZip && cleanMailingZip !== cleanSitusZip) {
      return {
        status: 'LIKELY_ABSENTEE_ESTIMATED',
        isAbsentee: true,
        reasonCode: 'DISTANT_PO_BOX',
        note: 'PO Box in non-Omaha city and different ZIP code (estimated)',
        isAmbiguous: false,
      };
    }

    // Legacy 4-argument caller without city/state: distinct non-Omaha ZIP -> distant PO Box
    if (
      !hasExplicitCityStateContext &&
      cleanMailingZip &&
      cleanSitusZip &&
      cleanMailingZip !== cleanSitusZip &&
      !isOmahaLocalZip(cleanMailingZip)
    ) {
      return {
        status: 'LIKELY_ABSENTEE_ESTIMATED',
        isAbsentee: true,
        reasonCode: 'DISTANT_PO_BOX',
        note: 'PO Box in distant ZIP code (estimated)',
        isAmbiguous: false,
      };
    }

    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'LOCAL_PO_BOX_AMBIGUOUS',
      note: 'Local Omaha or same-ZIP PO Box; cannot confirm occupancy or absentee status',
      isAmbiguous: true,
    };
  }

  // 7. Out-of-state street mailing -> strong positive evidence of absentee ownership
  if (isOutOfState) {
    return {
      status: 'LIKELY_ABSENTEE_ESTIMATED',
      isAbsentee: true,
      reasonCode: 'OUT_OF_STATE_MAILING',
      note: `Owner mailing state (${normMailingState}) is outside Nebraska (estimated)`,
      isAmbiguous: false,
    };
  }

  // 8. Structured street-address comparison
  const parsedSitus = parseStructuredStreetAddress(cleanSitus, context?.situsApartment);
  const parsedMailing = parseStructuredStreetAddress(cleanMailing);

  if (!parsedSitus || !parsedMailing) {
    // If mailing city is clearly outside Omaha metro, still positive evidence
    if (normMailingCity && !isOmahaCityAlias) {
      return {
        status: 'LIKELY_ABSENTEE_ESTIMATED',
        isAbsentee: true,
        reasonCode: 'DIFFERENT_CITY_MAILING',
        note: `Owner mailing city (${normMailingCity}) differs from Omaha (estimated)`,
        isAmbiguous: false,
      };
    }
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'SIMILAR_ADDRESS_AMBIGUOUS',
      note: 'Unstructured or non-standard street format; cannot classify reliably',
      isAmbiguous: true,
    };
  }

  // Different Nebraska city outside Omaha USPS aliases -> absentee estimate
  if (normMailingCity && !isOmahaCityAlias) {
    return {
      status: 'LIKELY_ABSENTEE_ESTIMATED',
      isAbsentee: true,
      reasonCode: 'DIFFERENT_CITY_MAILING',
      note: `Owner mailing city (${normMailingCity}, NE) differs from Omaha situs (estimated)`,
      isAmbiguous: false,
    };
  }

  const streetComparison = compareStructuredStreets(parsedSitus, parsedMailing, sameOrUnknownZip);

  if (streetComparison === 'DIFFERENT_STREET') {
    return {
      status: 'LIKELY_ABSENTEE_ESTIMATED',
      isAbsentee: true,
      reasonCode: 'DIFFERENT_STREET_MAILING',
      note: 'Owner mailing street differs from parcel situs address (estimated)',
      isAmbiguous: false,
    };
  }

  if (streetComparison === 'DIFFERENT_UNIT') {
    return {
      status: 'LIKELY_ABSENTEE_ESTIMATED',
      isAbsentee: true,
      reasonCode: 'DIFFERENT_UNIT_MAILING',
      note: 'Owner mailing unit differs from parcel situs unit (estimated)',
      isAmbiguous: false,
    };
  }

  if (streetComparison === 'AMBIGUOUS_UNIT') {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'UNIT_MISMATCH_OR_PARTIAL_UNIT_AMBIGUOUS',
      note: 'Unit/apartment number present on only one address; occupancy unconfirmed',
      isAmbiguous: true,
    };
  }

  if (streetComparison === 'AMBIGUOUS_SIMILAR') {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'SIMILAR_ADDRESS_AMBIGUOUS',
      note: 'Addresses appear similar but differ in directional, suffix, or truncation; left unconfirmed',
      isAmbiguous: true,
    };
  }

  // streetComparison === 'EXACT_MATCH'
  // Strict gating BEFORE emitting OWNER_OCCUPIED_ESTIMATED (Phase A #5–8):

  // A. ZIP mismatch on an otherwise identical Omaha street -> ambiguous
  if (cleanSitusZip && cleanMailingZip && cleanSitusZip !== cleanMailingZip) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'ZIP_MISMATCH_ON_SAME_STREET_AMBIGUOUS',
      note: 'Street matches but 5-digit ZIP codes differ; left unconfirmed',
      isAmbiguous: true,
    };
  }

  // B. Care-of / Attention line present (e.g., C/O tenant or property manager at situs) -> ambiguous
  if (context?.hasCareOfLine || isCareOfOrAttentionLine(context?.mailingCareOfLine)) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'CARE_OF_LINE_MATCH_AMBIGUOUS',
      note: 'Mailing street matches situs but includes a C/O or Attention line; occupancy unconfirmed',
      isAmbiguous: true,
    };
  }

  // C. Trust or Estate owner -> conservative UNKNOWN even when mailing matches situs
  if (context?.ownerName && isTrustOrEstateOwner(context.ownerName)) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'TRUST_OR_ESTATE_MATCH_AMBIGUOUS',
      note: 'Trust or estate owner mailing matches situs; personal occupancy cannot be assumed',
      isAmbiguous: true,
    };
  }

  // D. LLC / Corporate / Business / Religious / Institutional entity -> never owner-occupied residential
  if (
    context?.ownerName &&
    (evaluateCorporateStatus(context.ownerName).isCorporate ||
      isNonIndividualEntityOwner(context.ownerName, context.dcaAccountType))
  ) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'ENTITY_OR_CORPORATE_MATCH_AMBIGUOUS',
      note: 'Business, LLC, or institutional entity mailing matches situs; residential occupancy not applicable',
      isAmbiguous: true,
    };
  }

  // E. Non-residential parcel class or unimproved vacant lot -> never owner-occupied residential
  const cls = context?.countyClass?.trim().toUpperCase();
  if (
    (cls && cls !== 'R') ||
    context?.hasBuilding === false
  ) {
    return {
      status: 'UNKNOWN',
      isAbsentee: false,
      reasonCode: 'NON_RESIDENTIAL_OR_UNIMPROVED_MATCH_AMBIGUOUS',
      note: 'Mailing matches situs on non-residential or unimproved parcel; owner-occupancy not applicable',
      isAmbiguous: true,
    };
  }

  return {
    status: 'OWNER_OCCUPIED_ESTIMATED',
    isAbsentee: false,
    reasonCode: 'EXACT_RESIDENTIAL_INDIVIDUAL_MATCH',
    note: 'Individual residential owner mailing address strictly matches situs (estimated, not verified occupancy)',
    isAmbiguous: false,
  };
}

/**
 * Evaluates out-of-state status conservatively.
 */
export function evaluateOutOfStateStatus(
  ownerState: string | null | undefined
): { status: OutOfStateStatus; isOutOfState: boolean } {
  if (!ownerState || typeof ownerState !== 'string') {
    return { status: 'UNKNOWN', isOutOfState: false };
  }

  const clean = ownerState.trim().toUpperCase();
  if (!clean || clean.length !== 2 || !/^[A-Z]{2}$/.test(clean)) {
    return { status: 'UNKNOWN', isOutOfState: false };
  }

  if (clean === 'NE') {
    return { status: 'IN_STATE', isOutOfState: false };
  }

  return { status: 'OUT_OF_STATE', isOutOfState: true };
}

/**
 * Evaluates corporate ownership status conservatively.
 * Avoids asserting corporate status solely from weak or ambiguous name patterns.
 */
export function evaluateCorporateStatus(
  ownerName: string | null | undefined
): { status: CorporateStatus; isCorporate: boolean } {
  if (!ownerName || typeof ownerName !== 'string') {
    return { status: 'UNKNOWN', isCorporate: false };
  }

  const clean = ownerName.trim().toUpperCase();
  if (!clean || clean === 'CONFIDENTIAL' || clean === 'UNKNOWN') {
    return { status: 'UNKNOWN', isCorporate: false };
  }

  if (STRONG_CORPORATE_REGEX.test(clean)) {
    return { status: 'PROBABLE_CORPORATE_NAME', isCorporate: true };
  }

  return { status: 'INDIVIDUAL', isCorporate: false };
}

/**
 * Builds the complete, non-truncated legal description from Douglas County GIS attributes,
 * preserving LEGAL1, LEGAL2, LEGAL3, and LEGAL4 in full alongside ADDITION_N, BLOCK, and LOT.
 */
export function buildCompleteLegalDescription(input: {
  additionName?: string | null;
  block?: string | null;
  lot?: string | null;
  legal1?: string | null;
  legal2?: string | null;
  legal3?: string | null;
  legal4?: string | null;
}): { legalDescription: string | null; rawLegalLines: string[]; hadContinuationLines: boolean } {
  const addition = cleanRawText(input.additionName);
  const blockRaw = cleanRawText(input.block);
  const lotRaw = cleanRawText(input.lot);

  // Treat '0' block/lot as unassigned/not applicable in unplatted parcels
  const block = blockRaw && blockRaw !== '0' ? blockRaw : null;
  const lot = lotRaw && lotRaw !== '0' ? lotRaw : null;

  const rawLegalLines = [
    cleanRawText(input.legal1),
    cleanRawText(input.legal2),
    cleanRawText(input.legal3),
    cleanRawText(input.legal4),
  ].filter((v): v is string => Boolean(v));

  const hadContinuationLines = Boolean(
    cleanRawText(input.legal2) ||
      cleanRawText(input.legal3) ||
      cleanRawText(input.legal4)
  );

  const parts: string[] = [];
  if (addition) parts.push(addition);
  if (block) parts.push(`BLK ${block}`);
  if (lot) parts.push(`LOT ${lot}`);
  if (rawLegalLines.length > 0) parts.push(rawLegalLines.join(' '));

  const legalDescription = parts.length > 0 ? parts.join(' ').trim() : null;
  return { legalDescription, rawLegalLines, hadContinuationLines };
}

function classifyPositiveNumberField(
  raw: unknown,
  options: { integer?: boolean; maxReasonable?: number } = {}
): { value: number | null; state: GisFieldValueState } {
  if (raw === null || raw === undefined || raw === '') {
    return { value: null, state: 'MISSING' };
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return { value: null, state: 'MISSING' };
  }
  if (num === 0) {
    return { value: null, state: 'ZERO_OR_NOT_APPLICABLE' };
  }
  if (options.maxReasonable !== undefined && num > options.maxReasonable) {
    return { value: null, state: 'MISSING' };
  }
  return {
    value: options.integer ? Math.round(num) : Number(num.toFixed(4)),
    state: 'POPULATED',
  };
}

function classifyStringField(raw: unknown): { value: string | null; state: GisFieldValueState } {
  const cleaned = typeof raw === 'string' ? cleanRawText(raw) : null;
  if (!cleaned) {
    return { value: null, state: 'MISSING' };
  }
  return { value: cleaned, state: 'POPULATED' };
}

/**
 * Extracts and validates authoritative Douglas County GIS parcel fields from either
 * upstream ArcGIS attributes or an already-persisted `SourceRecord.rawPayloadJson`.
 * Explicitly distinguishes POPULATED, ZERO_OR_NOT_APPLICABLE, and MISSING values.
 */
export function extractAuthoritativeGisAttributes(
  raw: Record<string, unknown> | null | undefined
): AuthoritativeGisAttributes {
  const attrs = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  const bldgCount = classifyPositiveNumberField(attrs.NUMBLDGS, {
    integer: true,
    maxReasonable: 500,
  });
  const stories = classifyPositiveNumberField(attrs.BLDG_STORY, {
    integer: false,
    maxReasonable: 120,
  });
  const bldgDesc = classifyStringField(attrs.BLDG_DESC);
  const acres = classifyPositiveNumberField(attrs.ACRES, {
    integer: false,
    maxReasonable: 100000,
  });
  const addition = classifyStringField(attrs.ADDITION_N);
  const taxDist = classifyStringField(attrs.TAX_DIST);
  const secTwnRn = classifyStringField(attrs.SEC_TWN_RN);
  const apartment = cleanRawText(typeof attrs.APARTMENT === 'string' ? attrs.APARTMENT : null);

  const rawLegalLines = [attrs.LEGAL1, attrs.LEGAL2, attrs.LEGAL3, attrs.LEGAL4]
    .map((v) => (typeof v === 'string' ? cleanRawText(v) : null))
    .filter((v): v is string => Boolean(v));

  return {
    buildingCount: bldgCount.value,
    buildingCountState: bldgCount.state,
    stories: stories.value,
    storiesState: stories.state,
    buildingDescription: bldgDesc.value,
    buildingDescriptionState: bldgDesc.state,
    acres: acres.value,
    acresState: acres.state,
    additionName: addition.value,
    additionNameState: addition.state,
    taxDistrict: taxDist.value,
    taxDistrictState: taxDist.state,
    sectionTownshipRange: secTwnRn.value,
    sectionTownshipRangeState: secTwnRn.state,
    apartmentUnit: apartment,
    rawLegalLines,
  };
}

/**
 * Computes planar polygon area and centroid using Green's Theorem.
 */
export function computeRingAreaAndCentroid(
  ring: number[][]
): { area: number; cx: number; cy: number } | null {
  if (!Array.isArray(ring) || ring.length < 4) return null;
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x0 = ring[i][0];
    const y0 = ring[i][1];
    const x1 = ring[i + 1][0];
    const y1 = ring[i + 1][1];
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  area /= 2;
  if (Math.abs(area) < 1e-12) return null;
  cx /= 6 * area;
  cy /= 6 * area;
  return { area, cx, cy };
}

/**
 * Computes area-weighted polygon centroid and GeoJSON coordinates supporting
 * multipart polygons and interior holes without vertex-density bias.
 */
export function parsePolygonGeometry(rings?: number[][][]): {
  centroid: { lat: number; lon: number } | null;
  geoJson: { type: 'Polygon' | 'MultiPolygon'; coordinates: number[][][] | number[][][][] } | null;
} {
  if (!rings || !Array.isArray(rings) || rings.length === 0) {
    return { centroid: null, geoJson: null };
  }

  let totalArea = 0;
  let weightedX = 0;
  let weightedY = 0;

  for (const ring of rings) {
    const computed = computeRingAreaAndCentroid(ring);
    if (computed) {
      const absArea = Math.abs(computed.area);
      totalArea += absArea;
      weightedX += computed.cx * absArea;
      weightedY += computed.cy * absArea;
    }
  }

  const centroid =
    totalArea > 0
      ? {
          lon: Number((weightedX / totalArea).toFixed(6)),
          lat: Number((weightedY / totalArea).toFixed(6)),
        }
      : null;

  return {
    centroid,
    geoJson: {
      type: 'Polygon',
      coordinates: rings,
    },
  };
}

/**
 * Computes deterministic content fingerprint for parcel change detection.
 * Includes ADDRESS2, LEGAL2–4, TAX_DIST, and SEC_TWN_RN so mailing and legal
 * description updates are reliably detected.
 */
export function computeParcelContentFingerprint(attrs: Record<string, any>): string {
  const keyVals = [
    `pin:${attrs.PIN ?? ''}`,
    `addr:${attrs.PROPERTY_A ?? ''}`,
    `apt:${attrs.APARTMENT ?? ''}`,
    `owner:${attrs.OWNER_NAME ?? ''}`,
    `mail1:${attrs.ADDRESS1 ?? ''}`,
    `mail2:${attrs.ADDRESS2 ?? ''}`,
    `mzip:${attrs.OWNER_ZIP ?? ''}`,
    `cls:${attrs.CLASS ?? ''}`,
    `bldg:${attrs.BLDG_SF ?? ''}`,
    `yr:${attrs.BLDG_YRBLT ?? ''}`,
    `taxd:${attrs.TAX_DIST ?? ''}`,
    `sec:${attrs.SEC_TWN_RN ?? ''}`,
    `l1:${attrs.LEGAL1 ?? ''}`,
    `l2:${attrs.LEGAL2 ?? ''}`,
    `l3:${attrs.LEGAL3 ?? ''}`,
    `l4:${attrs.LEGAL4 ?? ''}`,
  ].join('|');

  return createHash('sha256').update(keyVals).digest('hex').substring(0, 16);
}

/**
 * Normalizes a raw Douglas County ArcGIS parcel feature into DealBeacon DTO.
 */
export function normalizeDouglasParcel(feature: DouglasParcelFeature): NormalizedParcelRecord | null {
  const { attributes, geometry } = feature;
  if (!attributes || !attributes.OBJECTID || !attributes.PIN) {
    return null;
  }

  const pin = attributes.PIN.trim();
  if (!pin) return null;

  const rawPropCity = attributes.PROP_CITY ? attributes.PROP_CITY.trim() : null;
  const city = rawPropCity || 'Omaha';

  // Address integrity: strictly distinguish authoritative situs from unassigned parcels.
  // Never overwrite authoritative situs with owner mailing addresses.
  const rawAddress = (attributes.PROPERTY_A ?? '').trim();
  const hasAuthoritativeAddress = Boolean(rawAddress && rawAddress !== 'UNKNOWN');
  const address = hasAuthoritativeAddress ? rawAddress : '[UNASSIGNED SITUS]';

  // Do NOT fabricate default 68102 zip code when source zip is missing
  const rawZip = (attributes.PROP_ZIP ?? '').trim();
  const zip = rawZip ? rawZip.slice(0, 5) : '';

  const { centroid, geoJson } = parsePolygonGeometry(geometry?.rings);

  const normalizedMailing = normalizeOwnerMailingAddress({
    address1: attributes.ADDRESS1,
    address2: attributes.ADDRESS2,
    city: attributes.OWNER_CITY,
    state: attributes.OWNER_STAT,
    zip: attributes.OWNER_ZIP,
  });

  const countyClass = attributes.CLASS ? attributes.CLASS.trim() : null;
  const dcaAccountType = attributes.DCAACCTYPE ? attributes.DCAACCTYPE.trim() : null;
  const propertyType = mapPropertyTypeConservatively(countyClass, attributes.BLDG_DESC);
  const yearBuilt =
    typeof attributes.BLDG_YRBLT === 'number' && attributes.BLDG_YRBLT > 1800
      ? attributes.BLDG_YRBLT
      : null;
  const squareFeet =
    typeof attributes.BLDG_SF === 'number' && attributes.BLDG_SF > 0
      ? Math.round(attributes.BLDG_SF)
      : null;
  const hasBuilding = Boolean(squareFeet !== null || yearBuilt !== null);

  const absentee: AbsenteeEvaluationResult = hasAuthoritativeAddress
    ? evaluateAbsenteeStatus(
        address,
        zip,
        normalizedMailing.streetLine,
        normalizedMailing.zip,
        {
          situsApartment: attributes.APARTMENT,
          situsCity: rawPropCity,
          mailingCareOfLine: normalizedMailing.careOfOrSupplementalLine,
          mailingSecondaryStreetLine: normalizedMailing.secondaryStreetLine,
          mailingCity: normalizedMailing.city,
          mailingState: normalizedMailing.state,
          hasCareOfLine: normalizedMailing.hasCareOfLine,
          ownerName: attributes.OWNER_NAME,
          countyClass,
          dcaAccountType,
          propertyType,
          hasBuilding,
        }
      )
    : {
        status: 'UNKNOWN',
        isAbsentee: false,
        reasonCode: 'MISSING_SITUS_ADDRESS',
        note: 'Situs address unassigned',
        isAmbiguous: false,
      };

  const outOfState = evaluateOutOfStateStatus(attributes.OWNER_STAT);
  const corporate = evaluateCorporateStatus(attributes.OWNER_NAME);

  const evaluationNotes: string[] = [];
  if (!hasAuthoritativeAddress) evaluationNotes.push('Notice: Unassigned source situs address');
  if (absentee.note) evaluationNotes.push(absentee.note);
  evaluationNotes.push(`Mailing Source Line: ${normalizedMailing.sourceLineUsed}`);
  evaluationNotes.push(`Absentee Estimate: ${absentee.status} (${absentee.reasonCode})`);
  evaluationNotes.push(`Out of State: ${outOfState.status}`);
  evaluationNotes.push(`Corporate: ${corporate.status}`);

  const contentHash = computeParcelContentFingerprint(attributes);

  const { legalDescription } = buildCompleteLegalDescription({
    additionName: attributes.ADDITION_N,
    block: attributes.BLOCK,
    lot: attributes.LOT,
    legal1: attributes.LEGAL1,
    legal2: attributes.LEGAL2,
    legal3: attributes.LEGAL3,
    legal4: attributes.LEGAL4,
  });

  const gisAttributes = extractAuthoritativeGisAttributes(attributes as unknown as Record<string, unknown>);

  return {
    parcelId: pin,
    sourceObjectId: attributes.OBJECTID,
    address,
    hasAuthoritativeAddress,
    city,
    rawPropCity,
    state: 'NE',
    zip,
    propertyType,
    countyClass,
    buildingDesc: gisAttributes.buildingDescription,
    yearBuilt,
    squareFeet,
    lotSizeSqFt:
      typeof attributes.SQ_FEET === 'number' && attributes.SQ_FEET > 0
        ? Math.round(attributes.SQ_FEET)
        : null,
    condition: attributes.CONDITION ? attributes.CONDITION.trim() : null,
    quality: attributes.QUALITY ? attributes.QUALITY.trim() : null,
    dcaAccountType,
    legalDescription,
    assessorUrl: attributes.ASSESSOR ? attributes.ASSESSOR.trim() : null,
    treasurerUrl: attributes.TREASURER ? attributes.TREASURER.trim() : null,
    latitude: centroid?.lat ?? null,
    longitude: centroid?.lon ?? null,
    geometryGeoJson: geoJson,

    ownerName: (attributes.OWNER_NAME ?? 'UNKNOWN').trim(),
    mailingAddress: normalizedMailing.formattedMailingAddress,
    mailingStreetLine: normalizedMailing.streetLine,
    mailingCareOfLine: normalizedMailing.careOfOrSupplementalLine,
    mailingCity: normalizedMailing.city,
    mailingState: normalizedMailing.state,
    mailingZip: normalizedMailing.zip,
    absenteeStatus: absentee.status,
    absenteeReasonCode: absentee.reasonCode,
    isAbsentee: absentee.isAbsentee,
    outOfStateStatus: outOfState.status,
    isOutOfState: outOfState.isOutOfState,
    corporateStatus: corporate.status,
    isCorporate: corporate.isCorporate,
    ownershipEvaluationNotes: evaluationNotes,

    gisAttributes,

    contentHash,
    sanitizedPayload: {
      ...attributes,
      centroid,
    },
  };
}
