/**
 * Lightweight in-memory sliding-window per-IP rate limiter for public
 * read-only Stage 20b.5 Map Explorer endpoints (`/api/map/*`).
 *
 * Design guarantees:
 * - Zero database writes or schema dependencies (strictly read-only endpoints).
 * - Bounded memory (`MAX_TRACKED_KEYS = 5_000`) with oldest-bucket eviction to
 *   prevent memory exhaustion under distributed IP flooding.
 * - Generous interactive budgets (`120 req/min` map/preview, `90 req/min` overlays)
 *   so rapid user panning/zooming never trips false 429s while blocking scraping bursts.
 */

export interface MapRateLimitRule {
  bucket: string;
  maxRequests: number;
  windowMs: number;
}

export interface MapRateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export const MAP_CORE_RATE_LIMIT: Readonly<MapRateLimitRule> = {
  bucket: 'map_core',
  maxRequests: 120,
  windowMs: 60_000,
};

export const MAP_LAYER_RATE_LIMIT: Readonly<MapRateLimitRule> = {
  bucket: 'map_layers',
  maxRequests: 90,
  windowMs: 60_000,
};

const MAX_TRACKED_KEYS = 5_000;

export class InMemorySlidingWindowLimiter {
  private readonly store = new Map<string, number[]>();

  check(key: string, rule: MapRateLimitRule, nowMs = Date.now()): MapRateLimitResult {
    const windowStart = nowMs - rule.windowMs;
    const compositeKey = `${rule.bucket}:${key}`;
    const existing = this.store.get(compositeKey);
    const active = existing ? existing.filter((ts) => ts > windowStart) : [];

    if (active.length >= rule.maxRequests) {
      const oldestInWindow = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1_000, oldestInWindow + rule.windowMs - nowMs);
      this.store.set(compositeKey, active);
      return {
        allowed: false,
        limit: rule.maxRequests,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
      };
    }

    active.push(nowMs);
    // Refresh insertion order for LRU eviction
    if (this.store.has(compositeKey)) {
      this.store.delete(compositeKey);
    } else if (this.store.size >= MAX_TRACKED_KEYS) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(compositeKey, active);

    return {
      allowed: true,
      limit: rule.maxRequests,
      remaining: Math.max(0, rule.maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.store.clear();
  }
}

export const defaultMapRateLimiter = new InMemorySlidingWindowLimiter();

/**
 * Extracts a bounded client IP key from standard proxy headers without trusting
 * arbitrary long header values. Falls back to `'anonymous-local'` when unavailable.
 */
export function extractMapClientIpKey(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first && first.length <= 64) return first;
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp && realIp.length <= 64) return realIp;
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  if (cfIp && cfIp.length <= 64) return cfIp;
  return 'anonymous-local';
}
