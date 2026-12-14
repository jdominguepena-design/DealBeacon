import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { PrismaClient } from '@prisma/client';
import {
  createDealBeaconAuth,
  resolveAuthSecret,
  cleanupExpiredAuthRecords,
  isEmailDeliveryConfigured,
} from '../auth-server';
import {
  getOptionalSessionUser,
  requireAuthenticatedUser,
  assertResourceOwnership,
  assertSameOriginRequest,
  UnauthenticatedError,
  ForbiddenError,
} from '../auth';
import { sanitizeSafeRedirectPath } from '../auth-redirect';
import { GET as getAuthMe } from '../../app/api/auth/me/route';

type Row = Record<string, unknown>;

/**
 * Lightweight in-memory PrismaClient mock for Better Auth models so we can run
 * full end-to-end auth handler flows (registration, login, scrypt hashing,
 * sessions, logout, password reset, CSRF, rate limiting) completely offline
 * without touching any database.
 */
function createInMemoryAuthPrisma() {
  const tables: Record<string, Row[]> = {
    user: [],
    authSession: [],
    authAccount: [],
    authVerification: [],
    authRateLimit: [],
  };

  function matchWhere(row: Row, where?: Row): boolean {
    if (!where) return true;
    for (const [key, cond] of Object.entries(where)) {
      if (key === 'AND') {
        const list = Array.isArray(cond) ? cond : [cond];
        if (!list.every((c) => matchWhere(row, c as Row))) return false;
        continue;
      }
      if (key === 'OR') {
        const list = Array.isArray(cond) ? cond : [cond];
        if (!list.some((c) => matchWhere(row, c as Row))) return false;
        continue;
      }
      if (key === 'NOT') {
        const list = Array.isArray(cond) ? cond : [cond];
        if (list.some((c) => matchWhere(row, c as Row))) return false;
        continue;
      }

      const val = row[key];
      const toComparable = (v: unknown): number | bigint | string => {
        if (v instanceof Date) return v.getTime();
        if (typeof v === 'bigint' || typeof v === 'number') return v;
        if (typeof v === 'string') {
          const parsed = Date.parse(v);
          if (!Number.isNaN(parsed) && /^\d{4}-\d{2}-\d{2}T/.test(v)) return parsed;
          return v;
        }
        return String(v);
      };

      if (
        cond !== null &&
        typeof cond === 'object' &&
        !(cond instanceof Date) &&
        !Array.isArray(cond)
      ) {
        const op = cond as Record<string, unknown>;
        if ('not' in op) {
          const inner = op.not;
          if (inner !== null && typeof inner === 'object' && !Array.isArray(inner) && !(inner instanceof Date)) {
            if (matchWhere(row, { [key]: inner as Row })) return false;
          } else if (val === inner) {
            return false;
          }
        }
        if ('equals' in op) {
          if (op.mode === 'insensitive' && typeof val === 'string' && typeof op.equals === 'string') {
            if (val.toLowerCase() !== op.equals.toLowerCase()) return false;
          } else if (val !== op.equals) {
            return false;
          }
        }
        if ('in' in op && Array.isArray(op.in)) {
          if (!op.in.includes(val)) return false;
        }
        if ('notIn' in op && Array.isArray(op.notIn)) {
          if (op.notIn.includes(val)) return false;
        }
        if ('lt' in op) {
          if (val === null || val === undefined || toComparable(val) >= toComparable(op.lt)) {
            return false;
          }
        }
        if ('lte' in op) {
          if (val === null || val === undefined || toComparable(val) > toComparable(op.lte)) {
            return false;
          }
        }
        if ('gt' in op) {
          if (val === null || val === undefined || toComparable(val) <= toComparable(op.gt)) {
            return false;
          }
        }
        if ('gte' in op) {
          if (val === null || val === undefined || toComparable(val) < toComparable(op.gte)) {
            return false;
          }
        }
        if ('contains' in op && typeof op.contains === 'string') {
          if (typeof val !== 'string' || !val.includes(op.contains)) return false;
        }
        if ('startsWith' in op && typeof op.startsWith === 'string') {
          if (typeof val !== 'string' || !val.startsWith(op.startsWith)) return false;
        }
        if ('endsWith' in op && typeof op.endsWith === 'string') {
          if (typeof val !== 'string' || !val.endsWith(op.endsWith)) return false;
        }
      } else {
        if (val !== cond) return false;
      }
    }
    return true;
  }

  function hydrateRow(tableName: string, row: Row, include?: Row): Row {
    const copy: Row = { ...row };
    if (!include) return copy;

    if (tableName === 'authSession' && include.user) {
      copy.user = tables.user.find((u) => u.id === row.userId) ?? null;
    }
    if (tableName === 'user') {
      if (include.sessions) {
        copy.sessions = tables.authSession.filter((s) => s.userId === row.id);
      }
      if (include.accounts) {
        copy.accounts = tables.authAccount.filter((a) => a.userId === row.id);
      }
    }
    return copy;
  }

  function projectRow(row: Row, select?: Record<string, boolean>): Row {
    if (!select) return row;
    const out: Row = {};
    for (const [k, enabled] of Object.entries(select)) {
      if (enabled) out[k] = row[k];
    }
    return out;
  }

  function makeDelegate(tableName: keyof typeof tables) {
    return {
      async findUnique(args: { where: Row; include?: Row; select?: Record<string, boolean> }) {
        const found = tables[tableName].find((r) => matchWhere(r, args.where));
        if (!found) return null;
        return projectRow(hydrateRow(tableName, found, args.include), args.select);
      },
      async findFirst(args: { where?: Row; include?: Row; select?: Record<string, boolean>; orderBy?: Row } = {}) {
        const list = tables[tableName].filter((r) => matchWhere(r, args.where));
        if (args.orderBy) {
          const [field, dir] = Object.entries(args.orderBy)[0] ?? [];
          if (field) {
            list.sort((a, b) => {
              const av = a[field] instanceof Date ? (a[field] as Date).getTime() : String(a[field] ?? '');
              const bv = b[field] instanceof Date ? (b[field] as Date).getTime() : String(b[field] ?? '');
              if (av === bv) return 0;
              return dir === 'desc' ? (av < bv ? 1 : -1) : av < bv ? -1 : 1;
            });
          }
        }
        if (list.length === 0) return null;
        return projectRow(hydrateRow(tableName, list[0], args.include), args.select);
      },
      async findMany(args: { where?: Row; include?: Row; select?: Record<string, boolean>; take?: number; skip?: number; orderBy?: Row } = {}) {
        let list = tables[tableName].filter((r) => matchWhere(r, args.where));
        if (args.orderBy) {
          const [field, dir] = Object.entries(args.orderBy)[0] ?? [];
          if (field) {
            list.sort((a, b) => {
              const av = a[field] instanceof Date ? (a[field] as Date).getTime() : String(a[field] ?? '');
              const bv = b[field] instanceof Date ? (b[field] as Date).getTime() : String(b[field] ?? '');
              if (av === bv) return 0;
              return dir === 'desc' ? (av < bv ? 1 : -1) : av < bv ? -1 : 1;
            });
          }
        }
        if (typeof args.skip === 'number') list = list.slice(args.skip);
        if (typeof args.take === 'number') list = list.slice(0, args.take);
        return list.map((r) =>
          projectRow(hydrateRow(tableName, r, args.include), args.select)
        );
      },
      async create(args: { data: Row; include?: Row; select?: Record<string, boolean> }) {
        const now = new Date();
        const row: Row = {
          id: args.data.id ?? crypto.randomUUID(),
          createdAt: args.data.createdAt ?? now,
          updatedAt: args.data.updatedAt ?? now,
          ...args.data,
        };
        tables[tableName].push(row);
        return projectRow(hydrateRow(tableName, row, args.include), args.select);
      },
      async update(args: { where: Row; data: Row; include?: Row; select?: Record<string, boolean> }) {
        const idx = tables[tableName].findIndex((r) => matchWhere(r, args.where));
        if (idx === -1) {
          const err = new Error(`Record not found in ${tableName}`) as Error & { code: string };
          err.code = 'P2025';
          throw err;
        }
        const applied: Row = { ...tables[tableName][idx] };
        for (const [k, v] of Object.entries(args.data)) {
          if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && 'increment' in v) {
            applied[k] = Number(applied[k] ?? 0) + Number((v as { increment: number }).increment);
          } else {
            applied[k] = v;
          }
        }
        const updated: Row = {
          ...applied,
          updatedAt: args.data.updatedAt ?? new Date(),
        };
        tables[tableName][idx] = updated;
        return projectRow(hydrateRow(tableName, updated, args.include), args.select);
      },
      async updateMany(args: { where?: Row; data: Row }) {
        let count = 0;
        for (let i = 0; i < tables[tableName].length; i++) {
          if (matchWhere(tables[tableName][i], args.where)) {
            const applied: Row = { ...tables[tableName][i] };
            for (const [k, v] of Object.entries(args.data)) {
              if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && 'increment' in v) {
                applied[k] = Number(applied[k] ?? 0) + Number((v as { increment: number }).increment);
              } else {
                applied[k] = v;
              }
            }
            tables[tableName][i] = {
              ...applied,
              updatedAt: new Date(),
            };
            count++;
          }
        }
        return { count };
      },
      async delete(args: { where: Row }) {
        const idx = tables[tableName].findIndex((r) => matchWhere(r, args.where));
        if (idx === -1) {
          const err = new Error(`Record not found in ${tableName}`) as Error & { code: string };
          err.code = 'P2025';
          throw err;
        }
        const [removed] = tables[tableName].splice(idx, 1);
        return removed;
      },
      async deleteMany(args: { where?: Row } = {}) {
        const before = tables[tableName].length;
        tables[tableName] = tables[tableName].filter((r) => !matchWhere(r, args.where));
        return { count: before - tables[tableName].length };
      },
      async count(args: { where?: Row } = {}) {
        return tables[tableName].filter((r) => matchWhere(r, args.where)).length;
      },
    };
  }

  const client = {
    user: makeDelegate('user'),
    authSession: makeDelegate('authSession'),
    authAccount: makeDelegate('authAccount'),
    authVerification: makeDelegate('authVerification'),
    authRateLimit: makeDelegate('authRateLimit'),
    async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      return fn(client);
    },
  };

  return {
    db: client as unknown as PrismaClient,
    tables,
  };
}

