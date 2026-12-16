/**
 * Centralized RFC 4180 CSV serializer with OWASP spreadsheet formula-injection defense.
 *
 * Security & Compatibility Guarantees:
 * - Prepends UTF-8 BOM (\uFEFF) and terminates rows with CRLF (\r\n) for clean Excel import.
 * - Validates static snake_case header keys to prevent header injection.
 * - Strips ASCII NUL and unsafe control characters while normalizing line endings.
 * - Neutralizes spreadsheet formula triggers (=, +, -, @, fullwidth equivalents, and bare
 *   leading tab/CR/LF) even when preceded by ASCII whitespace, Unicode whitespace, or
 *   zero-width format characters, by prefixing a single quote (') inside RFC 4180 quotes.
 * - Never converts null/undefined/NaN values into 0; missing values emit empty cells.
 * - Preserves leading-zero strings (such as 10-digit Douglas County PINs "0105440004") as
 *   plain RFC 4180 quoted text — never emits Excel formulas such as ="0105440004".
 *   Note for Excel users: opening a CSV via double-click may cause Excel to auto-strip
 *   leading zeros from numeric-looking text; use Data -> From Text/CSV and set `parcel_pin`
 *   to Text to preserve leading zeros in Excel.
 */

export const CSV_UTF8_BOM = '\uFEFF';
export const CSV_CRLF = '\r\n';

export type CsvCellValue = string | number | boolean | null | undefined;

export interface CsvColumn<Row> {
  readonly key: string;
  readonly value: (row: Row) => CsvCellValue;
}

const STATIC_HEADER_KEY_RE = /^[a-z][a-z0-9_]*$/;
const SAFE_FILENAME_PREFIX_RE = /^[a-z0-9-]+$/;

// Strips ASCII NUL and unsafe control characters while preserving \t (0x09) and \n (0x0A)
// so leading \t/\n can be explicitly detected and neutralized below.
const UNSAFE_CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Matches spreadsheet formula triggers:
// 1. Optional leading ASCII/Unicode whitespace or zero-width/invisible format chars
//    followed by =, +, -, @ (or fullwidth ＝, ＋, －, ＠).
// 2. Bare leading tab or newline/CR (which can trigger delimiter/cell injection in spreadsheets).
const FORMULA_TRIGGER_RE =
  /^(?:[\s\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|[\t\r\n])/;

/**
 * Sanitizes a string value for safe CSV export and neutralizes spreadsheet formula injection.
 */
export function sanitizeCsvString(raw: string): string {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(UNSAFE_CONTROL_CHARS_RE, '');

  if (normalized.length === 0) {
    return '';
  }

  if (FORMULA_TRIGGER_RE.test(normalized)) {
    return `'${normalized}`;
  }

  return normalized;
}

/**
 * Formats a single CSV cell according to RFC 4180 without fabricating missing data.
 */
export function formatCsvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return '';
    }
    return String(value);
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  const sanitized = sanitizeCsvString(value);
  if (sanitized.length === 0) {
    return '';
  }

  // Always RFC 4180 quote non-empty strings so commas, quotes, newlines, and leading zeros stay intact.
  return `"${sanitized.replace(/"/g, '""')}"`;
}

/**
 * Serializes rows into a complete RFC 4180 CSV string with static headers, UTF-8 BOM, and CRLF.
 */
export function serializeToCsv<Row>(
  columns: readonly CsvColumn<Row>[],
  rows: readonly Row[],
  options?: { includeBom?: boolean }
): string {
  if (columns.length === 0) {
    throw new Error('CSV export requires at least one column definition.');
  }

  const headerCells = columns.map((col) => {
    if (!STATIC_HEADER_KEY_RE.test(col.key)) {
      throw new Error(`Invalid static CSV column header key: "${col.key}".`);
    }
    return col.key;
  });

  const lines: string[] = [headerCells.join(',')];
  for (const row of rows) {
    const cells = columns.map((col) => formatCsvCell(col.value(row)));
    lines.push(cells.join(','));
  }

  const body = `${lines.join(CSV_CRLF)}${CSV_CRLF}`;
  return options?.includeBom === false ? body : `${CSV_UTF8_BOM}${body}`;
}

/**
 * Builds a deterministic static UTC-dated CSV filename (zero user-supplied characters).
 */
export function buildUtcExportFilename(prefix: string, now: Date = new Date()): string {
  if (!SAFE_FILENAME_PREFIX_RE.test(prefix)) {
    throw new Error(`Invalid CSV filename prefix: "${prefix}".`);
  }
  const isoDate = now.toISOString().slice(0, 10);
  return `${prefix}-${isoDate}.csv`;
}
