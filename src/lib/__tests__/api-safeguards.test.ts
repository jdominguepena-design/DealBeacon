import assert from 'node:assert/strict';
import { POST as savePost } from '@/app/api/properties/[id]/save/route';
import { POST as notesPost } from '@/app/api/properties/[id]/notes/route';
import { GET as publicExportGet } from '@/app/api/properties/export/route';
import { GET as savedExportGet } from '@/app/api/saved/export/route';
import { POST as recalcPost } from '@/app/api/admin/recalculate/route';
import { POST as switchRolePost } from '@/app/api/auth/switch-role/route';
import { NextRequest } from 'next/server';
import { requireAdmin } from '@/lib/auth';

async function runApiSafeguardsTests() {
  console.log('=== DEALBEACON API SAFEGUARDS & AUTHORIZATION VERIFICATION ===\n');

  // Test 1: Unauthenticated POST /api/properties/[id]/save fails closed with HTTP 401
  {
    const req = new NextRequest('http://localhost:3000/api/properties/cmv123/save', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        host: 'localhost:3000',
      },
      body: JSON.stringify({ status: 'RESEARCHING' }),
    });
    const res = await savePost(req, { params: Promise.resolve({ id: 'cmv123' }) });
    const data = await res.json();

    assert.equal(res.status, 401, 'Unauthenticated save route must return HTTP 401');
    assert.equal(data.code, 'UNAUTHENTICATED');
    assert.match(res.headers.get('cache-control') ?? '', /no-store/i);
    console.log('✔ PASS: Unauthenticated POST /api/properties/[id]/save returned HTTP 401 UNAUTHENTICATED');
  }

  // Test 2: Cross-origin POST /api/properties/[id]/save blocked with HTTP 403 (CSRF)
  {
    const req = new NextRequest('http://localhost:3000/api/properties/cmv123/save', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil-attacker.example',
        host: 'localhost:3000',
      },
      body: JSON.stringify({ status: 'RESEARCHING' }),
    });
    const res = await savePost(req, { params: Promise.resolve({ id: 'cmv123' }) });
    const data = await res.json();

    assert.equal(res.status, 403, 'Cross-origin save route must return HTTP 403');
    assert.equal(data.code, 'FORBIDDEN');
    console.log('✔ PASS: Cross-origin POST /api/properties/[id]/save blocked with HTTP 403 FORBIDDEN');
  }

  // Test 3: Unauthenticated POST /api/properties/[id]/notes fails closed with HTTP 401
  {
    const req = new NextRequest('http://localhost:3000/api/properties/cmv123/notes', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        host: 'localhost:3000',
      },
      body: JSON.stringify({ content: 'Test note' }),
    });
    const res = await notesPost(req, { params: Promise.resolve({ id: 'cmv123' }) });
    const data = await res.json();

    assert.equal(res.status, 401, 'Unauthenticated notes route must return HTTP 401');
    assert.equal(data.code, 'UNAUTHENTICATED');
    assert.match(res.headers.get('cache-control') ?? '', /no-store/i);
    console.log('✔ PASS: Unauthenticated POST /api/properties/[id]/notes returned HTTP 401 UNAUTHENTICATED');
  }

  // Test 3b: Unauthenticated GET /api/properties/export & GET /api/saved/export fail closed with HTTP 401
  {
    const pubReq = new NextRequest('http://localhost:3000/api/properties/export?zip=68104');
    const pubRes = await publicExportGet(pubReq);
    const pubData = await pubRes.json();
    assert.equal(pubRes.status, 401, 'Unauthenticated public CSV export must return HTTP 401');
    assert.equal(pubData.code, 'UNAUTHENTICATED');
    assert.match(pubRes.headers.get('cache-control') ?? '', /private, no-store/i);

    const savedReq = new NextRequest('http://localhost:3000/api/saved/export');
    const savedRes = await savedExportGet(savedReq);
    const savedData = await savedRes.json();
    assert.equal(savedRes.status, 401, 'Unauthenticated saved CSV export must return HTTP 401');
    assert.equal(savedData.code, 'UNAUTHENTICATED');
    assert.match(savedRes.headers.get('cache-control') ?? '', /private, no-store/i);
    console.log('✔ PASS: Unauthenticated GET /api/properties/export & /api/saved/export returned HTTP 401 UNAUTHENTICATED');
  }

  // Test 4: POST /api/admin/recalculate remains HTTP 501 FEATURE_DISABLED
  {
    const res = await recalcPost();
    const data = await res.json();

    assert.equal(res.status, 501, 'Admin recalculate route must remain HTTP 501 Not Implemented');
    assert.equal(data.code, 'FEATURE_DISABLED');
    assert.equal(data.success, undefined, 'Must not return success: true');
    console.log('✔ PASS: POST /api/admin/recalculate returned HTTP 501 with FEATURE_DISABLED');
  }

  // Test 5: Admin role rejected outside development (NODE_ENV !== 'development')
  {
    const prevEnv = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';

      let errorThrown = false;
      try {
        await requireAdmin();
      } catch (err: unknown) {
        errorThrown = true;
        assert.match((err as Error).message, /disabled outside local development/);
      }
      assert.ok(errorThrown, 'requireAdmin must reject outside local development');
      console.log('✔ PASS: requireAdmin() strictly rejected when NODE_ENV === "production"');

      // Test switch-role route blocked in production
      const req = new NextRequest('http://localhost:3000/api/auth/switch-role', {
        method: 'POST',
        body: JSON.stringify({ role: 'ADMIN' }),
      });
      const res = await switchRolePost(req);
      assert.equal(res.status, 403, 'switch-role must return HTTP 403 in non-development');
      console.log('✔ PASS: POST /api/auth/switch-role blocked with HTTP 403 outside local development');
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    }
  }

  console.log('\n======================================================');
  console.log('ALL API SAFEGUARD & AUTHORIZATION TESTS PASSED');
  console.log('======================================================\n');
}

runApiSafeguardsTests().catch((err) => {
  console.error('API safeguards test failed:', err);
  process.exit(1);
});
