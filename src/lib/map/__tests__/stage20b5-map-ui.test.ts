/**
 * Stage 20b.5 Phase 2 — Offline UI & Map Interaction Regression Suite
 *
 * Verifies:
 * 1. All 6 accessible Opportunity Score marker states (distinct color + shape + label)
 * 2. GeoJSON cluster & single/stack marker separation without coordinate fabrication
 * 3. Bidirectional selection/hover synchronization across points & multi-unit stacks
 * 4. URL-state round-tripping & filter preservation across /properties <-> /map
 * 5. Adaptive clustering grid & `include=list` fast sidebar pagination parameter parsing
 * 6. SSR rendering of MapLegend, MapFilterBar, and MapResultsSidebar (zero private leaks)
 *
 * 100% offline — zero DB, zero network, zero WebGL required.
 */

import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildClustersGeoJson,
  buildPointsAndStacksGeoJson,
  formatCompactClusterCount,
  formatMarkerLabel,
  SCORE_LEGEND_ORDER,
  SCORE_MARKER_SPECS,
} from '../marker-styles';
import {
  buildMapApiQueryString,
  buildMapExplorerBrowserUrl,
  buildMapUrlFromDiscoveryParams,
  buildTableUrlFromMapState,
  countActiveMapFilters,
  parseClientBboxParam,
} from '../url-state';
import {
  getClusterGridStepDegrees,
  parseMapPropertiesQuery,
} from '../validation';
import type {
  MapClusterDTO,
  MapCoordinateStackDTO,
  MapListItemDTO,
  MapPropertyPointDTO,
} from '../types';
import { summarizePropertyCodeEnforcement } from '@/lib/code-enforcement/freshness';
import { MapLegend } from '@/components/map/MapLegend';
import { MapFilterBar } from '@/components/map/MapFilterBar';
import { MapResultsSidebar } from '@/components/map/MapResultsSidebar';
import { resolvePropertyImagery } from '@/lib/imagery';

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => void | Promise<void>) {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  }

  console.log('Running Stage 20b.5 Phase 2 Map UI Offline Regression Suite...');

  // 1. All 6 score marker states have unique iconIds, distinct shapes, and accurate labels
  await test('All 6 score states have distinct iconIds, shapes, and fail-closed labels', () => {
    assert.equal(SCORE_LEGEND_ORDER.length, 6);
    const iconIds = new Set(SCORE_LEGEND_ORDER.map((s) => SCORE_MARKER_SPECS[s].iconId));
    const shapes = new Set(SCORE_LEGEND_ORDER.map((s) => SCORE_MARKER_SPECS[s].shape));
    assert.equal(iconIds.size, 6, 'Every score state must have a unique iconId');
    assert.equal(shapes.size, 6, 'Every score state must have a distinct geometric shape');

    assert.equal(formatMarkerLabel('HIGH', 62), '62');
    assert.equal(formatMarkerLabel('LOW', 0), '0');
    assert.equal(formatMarkerLabel('NOT_RANKED', null), 'NR');
    assert.equal(formatMarkerLabel('UNAVAILABLE', null), '—');
  });

  // 2. Cluster GeoJSON generation & compact count formatting
  await test('Cluster GeoJSON preserves exact bounds, tier flags, and compact labels', () => {
    assert.equal(formatCompactClusterCount(42), '42');
    assert.equal(formatCompactClusterCount(1460), '1.5k');
    assert.equal(formatCompactClusterCount(16398), '16k');

    const clusters: MapClusterDTO[] = [
      {
        clusterId: 'g_1_2',
        count: 814,
        centroidLat: 41.265,
        centroidLon: -95.99,
        bounds: { west: -95.995, south: 41.262, east: -95.985, north: 41.27 },
        highCount: 0,
        moderateCount: 5,
        mildCount: 41,
        otherCount: 768,
        maxOpportunityScore: 44,
      },
    ];
    const fc = buildClustersGeoJson(clusters);
    assert.equal(fc.features.length, 1);
    assert.deepEqual(fc.features[0].geometry.coordinates, [-95.99, 41.265]);
    assert.equal(fc.features[0].properties.count, 814);
    assert.equal(fc.features[0].properties.hasModerate, true);
    assert.equal(fc.features[0].properties.hasHigh, false);
  });

  // 3. Points vs Stacked Multi-Unit separation (405 parcels at 604 S 22 ST)
  await test('Points and stacked multi-unit coordinates separate cleanly with synchronized selection', () => {
    const stackKey = '41.254012,-95.945118';
    const points: MapPropertyPointDTO[] = [
      {
        id: 'prop-condo-1',
        parcelId: '0604000101',
        address: '604 S 22 ST',
        hasAuthoritativeAddress: true,
        zip: '68102',
        propertyType: 'CONDOMINIUM',
        latitude: 41.254012,
        longitude: -95.945118,
        coordinateKey: stackKey,
        stackCount: 405,
        locationQuality: 'VERIFIED_PARCEL_GEOMETRY',
        hasParcelGeometry: true,
        scoreState: 'MODERATE',
        opportunityScore: 36,
        scoreTier: 'MODERATE_SIGNAL_CLUSTER',
        scoreTierLabel: 'Moderate Signal Cluster',
        dataConfidence: 'MEDIUM',
        cappedByFreshness: false,
        totalAssessedValue: 185000,
        hasActiveCodeCase: false,
        hasTaxSaleRecord: true,
        hasUnverifiedConditionComplaint: false,
      },
      {
        id: 'prop-house-1',
        parcelId: '1628010000',
        address: '2505 N 24 ST',
        hasAuthoritativeAddress: true,
        zip: '68110',
        propertyType: 'RESIDENTIAL',
        latitude: 41.2815,
        longitude: -95.9472,
        coordinateKey: '41.281500,-95.947200',
        stackCount: 1,
        locationQuality: 'VERIFIED_PARCEL_GEOMETRY',
        hasParcelGeometry: true,
        scoreState: 'MODERATE',
        opportunityScore: 49,
        scoreTier: 'MODERATE_SIGNAL_CLUSTER',
        scoreTierLabel: 'Moderate Signal Cluster',
        dataConfidence: 'MEDIUM',
        cappedByFreshness: true,
        totalAssessedValue: 92000,
        hasActiveCodeCase: true,
        hasTaxSaleRecord: true,
        hasUnverifiedConditionComplaint: false,
      },
    ];
    const stacks: MapCoordinateStackDTO[] = [
      {
        coordinateKey: stackKey,
        latitude: 41.254012,
        longitude: -95.945118,
        totalCount: 405,
        loadedCount: 1,
        primaryAddress: '604 S 22 ST',
        highestScoreState: 'MODERATE',
        highestOpportunityScore: 36,
        samplePropertyIds: ['prop-condo-1'],
        sampleParcelIds: ['0604000101'],
      },
    ];

    const { singlePoints, stackMarkers } = buildPointsAndStacksGeoJson(points, stacks, {
      selectedPropertyId: 'prop-condo-1',
      hoveredPropertyId: 'prop-house-1',
    });

    // Stacked building excluded from singlePoints so zero overlapping markers occur
    assert.equal(singlePoints.features.length, 1);
    assert.equal(singlePoints.features[0].properties.id, 'prop-house-1');
    assert.equal(singlePoints.features[0].properties.isHovered, true);
    assert.equal(singlePoints.features[0].properties.isSelected, false);

    assert.equal(stackMarkers.features.length, 1);
    assert.equal(stackMarkers.features[0].properties.label, '×405');
    assert.equal(stackMarkers.features[0].properties.isSelected, true);
    assert.deepEqual(stackMarkers.features[0].geometry.coordinates, [-95.945118, 41.254012]);
  });

  // 4. URL state round-tripping across /properties <-> /map
  await test('URL helpers preserve all active discovery filters across Map View and Table View', () => {
    const mapUrl = buildMapUrlFromDiscoveryParams({
      zip: '68111',
      scoreTier: 'MODERATE_PLUS',
      codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
      hasTaxSaleRecord: 'true',
      outOfStateStatus: 'OUT_OF_STATE',
      sortBy: 'score_desc',
    });
    assert.ok(mapUrl.startsWith('/map?'));
    assert.ok(mapUrl.includes('zip=68111'));
    assert.ok(mapUrl.includes('scoreTier=MODERATE_PLUS'));
    assert.ok(mapUrl.includes('codeEnforcementFilter=LATEST_ACTIVE_FEED'));

    const tableUrl = buildTableUrlFromMapState({
      zip: '68111',
      scoreTier: 'MODERATE_PLUS',
      bbox: '-96.10,41.22,-95.92,41.31',
      zoom: '14.50',
      selected: 'prop-123',
      sortBy: 'score_desc',
    });
    assert.ok(tableUrl.startsWith('/properties?'));
    assert.ok(tableUrl.includes('zip=68111'));
    assert.ok(tableUrl.includes('scoreTier=MODERATE_PLUS'));
    assert.ok(!tableUrl.includes('bbox='));
    assert.ok(!tableUrl.includes('selected='));

    const apiQs = buildMapApiQueryString(
      {
        zip: '68111',
        selected: 'prop-123',
        page: '2',
        searchInBounds: 'true',
      },
      { include: 'list', pageSize: 25 }
    );
    assert.ok(apiQs.includes('include=list'));
    assert.ok(apiQs.includes('page=2'));
    assert.ok(!apiQs.includes('selected='));
    assert.ok(!apiQs.includes('userId='));

    assert.equal(
      countActiveMapFilters({ zip: '68111', scoreTier: 'HIGH', sortBy: 'score_desc' }),
      2
    );
    assert.deepEqual(parseClientBboxParam('-96.1,41.2,-95.9,41.3'), {
      west: -96.1,
      south: 41.2,
      east: -95.9,
      north: 41.3,
    });
    assert.equal(parseClientBboxParam('-95.9,41.2,-96.1,41.3'), null);
    assert.ok(
      buildMapExplorerBrowserUrl({ zip: '68111', page: '1' }) === '/map?zip=68111'
    );
  });

  // 5. Adaptive fine clustering grid & `include` query param validation
  await test('Adaptive cluster grid subdivides smoothly past zoom 15 and validates include scope', () => {
    assert.ok(getClusterGridStepDegrees(14.5) > getClusterGridStepDegrees(16.0));
    assert.ok(getClusterGridStepDegrees(16.0) > getClusterGridStepDegrees(17.5));

    const parsedList = parseMapPropertiesQuery(
      new URLSearchParams('bbox=-96.1,41.2,-95.9,41.3&zoom=15&include=list&page=2')
    );
    assert.equal(parsedList.include, 'list');
    assert.equal(parsedList.page, 2);

    assert.throws(
      () => parseMapPropertiesQuery(new URLSearchParams('include=invalid')),
      /Invalid include/
    );
  });

  // 6. SSR rendering verification for MapLegend, MapFilterBar, and MapResultsSidebar
  await test('MapLegend, MapFilterBar, and MapResultsSidebar render accessible markup with zero private leaks', () => {
    const legendHtml = renderToStaticMarkup(
      React.createElement(MapLegend, { open: true, onToggle: () => {} })
    );
    for (const label of [
      'High Signals',
      'Moderate Signals',
      'Mild Signals',
      'Low / Context Only',
      'Not Ranked',
      'Score Unavailable',
      'Stacked Multi-Unit',
      'Area Cluster',
      'not an appraisal',
    ]) {
      assert.ok(legendHtml.includes(label), `MapLegend missing "${label}"`);
    }

    const filterHtml = renderToStaticMarkup(
      React.createElement(MapFilterBar, {
        state: { zip: '68111', scoreTier: 'MODERATE_PLUS', sortBy: 'score_desc' },
        onUpdateFilters: () => {},
        onResetFilters: () => {},
      })
    );
    assert.ok(filterHtml.includes('/properties?zip=68111'));
    assert.ok(filterHtml.includes('Filters'));

    const sampleItems: MapListItemDTO[] = [
      {
        id: 'prop-scored-0',
        parcelId: '0100000001',
        address: '101 N 38 ST',
        hasAuthoritativeAddress: true,
        city: 'Omaha',
        state: 'NE',
        zip: '68131',
        propertyType: 'RESIDENTIAL',
        countyClass: 'R',
        yearBuilt: 1940,
        squareFeet: 1500,
        latitude: 41.261,
        longitude: -95.969,
        coordinateKey: '41.261000,-95.969000',
        locationQuality: 'VERIFIED_PARCEL_GEOMETRY',
        hasParcelGeometry: true,
        municipalJurisdiction: 'INSIDE_OMAHA',
        assessorUrl: null,
        treasurerUrl: null,
        hasTaxSaleRecord: false,
        taxSaleYears: [],
        hasPropertyConditionComplaint: false,
        codeEnforcementSummary: summarizePropertyCodeEnforcement([]),
        assessmentSummary: {
          assessmentYear: 2025,
          totalAssessedValue: 210000,
          valuationState: 'ASSESSED_POSITIVE',
          schoolDistrictCode: '280001',
          schoolDistrictName: 'OMAHA PUBLIC SCHOOL DISTRICT',
          recordedTransferDate: '2020-04-01',
          transferDateStatus: 'VALID',
          recordedConsideration: null,
          considerationStatus: 'UNAVAILABLE',
          isMultiParcelInstrument: false,
        },
        opportunityScoreSummary: {
          status: 'SCORED',
          score: 0,
          tier: 'LOW_CONTEXT_ONLY',
          tierLabel: 'Low / Context Only',
          dataConfidence: 'HIGH',
          cappedByFreshness: false,
          capReason: null,
          completenessScore: 100,
          activeCodePublisherUpdatedAt: null,
          scoreVersion: '2.0.0',
          lastScoredAt: '2026-12-16T00:00:00Z',
        },
        scoreState: 'LOW',
        imagery: resolvePropertyImagery(
          {
            propertyId: 'prop-scored-0',
            parcelId: '0100000001',
            latitude: 41.261,
            longitude: -95.969,
            preset: 'card',
          },
          { NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'true' }
        ),
        owner: null,
      },
      {
        id: 'prop-not-ranked',
        parcelId: '2428240001',
        address: '1819 FARNAM ST',
        hasAuthoritativeAddress: true,
        city: 'Omaha',
        state: 'NE',
        zip: '68183',
        propertyType: 'TAX_EXEMPT',
        countyClass: 'E',
        yearBuilt: null,
        squareFeet: null,
        latitude: 41.257,
        longitude: -95.94,
        coordinateKey: '41.257000,-95.940000',
        locationQuality: 'VERIFIED_PARCEL_GEOMETRY',
        hasParcelGeometry: true,
        municipalJurisdiction: 'INSIDE_OMAHA',
        assessorUrl: null,
        treasurerUrl: null,
        hasTaxSaleRecord: false,
        taxSaleYears: [],
        hasPropertyConditionComplaint: false,
        codeEnforcementSummary: summarizePropertyCodeEnforcement([]),
        assessmentSummary: null,
        opportunityScoreSummary: {
          status: 'EXCLUDED_NON_INVESTABLE',
          score: null,
          tier: 'EXCLUDED_NON_INVESTABLE',
          tierLabel: 'Not Ranked (Public / Exempt / Utility)',
          dataConfidence: 'NOT_APPLICABLE',
          cappedByFreshness: false,
          completenessScore: null,
          scoreVersion: '2.0.0',
          lastScoredAt: '2026-12-16T00:00:00Z',
        },
        scoreState: 'NOT_RANKED',
        imagery: resolvePropertyImagery(
          {
            propertyId: 'prop-not-ranked',
            parcelId: '2428240001',
            latitude: 41.257,
            longitude: -95.94,
            preset: 'card',
          },
          {}
        ),
        owner: null,
      },
    ];

    const sidebarHtml = renderToStaticMarkup(
      React.createElement(MapResultsSidebar, {
        items: sampleItems,
        meta: {
          page: 1,
          pageSize: 25,
          totalRecords: 163980,
          totalPages: 6560,
          hasPreviousPage: false,
          hasNextPage: true,
        },
        totalMatching: 163980,
        unmappableCount: 0,
        loading: false,
        listLoading: false,
        error: null,
        selectedPropertyId: 'prop-scored-0',
        isAuthenticated: false,
        savedStatusMap: {},
        returnPath: '/map',
        onSelectCard: () => {},
        onHoverCard: () => {},
        onPageChange: () => {},
        onRetry: () => {},
        onResetFilters: () => {},
      })
    );

    assert.ok(sidebarHtml.includes('163,980'));
    assert.ok(sidebarHtml.includes('PIN 0100000001'));
    assert.ok(sidebarHtml.includes('PIN 2428240001'));
    assert.ok(sidebarHtml.includes('NR'), 'Not Ranked badge must render NR');
    assert.ok(sidebarHtml.includes('/login?next=%2Fmap'), 'Anonymous Save links to login');
    assert.ok(sidebarHtml.includes('6,560'), 'Independent server-side pagination rendered');
    assert.ok(
      sidebarHtml.includes('County Aerial View — DOGIS, Spring 2025'),
      'Sidebar card with explicit opt-in renders DOGIS Spring 2025 attribution'
    );
    assert.ok(
      sidebarHtml.includes('No Verified Imagery Available'),
      'Sidebar card with default-disabled imagery renders neutral fallback cleanly'
    );
    assert.ok(
      !sidebarHtml.includes('<img '),
      'Offscreen lazy sidebar cards must not eagerly render <img> tags during SSR'
    );
    assert.ok(!sidebarHtml.includes('privateNote'));
  });

  console.log(`\nAll ${passed} Stage 20b.5 Phase 2 Map UI offline tests passed!`);
}

runTests().catch((err) => {
  console.error('Stage 20b.5 Phase 2 UI test suite failed:', err);
  process.exit(1);
});
