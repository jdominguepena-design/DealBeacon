import crypto from 'crypto';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { nextCookies } from 'better-auth/next-js';
import type { PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '@/lib/db';

const globalForAuth = globalThis as unknown as {
  dealbeaconEphemeralDevSecret?: string;
  dealbeaconAuthInstance?: ReturnType<typeof createDealBeaconAuth>;
};

export function isExplicitLocalDevelopment(): boolean {
  return process.env.NODE_ENV === 'development';
}

/**
 * Returns true ONLY when a real, functioning transactional email transport
 * (e.g. Resend or SMTP) is actually implemented and configured.
 * Currently returns false unconditionally because transactional email delivery
 * is intentionally deferred to a later phase — preventing the UI from ever
 * claiming emails were sent when no transport exists.
 */
export function isEmailDeliveryConfigured(): boolean {
  return false;
}

/**
 * Resolves the Better Auth signing secret.
 * - Production: FAILS CLOSED if BETTER_AUTH_SECRET is absent or shorter than 32 characters.
 * - Local dev / offline tests: generates a process-ephemeral 32-byte random secret if unset
 *   so no static secret is ever hardcoded in source control.
 */
export function resolveAuthSecret(): string {
  const configured = process.env.BETTER_AUTH_SECRET?.trim();
  if (configured && configured.length >= 32) {
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Security configuration error: BETTER_AUTH_SECRET must be set to at least 32 characters in production.'
    );
  }

  if (!globalForAuth.dealbeaconEphemeralDevSecret) {
    globalForAuth.dealbeaconEphemeralDevSecret = crypto
      .randomBytes(32)
      .toString('hex');
  }
  return globalForAuth.dealbeaconEphemeralDevSecret;
}

export function resolveTrustedOrigins(): string[] {
  const origins = new Set<string>();
  const configuredBase =
    process.env.BETTER_AUTH_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configuredBase) {
    try {
      origins.add(new URL(configuredBase).origin);
    } catch {
      // Ignore malformed env value
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    origins.add('http://localhost:3000');
    origins.add('http://localhost:3005');
    origins.add('http://127.0.0.1:3000');
    origins.add('http://127.0.0.1:3005');
  }
  return Array.from(origins);
}

/**
 * Factory for DealBeacon's Better Auth server instance backed by Prisma + PostgreSQL.
 *
 * Security Invariants:
 * - Memory-hard `scrypt` password hashing (Better Auth default).
 * - Revocable DB sessions (`auth_sessions`) with 30-day absolute expiry and 24-hour sliding refresh.
 * - Hashed verification/reset identifiers in `auth_verifications`.
 * - Serverless-safe PostgreSQL rate limiting (`auth_rate_limits`).
 * - Built-in CSRF / Origin / Fetch-Metadata validation enabled (`disableCSRFCheck: false`).
 * - Hard-enforced `role: 'INVESTOR'` on every public registration (never client-controlled).
 * - Revokes all active sessions upon password reset (`revokeSessionsOnPasswordReset: true`).
 * - Verification/reset links are NEVER logged outside explicit local development (`NODE_ENV === 'development'`).
 */
