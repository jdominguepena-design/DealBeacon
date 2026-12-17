'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap, GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  AlertTriangle,
  Crosshair,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type { BasemapProviderConfig } from '@/lib/map/basemap-config';
import type {
  MapBoundingBox,
  MapClusterDTO,
  MapCoordinateStackDTO,
  MapPropertyPointDTO,
} from '@/lib/map/types';
import {
  OMAHA_DEFAULT_BBOX,
  OMAHA_DEFAULT_CENTER,
  OMAHA_DEFAULT_ZOOM,
  OMAHA_VIEWPORT_MAX_BOUNDS,
} from '@/lib/map/validation';
import {
  buildClustersGeoJson,
  buildPointsAndStacksGeoJson,
  SCORE_MARKER_SPECS,
  type ScoreMarkerStyleSpec,
} from '@/lib/map/marker-styles';
import { MapLegend } from './MapLegend';

export interface PropertyMapCanvasProps {
  basemapConfig: BasemapProviderConfig;
  initialBbox: MapBoundingBox | null;
  initialZoom: number;
  mode: 'clusters' | 'points';
  clusters: MapClusterDTO[];
  points: MapPropertyPointDTO[];
  stacks: MapCoordinateStackDTO[];
  totalMatching: number;
  adaptiveClusterActive: boolean;
  truncatedPoints: boolean;
  loading: boolean;
  searchInBounds: boolean;
  selectedPropertyId: string | null;
  selectedCoordinateKey: string | null;
  hoveredPropertyId: string | null;
  hoveredCoordinateKey: string | null;
  flyToTarget: { lat: number; lon: number; zoom?: number; seq: number } | null;
  onViewportChange: (viewport: { bbox: MapBoundingBox; zoom: number }) => void;
  onToggleSearchInBounds: (next: boolean) => void;
  onManualSearchThisArea: (viewport: { bbox: MapBoundingBox; zoom: number }) => void;
  onSelectProperty: (propertyId: string, coordinateKey: string | null) => void;
  onSelectStack: (representativeId: string, coordinateKey: string) => void;
}

const SOURCE_CLUSTERS = 'db-clusters';
const SOURCE_POINTS = 'db-points';
const SOURCE_STACKS = 'db-stacks';

/**
 * Generates crisp Retina (2x) geometric marker icons on an offscreen HTML5 Canvas
 * so every Opportunity Scoring Engine v2 state renders with BOTH color AND shape.
 */