function extractSetCookies(res: Response): string[] {
  const headersObj = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headersObj.getSetCookie === 'function') {
    return headersObj.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function cookieHeaderFromSetCookies(setCookies: string[]): string {
  return setCookies
    .map((sc) => sc.split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ');
}

async function runTests() {
  console.log('Running Stage 20b.1 Authentication Security Regression Suite...');
  let passed = 0;

  // ── 1. No DEMO_USERS fallback / Unauthenticated Fail-Closed ─────────────────
  {
    const optUser = await getOptionalSessionUser();
    assert.equal(optUser, null, 'Anonymous getOptionalSessionUser must return null');

    await assert.rejects(
      () => requireAuthenticatedUser(),
      (err: unknown) => err instanceof UnauthenticatedError && err.status === 401,
      'requireAuthenticatedUser must throw UnauthenticatedError (401) when unauthenticated'
    );

    const meRes = await getAuthMe();
    assert.equal(meRes.status, 401, 'GET /api/auth/me must return HTTP 401 when unauthenticated');
    const meBody = (await meRes.json()) as { authenticated: boolean; code: string };
    assert.equal(meBody.authenticated, false);
    assert.equal(meBody.code, 'UNAUTHENTICATED');

    passed++;
    console.log('  [PASS] 1. Unauthenticated fail-closed (no demo fallback, HTTP 401)');
  }

  // ── 2. Production Secret Fail-Closed Guard ──────────────────────────────────
  {
    const env = process.env as Record<string, string | undefined>;
    const prevNodeEnv = env.NODE_ENV;
    const prevSecret = env.BETTER_AUTH_SECRET;
    try {
      env.NODE_ENV = 'production';
      delete env.BETTER_AUTH_SECRET;
      assert.throws(
        () => resolveAuthSecret(),
        /BETTER_AUTH_SECRET/,
        'Production must fail closed when BETTER_AUTH_SECRET is missing'
      );

      env.BETTER_AUTH_SECRET = 'too-short-secret';
      assert.throws(
        () => resolveAuthSecret(),
        /BETTER_AUTH_SECRET/,
        'Production must fail closed when BETTER_AUTH_SECRET is shorter than 32 characters'
      );

      env.BETTER_AUTH_SECRET = 'a'.repeat(48);
      assert.equal(resolveAuthSecret(), 'a'.repeat(48));

      // Email delivery safety: must report false even if env vars are present while no transport exists
      const prevResend = env.RESEND_API_KEY;
      const prevSmtp = env.SMTP_HOST;
      try {
        env.RESEND_API_KEY = 're_dummy_key_not_wired';
        env.SMTP_HOST = 'smtp.example.com';
        assert.equal(
          isEmailDeliveryConfigured(),
          false,
          'isEmailDeliveryConfigured() must remain false until a real transport is implemented'
        );
      } finally {
        if (prevResend === undefined) delete env.RESEND_API_KEY;
        else env.RESEND_API_KEY = prevResend;
        if (prevSmtp === undefined) delete env.SMTP_HOST;
        else env.SMTP_HOST = prevSmtp;
      }
    } finally {
      if (prevNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete env.BETTER_AUTH_SECRET;
      else env.BETTER_AUTH_SECRET = prevSecret;
    }

    passed++;
    console.log('  [PASS] 2. Production secret validation fails closed (<32 chars or missing)');
  }

  // ── 3. End-to-End Registration: scrypt hash, forced INVESTOR role, HttpOnly cookie ──
  const { db, tables } = createInMemoryAuthPrisma();
  const devDispatches: Array<{ kind: string; email: string; url: string }> = [];
  const auth = createDealBeaconAuth(db, {
    enableNextCookiesPlugin: false,
    onDevEmailDispatch: (payload) => devDispatches.push(payload),
  });

  let userACookie = '';
  let userAId = '';
  let userBCookie = '';
  let userBId = '';

  {
    // Short password (<10 chars) must be rejected
    const shortRes = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          name: 'Short Pass',
          email: 'short@example.com',
          password: 'short',
        }),
      })
    );
    assert.ok(shortRes.status >= 400 && shortRes.status < 500, 'Passwords shorter than 10 chars must be rejected');
    assert.equal(tables.user.length, 0);

    // Register User A while attempting privilege escalation (role: 'ADMIN')
    const rawPasswordA = 'OmahaInvestor!2026#Alpha';
    const signUpResA = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          'x-forwarded-for': '198.51.100.10',
        },
        body: JSON.stringify({
          name: 'Investor Alpha',
          email: 'alpha@example.com',
          password: rawPasswordA,
          role: 'ADMIN', // Attempted escalation — must be ignored/overridden
        }),
      })
    );
    assert.equal(signUpResA.status, 200, 'Valid registration should succeed with HTTP 200');
    const bodyTextA = await signUpResA.text();
    assert.ok(!bodyTextA.includes(rawPasswordA), 'Response must never echo plaintext password');

    const bodyA = JSON.parse(bodyTextA) as { user: { id: string; email: string; role?: string } };
    userAId = bodyA.user.id;
    assert.equal(bodyA.user.email, 'alpha@example.com');

    // Verify persisted user role is strictly INVESTOR
    const persistedUserA = tables.user.find((u) => u.id === userAId);
    assert.ok(persistedUserA, 'User A should exist in DB');
    assert.equal(persistedUserA.role, 'INVESTOR', 'Public signup must ALWAYS persist role=INVESTOR');

    // Verify password is stored hashed in authAccount (scrypt salt:hash format), never plaintext
    const persistedAccountA = tables.authAccount.find((a) => a.userId === userAId);
    assert.ok(persistedAccountA, 'Credential account row must exist');
    assert.equal(typeof persistedAccountA.password, 'string');
    assert.notEqual(persistedAccountA.password, rawPasswordA);
    assert.ok(
      (persistedAccountA.password as string).includes(':'),
      'Password hash should be salted scrypt format'
    );
    assert.ok(
      !bodyTextA.includes(persistedAccountA.password as string),
      'Response must never expose password hash'
    );

    // Verify session cookie security attributes
    const setCookiesA = extractSetCookies(signUpResA);
    const sessionCookieA = setCookiesA.find((c) => c.includes('dealbeacon.session_token='));
    assert.ok(sessionCookieA, 'Registration must issue dealbeacon.session_token cookie');
    assert.match(sessionCookieA, /HttpOnly/i, 'Session cookie must have HttpOnly flag');
    assert.match(sessionCookieA, /SameSite=Lax/i, 'Session cookie must have SameSite=Lax');
    userACookie = cookieHeaderFromSetCookies(setCookiesA);

    passed++;
    console.log('  [PASS] 3. Registration enforces min length, scrypt hash, INVESTOR role & HttpOnly cookie');
  }

  // ── 4. Login Validation & Wrong-Password Rejection ──────────────────────────
  {
    const badLoginRes = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          'x-forwarded-for': '198.51.100.11',
        },
        body: JSON.stringify({
          email: 'alpha@example.com',
          password: 'WrongPassword!999',
        }),
      })
    );
    assert.equal(badLoginRes.status, 401, 'Invalid password must return HTTP 401');

    const goodLoginRes = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-in/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          'x-forwarded-for': '198.51.100.11',
        },
        body: JSON.stringify({
          email: 'alpha@example.com',
          password: 'OmahaInvestor!2026#Alpha',
        }),
      })
    );
    assert.equal(goodLoginRes.status, 200, 'Valid login must return HTTP 200');
    const loginCookies = extractSetCookies(goodLoginRes);
    assert.ok(loginCookies.some((c) => c.includes('dealbeacon.session_token=')));
    userACookie = cookieHeaderFromSetCookies(loginCookies);

    passed++;
    console.log('  [PASS] 4. Login rejects wrong password (401) and creates DB session on valid credentials');
  }

  // ── 5. Cross-User Isolation & assertResourceOwnership (403) ─────────────────
  {
    const signUpResB = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          'x-forwarded-for': '198.51.100.12',
        },
        body: JSON.stringify({
          name: 'Investor Beta',
          email: 'beta@example.com',
          password: 'OmahaInvestor!2026#Beta',
        }),
      })
    );
    assert.equal(signUpResB.status, 200);
    const bodyB = (await signUpResB.json()) as { user: { id: string } };
    userBId = bodyB.user.id;
    userBCookie = cookieHeaderFromSetCookies(extractSetCookies(signUpResB));

    // Resolve session A vs session B
    const sessionARes = await auth.handler(
      new Request('http://localhost:3000/api/auth/get-session', {
        method: 'GET',
        headers: { cookie: userACookie },
      })
    );
    const sessionA = (await sessionARes.json()) as { user: { id: string; email: string } };
    assert.equal(sessionA.user.id, userAId);
    assert.equal(sessionA.user.email, 'alpha@example.com');

    const sessionBRes = await auth.handler(
      new Request('http://localhost:3000/api/auth/get-session', {
        method: 'GET',
        headers: { cookie: userBCookie },
      })
    );
    const sessionB = (await sessionBRes.json()) as { user: { id: string; email: string } };
    assert.equal(sessionB.user.id, userBId);
    assert.notEqual(sessionA.user.id, sessionB.user.id);

    // Ownership enforcement
    assert.doesNotThrow(() => assertResourceOwnership(userAId, userAId));
    assert.throws(
      () => assertResourceOwnership(userAId, userBId),
      (err: unknown) => err instanceof ForbiddenError && err.status === 403,
      'Cross-user ownership check must throw ForbiddenError (403)'
    );

    passed++;
    console.log('  [PASS] 5. Cross-user session isolation & server-side ownership check (HTTP 403)');
  }

  // ── 6. Session Revocation (Logout), Expiration & Cleanup ────────────────────
  {
    const signOutRes = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-out', {
        method: 'POST',
        headers: {
          cookie: userBCookie,
          origin: 'http://localhost:3000',
        },
      })
    );
    assert.equal(signOutRes.status, 200, 'Sign-out must succeed with HTTP 200');

    // Replaying revoked cookie must return null session
    const afterLogoutRes = await auth.handler(
      new Request('http://localhost:3000/api/auth/get-session', {
        method: 'GET',
        headers: { cookie: userBCookie },
      })
    );
    const afterLogout = await afterLogoutRes.json();
    assert.equal(afterLogout, null, 'Revoked session cookie must not resolve a user');

    // Seed expired rows and verify cleanupExpiredAuthRecords removes ONLY expired rows
    const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const future = new Date(Date.now() + 48 * 60 * 60 * 1000);
    tables.authSession.push({
      id: 'expired-session-1',
      token: 'expired-token-1',
      userId: userAId,
      expiresAt: past,
      createdAt: past,
      updatedAt: past,
    });
    tables.authVerification.push(
      {
        id: 'expired-verif-1',
        identifier: 'hash-old',
        value: 'val-old',
        expiresAt: past,
        createdAt: past,
        updatedAt: past,
      },
      {
        id: 'active-verif-1',
        identifier: 'hash-new',
        value: 'val-new',
        expiresAt: future,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    );
    tables.authRateLimit.push({
      id: 'stale-rl-1',
      key: '198.51.100.99:/sign-in/email',
      count: 3,
      lastRequest: BigInt(Date.now() - 48 * 60 * 60 * 1000),
    });

    const cleanup = await cleanupExpiredAuthRecords(db);
    assert.ok(cleanup.deletedSessions >= 1, 'Expired session should be purged');
    assert.ok(cleanup.deletedVerifications >= 1, 'Expired verification should be purged');
    assert.ok(cleanup.deletedRateLimits >= 1, 'Stale rate-limit bucket should be purged');
    assert.ok(
      tables.authVerification.some((v) => v.id === 'active-verif-1'),
      'Active verification token must be preserved'
    );

    passed++;
    console.log('  [PASS] 6. Session revocation (logout), cookie invalidation & expired record cleanup');
  }

  // ── 7. Password Reset, Session Revocation & Dev-Only Link Logging ───────────
  {
    const env = process.env as Record<string, string | undefined>;
    const prevNodeEnv = env.NODE_ENV;
    const prevSecret = env.BETTER_AUTH_SECRET;
    try {
      // Outside development: must NOT invoke dev email dispatch
      env.NODE_ENV = 'test';
      devDispatches.length = 0;

      const reqResetTestRes = await auth.handler(
        new Request('http://localhost:3000/api/auth/request-password-reset', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:3000',
            'x-forwarded-for': '198.51.100.20',
          },
          body: JSON.stringify({
            email: 'alpha@example.com',
            redirectTo: 'http://localhost:3000/reset-password',
          }),
        })
      );
      assert.equal(reqResetTestRes.status, 200);
      assert.equal(
        devDispatches.length,
        0,
        'Dev link logging must NEVER fire outside NODE_ENV=development'
      );

      // In explicit local development: dev dispatch captures the reset link (without exposing it in HTTP body)
      env.NODE_ENV = 'development';
      const reqResetDevRes = await auth.handler(
        new Request('http://localhost:3000/api/auth/request-password-reset', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:3000',
            'x-forwarded-for': '198.51.100.21',
          },
          body: JSON.stringify({
            email: 'alpha@example.com',
            redirectTo: 'http://localhost:3000/reset-password',
          }),
        })
      );
      assert.equal(reqResetDevRes.status, 200);
      const resetReqBody = await reqResetDevRes.text();
      assert.equal(devDispatches.length, 1, 'Local dev should emit password-reset dispatch');
      assert.equal(devDispatches[0].kind, 'password-reset');

      // Extract raw token from Better Auth reset URL (/api/auth/reset-password/<token>?callbackURL=...)
      const resetUrl = new URL(devDispatches[0].url);
      const rawToken =
        resetUrl.searchParams.get('token') ??
        resetUrl.pathname.split('/').filter(Boolean).pop() ??
        '';
      assert.ok(rawToken.length >= 16, 'Reset URL should contain a high-entropy token');
      assert.ok(!resetReqBody.includes(rawToken), 'HTTP response must NEVER return reset token');

      // Complete password reset and verify ALL existing sessions for User A are revoked
      const sessionsBefore = tables.authSession.filter((s) => s.userId === userAId).length;
      assert.ok(sessionsBefore >= 1, 'User A should have active session(s) before reset');

      const resetRes = await auth.handler(
        new Request('http://localhost:3000/api/auth/reset-password', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:3000',
            'x-forwarded-for': '198.51.100.21',
          },
          body: JSON.stringify({
            token: rawToken,
            newPassword: 'OmahaInvestor!2026#ResetNew',
          }),
        })
      );
      assert.equal(resetRes.status, 200, 'Valid password reset must succeed');
      const sessionsAfter = tables.authSession.filter((s) => s.userId === userAId).length;
      assert.equal(
        sessionsAfter,
        0,
        'Password reset must revoke all existing sessions for the account'
      );
    } finally {
      if (prevNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete env.BETTER_AUTH_SECRET;
      else env.BETTER_AUTH_SECRET = prevSecret;
    }

    passed++;
    console.log('  [PASS] 7. Password reset revokes all sessions & restricts link logging to local dev');
  }

  // ── 8. CSRF / Origin Protections ────────────────────────────────────────────
  {
    // Helper-level CSRF check for custom mutating API routes
    assert.doesNotThrow(() =>
      assertSameOriginRequest(
        new Request('http://localhost:3000/api/test', { method: 'GET' })
      )
    );
    assert.doesNotThrow(() =>
      assertSameOriginRequest(
        new Request('http://localhost:3000/api/test', {
          method: 'POST',
          headers: {
            host: 'localhost:3000',
            origin: 'http://localhost:3000',
            'sec-fetch-site': 'same-origin',
          },
        })
      )
    );
    assert.throws(
      () =>
        assertSameOriginRequest(
          new Request('http://localhost:3000/api/test', {
            method: 'POST',
            headers: {
              host: 'localhost:3000',
              'sec-fetch-site': 'cross-site',
            },
          })
        ),
      (err: unknown) => err instanceof ForbiddenError && err.status === 403
    );
    assert.throws(
      () =>
        assertSameOriginRequest(
          new Request('http://localhost:3000/api/test', {
            method: 'POST',
            headers: {
              host: 'localhost:3000',
              origin: 'https://evil-attacker.example',
            },
          })
        ),
      (err: unknown) => err instanceof ForbiddenError && err.status === 403
    );
    assert.throws(
      () =>
        assertSameOriginRequest(
          new Request('http://localhost:3000/api/test', {
            method: 'POST',
            headers: {
              host: 'localhost:3000',
              origin: 'not-a-valid-url',
            },
          })
        ),
      (err: unknown) => err instanceof ForbiddenError && err.status === 403
    );
    // Hardened CSRF checks: same-site, missing origin evidence, Referer fallback, sec-fetch-site fallback
    assert.throws(
      () =>
        assertSameOriginRequest(
          new Request('http://localhost:3000/api/test', {
            method: 'POST',
            headers: {
              host: 'localhost:3000',
              'sec-fetch-site': 'same-site',
              origin: 'http://localhost:3000',
            },
          })
        ),
      (err: unknown) => err instanceof ForbiddenError && err.status === 403
    );
    assert.throws(
      () =>
        assertSameOriginRequest(
          new Request('http://localhost:3000/api/test', {
            method: 'POST',
            headers: {
              host: 'localhost:3000',
            },
          })
        ),
      (err: unknown) => err instanceof ForbiddenError && err.status === 403
    );
    assert.throws(
      () =>
        assertSameOriginRequest(
          new Request('http://localhost:3000/api/test', {
            method: 'POST',
            headers: {
              host: 'localhost:3000',
              referer: 'https://evil-attacker.example/form',
            },
          })
        ),
      (err: unknown) => err instanceof ForbiddenError && err.status === 403
    );
    assert.doesNotThrow(() =>
      assertSameOriginRequest(
        new Request('http://localhost:3000/api/test', {
          method: 'POST',
          headers: {
            host: 'localhost:3000',
            referer: 'http://localhost:3000/properties/abc',
          },
        })
      )
    );
    assert.doesNotThrow(() =>
      assertSameOriginRequest(
        new Request('http://localhost:3000/api/test', {
          method: 'POST',
          headers: {
            host: 'localhost:3000',
            'sec-fetch-site': 'same-origin',
          },
        })
      )
    );

    // Better Auth built-in Origin/CSRF check on POST with untrusted Origin + cookie
    const csrfRes = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-out', {
        method: 'POST',
        headers: {
          origin: 'https://evil-attacker.example',
          cookie: 'dealbeacon.session_token=dummy-token',
        },
      })
    );
    assert.equal(
      csrfRes.status,
      403,
      'Better Auth must block cross-origin mutating requests with HTTP 403'
    );

    passed++;
    console.log('  [PASS] 8. CSRF & Origin protections block cross-site and untrusted-origin mutations');
  }

  // ── 9. Database-Backed Rate Limiting ────────────────────────────────────────
  {
    const attackerIp = '203.0.113.77';
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const res = await auth.handler(
        new Request('http://localhost:3000/api/auth/sign-in/email', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:3000',
            'x-forwarded-for': attackerIp,
          },
          body: JSON.stringify({
            email: 'alpha@example.com',
            password: 'WrongPasswordAttempt!',
          }),
        })
      );
      if (res.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.ok(got429, 'Repeated failed login attempts must trigger HTTP 429 rate limiting');
    assert.ok(
      tables.authRateLimit.length >= 1,
      'Rate limiter must persist counters in auth_rate_limits table'
    );

    passed++;
    console.log('  [PASS] 9. Database-backed rate limiting throttles repeated login attempts (HTTP 429)');
  }

  // ── 10. Open-Redirect Sanitization ──────────────────────────────────────────
  {
    assert.equal(sanitizeSafeRedirectPath('/saved'), '/saved');
    assert.equal(sanitizeSafeRedirectPath('/properties?zip=68104'), '/properties?zip=68104');
    assert.equal(sanitizeSafeRedirectPath('https://evil.example/phish'), '/saved');
    assert.equal(sanitizeSafeRedirectPath('//evil.example/phish'), '/saved');
    assert.equal(sanitizeSafeRedirectPath('/\\evil.example'), '/saved');
    assert.equal(sanitizeSafeRedirectPath('javascript:alert(1)'), '/saved');
    assert.equal(sanitizeSafeRedirectPath('/login'), '/saved');
    assert.equal(sanitizeSafeRedirectPath('/register?foo=1'), '/saved');
    assert.equal(sanitizeSafeRedirectPath(undefined), '/saved');

    passed++;
    console.log('  [PASS] 10. Post-auth redirect sanitizer prevents open redirects & auth loops');
  }

  console.log(`\nStage 20b.1 Auth Security Regression Suite: ${passed}/10 passed.`);
}

runTests().catch((err) => {
  console.error('Stage 20b.1 Auth Security Regression Suite FAILED:', err);
  process.exit(1);
});
