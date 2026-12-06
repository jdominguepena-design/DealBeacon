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
 * Normalizes a property search input string before committing it to URL query parameters.
 */
export function normalizeSearchQuery(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Default debounce interval (ms) for live search input to prevent per-keystroke DB queries.
 */
export const SEARCH_DEBOUNCE_MS = 380;
