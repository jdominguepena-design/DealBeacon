import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  EXCEL_PIN_IMPORT_NOTE,
  buildPublicExportUrl,
  buildSavedExportUrl,
  downloadCsvFromEndpoint,
  extractSafeCsvFilename,
} from '@/lib/export/client-download';
import { PublicExportControl } from '@/components/properties/PublicExportControl';
import { SavedPropertiesDashboard } from '@/components/research/SavedPropertiesDashboard';
import type { SavedPropertiesListResult } from '@/lib/repositories/investor-research-repository';

async function runStage20b3UiTests() {
  console.log('Running Stage 20b.3 CSV Export UI & Download Helper Suite...');
  let passed = 0;

  // 1. Export URL builders preserve all filters & sorting while strictly omitting pagination
  {
    const publicUrl = buildPublicExportUrl({
      query: '  DODGE ST  ',
      zip: '68104',
      schoolDistrict: '280001',
      minAssessedValue: '50000',
      maxAssessedValue: '250000',
      outOfStateStatus: 'OUT_OF_STATE',
      transferredAfter: '2015-01-01',
      transferredBefore: '2025-12-31',
      minTransferTenureYears: '10',
      propertyType: 'RESIDENTIAL',
      hasBuilding: 'true',
      minYearBuilt: '1950',
      maxYearBuilt: '2000',
      corporateStatus: 'PROBABLE_CORPORATE_NAME',
      absenteeStatus: 'ABSENTEE',
      hasAuthoritativeAddress: 'true',
      hasTaxSaleRecord: 'true',
      hasPropertyConditionComplaint: 'true',
      codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
      hasLatestActiveFeedVacancy: 'true',
      hasLatestActiveFeedDemoOrder: 'false',
      hasHistoricalOnlyVacancy: 'true',
      hasHistoricalOnlyDemoOrder: 'true',
      sortBy: 'assessed_desc',
      // Extra unsupported key cast to verify exclusion
      ...({ page: '3', offset: '50' } as Record<string, string>),
    });
    const parsed = new URL(publicUrl, 'http://localhost:3000');
    assert.equal(parsed.pathname, '/api/properties/export');
    assert.equal(parsed.searchParams.get('query'), 'DODGE ST');
    assert.equal(parsed.searchParams.get('zip'), '68104');
    assert.equal(parsed.searchParams.get('schoolDistrict'), '280001');
    assert.equal(parsed.searchParams.get('minAssessedValue'), '50000');
    assert.equal(parsed.searchParams.get('maxAssessedValue'), '250000');
    assert.equal(parsed.searchParams.get('outOfStateStatus'), 'OUT_OF_STATE');
    assert.equal(parsed.searchParams.get('sortBy'), 'assessed_desc');
    assert.equal(parsed.searchParams.get('page'), null, 'Public export URL must never include page');
    assert.equal(parsed.searchParams.get('offset'), null, 'Public export URL must never include offset');

    assert.equal(
      buildPublicExportUrl({ propertyType: 'ALL', sortBy: 'pin_asc' }),
      '/api/properties/export'
    );

    const savedUrl = buildSavedExportUrl({
      status: 'FOLLOW_UP',
      priority: 'HIGH',
      q: '  MAPLE  ',
      sort: 'assessed_desc',
    });
    assert.equal(
      savedUrl,
      '/api/saved/export?status=FOLLOW_UP&priority=HIGH&q=MAPLE&sort=assessed_desc'
    );
    assert.equal(
      buildSavedExportUrl({ status: 'ALL', priority: 'ALL', q: '', sort: 'updated_desc' }),
      '/api/saved/export'
    );
    passed++;
    console.log('  [PASS] 1. Export URL builders preserve all discovery/saved filters & sort without pagination');
  }

  // 2. Safe filename extraction rejects path traversal, unsafe chars & non-CSV names
  {
    assert.equal(
      extractSafeCsvFilename(
        'attachment; filename="dealbeacon-omaha-properties-2026-12-15.csv"',
        'fallback.csv'
      ),
      'dealbeacon-omaha-properties-2026-12-15.csv'
    );
    assert.equal(
      extractSafeCsvFilename('attachment; filename="../../etc/passwd.csv"', 'fallback.csv'),
      'fallback.csv'
    );
    assert.equal(
      extractSafeCsvFilename('attachment; filename="evil.exe"', 'fallback.csv'),
      'fallback.csv'
    );
    assert.equal(
      extractSafeCsvFilename('attachment; filename="bad name.csv"', 'fallback.csv'),
      'fallback.csv'
    );
    assert.equal(extractSafeCsvFilename(null, 'fallback.csv'), 'fallback.csv');
    passed++;
    console.log('  [PASS] 2. Filename sanitizer validates server Content-Disposition and falls back safely');
  }

  // 3. downloadCsvFromEndpoint preserves raw UTF-8 BOM bytes, metadata headers & enforces content-type/status checks
  {
    const rawCsvBytes = new Uint8Array([
      0xef, 0xbb, 0xbf,
      ...new TextEncoder().encode('parcel_pin,assessed_value_usd_not_market\r\n"0105440004",215000\r\n'),
    ]);

    let capturedBlob: Blob | null = null;
    let capturedFilename = '';
    let capturedInit: RequestInit | undefined;

    const okResult = await downloadCsvFromEndpoint('/api/properties/export?zip=68104', {
      fallbackFilename: 'dealbeacon-omaha-properties.csv',
      fetchFn: async (_input, init) => {
        capturedInit = init;
        return new Response(rawCsvBytes, {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="dealbeacon-omaha-properties-2026-12-15.csv"',
            'X-Export-Row-Count': '1000',
            'X-Export-Total-Matches': '4512',
            'X-Export-Limit': '1000',
            'X-Export-Truncated': 'true',
          },
        });
      },
      triggerBlobDownload: (blob, filename) => {
        capturedBlob = blob;
        capturedFilename = filename;
      },
    });

    assert.equal(okResult.ok, true);
    assert.equal(capturedInit?.credentials, 'same-origin');
    assert.equal(capturedInit?.cache, 'no-store');
    assert.equal(capturedFilename, 'dealbeacon-omaha-properties-2026-12-15.csv');
    assert.ok(capturedBlob, 'Successful CSV response must trigger Blob download');
    const downloadedBytes = new Uint8Array(await (capturedBlob as Blob).arrayBuffer());
    assert.deepEqual(
      Array.from(downloadedBytes),
      Array.from(rawCsvBytes),
      'Downloaded Blob must preserve exact server CSV bytes (including UTF-8 BOM and CRLF)'
    );
    if (okResult.ok) {
      assert.equal(okResult.meta.rowCount, 1000);
      assert.equal(okResult.meta.totalMatches, 4512);
      assert.equal(okResult.meta.limit, 1000);
      assert.equal(okResult.meta.truncated, true);
    }

    // Error & non-CSV checks must NEVER trigger a Blob download
    let spuriousDownloads = 0;
    const noDownload = () => {
      spuriousDownloads += 1;
    };

    const res401 = await downloadCsvFromEndpoint('/api/saved/export', {
      fallbackFilename: 'saved.csv',
      fetchFn: async () =>
        new Response(JSON.stringify({ error: 'Authentication required.', code: 'UNAUTHENTICATED' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      triggerBlobDownload: noDownload,
    });
    assert.equal(res401.ok, false);
    if (!res401.ok) assert.equal(res401.kind, 'auth_expired');

    const res400 = await downloadCsvFromEndpoint('/api/properties/export?limit=9999', {
      fallbackFilename: 'props.csv',
      fetchFn: async () =>
        new Response(JSON.stringify({ error: 'Export limit must be between 1 and 1000 rows.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      triggerBlobDownload: noDownload,
    });
    assert.equal(res400.ok, false);
    if (!res400.ok) {
      assert.equal(res400.kind, 'validation');
      assert.match(res400.message, /between 1 and 1000/);
    }

    const res429 = await downloadCsvFromEndpoint('/api/properties/export', {
      fallbackFilename: 'props.csv',
      fetchFn: async () =>
        new Response(JSON.stringify({ error: 'Too many requests' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
        }),
      triggerBlobDownload: noDownload,
    });
    assert.equal(res429.ok, false);
    if (!res429.ok) {
      assert.equal(res429.kind, 'rate_limited');
      assert.equal(res429.retryAfterSeconds, 45);
      assert.match(res429.message, /45 seconds/);
    }

    const resWrongMime = await downloadCsvFromEndpoint('/api/properties/export', {
      fallbackFilename: 'props.csv',
      fetchFn: async () =>
        new Response(JSON.stringify({ error: 'Not CSV' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      triggerBlobDownload: noDownload,
    });
    assert.equal(resWrongMime.ok, false);
    if (!resWrongMime.ok) assert.equal(resWrongMime.kind, 'invalid_content_type');

    const resNet = await downloadCsvFromEndpoint('/api/properties/export', {
      fallbackFilename: 'props.csv',
      fetchFn: async () => {
        throw new TypeError('Failed to fetch');
      },
      triggerBlobDownload: noDownload,
    });
    assert.equal(resNet.ok, false);
    if (!resNet.ok) assert.equal(resNet.kind, 'network');

    assert.equal(spuriousDownloads, 0, 'Errors and non-CSV responses must never trigger a file download');
    passed++;
    console.log('  [PASS] 3. downloadCsvFromEndpoint preserves raw BOM bytes, parses headers & rejects 401/400/429/wrong-MIME/network errors');
  }

  // 4. PublicExportControl SSR rendering: guest prompt vs authenticated export button + truncation & Excel tip
  {
    const guestHtml = renderToStaticMarkup(
      React.createElement(PublicExportControl, {
        currentFilters: { zip: '68104', sortBy: 'assessed_desc' },
        isAuthenticated: false,
        totalRecords: 3500,
        returnPath: '/properties?zip=68104&sortBy=assessed_desc',
      })
    );
    assert.match(guestHtml, /free DealBeacon account is required/i);
    assert.match(guestHtml, /Sign in to Export CSV/);
    assert.match(guestHtml, /\/login\?next=%2Fproperties%3Fzip%3D68104%26sortBy%3Dassessed_desc/);
    assert.match(guestHtml, /\/register\?next=%2Fproperties%3Fzip%3D68104%26sortBy%3Dassessed_desc/);
    assert.doesNotMatch(guestHtml, /<button/, 'Guest view must not render a broken download button');
    assert.ok(guestHtml.includes(EXCEL_PIN_IMPORT_NOTE));

    const authedHtml = renderToStaticMarkup(
      React.createElement(PublicExportControl, {
        currentFilters: { zip: '68104', sortBy: 'assessed_desc' },
        isAuthenticated: true,
        totalRecords: 163980,
        returnPath: '/properties?zip=68104&sortBy=assessed_desc',
      })
    );
    assert.match(authedHtml, /Export CSV/);
    assert.match(authedHtml, /data-export-url="\/api\/properties\/export\?zip=68104&amp;sortBy=assessed_desc"/);
    assert.match(authedHtml, /top 1,000 of 163,980 matching properties/i);
    assert.ok(authedHtml.includes(EXCEL_PIN_IMPORT_NOTE));

    const emptyAuthedHtml = renderToStaticMarkup(
      React.createElement(PublicExportControl, {
        currentFilters: {},
        isAuthenticated: true,
        totalRecords: 0,
        returnPath: '/properties',
      })
    );
    assert.match(emptyAuthedHtml, /disabled=""/, 'Export CSV button must be disabled when 0 rows match');
    passed++;
    console.log('  [PASS] 4. PublicExportControl renders guest sign-in prompt, authenticated export URL, truncation & Excel tip');
  }

  // 5. SavedPropertiesDashboard SSR rendering: Export CSV control, note-exclusion disclosure & ARIA preservation
  {
    const populated: SavedPropertiesListResult = {
      items: [
        {
          id: 'sp-export-1',
          propertyId: 'prop-1',
          status: 'FOLLOW_UP',
          priority: 'HIGH',
          createdAt: '2026-12-10T10:00:00.000Z',
          updatedAt: '2026-12-11T10:00:00.000Z',
          noteCount: 2,
          latestNotePreview: 'Private seller note preview',
          property: {
            id: 'prop-1',
            parcelId: '0105440004',
            address: '1234 DODGE ST',
            hasAuthoritativeAddress: true,
            city: 'OMAHA',
            state: 'NE',
            zip: '68102',
            propertyType: 'RESIDENTIAL',
            yearBuilt: 1954,
            squareFeet: 1850,
            ownerName: 'OMAHA OWNER LLC',
            assessment: {
              totalAssessedValue: 215000,
              assessmentYear: 2026,
              valuationState: 'ASSESSED_POSITIVE',
            },
          },
        },
      ],
      meta: {
        page: 1,
        pageSize: 25,
        totalRecords: 1,
        totalPages: 1,
        hasPreviousPage: false,
        hasNextPage: false,
      },
      statusCounts: {
        NEW: 0,
        RESEARCHING: 0,
        CONTACTING: 0,
        FOLLOW_UP: 1,
        INTERESTED: 0,
        NOT_INTERESTED: 0,
        CLOSED_DEAL: 0,
      },
      totalSavedCount: 1,
    };

    const html = renderToStaticMarkup(
      React.createElement(SavedPropertiesDashboard, {
        initialData: populated,
        initialFilters: {
          status: 'FOLLOW_UP',
          priority: 'HIGH',
          q: 'DODGE',
          sort: 'assessed_desc',
        },
      })
    );
    assert.match(html, /Export Saved Properties/);
    assert.match(html, /up to 500 saved properties/i);
    assert.match(html, /Private note content is excluded\./);
    assert.match(
      html,
      /data-export-url="\/api\/saved\/export\?status=FOLLOW_UP&amp;priority=HIGH&amp;q=DODGE&amp;sort=assessed_desc"/
    );
    assert.ok(html.includes(EXCEL_PIN_IMPORT_NOTE));
    // Verify Stage 20b.2 ARIA & mobile label fixes remain intact
    assert.match(html, /role="group"[^>]*aria-label="Filter saved properties by lead status"/);
    assert.match(html, /for="saved-mobile-status-sp-export-1"/);
    passed++;
    console.log('  [PASS] 5. SavedPropertiesDashboard integrates Export CSV with note-exclusion disclosure & preserves ARIA');
  }

  console.log(`\nStage 20b.3 CSV Export UI Suite: ${passed}/5 passed.`);
}

runStage20b3UiTests().catch((err) => {
  console.error('Stage 20b.3 CSV Export UI Suite FAILED:', err);
  process.exit(1);
});
