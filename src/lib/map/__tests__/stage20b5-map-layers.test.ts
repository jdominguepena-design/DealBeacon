/**
 * Stage 20b.5 Phase 3 — Offline Regression Suite for Geographic Layers,
 * Multipart Parcel Polygons, Verified Omaha Neighborhoods & Layer Control.
 *
 * 100% offline — zero DB, zero network, zero WebGL required.
 */

import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PrismaClient } from '@prisma/client';
import {
  computeSignedRingArea2,
  isPointInPolygonalGeometry,
  normalizeStoredParcelGeometry,
} from '../geojson-utils';
import {
  filterRecordsInsideNeighborhood,
  getOmahaNeighborhoodBySlug,
  OMAHA_NEIGHBORHOOD_FEATURES,
  OMAHA_NEIGHBORHOOD_METADATA,
} from '../neighborhoods';
import {
  parseCodeEnforcementLayerQuery,
  parseMapParcelsQuery,
  parseMapPropertiesQuery,
  parseTaxSalesLayerQuery,
  parseUnverified311LayerQuery,
} from '../validation';
import {
  handleGetCodeEnforcementLayer,
  handleGetMapParcels,
  handleGetTaxSalesLayer,
  handleGetUnverified311Layer,
} from '../layer-route-handlers';
import { InMemorySlidingWindowLimiter } from '../rate-limit';
import {
  DOGIS_2025_AERIAL_TILE_URL,
  resolveDogisAerialOverlayConfig,
} from '../basemap-config';
import { MapLayerControl } from '@/components/map/MapLayerControl';

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => void | Promise<void>) {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  }

  console.log('Running Stage 20b.5 Phase 3 Geographic Layers Offline Regression Suite...');

  // 1. Multipart Parcel Polygons & Interior Holes (RFC 7946 normalization without altering vertices)
  await test('Parcel polygon normalizer handles CW ArcGIS rings, interior holes, and multipart parcels', () => {
    // ArcGIS clockwise outer square (0..10, 0..10) + CCW inner hole (3..7, 3..7)
    const cwOuter = [
      [-96.0, 41.2],
      [-96.0, 41.3],
      [-95.9, 41.3],
      [-95.9, 41.2],
      [-96.0, 41.2],
    ];
    const ccwHole = [
      [-95.97, 41.23],
      [-95.93, 41.23],
      [-95.93, 41.27],
      [-95.97, 41.27],
      [-95.97, 41.23],
    ];

    const polyWithHole = normalizeStoredParcelGeometry({
      type: 'Polygon',
      coordinates: [cwOuter, ccwHole],
    });
    assert.ok(polyWithHole);
    assert.equal(polyWithHole.type, 'Polygon');
    assert.equal(polyWithHole.coordinates.length, 2);
    // RFC 7946 winding: outer CCW (>0), hole CW (<0)
    assert.ok(computeSignedRingArea2(polyWithHole.coordinates[0]) > 0);
    assert.ok(computeSignedRingArea2(polyWithHole.coordinates[1]) < 0);

    // Point inside outer ring but outside hole -> true; inside hole -> false
    assert.equal(isPointInPolygonalGeometry(-95.99, 41.21, polyWithHole), true);
    assert.equal(isPointInPolygonalGeometry(-95.95, 41.25, polyWithHole), false);

    // Multipart parcel stored as two disjoint rings inside type='Polygon'
    const disjointRingA = [
      [-96.05, 41.25],
      [-96.05, 41.26],
      [-96.04, 41.26],
      [-96.04, 41.25],
      [-96.05, 41.25],
    ];
    const disjointRingB = [
      [-96.02, 41.25],
      [-96.02, 41.26],
      [-96.01, 41.26],
      [-96.01, 41.25],
      [-96.02, 41.25],
    ];
    const multi = normalizeStoredParcelGeometry({
      type: 'Polygon',
      coordinates: [disjointRingA, disjointRingB],
    });
    assert.ok(multi);
    assert.equal(multi.type, 'MultiPolygon');
    assert.equal(multi.coordinates.length, 2);
    assert.equal(isPointInPolygonalGeometry(-96.045, 41.255, multi), true);
    assert.equal(isPointInPolygonalGeometry(-96.015, 41.255, multi), true);
    assert.equal(isPointInPolygonalGeometry(-96.03, 41.255, multi), false);
  });

  // 2. Verified City of Omaha Neighborhood Associations Dataset & Exact Containment
  await test('Verified Omaha neighborhood dataset has 147 active official polygons, zero PII, and exact containment', () => {
    assert.equal(OMAHA_NEIGHBORHOOD_FEATURES.length, 147);
    assert.equal(OMAHA_NEIGHBORHOOD_METADATA.featureCount, 147);
    assert.ok(OMAHA_NEIGHBORHOOD_METADATA.sourceUrl.includes('Omaha_Neighborhood_Associations_VIEW_ONLY'));

    // Zero personal contact info in stored GeoJSON properties
    for (const f of OMAHA_NEIGHBORHOOD_FEATURES) {
      const keys = Object.keys(f.properties);
      assert.ok(!keys.includes('EMAIL1') && !keys.includes('PHONE1') && !keys.includes('CONTACT1'));
    }

    const dundee = getOmahaNeighborhoodBySlug('dundee-memorial-park-neighborhood-association');
    const benson = getOmahaNeighborhoodBySlug('benson-neighborhood-association');
    assert.ok(dundee, 'Official Dundee-Memorial Park NA must exist');
    assert.ok(benson, 'Official Benson NA must exist');

    // Fabricated / appraisal neighborhood codes must fail closed (null)
    assert.equal(getOmahaNeighborhoodBySlug('fabricated-blackstone-zone'), null);
    assert.equal(getOmahaNeighborhoodBySlug('cama-code-042'), null);

    // Exact polygon containment check: point inside Dundee vs far outside Dundee
    const dundeeCenterLat = (dundee.properties.south + dundee.properties.north) / 2;
    const dundeeCenterLon = (dundee.properties.west + dundee.properties.east) / 2;
    const filtered = filterRecordsInsideNeighborhood(
      [
        { id: 'in-dundee', latitude: dundeeCenterLat, longitude: dundeeCenterLon },
        { id: 'far-west', latitude: 41.2565, longitude: -96.22 },
      ],
      dundee
    );
    assert.deepEqual(
      filtered.map((r) => r.id),
      ['in-dundee']
    );
  });

  // 3. Strict Overlay Query Validation & Privacy Protection
  await test('Overlay parsers validate bounds/modes/neighborhoods and reject private/unknown params', () => {
    const validParcels = parseMapParcelsQuery(
      new URLSearchParams({
        bbox: '-96.00,41.26,-95.98,41.27',
        zoom: '16.2',
        neighborhood: 'dundee-memorial-park-neighborhood-association',
        limit: '250',
      })
    );
    assert.equal(validParcels.zoom, 16.2);
    assert.equal(validParcels.limit, 250);
    assert.equal(
      validParcels.mapFilters.neighborhoodSlug,
      'dundee-memorial-park-neighborhood-association'
    );

    assert.throws(
      () => parseMapPropertiesQuery(new URLSearchParams('neighborhood=fake-zone')),
      /Invalid neighborhood/
    );
    assert.throws(
      () => parseMapParcelsQuery(new URLSearchParams('userId=leak')),
      /Unexpected query parameter/i
    );
    assert.throws(
      () => parseCodeEnforcementLayerQuery(new URLSearchParams('mode=invalid')),
      /Invalid mode/
    );
    assert.throws(
      () => parseUnverified311LayerQuery(new URLSearchParams('savedOnly=true')),
      /Unexpected query parameter/i
    );
    assert.throws(
      () => parseTaxSalesLayerQuery(new URLSearchParams('limit=9999')),
      /limit must be an integer/
    );
  });

  // 4. GET /api/map/parcels zoom gating & truncation transparency
  await test('GET /api/map/parcels gates low zoom with 0 DB queries and surfaces truncation notice when >limit', async () => {
    let rawCalls = 0;
    const mockDb = {
      $queryRaw: async (sql: { strings?: string[] }) => {
        rawCalls++;
        const text = (sql?.strings ?? []).join('?');
        if (text.includes('COUNT(*)::bigint')) {
          return [{ total: BigInt(620) }];
        }
        return [
          {
            id: 'prop_parcel_1',
            parcelId: '1628010000',
            address: '4114 N 48 ST',
            hasAuthoritativeAddress: true,
            propertyType: 'MULTI_FAMILY',
            latitude: 41.2962,
            longitude: -95.9863,
            geometryGeoJson: {
              type: 'Polygon',
              coordinates: [
                [
                  [-95.9866, 41.296],
                  [-95.9866, 41.2964],
                  [-95.986, 41.2964],
                  [-95.986, 41.296],
                  [-95.9866, 41.296],
                ],
              ],
            },
            opportunityScore: 0,
            dataConfidence: 'LOW',
            scoreBreakdownJson: null,
            lastScoredAt: null,
          },
        ];
      },
      parcelAssessmentSnapshot: { findMany: async () => [] },
    } as unknown as PrismaClient;

    // Below minZoom (15.5) -> zero DB queries
    const lowZoomRes = await handleGetMapParcels(
      new Request('http://localhost:3000/api/map/parcels?bbox=-96.0,41.25,-95.95,41.30&zoom=13'),
      { db: mockDb }
    );
    assert.equal(lowZoomRes.status, 200);
    const lowZoomBody = await lowZoomRes.json();
    assert.equal(lowZoomBody.zoomRequired, true);
    assert.equal(rawCalls, 0);

    // At zoom 16.5 -> returns normalized geometry + explicit truncation notice
    const hiZoomRes = await handleGetMapParcels(
      new Request('http://localhost:3000/api/map/parcels?bbox=-95.99,41.29,-95.98,41.30&zoom=16.5&limit=500'),
      { db: mockDb }
    );
    assert.equal(hiZoomRes.status, 200);
    const hiZoomBody = await hiZoomRes.json();
    assert.equal(hiZoomBody.zoomRequired, false);
    assert.equal(hiZoomBody.totalMatchingInViewport, 620);
    assert.equal(hiZoomBody.returnedCount, 1);
    assert.equal(hiZoomBody.truncated, true);
    assert.ok(hiZoomBody.notice.includes('620'));
    assert.equal(hiZoomBody.featureCollection.features[0].geometry.type, 'Polygon');
    assert.equal(hiZoomBody.provenance.publicDataOnly, true);
  });

  // 5. Official Code Enforcement vs Unverified 311 vs Historical Tax Sales Handlers
  await test('Overlay handlers maintain strict separation between official code cases, 0-point 311 reports, and historical tax sales', async () => {
    const mockDb = {
      $queryRaw: async (sql: { strings?: string[] }) => {
        const text = (sql?.strings ?? []).join('?');
        if (text.includes('code_violations') && text.includes('totalCases')) {
          return [{ totalCases: BigInt(2), activeCount: BigInt(1), historicalCount: BigInt(1) }];
        }
        if (text.includes('code_violations')) {
          return [
            {
              id: 'cv_1',
              propertyId: 'p1',
              parcelId: '1628010000',
              address: '4114 N 48 ST',
              latitude: 41.2962,
              longitude: -95.9863,
              caseNumber: 'CASE-24-02397',
              isActive: true,
              violationType: 'Dangerous Building',
              caseType: 'Structure',
              status: 'Open',
              enforcementStage: 'ACTIVE_CASE',
              activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
              isVacant: true,
              hasDemoOrder: true,
              openedDate: new Date('2024-05-01T00:00:00Z'),
              lastUpdatedSource: new Date('2026-07-28T00:00:00Z'),
              sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
            },
          ];
        }
        if (text.includes('hotline_reports') && text.includes('COUNT(*)::bigint')) {
          return [{ total: BigInt(1) }];
        }
        if (text.includes('hotline_reports')) {
          return [
            {
              id: 'hr_1',
              requestId: '311-5555',
              propertyId: null,
              parcelId: null,
              address: '4100 N 48 ST',
              latitude: 41.296,
              longitude: -95.986,
              isLinkedOmahaParcel: false,
              reportCategory: 'Litter_Waste_Recycling',
              problemType: 'Trash',
              status: 'Open',
              reportedAt: new Date('2026-06-01T00:00:00Z'),
            },
          ];
        }
        if (text.includes('tax_lien_records') && text.includes('COUNT(*)::bigint')) {
          return [{ total: BigInt(1) }];
        }
        if (text.includes('SELECT DISTINCT tl."taxYear"')) {
          return [{ taxYear: '2024' }, { taxYear: '2023' }];
        }
        return [
          {
            id: 'tl_1',
            propertyId: 'p2',
            parcelId: '1735770125',
            address: '7260 N 30 ST',
            latitude: 41.325,
            longitude: -95.957,
            taxYear: '2024',
            amountCents: 185000,
            amountFormatted: '$1,850.00',
            sourceName: 'DOUGLAS_TAX_LIEN',
            observationStatus: 'PRESENT_IN_CURRENT_SNAPSHOT',
            lastObservedAt: new Date('2026-08-01T00:00:00Z'),
          },
        ];
      },
      ingestionRun: { findFirst: async () => null },
    } as unknown as PrismaClient;

    const codeRes = await handleGetCodeEnforcementLayer(
      new Request('http://localhost:3000/api/map/layers/code-enforcement?bbox=-96.0,41.25,-95.95,41.33&zoom=14'),
      { db: mockDb }
    );
    assert.equal(codeRes.status, 200);
    const codeBody = await codeRes.json();
    assert.equal(codeBody.activeCount, 1);
    assert.equal(codeBody.historicalCount, 1);
    assert.equal(codeBody.features[0].caseNumber, 'CASE-24-02397');
    assert.equal(codeBody.features[0].category, 'ACTIVE_FEED');

    const r311Res = await handleGetUnverified311Layer(
      new Request('http://localhost:3000/api/map/layers/unverified-311?bbox=-96.0,41.25,-95.95,41.33&zoom=14'),
      { db: mockDb }
    );
    assert.equal(r311Res.status, 200);
    const r311Body = await r311Res.json();
    assert.equal(r311Body.provenance.layerLabel, 'Unverified 311 Reports — 0 Score Points');
    assert.equal(r311Body.provenance.scoreContribution, 0);
    assert.equal(r311Body.features[0].scorePoints, 0);
    assert.equal(r311Body.features[0].isVerifiedViolation, false);
    assert.equal(r311Body.features[0].locationQuality, 'APPROXIMATE_GEOCODE');
    assert.ok(r311Body.features[0].locationWarning.includes('0 Opportunity Score points'));

    const taxRes = await handleGetTaxSalesLayer(
      new Request('http://localhost:3000/api/map/layers/tax-sales?bbox=-96.0,41.25,-95.95,41.33&zoom=13&taxSaleYear=2024'),
      { db: mockDb }
    );
    assert.equal(taxRes.status, 200);
    const taxBody = await taxRes.json();
    assert.equal(taxBody.features[0].taxYear, '2024');
    assert.equal(taxBody.features[0].amountFormatted, '$1,850.00');
    assert.ok(taxBody.provenance.historicalDisclaimer.includes('Does NOT establish current tax delinquency'));
  });

  // 6. Gated DOGIS Aerial Config (Disabled by Default) & MapLayerControl SSR Rendering
  await test('DOGIS 2025 aerial config defaults disabled unless explicitly true, and MapLayerControl renders active toggles, disclaimers, and disabled future layers', () => {
    const aerialDefault = resolveDogisAerialOverlayConfig({});
    assert.equal(aerialDefault.enabled, false);
    assert.equal(aerialDefault.tileUrlTemplate, null);

    const aerialDisabled = resolveDogisAerialOverlayConfig({
      NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'false',
    });
    assert.equal(aerialDisabled.enabled, false);

    const aerialEnabled = resolveDogisAerialOverlayConfig({
      NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'true',
    });
    assert.equal(aerialEnabled.enabled, true);
    assert.equal(aerialEnabled.tileUrlTemplate, DOGIS_2025_AERIAL_TILE_URL);

    const html = renderToStaticMarkup(
      React.createElement(MapLayerControl, {
        open: true,
        onToggleOpen: () => {},
        layers: {
          basemap: 'street',
          parcels: true,
          codeEnforcement: true,
          codeMode: 'all',
          unverified311: true,
          taxSales: true,
          taxSaleYear: '',
          minTaxSaleAmount: '',
          neighborhoods: true,
        },
        onChangeLayers: () => {},
        aerialConfig: aerialDefault,
        parcelsData: null,
        parcelsLoading: false,
        codeData: null,
        codeLoading: false,
        hotline311Data: null,
        hotline311Loading: false,
        taxSalesData: null,
        taxSalesLoading: false,
      })
    );
    for (const text of [
      'Street Map',
      'DOGIS Aerial',
      'Parcel Boundaries',
      'Official Code Enforcement',
      'Unverified 311 Reports — 0 Score Points',
      'Historical Tax Sales',
      'Omaha Neighborhoods',
      'Building Permits',
      'Municipal Inspections',
      'Vacant Property Registry',
      'Not Yet Ingested',
    ]) {
      assert.ok(html.includes(text), `MapLayerControl missing "${text}"`);
    }
  });

  // 7. Non-Silent Code Enforcement Grid Clustering (>1,000 cases) & Overlay Notices
  await test('Code enforcement switches to exact server-side grid clustering above 1,000 cases with zero silent omissions', async () => {
    const denseMockDb = {
      $queryRaw: async (sql: { strings?: string[] }) => {
        const text = (sql?.strings ?? []).join('?');
        if (text.includes('AS "totalCases"')) {
          return [{ totalCases: BigInt(3637), activeCount: BigInt(412), historicalCount: BigInt(3225) }];
        }
        if (text.includes('AS "centroidLat"')) {
          return [
            {
              gx: 6875,
              gy: -16000,
              count: BigInt(2100),
              activeCount: BigInt(250),
              historicalCount: BigInt(1850),
              centroidLat: 41.262,
              centroidLon: -95.965,
              west: -95.98,
              south: 41.255,
              east: -95.95,
              north: 41.27,
            },
            {
              gx: 6876,
              gy: -15999,
              count: BigInt(1537),
              activeCount: BigInt(162),
              historicalCount: BigInt(1375),
              centroidLat: 41.275,
              centroidLon: -95.955,
              west: -95.96,
              south: 41.27,
              east: -95.94,
              north: 41.285,
            },
          ];
        }
        return [];
      },
      ingestionRun: { findFirst: async () => null },
    } as unknown as PrismaClient;

    const res = await handleGetCodeEnforcementLayer(
      new Request('http://localhost:3000/api/map/layers/code-enforcement?bbox=-96.02,41.24,-95.93,41.29&zoom=13.5&mode=all'),
      { db: denseMockDb, skipRateLimit: true }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.displayMode, 'clusters');
    assert.equal(body.totalCasesInViewport, 3637);
    assert.equal(body.returnedCount, 3637);
    assert.equal(body.truncated, false);
    assert.equal(body.features.length, 0);
    assert.equal(body.clusters.length, 2);
    const sumCounts = body.clusters.reduce(
      (acc: number, c: { count: number }) => acc + c.count,
      0
    );
    assert.equal(sumCounts, 3637, 'Cluster counts must sum to exact viewport total');
    assert.ok(body.notice && body.notice.includes('3,637'));

    // Verify MapLayerControl displays cluster notice and 311/tax-sale truncation notices explicitly
    const html = renderToStaticMarkup(
      React.createElement(MapLayerControl, {
        open: true,
        onToggleOpen: () => {},
        layers: {
          basemap: 'street',
          parcels: false,
          codeEnforcement: true,
          codeMode: 'all',
          unverified311: true,
          taxSales: true,
          taxSaleYear: '',
          minTaxSaleAmount: '',
          neighborhoods: true,
        },
        onChangeLayers: () => {},
        aerialConfig: resolveDogisAerialOverlayConfig({}),
        parcelsData: null,
        parcelsLoading: false,
        codeData: body,
        codeLoading: false,
        hotline311Data: {
          zoomRequired: false,
          minZoom: 12.5,
          bbox: { west: -96.1, south: 41.2, east: -95.9, north: 41.3 },
          totalReportsInViewport: 521,
          returnedCount: 500,
          truncated: true,
          maxFeatures: 500,
          features: [],
          provenance: {
            layerLabel: 'Unverified 311 Reports — 0 Score Points',
            sourceName: 'Omaha 311',
            scoreContribution: 0,
            disclaimer: 'Unverified',
            publicDataOnly: true,
          },
        },
        hotline311Loading: false,
        taxSalesData: {
          bbox: { west: -96.1, south: 41.2, east: -95.9, north: 41.3 },
          totalRecordsInViewport: 620,
          returnedCount: 500,
          truncated: true,
          maxFeatures: 500,
          availableYears: ['2024'],
          features: [],
          provenance: {
            sourceName: 'Douglas County Treasurer',
            historicalDisclaimer: 'Historical only',
            publicDataOnly: true,
          },
        },
        taxSalesLoading: false,
      })
    );
    assert.ok(html.includes('Clustered view covering all 3,637'));
    assert.ok(html.includes('Showing 500 of 521 unverified 311 reports'));
    assert.ok(html.includes('Showing 500 of 620 historical tax-sale records'));
    assert.ok(html.includes('Registered associations may overlap'));
  });

  // 8. Per-IP Sliding-Window Rate Limiting on Public Map Endpoints (Zero DB Writes)
  await test('Public map routes enforce bounded per-IP rate limiting with HTTP 429 and Retry-After', async () => {
    const limiter = new InMemorySlidingWindowLimiter();
    const rule = { bucket: 'test_map', maxRequests: 2, windowMs: 60_000 };
    assert.equal(limiter.check('10.0.0.1', rule, 1000).allowed, true);
    assert.equal(limiter.check('10.0.0.1', rule, 2000).allowed, true);
    const blocked = limiter.check('10.0.0.1', rule, 3000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 57);
    // Separate IP remains unaffected
    assert.equal(limiter.check('10.0.0.2', rule, 3000).allowed, true);
    // Window expiry restores access
    assert.equal(limiter.check('10.0.0.1', rule, 62_000).allowed, true);

    // Verify route handler returns HTTP 429 + Retry-After when limiter rejects
    const exhaustedLimiter = new InMemorySlidingWindowLimiter();
    for (let i = 0; i < 90; i++) {
      exhaustedLimiter.check('203.0.113.7', {
        bucket: 'map_layers',
        maxRequests: 90,
        windowMs: 60_000,
      });
    }
    const throttledRes = await handleGetCodeEnforcementLayer(
      new Request(
        'http://localhost:3000/api/map/layers/code-enforcement?bbox=-96.0,41.25,-95.95,41.33&zoom=14',
        { headers: { 'x-forwarded-for': '203.0.113.7' } }
      ),
      { rateLimiter: exhaustedLimiter }
    );
    assert.equal(throttledRes.status, 429);
    assert.ok(Number(throttledRes.headers.get('retry-after')) >= 1);
    const errBody = await throttledRes.json();
    assert.equal(errBody.code, 'RATE_LIMITED');
  });

  console.log(`\nAll ${passed} Stage 20b.5 Phase 3 offline layer tests passed!`);
}

runTests().catch((err) => {
  console.error('Stage 20b.5 Phase 3 test suite failed:', err);
  process.exit(1);
});
