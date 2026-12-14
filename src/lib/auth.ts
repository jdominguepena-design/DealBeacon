import { cookies, headers } from 'next/headers';
import type { NextRequest } from 'next/server';
import type { UserRole } from '@/types';
import { getAuth, resolveTrustedOrigins } from '@/lib/auth-server';
import { isPrismaMissingTableError } from '@/lib/repositories/property-repository';

/**
 * Legacy local-dev-only cookie used strictly for internal admin console preview.
 * NEVER read by investor authentication or private data access paths.
 */
export const SESSION_COOKIE_NAME = 'dealbeacon_role';

/**
 * Better Auth session cookie names (HTTP local dev + HTTPS __Secure- production prefix).
 */
export const AUTH_SESSION_COOKIE_NAMES = [
  '__Secure-dealbeacon.session_token',
  'dealbeacon.session_token',
] as const;

/**
 * Verified server-side authenticated user identity.
 * Explicitly excludes password hashes, session tokens, and verification secrets.
 */
export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  emailVerified: boolean;
}

export class UnauthenticatedError extends Error {
  readonly status = 401;
  readonly code = 'UNAUTHENTICATED';
  constructor(message = 'Authentication required.') {
    super(message);
    this.name = 'UnauthenticatedError';
  }
}

export class ForbiddenError extends Error {
  readonly status = 403;
  readonly code = 'FORBIDDEN';
  constructor(message = 'You do not have permission to perform this action.') {
    super(message);
    this.name = 'ForbiddenError';
  }
}

function normalizeUserRole(raw: unknown): UserRole {
  return raw === 'ADMIN' ? 'ADMIN' : 'INVESTOR';
}

/**
 * Resolves the verified server-side Better Auth user session, or returns `null` for anonymous guests.
 *
 * Performance & Security Guarantees:
 * - Zero database queries for anonymous public visitors (fast cookie-presence check).
 * - Zero shared/hardcoded demo fallback in any environment.
 * - Never exposes password hashes or raw session tokens.
 * - Degrades safely to `null` strictly on Prisma P2021/42P01 (unmigrated environment) so public
 *   Omaha property browsing remains uninterrupted.
 */
export async function getOptionalSessionUser(): Promise<AuthenticatedUser | null> {
  let hasSessionCookie = false;
  try {
    const cookieStore = await cookies();
    hasSessionCookie = AUTH_SESSION_COOKIE_NAMES.some((name) =>
      Boolean(cookieStore.get(name)?.value)
    );
  } catch {
    // Non-request context (e.g. static generation or offline unit tests)
    return null;
  }

  if (!hasSessionCookie) {
    return null;
  }

  try {
    const reqHeaders = await headers();
    const sessionData = await getAuth().api.getSession({
      headers: reqHeaders,
    });
    if (!sessionData?.user?.id || !sessionData.user.email) {
      return null;
    }

    return {
      id: sessionData.user.id,
      email: sessionData.user.email,
      name: sessionData.user.name ?? null,
      role: normalizeUserRole((sessionData.user as { role?: unknown }).role),
      emailVerified: Boolean(sessionData.user.emailVerified),
    };
  } catch (err: unknown) {
    if (isPrismaMissingTableError(err)) {
      return null;
    }
    throw err;
  }
}

/**
 * Enforces an authenticated investor session. Throws UnauthenticatedError (HTTP 401) when absent.
 * Never falls back to any demo or shared user identity.
 */
export async function requireAuthenticatedUser(): Promise<AuthenticatedUser> {
  const user = await getOptionalSessionUser();
  if (!user) {
    throw new UnauthenticatedError();
  }
  return user;
}

/**
 * Strict server-side ownership assertion preventing cross-user data access (IDOR).
 * Compares the verified server-side session user ID against the resource owner's user ID.
 */