export function createDealBeaconAuth(
  db: PrismaClient = defaultPrisma,
  options?: {
    enableNextCookiesPlugin?: boolean;
    onDevEmailDispatch?: (payload: {
      kind: 'verification' | 'password-reset';
      email: string;
      url: string;
    }) => void;
  }
) {
  const isProd = process.env.NODE_ENV === 'production';
  const baseURL =
    process.env.BETTER_AUTH_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    'http://localhost:3000';

  const enableNextCookies = options?.enableNextCookiesPlugin ?? true;

  return betterAuth({
    appName: 'DealBeacon',
    baseURL,
    secret: resolveAuthSecret(),
    trustedOrigins: resolveTrustedOrigins(),
    database: prismaAdapter(db, {
      provider: 'postgresql',
    }),
    user: {
      modelName: 'user',
      additionalFields: {
        role: {
          type: 'string',
          required: false,
          defaultValue: 'INVESTOR',
          input: false, // Never allow client registration input to specify role
        },
      },
    },
    session: {
      modelName: 'authSession',
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24, // Rotate/refresh once per 24 hours
    },
    account: {
      modelName: 'authAccount',
    },
    verification: {
      modelName: 'authVerification',
      storeIdentifier: 'hashed',
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      modelName: 'authRateLimit',
      window: 60,
      max: 60,
      customRules: {
        '/sign-in/email': { window: 900, max: 10 },
        '/sign-up/email': { window: 3600, max: 5 },
        '/request-password-reset': { window: 900, max: 3 },
        '/forget-password': { window: 900, max: 3 },
        '/reset-password': { window: 900, max: 5 },
      },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      autoSignIn: true,
      requireEmailVerification: false,
      resetPasswordTokenExpiresIn: 1800, // 30 minutes
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, url }) {
        if (isEmailDeliveryConfigured()) {
          // Real transactional email transport hook (Resend/SMTP) will plug in here once configured.
          return;
        }
        if (isExplicitLocalDevelopment()) {
          options?.onDevEmailDispatch?.({
            kind: 'password-reset',
            email: user.email,
            url,
          });
          console.info(
            `[DealBeacon Local Dev Auth] Password reset link for ${user.email}: ${url}`
          );
        }
        // Outside local development without an email provider, fail quietly without logging tokens.
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60 * 24, // 24 hours
      async sendVerificationEmail({ user, url }) {
        if (isEmailDeliveryConfigured()) {
          // Real transactional email transport hook (Resend/SMTP) will plug in here once configured.
          return;
        }
        if (isExplicitLocalDevelopment()) {
          options?.onDevEmailDispatch?.({
            kind: 'verification',
            email: user.email,
            url,
          });
          console.info(
            `[DealBeacon Local Dev Auth] Email verification link for ${user.email}: ${url}`
          );
        }
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            // Defense-in-depth: ordinary registration ALWAYS persists INVESTOR role
            return {
              data: {
                ...user,
                role: 'INVESTOR',
              },
            };
          },
        },
      },
    },
    advanced: {
      useSecureCookies: isProd,
      cookiePrefix: 'dealbeacon',
      disableCSRFCheck: false,
      ipAddress: {
        ipAddressHeaders: ['x-forwarded-for', 'x-real-ip'],
      },
    },
    plugins: enableNextCookies ? [nextCookies()] : [],
  });
}

export function getAuth() {
  if (!globalForAuth.dealbeaconAuthInstance) {
    globalForAuth.dealbeaconAuthInstance = createDealBeaconAuth(defaultPrisma);
  }
  return globalForAuth.dealbeaconAuthInstance;
}

/**
 * Opportunistic cleanup helper to purge expired sessions, verification tokens, and stale rate-limit
 * buckets so auth tables remain bounded over time.
 */
export async function cleanupExpiredAuthRecords(
  db: PrismaClient = defaultPrisma,
  now: Date = new Date()
): Promise<{
  deletedSessions: number;
  deletedVerifications: number;
  deletedRateLimits: number;
}> {
  const rateLimitCutoffMs = BigInt(now.getTime() - 24 * 60 * 60 * 1000);
  const [sessions, verifications, rateLimits] = await Promise.all([
    db.authSession.deleteMany({
      where: { expiresAt: { lt: now } },
    }),
    db.authVerification.deleteMany({
      where: { expiresAt: { lt: now } },
    }),
    db.authRateLimit.deleteMany({
      where: { lastRequest: { lt: rateLimitCutoffMs } },
    }),
  ]);
  return {
    deletedSessions: sessions.count,
    deletedVerifications: verifications.count,
    deletedRateLimits: rateLimits.count,
  };
}
