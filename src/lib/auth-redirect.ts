/**
 * Sanitizes an optional post-authentication redirect path so only relative
 * same-origin application paths are permitted (prevents open-redirect attacks).
 */
export function sanitizeSafeRedirectPath(
  raw: string | null | undefined,
  fallback = '/saved'
): string {
  if (!raw || typeof raw !== 'string') {
    return fallback;
  }

  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) {
    return fallback;
  }

  // Reject protocol-relative URLs (//evil.com), backslashes (/\evil.com), and control characters
  if (
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001F\u007F]/.test(trimmed)
  ) {
    return fallback;
  }

  // Prevent redirect loops back into auth screens
  const pathOnly = trimmed.split('?')[0]?.split('#')[0] ?? '';
  if (
    pathOnly === '/login' ||
    pathOnly === '/register' ||
    pathOnly === '/forgot-password' ||
    pathOnly === '/reset-password'
  ) {
    return fallback;
  }

  return trimmed;
}
