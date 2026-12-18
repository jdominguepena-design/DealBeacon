import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  DOGIS_AERIAL_REQUIRED_LABEL,
  GOOGLE_STREET_VIEW_FUTURE_MATCH_POLICY,
  MAPILLARY_FUTURE_MATCH_POLICY,
  buildUnavailableImageryAsset,
  computeAngularDeltaDegrees,
  computeInitialBearingDegrees,
  computeParcelAerialViewport,
  dogisCountyAerialAdapter,
  evaluateStreetCameraCandidate,
  googleStreetViewAdapter,
  haversineDistanceMeters,
  listRegisteredImageryProviders,
  mapillaryStreetAdapter,
  resolvePropertyImagery,
} from '@/lib/imagery';
import { DOGIS_2025_AERIAL_TILE_URL } from '@/lib/map/basemap-config';
import { PropertyImageFrame } from '@/components/imagery/PropertyImageFrame';

const SAMPLE_RESIDENTIAL_POLYGON = {
  type: 'Polygon',
  coordinates: [
    [
      [-95.98605, 41.29635],
      [-95.98555, 41.29635],
      [-95.98555, 41.29665],
      [-95.98605, 41.29665],
      [-95.98605, 41.29635],
    ],
  ],
};

const SAMPLE_LARGE_VACANT_TRACT = {
  type: 'Polygon',
  coordinates: [
    [
      [-96.04, 41.28],
      [-96.034, 41.28],
      [-96.034, 41.284],
      [-96.04, 41.284],
      [-96.04, 41.28],
    ],
  ],
};

const SAMPLE_MULTIPOLYGON_WITH_HOLE = {
  type: 'Polygon',
  coordinates: [
    // Exterior 1
    [
      [-95.95, 41.25],
      [-95.948, 41.25],
      [-95.948, 41.252],
      [-95.95, 41.252],
      [-95.95, 41.25],
    ],
    // Interior courtyard hole
    [
      [-95.9495, 41.2505],
      [-95.9485, 41.2505],
      [-95.9485, 41.2515],
      [-95.9495, 41.2515],
      [-95.9495, 41.2505],
    ],
    // Disconnected second parcel part
    [
      [-95.9475, 41.25],
      [-95.947, 41.25],
      [-95.947, 41.2506],
      [-95.9475, 41.2506],
      [-95.9475, 41.25],
    ],
  ],
};