export function assertResourceOwnership(
  sessionUserId: string,
  resourceOwnerUserId: string
): void {
  if (!sessionUserId || !resourceOwnerUserId || sessionUserId !== resourceOwnerUserId) {
    throw new ForbiddenError('Resource belongs to a different account.');
  }
}

function isTrustedOrSameHostUrl(
  rawUrl: string,
  host: string | null,
  trustedOrigins: Set<string>,
  headerLabel: 'Origin' | 'Referer'
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ForbiddenError(`Malformed ${headerLabel} header (CSRF protection).`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ForbiddenError(`Invalid ${headerLabel} protocol (CSRF protection).`);
  }

  const matchesHost = Boolean(host && parsed.host === host);
  const matchesTrusted = trustedOrigins.has(parsed.origin);
  return matchesHost || matchesTrusted;
}

/**
 * Strict fail-closed CSRF same-origin verification for custom mutating API routes.
 *
 * Rules for mutating requests (POST, PUT, PATCH, DELETE):
 * 1. If `sec-fetch-site` is present, it MUST be `'same-origin'` (rejects `cross-site`, `same-site`, `none`, etc.).
 * 2. If `Origin` is present, it MUST match the request `Host` or an explicitly trusted origin.
 * 3. If `Origin` is absent, fallback requires either a validated same-origin/trusted `Referer`
 *    OR explicit `sec-fetch-site: same-origin`.
 * 4. Requests missing all usable origin evidence fail closed with HTTP 403.
 */
export function assertSameOriginRequest(req: NextRequest | Request): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return;
  }

  const secFetchSiteRaw = req.headers.get('sec-fetch-site');
  const secFetchSite = secFetchSiteRaw ? secFetchSiteRaw.trim().toLowerCase() : null;
  if (secFetchSite && secFetchSite !== 'same-origin') {
    throw new ForbiddenError(
      'Cross-site or non-same-origin mutation request blocked (CSRF protection).'
    );
  }

  const host = req.headers.get('host');
  const trustedOrigins = new Set(resolveTrustedOrigins());

  const origin = req.headers.get('origin');
  if (origin !== null) {
    if (!isTrustedOrSameHostUrl(origin, host, trustedOrigins, 'Origin')) {
      throw new ForbiddenError('Untrusted Origin header (CSRF protection).');
    }
    return;
  }

  const referer = req.headers.get('referer');
  if (referer !== null) {
    if (!isTrustedOrSameHostUrl(referer, host, trustedOrigins, 'Referer')) {
      throw new ForbiddenError('Untrusted Referer header (CSRF protection).');
    }
    return;
  }

  if (secFetchSite === 'same-origin') {
    return;
  }

  throw new ForbiddenError(
    'Missing origin evidence on mutation request (CSRF protection).'
  );
}

/**
 * Local-development-only admin preview check, completely isolated from investor authentication.
 * ALWAYS returns false outside NODE_ENV === 'development'.
 */
export async function isLocalDevAdminPreviewActive(): Promise<boolean> {
  if (process.env.NODE_ENV !== 'development') {
    return false;
  }
  try {
    const cookieStore = await cookies();
    return cookieStore.get(SESSION_COOKIE_NAME)?.value === 'ADMIN';
  } catch {
    return false;
  }
}

/**
 * Authorizes internal administrative operations.
 * Strictly fails closed outside local development (NODE_ENV !== 'development'),
 * and requires either an explicit local-dev admin preview or a verified DB ADMIN session.
 */
export async function requireAdmin(): Promise<void> {
  if (process.env.NODE_ENV !== 'development') {
    throw new ForbiddenError(
      'Unauthorized: Administrative operations are disabled outside local development.'
    );
  }

  const [devPreview, sessionUser] = await Promise.all([
    isLocalDevAdminPreviewActive(),
    getOptionalSessionUser(),
  ]);

  if (!devPreview && sessionUser?.role !== 'ADMIN') {
    throw new ForbiddenError('Unauthorized: Admin role required.');
  }
}
