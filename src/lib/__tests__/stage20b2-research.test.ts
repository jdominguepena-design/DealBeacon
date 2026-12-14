import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { UnauthenticatedError, type AuthenticatedUser } from '@/lib/auth';
import {
  MAX_NOTE_BODY_BYTES,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_NOTES_PER_PROPERTY_PER_USER,
  MAX_SAVE_BODY_BYTES,
  MAX_SAVED_PROPERTIES_PER_USER,
  MAX_SAVED_SEARCH_QUERY_LENGTH,
} from '@/lib/research/constants';
import {
  handleCreatePropertyNote,
  handleDeletePropertyNote,
  handleGetSavedProperty,
  handleListPropertyNotes,
  handleListSavedProperties,
  handleSaveProperty,
  handleUnsaveProperty,
  handleUpdatePropertyNote,
  handleUpdateSavedProperty,
  type ResearchRouteDeps,
} from '@/lib/research/route-handlers';
import {
  getSavedStatusMapForProperties,
  savePropertyForUser,
} from '@/lib/repositories/investor-research-repository';

type Row = Record<string, unknown>;

/**
 * In-memory PrismaClient mock for Stage 20b.2 offline tests.
 * Supports:
 * - Real transaction-scoped async advisory-lock mutex (`$queryRaw` calling `pg_advisory_xact_lock`)
 *   released strictly when `$transaction` commits or rolls back, plus optional async yield between
 *   `count()` and `create()` to prove concurrent cap serialization genuinely prevents races!
 * - Unique constraints (`P2002`), atomic `updateMany`/`deleteMany`, Omaha jurisdiction filtering,
 *   and BIGINT rate-limit updates without touching any database.
 */