async function runTests() {
  let passed = 0;
  const test = async (name: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      passed++;
      console.log(`  PASS: ${name}`);
    } catch (err) {
      console.error(`  FAIL: ${name}`);
      throw err;
    }
  };

  console.log('Running Stage 20b.5 Phase 4 Property Imagery offline tests...\n');

  await test('Provider registry defaults to all imagery disabled when unset, enables DOGIS only on exact true, and keeps Mapillary & Google Street View hard-disabled', () => {
    const defaultProviders = listRegisteredImageryProviders({
      MAPILLARY_ACCESS_TOKEN: 'fake-token-must-be-ignored',
      GOOGLE_MAPS_API_KEY: 'fake-key-must-be-ignored',
    });
    assert.equal(defaultProviders.length, 3);
    for (const p of defaultProviders) {
      assert.equal(p.enabled, false, `Provider ${p.providerId} must be disabled by default`);
    }
    assert.equal(dogisCountyAerialAdapter.isEnabled({}), false);
    assert.equal(dogisCountyAerialAdapter.isEnabled({ NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: '' }), false);
    assert.equal(dogisCountyAerialAdapter.isEnabled({ NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'false' }), false);
    assert.equal(dogisCountyAerialAdapter.isEnabled({ NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: '1' }), false);
    assert.equal(dogisCountyAerialAdapter.isEnabled({ NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'TRUE' }), false);

    // Default resolution across card, preview, and detail presets must fail closed to UNAVAILABLE
    for (const preset of ['card', 'preview', 'detail'] as const) {
      const disabledDefault = resolvePropertyImagery(
        {
          propertyId: 'prop_default_off',
          parcelId: '1234560001',
          latitude: 41.2965,
          longitude: -95.9858,
          geometryGeoJson: SAMPLE_RESIDENTIAL_POLYGON,
          preset,
        },
        {}
      );
      assert.equal(disabledDefault.status, 'UNAVAILABLE');
      assert.equal(disabledDefault.provider, 'NONE');
      assert.equal(disabledDefault.viewport, null);
    }

    const enabledProviders = listRegisteredImageryProviders({
      NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'true',
      MAPILLARY_ACCESS_TOKEN: 'fake-token-must-be-ignored',
      GOOGLE_MAPS_API_KEY: 'fake-key-must-be-ignored',
    });
    const dogis = enabledProviders.find((p) => p.providerId === 'DOGIS_COUNTY_AERIAL');
    const mapillary = enabledProviders.find((p) => p.providerId === 'MAPILLARY');
    const gsv = enabledProviders.find((p) => p.providerId === 'GOOGLE_STREET_VIEW');

    assert.ok(dogis && dogis.enabled === true && dogis.permissionsVerified === true);
    assert.equal(dogis.requiresPaidApiOrKey, false);

    assert.ok(mapillary && mapillary.enabled === false && mapillary.permissionsVerified === false);
    assert.equal(mapillaryStreetAdapter.isEnabled(), false);

    assert.ok(gsv && gsv.enabled === false && gsv.permissionsVerified === false);
    assert.equal(googleStreetViewAdapter.isEnabled(), false);
  });

  await test('DOGIS parcel aerial frames residential, large vacant land, and multipart polygons with bounded tiles and exact attribution when explicitly enabled', () => {
    const enabledEnv = { NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'true' };
    const residential = resolvePropertyImagery(
      {
        propertyId: 'prop_res_1',
        parcelId: '1234560001',
        latitude: 41.2965,
        longitude: -95.9858,
        geometryGeoJson: SAMPLE_RESIDENTIAL_POLYGON,
        preset: 'card',
      },
      enabledEnv
    );

    assert.equal(residential.status, 'AVAILABLE');
    assert.equal(residential.provider, 'DOGIS_COUNTY_AERIAL');
    assert.equal(residential.imageKind, 'PARCEL_AERIAL_ORTHO');
    assert.equal(residential.label, DOGIS_AERIAL_REQUIRED_LABEL);
    assert.equal(residential.attributionText, 'County Aerial View — DOGIS, Spring 2025');
    assert.equal(residential.capturedDate, '2025-03');
    assert.equal(residential.matchMethod, 'CANONICAL_PARCEL_GEOMETRY');
    assert.equal(residential.matchConfidence, 'HIGH');
    assert.equal(residential.isParcelOutlineShown, true);
    assert.ok(residential.disclaimerText.toLowerCase().includes('not a street-facing photograph'));
    assert.ok(residential.disclaimerText.toLowerCase().includes('building condition'));
    assert.ok(residential.viewport);
    assert.ok(residential.viewport.tiles.length >= 1 && residential.viewport.tiles.length <= 4);
    assert.equal(residential.viewport.parcelOutlineSvgPaths.length, 1);

    for (const tile of residential.viewport.tiles) {
      assert.ok(
        tile.url.startsWith(
          'https://dcgis.org/server/rest/services/2025_Douglas_County_NE_Imagery/MapServer/tile/'
        )
      );
      assert.ok(!/zillow|redfin|realtor|schneidercorp|beacon/i.test(tile.url));
    }

    // Large vacant tract must automatically zoom out below residential zoom so full parcel fits
    const vacant = resolvePropertyImagery(
      {
        propertyId: 'prop_vacant_1',
        parcelId: '9988770001',
        latitude: 41.282,
        longitude: -96.037,
        geometryGeoJson: SAMPLE_LARGE_VACANT_TRACT,
        preset: 'detail',
      },
      enabledEnv
    );
    assert.equal(vacant.status, 'AVAILABLE');
    assert.ok(vacant.viewport && residential.viewport);
    assert.ok(
      vacant.viewport.zoom < residential.viewport.zoom,
      `Large tract zoom (${vacant.viewport.zoom}) should be lower than residential (${residential.viewport.zoom})`
    );
    assert.ok(vacant.viewport.tiles.length <= 6);

    // Multipart polygon with interior hole produces 2 SVG paths (exterior+hole path + second part path)
    const multipart = computeParcelAerialViewport({
      geometryGeoJson: SAMPLE_MULTIPOLYGON_WITH_HOLE,
      latitude: 41.251,
      longitude: -95.9485,
      preset: 'preview',
      tileUrlTemplate: DOGIS_2025_AERIAL_TILE_URL,
    });
    assert.ok(multipart);
    assert.equal(multipart.usedParcelGeometry, true);
    assert.equal(multipart.viewport.parcelOutlineSvgPaths.length, 2);
    // Primary polygon path contains two closed subpaths (exterior + interior hole)
    const zCount = (multipart.viewport.parcelOutlineSvgPaths[0].match(/Z/g) ?? []).length;
    assert.equal(zCount, 2, 'Polygon with interior hole must emit two closed ring subpaths');
  });

  await test('Condo / multi-parcel stacks note shared building footprint and centroid-only fallback sets MEDIUM confidence', () => {
    const enabledEnv = { NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'true' };
    const condo = resolvePropertyImagery(
      {
        propertyId: 'prop_condo_405',
        parcelId: '0604000101',
        latitude: 41.254012,
        longitude: -95.945118,
        geometryGeoJson: SAMPLE_RESIDENTIAL_POLYGON,
        preset: 'preview',
        isMultiParcelStack: true,
      },
      enabledEnv
    );
    assert.equal(condo.status, 'AVAILABLE');
    assert.equal(condo.isMultiParcelStack, true);
    assert.ok(condo.disclaimerText.toLowerCase().includes('shared'));

    const centroidOnly = resolvePropertyImagery(
      {
        propertyId: 'prop_centroid_only',
        parcelId: '5555550001',
        latitude: 41.261,
        longitude: -95.969,
        geometryGeoJson: null,
        preset: 'card',
      },
      enabledEnv
    );
    assert.equal(centroidOnly.status, 'AVAILABLE');
    assert.equal(centroidOnly.matchMethod, 'CANONICAL_PARCEL_CENTROID');
    assert.equal(centroidOnly.matchConfidence, 'MEDIUM');
    assert.equal(centroidOnly.isParcelOutlineShown, false);
    assert.ok(centroidOnly.viewport && centroidOnly.viewport.centroidMarker !== null);
    assert.equal(centroidOnly.viewport.parcelOutlineSvgPaths.length, 0);
  });

  await test('Unavailable imagery fails closed for missing coords, out-of-extent coords, missing IDs, or disabled env toggle', () => {
    const missingCoords = resolvePropertyImagery({
      propertyId: 'prop_no_coords',
      parcelId: '0000000001',
      latitude: null,
      longitude: null,
      geometryGeoJson: null,
    });
    assert.equal(missingCoords.status, 'UNAVAILABLE');
    assert.equal(missingCoords.provider, 'NONE');
    assert.equal(missingCoords.viewport, null);

    const zeroZero = resolvePropertyImagery({
      propertyId: 'prop_zero',
      parcelId: '0000000002',
      latitude: 0,
      longitude: 0,
      geometryGeoJson: null,
    });
    assert.equal(zeroZero.status, 'UNAVAILABLE');

    // Coordinates in Lincoln NE (outside Douglas County DOGIS 2025 extent)
    const outsideExtent = resolvePropertyImagery({
      propertyId: 'prop_lincoln',
      parcelId: '0000000003',
      latitude: 40.8136,
      longitude: -96.7026,
      geometryGeoJson: null,
    });
    assert.equal(outsideExtent.status, 'UNAVAILABLE');
    assert.equal(outsideExtent.viewport, null);

    // Explicit env kill-switch disables DOGIS aerial cleanly
    const disabledByEnv = resolvePropertyImagery(
      {
        propertyId: 'prop_res_1',
        parcelId: '1234560001',
        latitude: 41.2965,
        longitude: -95.9858,
        geometryGeoJson: SAMPLE_RESIDENTIAL_POLYGON,
      },
      { NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'false' }
    );
    assert.equal(disabledByEnv.status, 'UNAVAILABLE');
    assert.equal(disabledByEnv.provider, 'NONE');
    assert.equal(dogisCountyAerialAdapter.isEnabled({ NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'false' }), false);

    // Disabled street adapters always return UNAVAILABLE
    const mapillaryRes = mapillaryStreetAdapter.resolve({
      propertyId: 'prop_res_1',
      parcelId: '1234560001',
      latitude: 41.2965,
      longitude: -95.9858,
    });
    const gsvRes = googleStreetViewAdapter.resolve({
      propertyId: 'prop_res_1',
      parcelId: '1234560001',
      latitude: 41.2965,
      longitude: -95.9858,
    });
    assert.equal(mapillaryRes.status, 'UNAVAILABLE');
    assert.equal(gsvRes.status, 'UNAVAILABLE');
  });

  await test('Future street-level matching math enforces distance, bearing alignment, and capture date metadata', () => {
    const parcelLat = 41.2965;
    const parcelLon = -95.9858;
    // Camera ~18m directly south of parcel looking north (bearing ~0°)
    const camLat = 41.29634;
    const camLon = -95.9858;

    const dist = haversineDistanceMeters(camLat, camLon, parcelLat, parcelLon);
    assert.ok(dist > 15 && dist < 22, `Expected ~17.8m, got ${dist}`);
    const bearing = computeInitialBearingDegrees(camLat, camLon, parcelLat, parcelLon);
    assert.ok(bearing < 5 || bearing > 355, `Expected ~0° north bearing, got ${bearing}`);
    assert.equal(computeAngularDeltaDegrees(355, 5), 10);

    // Eligible aligned street capture
    const good = evaluateStreetCameraCandidate(
      parcelLat,
      parcelLon,
      {
        cameraLatitude: camLat,
        cameraLongitude: camLon,
        compassAngleDegrees: 12,
        isPanoramic: false,
        capturedAtIso: '2024-06-15T12:00:00Z',
      },
      MAPILLARY_FUTURE_MATCH_POLICY
    );
    assert.equal(good.eligible, true);
    assert.equal(good.rejectionReason, null);

    // Camera facing opposite direction (south = 180°) must be rejected
    const wrongHeading = evaluateStreetCameraCandidate(
      parcelLat,
      parcelLon,
      {
        cameraLatitude: camLat,
        cameraLongitude: camLon,
        compassAngleDegrees: 180,
        isPanoramic: false,
        capturedAtIso: '2024-06-15T12:00:00Z',
      },
      MAPILLARY_FUTURE_MATCH_POLICY
    );
    assert.equal(wrongHeading.eligible, false);
    assert.ok(wrongHeading.rejectionReason?.includes('diverges'));

    // Camera > 35m away must be rejected
    const tooFar = evaluateStreetCameraCandidate(
      parcelLat,
      parcelLon,
      {
        cameraLatitude: 41.2959,
        cameraLongitude: -95.9858,
        compassAngleDegrees: 0,
        isPanoramic: true,
        capturedAtIso: '2024-06-15T12:00:00Z',
      },
      GOOGLE_STREET_VIEW_FUTURE_MATCH_POLICY
    );
    assert.equal(tooFar.eligible, false);
    assert.ok(tooFar.rejectionReason?.includes('exceeds'));

    // Missing capture date must be rejected
    const missingDate = evaluateStreetCameraCandidate(
      parcelLat,
      parcelLon,
      {
        cameraLatitude: camLat,
        cameraLongitude: camLon,
        compassAngleDegrees: 0,
        isPanoramic: true,
        capturedAtIso: null,
      },
      MAPILLARY_FUTURE_MATCH_POLICY
    );
    assert.equal(missingDate.eligible, false);
    assert.ok(missingDate.rejectionReason?.includes('capture date'));

    // Mandatory labels never describe street-camera views as verified building photos
    assert.ok(!/verified photo/i.test(MAPILLARY_FUTURE_MATCH_POLICY.displayLabelFormat));
    assert.ok(!/verified photo/i.test(GOOGLE_STREET_VIEW_FUTURE_MATCH_POLICY.displayLabelFormat));
  });

  await test('PropertyImageFrame SSR renders zero <img> tags on lazy cards until in-view, and renders attribution + outline + neutral fallback cleanly', () => {
    const enabledEnv = { NEXT_PUBLIC_ENABLE_DOGIS_AERIAL: 'true' };
    const asset = resolvePropertyImagery(
      {
        propertyId: 'prop_ssr_1',
        parcelId: '1234560001',
        latitude: 41.2965,
        longitude: -95.9858,
        geometryGeoJson: SAMPLE_RESIDENTIAL_POLYGON,
        preset: 'card',
        isMultiParcelStack: true,
      },
      enabledEnv
    );

    // Lazy card SSR must mount ZERO <img> tags before IntersectionObserver fires
    const lazyCardHtml = renderToStaticMarkup(
      React.createElement(PropertyImageFrame, {
        imagery: asset,
        address: '4114 N 48 ST',
        variant: 'card',
        lazy: true,
      })
    );
    assert.ok(!lazyCardHtml.includes('<img '), 'Lazy card must not mount <img> tags before IntersectionObserver triggers');
    assert.ok(lazyCardHtml.includes('County Aerial View — DOGIS, Spring 2025'));
    assert.ok(lazyCardHtml.includes('property-parcel-outline-svg'));
    assert.ok(lazyCardHtml.includes('Shared Building Footprint'));

    // Detail variant (lazy=false) renders direct dcgis.org tiles, attribution, outline toggle, and non-street-photo caveat
    const detailAsset = resolvePropertyImagery(
      {
        propertyId: 'prop_ssr_1',
        parcelId: '1234560001',
        latitude: 41.2965,
        longitude: -95.9858,
        geometryGeoJson: SAMPLE_RESIDENTIAL_POLYGON,
        preset: 'detail',
      },
      enabledEnv
    );
    const detailHtml = renderToStaticMarkup(
      React.createElement(PropertyImageFrame, {
        imagery: detailAsset,
        address: '4114 N 48 ST',
        variant: 'detail',
        lazy: false,
      })
    );
    assert.ok(detailHtml.includes('<img '));
    assert.ok(detailHtml.includes('dcgis.org/server/rest/services/2025_Douglas_County_NE_Imagery/MapServer/tile/'));
    assert.ok(detailHtml.includes('County Aerial View — DOGIS, Spring 2025'));
    assert.ok(detailHtml.includes('Hide Outline'));
    assert.ok(detailHtml.includes('Canonical Parcel Geometry'));
    assert.ok(detailHtml.includes('not a street-facing photograph'));

    // Unavailable asset renders clean neutral fallback with zero <img> tags
    const unavailable = buildUnavailableImageryAsset({
      propertyId: 'prop_missing',
      parcelId: '0000000009',
      reason: 'Parcel geometry missing.',
    });
    const fallbackHtml = renderToStaticMarkup(
      React.createElement(PropertyImageFrame, {
        imagery: unavailable,
        address: 'UNASSIGNED',
        variant: 'preview',
        lazy: false,
      })
    );
    assert.ok(!fallbackHtml.includes('<img '));
    assert.ok(fallbackHtml.includes('No Verified Imagery Available'));
    assert.ok(fallbackHtml.includes('Parcel geometry missing.'));
  });

  console.log(`\nAll ${passed} Stage 20b.5 Phase 4 Property Imagery offline tests passed!`);
}

runTests().catch((err) => {
  console.error('Stage 20b.5 Phase 4 imagery test suite failed:', err);
  process.exit(1);
});
