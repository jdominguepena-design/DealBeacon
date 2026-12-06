/**
 * Pure UI helper utilities shared by server layouts, client components, and offline tests.
 */

/**
 * Determines whether the development-only role switcher (Investor / Admin) may be rendered.
 * Strictly fails closed outside local development (hidden in production and test builds).
 */
export function shouldShowDevRoleSwitcher(nodeEnv?: string): boolean {
  return nodeEnv === 'development';
}

/**
 * Determines whether the Administrative navigation link should be visible in the UI shell.
 * Hidden from public navigation in production unless an explicitly authorized ADMIN session exists.
 * Note: Navigation visibility is strictly a presentation filter and never substitutes for
 * server-side authorization checks in route handlers or pages.
 */
export function shouldShowAdminNavigation(
  role?: string | null,
  nodeEnv?: string
): boolean {
  return nodeEnv === 'development' || role === 'ADMIN';
}

/**
 * Normalizes a property search input string before committing it to URL query parameters.
 */
export function normalizeSearchQuery(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Formats a numeric percentage with a consistent single decimal place (e.g. 3 -> "3.0%").
 */
export function formatPercentageOneDecimal(value: number): string {
  if (!Number.isFinite(value)) return '0.0%';
  return `${value.toFixed(1)}%`;
}

/**
 * Formats canonical propertyType enum strings into consistent human-readable title labels.
 */
export function formatDisplayPropertyType(rawType: string | null | undefined): string {
  if (!rawType) return 'Other';
  const normalized = rawType.trim().toUpperCase();
  const labels: Record<string, string> = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    MULTI_FAMILY: 'Multi-Family',
    TAX_EXEMPT: 'Tax-Exempt',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
    CONDOMINIUM: 'Condominium',
    UTILITY: 'Utility',
    SINGLE_FAMILY: 'Single-Family',
    VACANT_LAND: 'Vacant Land',
    OTHER: 'Other',
  };
  if (labels[normalized]) return labels[normalized];
  return normalized
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Default debounce interval (ms) for live search input to prevent per-keystroke DB queries.
 */
export const SEARCH_DEBOUNCE_MS = 380;