function createInMemoryResearchPrisma(options?: {
  simulateNextSaveP2002?: boolean;
  yieldBetweenCountAndCreateMs?: number;
}) {
  const yieldMs = options?.yieldBetweenCountAndCreateMs ?? 0;

  // Per-lock-key FIFO async mutex simulating PostgreSQL pg_advisory_xact_lock
  const activeLockTails = new Map<string, Promise<void>>();
  const lockEvents: Array<{ phase: 'acquire' | 'release'; key: string; sql: string }> = [];

  const state = {
    simulateNextSaveP2002: Boolean(options?.simulateNextSaveP2002),
    lockEvents,
    properties: [
      {
        id: 'prop-omaha-1',
        parcelId: '0123456789',
        address: '1234 DODGE ST',
        hasAuthoritativeAddress: true,
        city: 'OMAHA',
        state: 'NE',
        zip: '68102',
        propertyType: 'SINGLE_FAMILY',
        yearBuilt: 1954,
        squareFeet: 1850,
        municipalJurisdiction: 'INSIDE_OMAHA',
        ownershipRecords: [{ ownerName: 'OMAHA OWNER ONE', isCurrent: true }],
      },
      {
        id: 'prop-omaha-2',
        parcelId: '0987654321',
        address: '5678 MAPLE ST',
        hasAuthoritativeAddress: true,
        city: 'OMAHA',
        state: 'NE',
        zip: '68104',
        propertyType: 'MULTI_FAMILY',
        yearBuilt: 1972,
        squareFeet: 2400,
        municipalJurisdiction: 'INSIDE_OMAHA',
        ownershipRecords: [{ ownerName: 'MAPLE HOLDINGS LLC', isCurrent: true }],
      },
      {
        id: 'prop-omaha-unmatched',
        parcelId: '0555555555',
        address: '900 CUMING ST',
        hasAuthoritativeAddress: true,
        city: 'OMAHA',
        state: 'NE',
        zip: '68102',
        propertyType: 'VACANT_LOT',
        yearBuilt: null,
        squareFeet: null,
        municipalJurisdiction: 'INSIDE_OMAHA',
        ownershipRecords: [],
      },
      {
        id: 'prop-outside-omaha',
        parcelId: '0777777777',
        address: '100 MAIN ST',
        hasAuthoritativeAddress: true,
        city: 'ELKHORN',
        state: 'NE',
        zip: '68022',
        propertyType: 'SINGLE_FAMILY',
        yearBuilt: 2001,
        squareFeet: 2100,
        municipalJurisdiction: 'OUTSIDE_OMAHA',
        ownershipRecords: [],
      },
      {
        id: 'prop-crosses-boundary',
        parcelId: '0888888888',
        address: '200 BORDER RD',
        hasAuthoritativeAddress: true,
        city: 'OMAHA',
        state: 'NE',
        zip: '68116',
        propertyType: 'COMMERCIAL',
        yearBuilt: 1998,
        squareFeet: 4000,
        municipalJurisdiction: 'CROSSES_BOUNDARY',
        ownershipRecords: [],
      },
    ] as Row[],
    savedProperties: [] as Row[],
    propertyNotes: [] as Row[],
    parcelAssessmentSnapshots: [
      {
        id: 'snap-1',
        propertyId: 'prop-omaha-1',
        isLatest: true,
        assessmentYear: 2026,
        assessmentEffectiveDate: new Date('2026-01-01T00:00:00Z'),
        extractedAt: new Date('2026-06-01T00:00:00Z'),
        totalAssessedValue: 185000,
        valuationState: 'ASSESSED_POSITIVE',
      },
      {
        id: 'snap-2',
        propertyId: 'prop-omaha-2',
        isLatest: true,
        assessmentYear: 2026,
        assessmentEffectiveDate: new Date('2026-01-01T00:00:00Z'),
        extractedAt: new Date('2026-06-01T00:00:00Z'),
        totalAssessedValue: 320000,
        valuationState: 'ASSESSED_POSITIVE',
      },
    ] as Row[],
    authRateLimits: [] as Row[],
  };

  function matchWhere(row: Row, where?: Row): boolean {
    if (!where) return true;
    for (const [k, cond] of Object.entries(where)) {
      if (k === 'OR' && Array.isArray(cond)) {
        if (!cond.some((c) => matchWhere(row, c as Row))) return false;
        continue;
      }
      if (k === 'AND' && Array.isArray(cond)) {
        if (!cond.every((c) => matchWhere(row, c as Row))) return false;
        continue;
      }
      if (k === 'property' && cond && typeof cond === 'object') {
        const prop = state.properties.find((p) => p.id === row.propertyId);
        if (!prop || !matchWhere(prop, cond as Row)) return false;
        continue;
      }

      const val = row[k];
      if (
        cond !== null &&
        typeof cond === 'object' &&
        !(cond instanceof Date) &&
        !Array.isArray(cond)
      ) {
        const op = cond as Record<string, unknown>;
        if ('in' in op && Array.isArray(op.in)) {
          if (!op.in.includes(val)) return false;
        }
        if ('contains' in op && typeof op.contains === 'string') {
          if (typeof val !== 'string') return false;
          if (op.mode === 'insensitive') {
            if (!val.toLowerCase().includes(op.contains.toLowerCase())) return false;
          } else if (!val.includes(op.contains)) {
            return false;
          }
        }
        if ('lte' in op) {
          if ((val as number | bigint) > (op.lte as number | bigint)) return false;
        }
        if ('gt' in op) {
          if ((val as number | bigint) <= (op.gt as number | bigint)) return false;
        }
        if ('lt' in op) {
          if ((val as number | bigint) >= (op.lt as number | bigint)) return false;
        }
      } else {
        if (val !== cond) return false;
      }
    }
    return true;
  }

  function makeP2002Error() {
    const err = new Error('Unique constraint failed') as Error & { code: string };
    err.code = 'P2002';
    return err;
  }

  function makeTxHandle(txHeldReleases: Array<() => void>) {
    return {
      async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
        const sql = strings.join('?');
        assert.match(sql, /pg_advisory_xact_lock\s*\(/i, 'Expected pg_advisory_xact_lock call');
        assert.match(sql, /SELECT\s+1\s+AS\s+locked/i, 'Must wrap void-returning lock in SELECT 1 AS locked');
        const lockKey = values.map(String).join('::');

        // Queue behind any existing holder of this exact lockKey until their transaction finishes
        const prevTail = activeLockTails.get(lockKey) ?? Promise.resolve();
        let releaseSelf!: () => void;
        const selfDone = new Promise<void>((resolve) => {
          releaseSelf = resolve;
        });
        const newTail = prevTail.then(() => selfDone);
        activeLockTails.set(lockKey, newTail);

        await prevTail;
        lockEvents.push({ phase: 'acquire', key: lockKey, sql });
        txHeldReleases.push(() => {
          lockEvents.push({ phase: 'release', key: lockKey, sql });
          releaseSelf();
          if (activeLockTails.get(lockKey) === newTail) {
            activeLockTails.delete(lockKey);
          }
        });

        return [{ locked: 1 }];
      },
      property: {
        async findFirst(args: { where?: Row }) {
          return state.properties.find((p) => matchWhere(p, args.where)) ?? null;
        },
      },
      savedProperty: {
        async findUnique(args: { where: { userId_propertyId?: { userId: string; propertyId: string }; id?: string } }) {
          if (args.where.userId_propertyId) {
            const { userId, propertyId } = args.where.userId_propertyId;
            return (
              state.savedProperties.find(
                (r) => r.userId === userId && r.propertyId === propertyId
              ) ?? null
            );
          }
          return state.savedProperties.find((r) => r.id === args.where.id) ?? null;
        },
        async count(args: { where?: Row } = {}) {
          const c = state.savedProperties.filter((r) => matchWhere(r, args.where)).length;
          if (yieldMs > 0) {
            await new Promise((r) => setTimeout(r, yieldMs));
          }
          return c;
        },
        async findMany(args: { where?: Row; skip?: number; take?: number; include?: Row; orderBy?: Row[] } = {}) {
          let rows = state.savedProperties.filter((r) => matchWhere(r, args.where));
          if (args.orderBy?.length) {
            const first = args.orderBy[0];
            const [field, dir] = Object.entries(first)[0] ?? [];
            if (field) {
              rows = [...rows].sort((a, b) => {
                const av = a[field] instanceof Date ? (a[field] as Date).getTime() : 0;
                const bv = b[field] instanceof Date ? (b[field] as Date).getTime() : 0;
                return dir === 'desc' ? bv - av : av - bv;
              });
            }
          }
          if (typeof args.skip === 'number') rows = rows.slice(args.skip);
          if (typeof args.take === 'number') rows = rows.slice(0, args.take);
          if (args.include?.property) {
            return rows.map((r) => ({
              ...r,
              property: state.properties.find((p) => p.id === r.propertyId) ?? null,
            }));
          }
          return rows.map((r) => ({ ...r }));
        },
        async create(args: { data: Row }) {
          const dup = state.savedProperties.find(
            (r) => r.userId === args.data.userId && r.propertyId === args.data.propertyId
          );
          if (dup) throw makeP2002Error();

          if (state.simulateNextSaveP2002) {
            state.simulateNextSaveP2002 = false;
            const now = new Date();
            state.savedProperties.push({
              id: crypto.randomUUID(),
              userId: args.data.userId,
              propertyId: args.data.propertyId,
              status: 'NEW',
              priority: 'NORMAL',
              createdAt: now,
              updatedAt: now,
            });
            throw makeP2002Error();
          }

          const now = new Date();
          const row: Row = {
            id: crypto.randomUUID(),
            status: 'NEW',
            priority: 'NORMAL',
            createdAt: now,
            updatedAt: now,
            ...args.data,
          };
          state.savedProperties.push(row);
          return { ...row };
        },
        async update(args: { where: { userId_propertyId: { userId: string; propertyId: string } }; data: Row }) {
          const { userId, propertyId } = args.where.userId_propertyId;
          const idx = state.savedProperties.findIndex(
            (r) => r.userId === userId && r.propertyId === propertyId
          );
          if (idx === -1) throw new Error('Not found');
          const updated = {
            ...state.savedProperties[idx],
            ...args.data,
            updatedAt: new Date(Date.now() + 5),
          };
          state.savedProperties[idx] = updated;
          return { ...updated };
        },
        async updateMany(args: { where?: Row; data: Row }) {
          let count = 0;
          for (let i = 0; i < state.savedProperties.length; i++) {
            if (matchWhere(state.savedProperties[i], args.where)) {
              state.savedProperties[i] = {
                ...state.savedProperties[i],
                ...args.data,
                updatedAt: new Date(Date.now() + 5),
              };
              count++;
            }
          }
          return { count };
        },
        async deleteMany(args: { where?: Row } = {}) {
          const before = state.savedProperties.length;
          state.savedProperties = state.savedProperties.filter((r) => !matchWhere(r, args.where));
          return { count: before - state.savedProperties.length };
        },
      },
      propertyNote: {
        async findMany(args: { where?: Row } = {}) {
          return state.propertyNotes
            .filter((r) => matchWhere(r, args.where))
            .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
            .map((r) => ({ ...r }));
        },
        async findFirst(args: { where?: Row } = {}) {
          return state.propertyNotes.find((r) => matchWhere(r, args.where)) ?? null;
        },
        async count(args: { where?: Row } = {}) {
          const c = state.propertyNotes.filter((r) => matchWhere(r, args.where)).length;
          if (yieldMs > 0) {
            await new Promise((r) => setTimeout(r, yieldMs));
          }
          return c;
        },
        async create(args: { data: Row }) {
          const now = new Date(Date.now() + state.propertyNotes.length * 10);
          const row: Row = {
            id: crypto.randomUUID(),
            createdAt: now,
            updatedAt: now,
            ...args.data,
          };
          state.propertyNotes.push(row);
          return { ...row };
        },
        async updateMany(args: { where?: Row; data: Row }) {
          let count = 0;
          for (let i = 0; i < state.propertyNotes.length; i++) {
            if (matchWhere(state.propertyNotes[i], args.where)) {
              state.propertyNotes[i] = {
                ...state.propertyNotes[i],
                ...args.data,
                updatedAt: new Date(Date.now() + 20),
              };
              count++;
            }
          }
          return { count };
        },
        async deleteMany(args: { where?: Row } = {}) {
          const before = state.propertyNotes.length;
          state.propertyNotes = state.propertyNotes.filter((r) => !matchWhere(r, args.where));
          return { count: before - state.propertyNotes.length };
        },
      },
      parcelAssessmentSnapshot: {
        async findMany(args: { where?: Row } = {}) {
          return state.parcelAssessmentSnapshots.filter((r) => matchWhere(r, args.where));
        },
      },
      authRateLimit: {
        async findUnique(args: { where: { key: string } }) {
          return state.authRateLimits.find((r) => r.key === args.where.key) ?? null;
        },
        async create(args: { data: Row }) {
          if (state.authRateLimits.some((r) => r.key === args.data.key)) {
            throw makeP2002Error();
          }
          const row: Row = { id: crypto.randomUUID(), ...args.data };
          state.authRateLimits.push(row);
          return { ...row };
        },
        async updateMany(args: { where?: Row; data: Row }) {
          let count = 0;
          for (let i = 0; i < state.authRateLimits.length; i++) {
            if (matchWhere(state.authRateLimits[i], args.where)) {
              const next = { ...state.authRateLimits[i] };
              for (const [k, v] of Object.entries(args.data)) {
                if (v && typeof v === 'object' && 'increment' in v) {
                  next[k] = Number(next[k] ?? 0) + Number((v as { increment: number }).increment);
                } else {
                  next[k] = v;
                }
              }
              state.authRateLimits[i] = next;
              count++;
            }
          }
          return { count };
        },
      },
    };
  }

  const rootHandle = makeTxHandle([]);
  const client = {
    ...rootHandle,
    async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const releases: Array<() => void> = [];
      const tx = makeTxHandle(releases);
      try {
        return await fn(tx);
      } finally {
        for (const rel of releases) rel();
      }
    },
  };

  return {
    db: client as unknown as PrismaClient,
    state,
  };
}