function createShapeMarkerImageData(
  spec: ScoreMarkerStyleSpec
): { width: number; height: number; data: Uint8Array } | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);
  ctx.lineJoin = 'round';

  // Subtle drop shadow for map legibility
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.28)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 2;

  ctx.fillStyle = spec.fillColor;
  ctx.strokeStyle = spec.strokeColor;

  if (spec.shape === 'circle-bold') {
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (spec.shape === 'rounded-square') {
    ctx.lineWidth = 4;
    const x = 9;
    const y = 9;
    const w = 46;
    const r = 10;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + w - r);
    ctx.quadraticCurveTo(x + w, y + w, x + w - r, y + w);
    ctx.lineTo(x + r, y + w);
    ctx.quadraticCurveTo(x, y + w, x, y + w - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (spec.shape === 'hexagon') {
    ctx.lineWidth = 4;
    const r = 24;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const angle = (Math.PI / 3) * i - Math.PI / 2;
      const px = cx + r * Math.cos(angle);
      const py = cy + r * Math.sin(angle);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (spec.shape === 'circle-compact') {
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 19, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (spec.shape === 'diamond-hollow') {
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(cx, 6);
    ctx.lineTo(size - 6, cy);
    ctx.lineTo(cx, size - 6);
    ctx.lineTo(6, cy);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    // circle-dashed (Score Unavailable)
    ctx.lineWidth = 4;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  };
}

function createStackPillImageData(): {
  width: number;
  height: number;
  data: Uint8Array;
} | null {
  if (typeof document === 'undefined') return null;
  const width = 96;
  const height = 52;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;

  const x = 6;
  const y = 6;
  const w = width - 12;
  const h = height - 12;
  const r = h / 2;

  ctx.fillStyle = '#0F172A';
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, width, height);
  return {
    width,
    height,
    data: new Uint8Array(imgData.data.buffer),
  };
}

export function PropertyMapCanvas({
  basemapConfig,
  initialBbox,
  initialZoom,
  mode,
  clusters,
  points,
  stacks,
  totalMatching,
  adaptiveClusterActive,
  truncatedPoints,
  loading,
  searchInBounds,
  selectedPropertyId,
  selectedCoordinateKey,
  hoveredPropertyId,
  hoveredCoordinateKey,
  flyToTarget,
  onViewportChange,
  onToggleSearchInBounds,
  onManualSearchThisArea,
  onSelectProperty,
  onSelectStack,
}: PropertyMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const mapLoadedRef = useRef(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [needsManualSearch, setNeedsManualSearch] = useState(false);

  // Keep latest callbacks in refs so MapLibre event listeners never go stale
  const callbacksRef = useRef({
    onViewportChange,
    onSelectProperty,
    onSelectStack,
    searchInBounds,
  });
  callbacksRef.current = {
    onViewportChange,
    onSelectProperty,
    onSelectStack,
    searchInBounds,
  };

  // Keep latest data in refs so `load` handler can populate immediately on style ready
  const dataRef = useRef({
    mode,
    clusters,
    points,
    stacks,
    selectedPropertyId,
    selectedCoordinateKey,
    hoveredPropertyId,
    hoveredCoordinateKey,
  });
  dataRef.current = {
    mode,
    clusters,
    points,
    stacks,
    selectedPropertyId,
    selectedCoordinateKey,
    hoveredPropertyId,
    hoveredCoordinateKey,
  };

  const readCurrentViewport = (map: MapLibreMap) => {
    const b = map.getBounds();
    return {
      bbox: {
        west: Number(b.getWest().toFixed(6)),
        south: Number(b.getSouth().toFixed(6)),
        east: Number(b.getEast().toFixed(6)),
        north: Number(b.getNorth().toFixed(6)),
      },
      zoom: Number(map.getZoom().toFixed(2)),
    };
  };

  const syncMapSources = (map: MapLibreMap) => {
    if (!mapLoadedRef.current) return;
    const cur = dataRef.current;

    const clusterSrc = map.getSource(SOURCE_CLUSTERS) as GeoJSONSource | undefined;
    const pointSrc = map.getSource(SOURCE_POINTS) as GeoJSONSource | undefined;
    const stackSrc = map.getSource(SOURCE_STACKS) as GeoJSONSource | undefined;

    if (cur.mode === 'clusters') {
      clusterSrc?.setData(buildClustersGeoJson(cur.clusters) as any);
      pointSrc?.setData({ type: 'FeatureCollection', features: [] });
      stackSrc?.setData({ type: 'FeatureCollection', features: [] });
    } else {
      clusterSrc?.setData({ type: 'FeatureCollection', features: [] });
      const { singlePoints, stackMarkers } = buildPointsAndStacksGeoJson(
        cur.points,
        cur.stacks,
        {
          selectedPropertyId: cur.selectedPropertyId,
          selectedCoordinateKey: cur.selectedCoordinateKey,
          hoveredPropertyId: cur.hoveredPropertyId,
          hoveredCoordinateKey: cur.hoveredCoordinateKey,
        }
      );
      pointSrc?.setData(singlePoints as any);
      stackSrc?.setData(stackMarkers as any);
    }
  };

  // Initialize MapLibre instance once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let map: MapLibreMap;
    try {
      // Point MapLibre GL JS v6 worker explicitly at our static public ESM worker
      // so Next.js 16 Turbopack chunk URLs never 404 on relative worker resolution.
      maplibregl.setWorkerUrl('/maplibre-gl-worker.mjs');
      map = new maplibregl.Map({
        container,
        style: basemapConfig.styleUrl,
        center: [OMAHA_DEFAULT_CENTER.lon, OMAHA_DEFAULT_CENTER.lat],
        zoom: initialZoom || OMAHA_DEFAULT_ZOOM,
        minZoom: 9.5,
        maxZoom: 19,
        maxBounds: [
          [OMAHA_VIEWPORT_MAX_BOUNDS.west, OMAHA_VIEWPORT_MAX_BOUNDS.south],
          [OMAHA_VIEWPORT_MAX_BOUNDS.east, OMAHA_VIEWPORT_MAX_BOUNDS.north],
        ],
        attributionControl: false,
      });
    } catch (err) {
      setMapError(
        err instanceof Error
          ? err.message
          : 'Unable to initialize interactive WebGL map.'
      );
      return;
    }

    mapRef.current = map;

    map.addControl(
      new maplibregl.AttributionControl({
        compact: true,
        customAttribution: basemapConfig.attributionHtml,
      }),
      'bottom-right'
    );
    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      'bottom-right'
    );

    // Apply initial URL bbox if supplied
    if (initialBbox) {
      map.fitBounds(
        [
          [initialBbox.west, initialBbox.south],
          [initialBbox.east, initialBbox.north],
        ],
        { padding: 0, animate: false }
      );
    }

    map.on('error', (e) => {
      // Only surface fatal initialization errors, ignore transient tile abort warnings
      if (!mapLoadedRef.current && e?.error) {
        console.warn('[DealBeacon Map] style/tile warning:', e.error);
      }
    });

    map.on('load', () => {
      mapLoadedRef.current = true;

      // Register crisp geometric marker icons for all 6 score states + stack pill
      for (const spec of Object.values(SCORE_MARKER_SPECS)) {
        const img = createShapeMarkerImageData(spec);
        if (img && !map.hasImage(spec.iconId)) {
          map.addImage(spec.iconId, img, { pixelRatio: 2 });
        }
      }
      const stackImg = createStackPillImageData();
      if (stackImg && !map.hasImage('db-stack-pill')) {
        map.addImage('db-stack-pill', stackImg, { pixelRatio: 2 });
      }

      map.addSource(SOURCE_CLUSTERS, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource(SOURCE_POINTS, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addSource(SOURCE_STACKS, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      // 1. Cluster Bubbles (color highlights highest signal tier present inside the cluster)
      map.addLayer({
        id: 'db-cluster-circles',
        type: 'circle',
        source: SOURCE_CLUSTERS,
        paint: {
          'circle-color': [
            'case',
            ['get', 'hasHigh'],
            '#B91C1C',
            ['get', 'hasModerate'],
            '#C2410C',
            ['get', 'hasMild'],
            '#1E3A5F',
            '#334155',
          ],
          'circle-radius': [
            'step',
            ['get', 'count'],
            17,
            25,
            21,
            150,
            25,
            1000,
            30,
          ],
          'circle-opacity': 0.9,
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#FFFFFF',
        },
      });

      map.addLayer({
        id: 'db-cluster-labels',
        type: 'symbol',
        source: SOURCE_CLUSTERS,
        layout: {
          'text-field': ['get', 'countLabel'],
          'text-size': 12,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#FFFFFF',
        },
      });

      // 2. Selection / Hover Highlight Halo behind single points & stacks
      map.addLayer({
        id: 'db-point-highlight',
        type: 'circle',
        source: SOURCE_POINTS,
        filter: ['any', ['==', ['get', 'isSelected'], true], ['==', ['get', 'isHovered'], true]],
        paint: {
          'circle-radius': 20,
          'circle-color': '#2563EB',
          'circle-opacity': 0.24,
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#1D4ED8',
        },
      });

      map.addLayer({
        id: 'db-stack-highlight',
        type: 'circle',
        source: SOURCE_STACKS,
        filter: ['any', ['==', ['get', 'isSelected'], true], ['==', ['get', 'isHovered'], true]],
        paint: {
          'circle-radius': 24,
          'circle-color': '#2563EB',
          'circle-opacity': 0.26,
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#1D4ED8',
        },
      });

      // 3. Individual 6-State Property Markers (distinct shape icon + score/NR/— text)
      map.addLayer({
        id: 'db-point-symbols',
        type: 'symbol',
        source: SOURCE_POINTS,
        layout: {
          'icon-image': ['get', 'iconId'],
          'icon-size': [
            'case',
            ['==', ['get', 'isSelected'], true],
            1.18,
            ['==', ['get', 'isHovered'], true],
            1.1,
            0.94,
          ],
          'icon-allow-overlap': true,
          'text-field': ['get', 'label'],
          'text-size': 10,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': ['get', 'textColor'],
        },
      });

      // 4. Stacked Multi-Unit Coordinate Badges (navy pill showing exact ×count)
      map.addLayer({
        id: 'db-stack-symbols',
        type: 'symbol',
        source: SOURCE_STACKS,
        layout: {
          'icon-image': 'db-stack-pill',
          'icon-size': [
            'case',
            ['==', ['get', 'isSelected'], true],
            1.14,
            ['==', ['get', 'isHovered'], true],
            1.06,
            0.96,
          ],
          'icon-allow-overlap': true,
          'text-field': ['get', 'label'],
          'text-size': 11,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#FFFFFF',
        },
      });

      // Interactive pointer cursor
      for (const layerId of [
        'db-cluster-circles',
        'db-point-symbols',
        'db-stack-symbols',
      ]) {
        map.on('mouseenter', layerId, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = '';
        });
      }

      // Click Cluster -> Zoom cleanly into its geographic bounds
      map.on('click', 'db-cluster-circles', (e) => {
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== 'Point') return;
        const props = feat.properties as Record<string, any>;
        const west = Number(props.west);
        const south = Number(props.south);
        const east = Number(props.east);
        const north = Number(props.north);
        const currentZoom = map.getZoom();

        if (
          Number.isFinite(west) &&
          Number.isFinite(south) &&
          Number.isFinite(east) &&
          Number.isFinite(north) &&
          (east - west > 0.0005 || north - south > 0.0005)
        ) {
          map.fitBounds(
            [
              [west, south],
              [east, north],
            ],
            {
              padding: 56,
              maxZoom: Math.min(17.5, Math.max(currentZoom + 2, 15.2)),
              duration: 500,
            }
          );
        } else {
          const coords = feat.geometry.coordinates as [number, number];
          map.easeTo({
            center: coords,
            zoom: Math.min(17.5, currentZoom + 2.2),
            duration: 500,
          });
        }
      });

      // Click Individual Property Marker
      map.on('click', 'db-point-symbols', (e) => {
        const feat = e.features?.[0];
        if (!feat) return;
        const props = feat.properties as Record<string, any>;
        if (props.id) {
          callbacksRef.current.onSelectProperty(
            String(props.id),
            props.coordinateKey ? String(props.coordinateKey) : null
          );
        }
      });

      // Click Stacked Multi-Unit Coordinate Marker -> Open Paginated Parcel Selector
      map.on('click', 'db-stack-symbols', (e) => {
        const feat = e.features?.[0];
        if (!feat) return;
        const props = feat.properties as Record<string, any>;
        if (props.representativeId && props.coordinateKey) {
          callbacksRef.current.onSelectStack(
            String(props.representativeId),
            String(props.coordinateKey)
          );
        }
      });

      syncMapSources(map);
      // Emit initial settled viewport once so the explorer loads exact canvas bounds
      callbacksRef.current.onViewportChange(readCurrentViewport(map));
    });

    map.on('moveend', () => {
      if (!mapLoadedRef.current) return;
      const vp = readCurrentViewport(map);
      if (callbacksRef.current.searchInBounds) {
        setNeedsManualSearch(false);
        callbacksRef.current.onViewportChange(vp);
      } else {
        setNeedsManualSearch(true);
      }
    });

    // ResizeObserver keeps canvas crisp when user drags the desktop split-view divider
    const ro = new ResizeObserver(() => {
      map.resize();
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      mapLoadedRef.current = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basemapConfig.styleUrl]);

  // Sync GeoJSON sources whenever map results or selection/hover change
  useEffect(() => {
    const map = mapRef.current;
    if (map && mapLoadedRef.current) {
      syncMapSources(map);
    }
  }, [
    mode,
    clusters,
    points,
    stacks,
    selectedPropertyId,
    selectedCoordinateKey,
    hoveredPropertyId,
    hoveredCoordinateKey,
  ]);

  // Smooth flyTo when user clicks a sidebar card to locate it on the map
  useEffect(() => {
    if (!flyToTarget || !mapRef.current || !mapLoadedRef.current) return;
    const map = mapRef.current;
    const targetZoom = Math.max(map.getZoom(), flyToTarget.zoom ?? 16);
    map.easeTo({
      center: [flyToTarget.lon, flyToTarget.lat],
      zoom: targetZoom,
      duration: 450,
    });
  }, [flyToTarget]);

  const handleResetOmaha = () => {
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(
      [
        [OMAHA_DEFAULT_BBOX.west, OMAHA_DEFAULT_BBOX.south],
        [OMAHA_DEFAULT_BBOX.east, OMAHA_DEFAULT_BBOX.north],
      ],
      { padding: 20, duration: 500 }
    );
  };

  const handleManualSearchClick = () => {
    const map = mapRef.current;
    if (!map) return;
    setNeedsManualSearch(false);
    onManualSearchThisArea(readCurrentViewport(map));
  };

  return (
    <div
      className="relative w-full h-full bg-slate-100 select-none overflow-hidden"
      data-testid="property-map-canvas"
    >
      <div
        ref={containerRef}
        className="w-full h-full"
        role="region"
        aria-label="Interactive Omaha Property Map"
      />

      {/* WebGL Error Fallback */}
      {mapError && (
        <div
          role="alert"
          className="absolute inset-4 flex items-center justify-center bg-white/95 rounded-xl border border-rose-200 p-6 text-center z-20"
        >
          <div className="max-w-sm space-y-2">
            <AlertTriangle className="w-6 h-6 text-rose-600 mx-auto" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-900">
              Interactive map unavailable
            </p>
            <p className="text-xs text-slate-600">{mapError}</p>
          </div>
        </div>
      )}

      {/* Top-Center Floating Status & Adaptive Density Pill */}
      <div className="pointer-events-none absolute top-3 left-3 right-3 flex flex-col items-center gap-2 z-10">
        <div className="pointer-events-auto inline-flex flex-wrap items-center justify-center gap-2 px-3 py-1.5 rounded-full bg-white/95 backdrop-blur-xs border border-slate-200 shadow-sm text-xs text-slate-800 max-w-full">
          {loading ? (
            <Loader2
              className="w-3.5 h-3.5 animate-spin text-brand-navy shrink-0"
              aria-hidden="true"
            />
          ) : (
            <span
              className="w-2 h-2 rounded-full bg-emerald-600 shrink-0"
              aria-hidden="true"
            />
          )}
          <span className="font-semibold tabular-nums">
            {totalMatching.toLocaleString()}{' '}
            {totalMatching === 1 ? 'parcel' : 'parcels'}
          </span>
          {adaptiveClusterActive && (
            <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full font-medium">
              Dense area clustered — click a cluster or zoom in for individual markers
            </span>
          )}
          {!adaptiveClusterActive && mode === 'clusters' && totalMatching > 0 && (
            <span className="hidden sm:inline text-[11px] text-slate-500">
              · Click any cluster to zoom in
            </span>
          )}
          {truncatedPoints && (
            <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full font-medium">
              Zoom in to see all markers
            </span>
          )}
        </div>

        {/* Manual Search This Area button when auto-search-as-I-move is turned off */}
        {!searchInBounds && needsManualSearch && (
          <button
            type="button"
            onClick={handleManualSearchClick}
            className="pointer-events-auto inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold shadow-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Search This Area</span>
          </button>
        )}
      </div>

      {/* Top-Right Compact Map Controls */}
      <div className="absolute top-14 sm:top-3 right-3 flex flex-col items-end gap-2 z-10">
        <div className="flex items-center gap-1.5 bg-white/95 backdrop-blur-xs border border-slate-200 rounded-xl p-1 shadow-sm">
          <label className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={searchInBounds}
              onChange={(e) => {
                const next = e.target.checked;
                setNeedsManualSearch(false);
                onToggleSearchInBounds(next);
              }}
              className="rounded border-slate-300 text-brand-navy focus:ring-blue-600"
            />
            <span className="whitespace-nowrap">Search as I move</span>
          </label>
          <button
            type="button"
            onClick={handleResetOmaha}
            title="Reset view to Omaha city limits"
            aria-label="Reset view to Omaha city limits"
            className="p-1.5 rounded-lg text-slate-600 hover:text-brand-navy hover:bg-slate-100 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Bottom-Left Accessible Score Legend (lifted on mobile to clear attribution bar) */}
      <div className="absolute bottom-14 left-3 sm:bottom-3 z-10 max-w-[calc(100%-5.5rem)]">
        <MapLegend open={legendOpen} onToggle={() => setLegendOpen((v) => !v)} />
      </div>
    </div>
  );
}
