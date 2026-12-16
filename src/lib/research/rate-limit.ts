import type { PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '@/lib/db';
import { ResearchRateLimitError } from '@/lib/research/constants';

export type ResearchRateLimitAction = 'save' | 'note' | 'export_public' | 'export_saved';

export interface ResearchRateLimitConfig {
  windowMs: number;
  max: number;
}

export const RESEARCH_RATE_LIMITS: Record<
  ResearchRateLimitAction,
  ResearchRateLimitConfig
> = {
  save: { windowMs: 15 * 60 * 1000, max: 60 },
  note: { windowMs: 15 * 60 * 1000, max: 30 },
  export_public: { windowMs: 15 * 60 * 1000, max: 5 },
  export_saved: { windowMs: 15 * 60 * 1000, max: 10 },
};

function buildRateLimitKey(action: ResearchRateLimitAction, userId: string): string {
  if (action === 'export_public') return `export:public:${userId}`;
  if (action === 'export_saved') return `export:saved:${userId}`;
  return `research:${action}:${userId}`;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Serverless-safe per-user PostgreSQL write rate limiter backed by the existing
 * `auth_rate_limits` table using namespaced `research:<action>:<userId>` keys.
 *
 * Uses conditional atomic updates so concurrent bursts cannot silently bypass the cap.
 */
export async function checkUserWriteRateLimit(
  userId: string,
  action: ResearchRateLimitAction,
  options?: {
    db?: PrismaClient;
    nowMs?: number;
    config?: ResearchRateLimitConfig;
  }
): Promise<RateLimitCheckResult> {
  const db = options?.db ?? defaultPrisma;
  const nowMs = options?.nowMs ?? Date.now();
  const cfg = options?.config ?? RESEARCH_RATE_LIMITS[action];
  const key = buildRateLimitKey(action, userId);
  const nowBig = BigInt(nowMs);
  const windowCutoffBig = BigInt(nowMs - cfg.windowMs);

  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await db.authRateLimit.findUnique({
      where: { key },
    });

    if (!existing) {
      try {
        await db.authRateLimit.create({
          data: {
            key,
            count: 1,
            lastRequest: nowBig,
          },
        });
        return {
          allowed: true,
          remaining: Math.max(0, cfg.max - 1),
          retryAfterSeconds: 0,
        };
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          continue; // Concurrent first request created the row; retry atomically
        }
        throw err;
      }
    }

    const lastMs = Number(existing.lastRequest);

    // Window expired -> atomically reset counter to 1
    if (nowMs - lastMs >= cfg.windowMs) {
      const reset = await db.authRateLimit.updateMany({
        where: {
          key,
          lastRequest: { lte: windowCutoffBig },
        },
        data: {
          count: 1,
          lastRequest: nowBig,
        },
      });
      if (reset.count > 0) {
        return {
          allowed: true,
          remaining: Math.max(0, cfg.max - 1),
          retryAfterSeconds: 0,
        };
      }
      continue; // Another request raced the reset; re-read
    }

    // Active window with remaining budget -> atomically increment while count < max
    if (existing.count < cfg.max) {
      const inc = await db.authRateLimit.updateMany({
        where: {
          key,
          lastRequest: { gt: windowCutoffBig },
          count: { lt: cfg.max },
        },
        data: {
          count: { increment: 1 },
          lastRequest: nowBig,
        },
      });
      if (inc.count > 0) {
        return {
          allowed: true,
          remaining: Math.max(0, cfg.max - (existing.count + 1)),
          retryAfterSeconds: 0,
        };
      }
      continue;
    }

    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((lastMs + cfg.windowMs - nowMs) / 1000)
    );
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  return {
    allowed: false,
    remaining: 0,
    retryAfterSeconds: Math.max(1, Math.ceil(cfg.windowMs / 1000)),
  };
}

export async function enforceUserWriteRateLimit(
  userId: string,
  action: ResearchRateLimitAction,
  options?: {
    db?: PrismaClient;
    nowMs?: number;
    config?: ResearchRateLimitConfig;
  }
): Promise<RateLimitCheckResult> {
  const result = await checkUserWriteRateLimit(userId, action, options);
  if (!result.allowed) {
    throw new ResearchRateLimitError(result.retryAfterSeconds);
  }
  return result;
}