const USER_A: AuthenticatedUser = {
  id: 'user-alpha-001',
  email: 'alpha@example.com',
  name: 'Investor Alpha',
  role: 'INVESTOR',
  emailVerified: false, // Intentionally unverified (Product Requirement #2)
};

const USER_B: AuthenticatedUser = {
  id: 'user-beta-002',
  email: 'beta@example.com',
  name: 'Investor Beta',
  role: 'INVESTOR',
  emailVerified: true,
};

function makeJsonReq(
  url: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
  extraHeaders?: Record<string, string>,
  omitDefaultOrigin = false
): Request {
  const headers: Record<string, string> = {
    host: 'localhost:3000',
    ...(omitDefaultOrigin ? {} : { origin: 'http://localhost:3000' }),
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(extraHeaders ?? {}),
  };
  return new Request(url, {
    method,
    headers,
    ...(body !== undefined
      ? { body: typeof body === 'string' ? body : JSON.stringify(body) }
      : {}),
  });
}

async function runTests() {
  console.log('Running Stage 20b.2 Investor Research Backend Security & Regression Suite...');
  let passed = 0;

  // ── 1. Unauthenticated Fail-Closed (HTTP 401 + private, no-store) ───────────
  {
    const { db } = createInMemoryResearchPrisma();
    const unauthDeps: ResearchRouteDeps = {
      db,
      requireUser: async () => {
        throw new UnauthenticatedError();
      },
    };

    const responses = await Promise.all([
      handleListSavedProperties(makeJsonReq('http://localhost:3000/api/saved', 'GET'), unauthDeps),
      handleGetSavedProperty('prop-omaha-1', unauthDeps),
      handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', {}), 'prop-omaha-1', unauthDeps),
      handleUpdateSavedProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'PATCH', { status: 'RESEARCHING' }), 'prop-omaha-1', unauthDeps),
      handleUnsaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'DELETE'), 'prop-omaha-1', unauthDeps),
      handleListPropertyNotes('prop-omaha-1', unauthDeps),
      handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'hi' }), 'prop-omaha-1', unauthDeps),
      handleUpdatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes/n1', 'PATCH', { content: 'hi' }), 'prop-omaha-1', 'n1', unauthDeps),
      handleDeletePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes/n1', 'DELETE'), 'prop-omaha-1', 'n1', unauthDeps),
    ]);

    for (const res of responses) {
      assert.equal(res.status, 401, 'Every private research endpoint must return 401 when unauthenticated');
      assert.match(res.headers.get('cache-control') ?? '', /private, no-store/i);
    }

    passed++;
    console.log('  [PASS] 1. All 9 research endpoints fail closed with HTTP 401 & private, no-store');
  }

  // ── 2. Hardened CSRF Protection (cross-site, same-site, missing origin, Referer) ──
  {
    const { db } = createInMemoryResearchPrisma();
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };

    const blockedReqs = [
      // Untrusted Origin
      handleSaveProperty(
        makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', {}, { origin: 'https://evil.example' }),
        'prop-omaha-1',
        depsA
      ),
      // sec-fetch-site: cross-site
      handleUpdateSavedProperty(
        makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'PATCH', { status: 'RESEARCHING' }, { 'sec-fetch-site': 'cross-site' }),
        'prop-omaha-1',
        depsA
      ),
      // sec-fetch-site: same-site (subdomain CSRF blocked even with Origin present)
      handleSaveProperty(
        makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', {}, { 'sec-fetch-site': 'same-site' }),
        'prop-omaha-1',
        depsA
      ),
      // Missing ALL origin evidence (no Origin, no Referer, no sec-fetch-site)
      handleUnsaveProperty(
        makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'DELETE', undefined, {}, true),
        'prop-omaha-1',
        depsA
      ),
      handleCreatePropertyNote(
        makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Note' }, {}, true),
        'prop-omaha-1',
        depsA
      ),
      // Missing Origin + untrusted Referer
      handleUpdatePropertyNote(
        makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes/n1', 'PATCH', { content: 'Edit' }, { referer: 'https://evil.example/page' }, true),
        'prop-omaha-1',
        'n1',
        depsA
      ),
      handleDeletePropertyNote(
        makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes/n1', 'DELETE', undefined, { 'sec-fetch-site': 'same-site' }),
        'prop-omaha-1',
        'n1',
        depsA
      ),
    ];

    for (const res of await Promise.all(blockedReqs)) {
      assert.equal(res.status, 403, 'Untrusted, same-site, or missing-origin mutations must be blocked with 403');
    }

    // Valid fallback 1: Missing Origin + valid same-origin Referer -> succeeds
    const validRefererRes = await handleSaveProperty(
      makeJsonReq(
        'http://localhost:3000/api/properties/prop-omaha-1/save',
        'POST',
        { status: 'NEW' },
        { referer: 'http://localhost:3000/properties/prop-omaha-1' },
        true
      ),
      'prop-omaha-1',
      depsA
    );
    assert.equal(validRefererRes.status, 201, 'Valid same-origin Referer fallback should be permitted');

    // Valid fallback 2: Missing Origin + missing Referer + explicit sec-fetch-site: same-origin -> succeeds
    const validFetchMetaRes = await handleSaveProperty(
      makeJsonReq(
        'http://localhost:3000/api/properties/prop-omaha-1/save',
        'POST',
        { status: 'RESEARCHING' },
        { 'sec-fetch-site': 'same-origin' },
        true
      ),
      'prop-omaha-1',
      depsA
    );
    assert.equal(validFetchMetaRes.status, 200, 'Explicit sec-fetch-site: same-origin fallback should be permitted');

    passed++;
    console.log('  [PASS] 2. Hardened CSRF blocks cross-site, same-site & missing-origin while allowing valid fallbacks');
  }

  // ── 3. Omaha-Only Eligibility Fail-Closed (HTTP 404) ────────────────────────
  {
    const { db, state } = createInMemoryResearchPrisma();
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };

    for (const badId of ['prop-nonexistent', 'prop-outside-omaha', 'prop-crosses-boundary']) {
      const saveRes = await handleSaveProperty(
        makeJsonReq(`http://localhost:3000/api/properties/${badId}/save`, 'POST', {}),
        badId,
        depsA
      );
      assert.equal(saveRes.status, 404, `Saving ${badId} must fail closed with HTTP 404`);

      const noteRes = await handleCreatePropertyNote(
        makeJsonReq(`http://localhost:3000/api/properties/${badId}/notes`, 'POST', { content: 'Test' }),
        badId,
        depsA
      );
      assert.equal(noteRes.status, 404, `Adding note to ${badId} must fail closed with HTTP 404`);
    }

    assert.equal(state.savedProperties.length, 0);
    assert.equal(state.propertyNotes.length, 0);

    passed++;
    console.log('  [PASS] 3. Non-existent, OUTSIDE_OMAHA, and CROSSES_BOUNDARY parcels fail closed (404)');
  }

  // ── 4. Strict Unknown JSON Field Rejection (400) + Unverified Email Allowed ──
  {
    const { db, state } = createInMemoryResearchPrisma();
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };

    // Unknown/spoofed body fields MUST be strictly rejected with HTTP 400 VALIDATION_ERROR
    for (const badBody of [
      { userId: USER_B.id, status: 'RESEARCHING' },
      { ownerId: USER_B.id, status: 'NEW' },
      { role: 'ADMIN' },
      { stauts: 'NEW' }, // misspelled key
    ]) {
      const res = await handleSaveProperty(
        makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', badBody),
        'prop-omaha-1',
        depsA
      );
      assert.equal(res.status, 400, `Unexpected body field must return HTTP 400: ${JSON.stringify(badBody)}`);
      const j = (await res.json()) as { code: string };
      assert.equal(j.code, 'VALIDATION_ERROR');
    }

    const badPatchSave = await handleUpdateSavedProperty(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'PATCH', {
        status: 'RESEARCHING',
        role: 'ADMIN',
      }),
      'prop-omaha-1',
      depsA
    );
    assert.equal(badPatchSave.status, 400);

    const badPostNote = await handleCreatePropertyNote(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', {
        content: 'Legit text',
        userId: USER_B.id,
      }),
      'prop-omaha-1',
      depsA
    );
    assert.equal(badPostNote.status, 400);

    const badPatchNote = await handleUpdatePropertyNote(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes/n1', 'PATCH', {
        content: 'Legit edit',
        ownerId: USER_B.id,
      }),
      'prop-omaha-1',
      'n1',
      depsA
    );
    assert.equal(badPatchNote.status, 400);
    assert.equal(state.savedProperties.length, 0);
    assert.equal(state.propertyNotes.length, 0);

    // Valid payload by unverified authenticated user succeeds and returns no private user fields
    const okRes = await handleSaveProperty(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', {
        status: 'RESEARCHING',
        priority: 'HIGH',
      }),
      'prop-omaha-1',
      depsA
    );
    assert.equal(okRes.status, 201);
    const okText = await okRes.text();
    const okJson = JSON.parse(okText) as { saved: Record<string, unknown> };
    assert.equal('userId' in okJson.saved, false);
    assert.equal(okText.includes(USER_A.email), false);
    assert.equal(state.savedProperties[0].userId, USER_A.id);

    passed++;
    console.log('  [PASS] 4. Unknown/spoofed JSON keys strictly rejected (400); unverified user allowed cleanly');
  }

  // ── 5. Idempotent Duplicate Saves, Concurrent P2002 Race, & Status/Priority Updates ──
  {
    const { db, state } = createInMemoryResearchPrisma({ simulateNextSaveP2002: true });
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };

    const raceRes = await handleSaveProperty(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', {
        status: 'CONTACTING',
      }),
      'prop-omaha-1',
      depsA
    );
    assert.equal(raceRes.status, 200, 'Concurrent duplicate save race must recover idempotently with 200');
    const raceJson = (await raceRes.json()) as { created: boolean; saved: { status: string } };
    assert.equal(raceJson.created, false);
    assert.equal(raceJson.saved.status, 'CONTACTING');
    assert.equal(state.savedProperties.length, 1);

    const dupRes = await handleSaveProperty(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', {}),
      'prop-omaha-1',
      depsA
    );
    assert.equal(dupRes.status, 200);
    assert.equal(state.savedProperties.length, 1);

    const patchRes = await handleUpdateSavedProperty(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'PATCH', {
        status: 'FOLLOW_UP',
        priority: 'URGENT',
      }),
      'prop-omaha-1',
      depsA
    );
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as { saved: { status: string; priority: string } };
    assert.equal(patchJson.saved.status, 'FOLLOW_UP');
    assert.equal(patchJson.saved.priority, 'URGENT');

    const patchUnsaved = await handleUpdateSavedProperty(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-2/save', 'PATCH', {
        status: 'INTERESTED',
      }),
      'prop-omaha-2',
      depsA
    );
    assert.equal(patchUnsaved.status, 404);

    passed++;
    console.log('  [PASS] 5. Duplicate/concurrent P2002 saves are idempotent; PATCH updates status & priority');
  }

  // ── 6. Invalid Enums, Empty/Overlong Notes (400) & Oversized Bodies WITHOUT Content-Length (413) ──
  {
    const { db } = createInMemoryResearchPrisma();
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };

    assert.equal(
      (await handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', { status: 'FAKE_STAGE' }), 'prop-omaha-1', depsA)).status,
      400
    );
    assert.equal(
      (await handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', { priority: 'CRITICAL' }), 'prop-omaha-1', depsA)).status,
      400
    );
    assert.equal(
      (await handleUpdateSavedProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'PATCH', {}), 'prop-omaha-1', depsA)).status,
      400
    );
    assert.equal(
      (await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', '{bad-json'), 'prop-omaha-1', depsA)).status,
      400
    );
    assert.equal(
      (await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: '   \n\t  ' }), 'prop-omaha-1', depsA)).status,
      400
    );
    assert.equal(
      (await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'a'.repeat(MAX_NOTE_CONTENT_LENGTH + 1) }), 'prop-omaha-1', depsA)).status,
      400
    );

    // Oversized payloads explicitly WITHOUT Content-Length header -> 413 PAYLOAD_TOO_LARGE
    const hugeSaveReq = makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', {
      status: 'NEW',
      extra: 'x'.repeat(MAX_SAVE_BODY_BYTES + 100),
    });
    assert.equal(hugeSaveReq.headers.get('content-length'), null, 'Confirm Content-Length header is absent');
    assert.equal((await handleSaveProperty(hugeSaveReq, 'prop-omaha-1', depsA)).status, 413);

    const hugeNoteReq = makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', {
      content: 'x'.repeat(MAX_NOTE_BODY_BYTES + 100),
    });
    assert.equal(hugeNoteReq.headers.get('content-length'), null, 'Confirm Content-Length header is absent');
    assert.equal((await handleCreatePropertyNote(hugeNoteReq, 'prop-omaha-1', depsA)).status, 413);

    passed++;
    console.log('  [PASS] 6. Invalid enums/notes (400) and oversized bodies without Content-Length (413) rejected');
  }

  // ── 7. Full Private Note CRUD + Control-Char Stripping ──────────────────────
  {
    const { db } = createInMemoryResearchPrisma();
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };

    const createRes = await handleCreatePropertyNote(
      makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', {
        content: '  Line 1\x00\r\nLine 2  ',
      }),
      'prop-omaha-1',
      depsA
    );
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { note: { id: string; content: string } };
    assert.equal(created.note.content, 'Line 1\nLine 2');
    assert.equal('userId' in created.note, false);

    const listRes = await handleListPropertyNotes('prop-omaha-1', depsA);
    assert.equal(listRes.status, 200);
    const listed = (await listRes.json()) as { notes: Array<{ id: string }> };
    assert.equal(listed.notes.length, 1);

    const editRes = await handleUpdatePropertyNote(
      makeJsonReq(`http://localhost:3000/api/properties/prop-omaha-1/notes/${created.note.id}`, 'PATCH', {
        content: 'Updated research note after drive-by.',
      }),
      'prop-omaha-1',
      created.note.id,
      depsA
    );
    assert.equal(editRes.status, 200);
    assert.equal(((await editRes.json()) as { note: { content: string } }).note.content, 'Updated research note after drive-by.');

    const delRes = await handleDeletePropertyNote(
      makeJsonReq(`http://localhost:3000/api/properties/prop-omaha-1/notes/${created.note.id}`, 'DELETE'),
      'prop-omaha-1',
      created.note.id,
      depsA
    );
    assert.equal(delRes.status, 200);

    const delAgain = await handleDeletePropertyNote(
      makeJsonReq(`http://localhost:3000/api/properties/prop-omaha-1/notes/${created.note.id}`, 'DELETE'),
      'prop-omaha-1',
      created.note.id,
      depsA
    );
    assert.equal(delAgain.status, 404);

    passed++;
    console.log('  [PASS] 7. Note create, read, edit, delete lifecycle & control-char sanitization verified');
  }

  // ── 8. Unsave Preserves ALL Private Notes ───────────────────────────────────
  {
    const { db, state } = createInMemoryResearchPrisma();
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };

    await handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', { status: 'INTERESTED' }), 'prop-omaha-1', depsA);
    await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'First private note' }), 'prop-omaha-1', depsA);
    await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Second private note' }), 'prop-omaha-1', depsA);

    const unsave1 = await handleUnsaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'DELETE'), 'prop-omaha-1', depsA);
    assert.equal(unsave1.status, 200);
    assert.equal(((await unsave1.json()) as { removed: boolean }).removed, true);

    const unsave2 = await handleUnsaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'DELETE'), 'prop-omaha-1', depsA);
    assert.equal(unsave2.status, 200);
    assert.equal(((await unsave2.json()) as { removed: boolean }).removed, false);

    assert.equal(state.propertyNotes.length, 2, 'Unsaving MUST preserve all PropertyNote rows');
    passed++;
    console.log('  [PASS] 8. Idempotent unsave preserves all private PropertyNote records intact');
  }

  // ── 9. Cross-User Isolation & Anti-IDOR Enforcement ─────────────────────────
  {
    const { db, state } = createInMemoryResearchPrisma();
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };
    const depsB: ResearchRouteDeps = { db, requireUser: async () => USER_B };

    await handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', { status: 'INTERESTED', priority: 'HIGH' }), 'prop-omaha-1', depsA);
    const noteARes = await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Confidential offer strategy for Alpha' }), 'prop-omaha-1', depsA);
    const noteAId = ((await noteARes.json()) as { note: { id: string } }).note.id;

    assert.equal(((await (await handleListSavedProperties(makeJsonReq('http://localhost:3000/api/saved', 'GET'), depsB)).json()) as { items: unknown[] }).items.length, 0);
    assert.equal(((await (await handleGetSavedProperty('prop-omaha-1', depsB)).json()) as { isSaved: boolean }).isSaved, false);
    assert.equal(((await (await handleListPropertyNotes('prop-omaha-1', depsB)).json()) as { notes: unknown[] }).notes.length, 0);

    assert.equal((await handleUpdateSavedProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'PATCH', { status: 'NOT_INTERESTED' }), 'prop-omaha-1', depsB)).status, 404);
    await handleUnsaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'DELETE'), 'prop-omaha-1', depsB);
    assert.equal(state.savedProperties.length, 1);
    assert.equal(state.savedProperties[0].status, 'INTERESTED');

    assert.equal((await handleUpdatePropertyNote(makeJsonReq(`http://localhost:3000/api/properties/prop-omaha-1/notes/${noteAId}`, 'PATCH', { content: 'Tampered' }), 'prop-omaha-1', noteAId, depsB)).status, 404);
    assert.equal((await handleDeletePropertyNote(makeJsonReq(`http://localhost:3000/api/properties/prop-omaha-1/notes/${noteAId}`, 'DELETE'), 'prop-omaha-1', noteAId, depsB)).status, 404);
    assert.equal(state.propertyNotes.length, 1);
    assert.equal(state.propertyNotes[0].content, 'Confidential offer strategy for Alpha');

    passed++;
    console.log('  [PASS] 9. Cross-user isolation & anti-IDOR verified across all GET/PATCH/DELETE paths');
  }

  // ── 10. Per-User Write Rate Limiting (HTTP 429 + Retry-After + Window Reset) ──
  {
    const { db } = createInMemoryResearchPrisma();
    let clock = 1_796_700_000_000;
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A, nowMs: () => clock, noteRateLimitConfig: { windowMs: 60_000, max: 2 } };
    const depsB: ResearchRouteDeps = { db, requireUser: async () => USER_B, nowMs: () => clock, noteRateLimitConfig: { windowMs: 60_000, max: 2 } };

    assert.equal((await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Note 1' }), 'prop-omaha-1', depsA)).status, 201);
    assert.equal((await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Note 2' }), 'prop-omaha-1', depsA)).status, 201);
    const r3 = await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Note 3' }), 'prop-omaha-1', depsA);
    assert.equal(r3.status, 429);
    assert.ok(Number(r3.headers.get('retry-after')) >= 1);

    assert.equal((await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Beta note' }), 'prop-omaha-1', depsB)).status, 201);
    clock += 61_000;
    assert.equal((await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Note 4' }), 'prop-omaha-1', depsA)).status, 201);

    passed++;
    console.log('  [PASS] 10. Per-user PostgreSQL write rate limiting triggers 429, isolates users, and resets');
  }

  // ── 11. CONCURRENT Save-Cap (500) & Note-Cap (50) Boundary Tests via Advisory Lock ──
  {
    // Enable 15ms async yield between count() and create() to expose any unserialized race!
    const { db, state } = createInMemoryResearchPrisma({ yieldBetweenCountAndCreateMs: 15 });
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };

    // Pre-fill 499 saved properties (1 slot remaining before 500 cap; prop-omaha-1 & prop-omaha-2 both unsaved)
    const now = new Date();
    for (let i = 0; i < MAX_SAVED_PROPERTIES_PER_USER - 1; i++) {
      state.savedProperties.push({
        id: `sp-${i}`,
        userId: USER_A.id,
        propertyId: i === 0 ? 'prop-omaha-unmatched' : `synthetic-prop-${i}`,
        status: 'NEW',
        priority: 'NORMAL',
        createdAt: now,
        updatedAt: now,
      });
    }

    // Fire TWO simultaneous saves for DIFFERENT properties right at boundary (499 -> 500)
    const [saveRace1, saveRace2] = await Promise.all([
      handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', {}), 'prop-omaha-1', depsA),
      handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-2/save', 'POST', {}), 'prop-omaha-2', depsA),
    ]);
    const saveStatuses = [saveRace1.status, saveRace2.status].sort((a, b) => a - b);
    assert.deepEqual(saveStatuses, [201, 409], 'Advisory lock must serialize simultaneous saves at 499->500 cap (exactly one 201, one 409)');
    assert.equal(state.savedProperties.length, MAX_SAVED_PROPERTIES_PER_USER, 'Saved property count must never exceed 500');

    // Updating an ALREADY saved property while at cap must still succeed
    const updateAtCap = await savePropertyForUser(USER_A.id, 'prop-omaha-unmatched', { status: 'RESEARCHING' }, db);
    assert.equal(updateAtCap.created, false);
    assert.equal(updateAtCap.saved.status, 'RESEARCHING');

    // Pre-fill 49 notes on prop-omaha-1 (1 slot remaining before 50 cap)
    for (let i = 0; i < MAX_NOTES_PER_PROPERTY_PER_USER - 1; i++) {
      state.propertyNotes.push({
        id: `pn-${i}`,
        userId: USER_A.id,
        propertyId: 'prop-omaha-1',
        content: `Note ${i}`,
        createdAt: now,
        updatedAt: now,
      });
    }

    // Fire TWO simultaneous note creations right at boundary (49 -> 50)
    const [noteRace1, noteRace2] = await Promise.all([
      handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Concurrent Note 50A' }), 'prop-omaha-1', depsA),
      handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Concurrent Note 50B' }), 'prop-omaha-1', depsA),
    ]);
    const noteStatuses = [noteRace1.status, noteRace2.status].sort((a, b) => a - b);
    assert.deepEqual(noteStatuses, [201, 409], 'Advisory lock must serialize simultaneous notes at 49->50 cap (exactly one 201, one 409)');
    assert.equal(state.propertyNotes.length, MAX_NOTES_PER_PROPERTY_PER_USER, 'Note count per property must never exceed 50');

    // Verify deterministic namespaced advisory locks were acquired and released in non-overlapping pairs
    const savedAcquires = state.lockEvents.filter((e) => e.phase === 'acquire' && e.key === `dealbeacon:saved-cap::${USER_A.id}`);
    const noteAcquires = state.lockEvents.filter((e) => e.phase === 'acquire' && e.key === `dealbeacon:note-cap::${USER_A.id}:prop-omaha-1`);
    assert.ok(savedAcquires.length >= 2, 'Expected namespaced saved-cap advisory lock acquisitions');
    assert.equal(noteAcquires.length, 2, 'Expected namespaced note-cap advisory lock acquisitions');

    passed++;
    console.log('  [PASS] 11. Simultaneous boundary requests serialized by pg_advisory_xact_lock (500 & 50 caps strictly enforced)');
  }

  // ── 12. GET /api/saved Filtering, Strict Query Validation, Funnel Counts & Batch Map ──
  {
    const { db } = createInMemoryResearchPrisma();
    const depsA: ResearchRouteDeps = { db, requireUser: async () => USER_A };
    const depsB: ResearchRouteDeps = { db, requireUser: async () => USER_B };

    await handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', { status: 'RESEARCHING', priority: 'NORMAL' }), 'prop-omaha-1', depsA);
    await handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-2/save', 'POST', { status: 'INTERESTED', priority: 'HIGH' }), 'prop-omaha-2', depsA);
    await handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-unmatched/save', 'POST', { status: 'NEW', priority: 'LOW' }), 'prop-omaha-unmatched', depsA);
    await handleSaveProperty(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/save', 'POST', { status: 'CLOSED_DEAL' }), 'prop-omaha-1', depsB);
    await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-1/notes', 'POST', { content: 'Beta secret note' }), 'prop-omaha-1', depsB);
    await handleCreatePropertyNote(makeJsonReq('http://localhost:3000/api/properties/prop-omaha-2/notes', 'POST', { content: 'Alpha Maple St note' }), 'prop-omaha-2', depsA);

    const listAll = (await (await handleListSavedProperties(makeJsonReq('http://localhost:3000/api/saved?sort=assessed_desc', 'GET'), depsA)).json()) as {
      items: Array<{ propertyId: string; noteCount: number; latestNotePreview: string | null; property: { assessment: { valuationState: string } } }>;
      statusCounts: Record<string, number>;
      totalSavedCount: number;
    };

    assert.equal(listAll.totalSavedCount, 3);
    assert.equal(listAll.statusCounts.CLOSED_DEAL, 0);
    assert.deepEqual(listAll.items.map((i) => i.propertyId), ['prop-omaha-2', 'prop-omaha-1', 'prop-omaha-unmatched']);
    assert.equal(listAll.items[0].noteCount, 1);
    assert.equal(listAll.items[1].noteCount, 0);
    assert.equal(listAll.items[2].property.assessment.valuationState, 'UNMATCHED');

    // Strict query parameter validation: unknown params & overlength search (> 120 chars) rejected with 400
    assert.equal((await handleListSavedProperties(makeJsonReq('http://localhost:3000/api/saved?userId=user-beta-002', 'GET'), depsA)).status, 400);
    assert.equal((await handleListSavedProperties(makeJsonReq('http://localhost:3000/api/saved?foo=bar', 'GET'), depsA)).status, 400);
    assert.equal((await handleListSavedProperties(makeJsonReq('http://localhost:3000/api/saved?status=BOGUS', 'GET'), depsA)).status, 400);
    assert.equal(
      (await handleListSavedProperties(
        makeJsonReq(`http://localhost:3000/api/saved?q=${'a'.repeat(MAX_SAVED_SEARCH_QUERY_LENGTH + 1)}`, 'GET'),
        depsA
      )).status,
      400,
      'Search query exceeding 120 chars must return HTTP 400 instead of silently truncating'
    );

    const batchMapA = await getSavedStatusMapForProperties(USER_A.id, ['prop-omaha-1', 'prop-omaha-2', 'prop-outside-omaha'], db);
    assert.equal(batchMapA['prop-omaha-1']?.status, 'RESEARCHING');
    assert.equal(batchMapA['prop-omaha-2']?.priority, 'HIGH');
    assert.equal(batchMapA['prop-outside-omaha'], undefined);

    passed++;
    console.log('  [PASS] 12. GET /api/saved filtering, strict query/length rejection, funnel counts & batch map verified');
  }

  console.log(`\nStage 20b.2 Investor Research Backend Suite: ${passed}/12 passed.`);
}

runTests().catch((err) => {
  console.error('Stage 20b.2 Investor Research Backend Suite FAILED:', err);
  process.exit(1);
});
