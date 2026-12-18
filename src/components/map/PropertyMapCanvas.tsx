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
import type {
  AerialOverlayConfig,
  BasemapProviderConfig,
} from '@/lib/map/basemap-config';
import type {
  MapBoundingBox,
  MapClusterDTO,
  MapCodeEnforcementLayerResponseDTO,
  MapCoordinateStackDTO,
  MapParcelsResponseDTO,
  MapPropertyPointDTO,
  MapTaxSalesLayerResponseDTO,
  MapUnverified311LayerResponseDTO,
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
import { getOmahaNeighborhoodsFeatureCollection } from '@/lib/map/neighborhoods';
import { MapLegend } from './MapLegend';
import {
  MapLayerControl,
  type ActiveMapLayersState,
} from './MapLayerControl';

export interface PropertyMapCanvasProps {
  basemapConfig: BasemapProviderConfig;
  aerialConfig: AerialOverlayConfig;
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
  selectedNeighborhoodSlug: string | null;
  flyToTarget: { lat: number; lon: number; zoom?: number; seq: number } | null;
  fitBoundsTarget: { bbox: MapBoundingBox; seq: number } | null;
  layers: ActiveMapLayersState;
  onChangeLayers: (patch: Partial<ActiveMapLayersState>) => void;
  parcelsData: MapParcelsResponseDTO | null;
  parcelsLoading: boolean;
  codeData: MapCodeEnforcementLayerResponseDTO | null;
  codeLoading: boolean;
  hotline311Data: MapUnverified311LayerResponseDTO | null;
  hotline311Loading: boolean;
  taxSalesData: MapTaxSalesLayerResponseDTO | null;
  taxSalesLoading: boolean;
  onViewportChange: (viewport: { bbox: MapBoundingBox; zoom: number }) => void;
  onToggleSearchInBounds: (next: boolean) => void;
  onManualSearchThisArea: (viewport: { bbox: MapBoundingBox; zoom: number }) => void;
  onSelectProperty: (propertyId: string, coordinateKey: string | null) => void;
  onSelectStack: (representativeId: string, coordinateKey: string) => void;
  onSelectNeighborhood: (slug: string | undefined) => void;
}

const SOURCE_AERIAL = 'db-dogis-aerial';
const LAYER_AERIAL = 'db-dogis-aerial-layer';
const SOURCE_NEIGHBORHOODS = 'db-neighborhoods';
const SOURCE_PARCELS = 'db-parcels';
const SOURCE_CLUSTERS = 'db-clusters';
const SOURCE_POINTS = 'db-points';
const SOURCE_STACKS = 'db-stacks';
const SOURCE_CODE = 'db-layer-code';
const SOURCE_CODE_CLUSTERS = 'db-layer-code-clusters';
const SOURCE_311 = 'db-layer-311';
const SOURCE_TAX_SALES = 'db-layer-tax-sales';

const EMPTY_FC = { type: 'FeatureCollection' as const, features: [] };

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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
    ctx.lineWidth = 4;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, size, size);
  return { width: size, height: size, data: new Uint8Array(imgData.data.buffer) };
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
  return { width, height, data: new Uint8Array(imgData.data.buffer) };
}

function createOverlayIconImageData(
  kind: 'tax-diamond' | '311-dashed'
): { width: number; height: number; data: Uint8Array } | null {
  if (typeof document === 'undefined') return null;
  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.25)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;

  if (kind === 'tax-diamond') {
    ctx.fillStyle = '#D97706';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx, 5);
    ctx.lineTo(size - 5, cy);
    ctx.lineTo(cx, size - 5);
    ctx.lineTo(5, cy);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    // Distinct hollow dashed warning circle for Unverified 311 Reports (0 pts)
    ctx.fillStyle = 'rgba(255, 251, 235, 0.92)';
    ctx.strokeStyle = '#D97706';
    ctx.lineWidth = 3.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, size, size);
  return { width: size, height: size, data: new Uint8Array(imgData.data.buffer) };
}

export function PropertyMapCanvas({
  basemapConfig,
  aerialConfig,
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
  selectedNeighborhoodSlug,
  flyToTarget,
  fitBoundsTarget,
  layers,
  onChangeLayers,
  parcelsData,
  parcelsLoading,
  codeData,
  codeLoading,
  hotline311Data,
  hotline311Loading,
  taxSalesData,
  taxSalesLoading,
  onViewportChange,
  onToggleSearchInBounds,
  onManualSearchThisArea,
  onSelectProperty,
  onSelectStack,
  onSelectNeighborhood,
}: PropertyMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const mapLoadedRef = useRef(false);
  const hoveredParcelIdRef = useRef<string | null>(null);

  const [legendOpen, setLegendOpen] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [needsManualSearch, setNeedsManualSearch] = useState(false);

  const callbacksRef = useRef({
    onViewportChange,
    onSelectProperty,
    onSelectStack,
    onSelectNeighborhood,
    searchInBounds,
  });
  callbacksRef.current = {
    onViewportChange,
    onSelectProperty,
    onSelectStack,
    onSelectNeighborhood,
    searchInBounds,
  };

  const dataRef = useRef({
    mode,
    clusters,
    points,
    stacks,
    selectedPropertyId,
    selectedCoordinateKey,
    hoveredPropertyId,
    hoveredCoordinateKey,
    selectedNeighborhoodSlug,
    layers,
    parcelsData,
    codeData,
    hotline311Data,
    taxSalesData,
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
    selectedNeighborhoodSlug,
    layers,
    parcelsData,
    codeData,
    hotline311Data,
    taxSalesData,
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

  const syncAllSourcesAndVisibility = (map: MapLibreMap) => {
    if (!mapLoadedRef.current) return;
    const cur = dataRef.current;

    // 1. Aerial basemap visibility
    if (map.getLayer(LAYER_AERIAL)) {
      map.setLayoutProperty(
        LAYER_AERIAL,
        'visibility',
        cur.layers.basemap === 'aerial' ? 'visible' : 'none'
      );
    }

    // 2. Omaha Neighborhood Boundaries
    const nbVisible = cur.layers.neighborhoods || Boolean(cur.selectedNeighborhoodSlug);
    for (const lid of ['db-nb-fill', 'db-nb-line', 'db-nb-selected-line', 'db-nb-labels']) {
      if (map.getLayer(lid)) {
        map.setLayoutProperty(lid, 'visibility', nbVisible ? 'visible' : 'none');
      }
    }
    if (map.getLayer('db-nb-selected-line')) {
      map.setFilter('db-nb-selected-line', [
        '==',
        ['get', 'slug'],
        cur.selectedNeighborhoodSlug ?? '__none__',
      ]);
    }
    if (map.getLayer('db-nb-fill')) {
      map.setPaintProperty('db-nb-fill', 'fill-opacity', [
        'case',
        ['==', ['get', 'slug'], cur.selectedNeighborhoodSlug ?? '__none__'],
        0.16,
        cur.layers.neighborhoods ? 0.04 : 0,
      ]);
    }
    if (map.getLayer('db-nb-line')) {
      map.setPaintProperty(
        'db-nb-line',
        'line-opacity',
        cur.layers.neighborhoods ? 0.7 : 0
      );
    }

    // 3. Authoritative Parcel Polygons
    const parcelSrc = map.getSource(SOURCE_PARCELS) as GeoJSONSource | undefined;
    if (cur.layers.parcels && cur.parcelsData && !cur.parcelsData.zoomRequired) {
      parcelSrc?.setData(cur.parcelsData.featureCollection as any);
    } else {
      parcelSrc?.setData(EMPTY_FC as any);
    }
    if (map.getLayer('db-parcel-line')) {
      map.setPaintProperty(
        'db-parcel-line',
        'line-color',
        cur.layers.basemap === 'aerial' ? '#FACC15' : '#1D4ED8'
      );
    }
    if (map.getLayer('db-parcel-selected')) {
      map.setFilter('db-parcel-selected', [
        '==',
        ['get', 'id'],
        cur.selectedPropertyId ?? '__none__',
      ]);
    }

    // 4. Primary Property Clusters / Points / Stacks
    const clusterSrc = map.getSource(SOURCE_CLUSTERS) as GeoJSONSource | undefined;
    const pointSrc = map.getSource(SOURCE_POINTS) as GeoJSONSource | undefined;
    const stackSrc = map.getSource(SOURCE_STACKS) as GeoJSONSource | undefined;

    if (cur.mode === 'clusters') {
      clusterSrc?.setData(buildClustersGeoJson(cur.clusters) as any);
      pointSrc?.setData(EMPTY_FC as any);
      stackSrc?.setData(EMPTY_FC as any);
    } else {
      clusterSrc?.setData(EMPTY_FC as any);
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

    // 5. Official Code Enforcement Overlay (Points when <=1000, Grid Clusters when >1000 — zero silent omissions)
    const codeSrc = map.getSource(SOURCE_CODE) as GeoJSONSource | undefined;
    const codeClusterSrc = map.getSource(SOURCE_CODE_CLUSTERS) as GeoJSONSource | undefined;
    if (cur.layers.codeEnforcement && cur.codeData && !cur.codeData.zoomRequired) {
      if (cur.codeData.displayMode === 'clusters' && cur.codeData.clusters.length > 0) {
        codeSrc?.setData(EMPTY_FC as any);
        codeClusterSrc?.setData({
          type: 'FeatureCollection',
          features: cur.codeData.clusters.map((c) => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [c.centroidLon, c.centroidLat] },
            properties: {
              clusterId: c.clusterId,
              count: c.count,
              activeCount: c.activeCount,
              historicalCount: c.historicalCount,
              countLabel: c.count >= 1000 ? `${(c.count / 1000).toFixed(1)}k` : String(c.count),
              hasActive: c.activeCount > 0,
              west: c.bounds.west,
              south: c.bounds.south,
              east: c.bounds.east,
              north: c.bounds.north,
            },
          })),
        } as any);
      } else {
        codeClusterSrc?.setData(EMPTY_FC as any);
        codeSrc?.setData({
          type: 'FeatureCollection',
          features: cur.codeData.features.map((f) => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [f.longitude, f.latitude] },
            properties: { ...f },
          })),
        } as any);
      }
    } else {
      codeSrc?.setData(EMPTY_FC as any);
      codeClusterSrc?.setData(EMPTY_FC as any);
    }

    // 6. Unverified 311 Reports Overlay (Strictly Separate, 0 Score Points)
    const hotlineSrc = map.getSource(SOURCE_311) as GeoJSONSource | undefined;
    if (
      cur.layers.unverified311 &&
      cur.hotline311Data &&
      !cur.hotline311Data.zoomRequired
    ) {
      hotlineSrc?.setData({
        type: 'FeatureCollection',
        features: cur.hotline311Data.features.map((f) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [f.longitude, f.latitude] },
          properties: { ...f },
        })),
      } as any);
    } else {
      hotlineSrc?.setData(EMPTY_FC as any);
    }

    // 7. Historical Tax Sales Overlay
    const taxSrc = map.getSource(SOURCE_TAX_SALES) as GeoJSONSource | undefined;
    if (cur.layers.taxSales && cur.taxSalesData) {
      taxSrc?.setData({
        type: 'FeatureCollection',
        features: cur.taxSalesData.features.map((f) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [f.longitude, f.latitude] },
          properties: { ...f },
        })),
      } as any);
    } else {
      taxSrc?.setData(EMPTY_FC as any);
    }
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let map: MapLibreMap;
    try {
      maplibregl.setWorkerUrl('/maplibre-gl-worker.mjs');
      map = new maplibregl.Map({
        container,
        style: basemapConfig.styleUrl,
        center: [OMAHA_DEFAULT_CENTER.lon, OMAHA_DEFAULT_CENTER.lat],
        zoom: initialZoom || OMAHA_DEFAULT_ZOOM,
        minZoom: 9.5,
        maxZoom: 20,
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
      if (!mapLoadedRef.current && e?.error) {
        console.warn('[DealBeacon Map] style/tile warning:', e.error);
      }
    });

    map.on('load', () => {
      mapLoadedRef.current = true;

      // Register crisp geometric icons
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
      const taxImg = createOverlayIconImageData('tax-diamond');
      if (taxImg && !map.hasImage('db-tax-diamond')) {
        map.addImage('db-tax-diamond', taxImg, { pixelRatio: 2 });
      }
      const hotlineImg = createOverlayIconImageData('311-dashed');
      if (hotlineImg && !map.hasImage('db-311-dashed')) {
        map.addImage('db-311-dashed', hotlineImg, { pixelRatio: 2 });
      }

      // 1. Verified DOGIS 2025 County Aerial Raster Layer (placed below vector overlays)
      if (aerialConfig.enabled && aerialConfig.tileUrlTemplate) {
        map.addSource(SOURCE_AERIAL, {
          type: 'raster',
          tiles: [aerialConfig.tileUrlTemplate],
          tileSize: aerialConfig.tileSize,
          minzoom: aerialConfig.minZoom,
          maxzoom: aerialConfig.maxZoom,
          attribution: aerialConfig.attributionPlainText,
        });
        map.addLayer({
          id: LAYER_AERIAL,
          type: 'raster',
          source: SOURCE_AERIAL,
          layout: {
            visibility:
              dataRef.current.layers.basemap === 'aerial' ? 'visible' : 'none',
          },
          paint: { 'raster-opacity': 1 },
        });
      }

      // 2. Verified City of Omaha Registered Neighborhood Associations
      map.addSource(SOURCE_NEIGHBORHOODS, {
        type: 'geojson',
        data: getOmahaNeighborhoodsFeatureCollection() as any,
      });

      map.addLayer({
        id: 'db-nb-fill',
        type: 'fill',
        source: SOURCE_NEIGHBORHOODS,
        layout: { visibility: 'none' },
        paint: {
          'fill-color': '#4338CA',
          'fill-opacity': 0.05,
        },
      });
      map.addLayer({
        id: 'db-nb-line',
        type: 'line',
        source: SOURCE_NEIGHBORHOODS,
        layout: { visibility: 'none' },
        paint: {
          'line-color': '#4338CA',
          'line-width': 1.5,
          'line-dasharray': [3, 2],
          'line-opacity': 0.7,
        },
      });
      map.addLayer({
        id: 'db-nb-selected-line',
        type: 'line',
        source: SOURCE_NEIGHBORHOODS,
        filter: ['==', ['get', 'slug'], '__none__'],
        layout: { visibility: 'none' },
        paint: {
          'line-color': '#1D4ED8',
          'line-width': 3,
        },
      });
      map.addLayer({
        id: 'db-nb-labels',
        type: 'symbol',
        source: SOURCE_NEIGHBORHOODS,
        minzoom: 12,
        layout: {
          visibility: 'none',
          'text-field': ['get', 'name'],
          'text-size': 10,
          'text-font': ['Noto Sans Bold'],
          'text-max-width': 12,
        },
        paint: {
          'text-color': '#312E81',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 1.5,
        },
      });

      // 3. Authoritative Douglas County Parcel Polygons
      map.addSource(SOURCE_PARCELS, {
        type: 'geojson',
        data: EMPTY_FC as any,
      });

      map.addLayer({
        id: 'db-parcel-fill',
        type: 'fill',
        source: SOURCE_PARCELS,
        paint: {
          'fill-color': '#2563EB',
          'fill-opacity': 0.07,
        },
      });
      map.addLayer({
        id: 'db-parcel-hover',
        type: 'fill',
        source: SOURCE_PARCELS,
        filter: ['==', ['get', 'id'], '__none__'],
        paint: {
          'fill-color': '#2563EB',
          'fill-opacity': 0.24,
        },
      });
      map.addLayer({
        id: 'db-parcel-line',
        type: 'line',
        source: SOURCE_PARCELS,
        paint: {
          'line-color': '#1D4ED8',
          'line-width': 1.25,
          'line-opacity': 0.85,
        },
      });
      map.addLayer({
        id: 'db-parcel-selected',
        type: 'line',
        source: SOURCE_PARCELS,
        filter: ['==', ['get', 'id'], '__none__'],
        paint: {
          'line-color': '#DC2626',
          'line-width': 3,
        },
      });

      // 4. Primary Property Clusters, Single Points & Multi-Unit Stacks
      map.addSource(SOURCE_CLUSTERS, { type: 'geojson', data: EMPTY_FC as any });
      map.addSource(SOURCE_POINTS, { type: 'geojson', data: EMPTY_FC as any });
      map.addSource(SOURCE_STACKS, { type: 'geojson', data: EMPTY_FC as any });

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
        paint: { 'text-color': '#FFFFFF' },
      });

      map.addLayer({
        id: 'db-point-highlight',
        type: 'circle',
        source: SOURCE_POINTS,
        filter: [
          'any',
          ['==', ['get', 'isSelected'], true],
          ['==', ['get', 'isHovered'], true],
        ],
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
        filter: [
          'any',
          ['==', ['get', 'isSelected'], true],
          ['==', ['get', 'isHovered'], true],
        ],
        paint: {
          'circle-radius': 24,
          'circle-color': '#2563EB',
          'circle-opacity': 0.26,
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#1D4ED8',
        },
      });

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
        paint: { 'text-color': ['get', 'textColor'] },
      });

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
        paint: { 'text-color': '#FFFFFF' },
      });

      // 5. Overlay Sources & Layers (placed crisply on top for click accessibility)
      map.addSource(SOURCE_CODE, { type: 'geojson', data: EMPTY_FC as any });
      map.addSource(SOURCE_CODE_CLUSTERS, { type: 'geojson', data: EMPTY_FC as any });
      map.addSource(SOURCE_311, { type: 'geojson', data: EMPTY_FC as any });
      map.addSource(SOURCE_TAX_SALES, { type: 'geojson', data: EMPTY_FC as any });

      map.addLayer({
        id: 'db-code-cluster-circles',
        type: 'circle',
        source: SOURCE_CODE_CLUSTERS,
        paint: {
          'circle-color': [
            'case',
            ['get', 'hasActive'],
            '#DC2626',
            '#6D28D9',
          ],
          'circle-radius': [
            'step',
            ['get', 'count'],
            14,
            25,
            18,
            100,
            22,
            500,
            26,
          ],
          'circle-opacity': 0.88,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#FFFFFF',
        },
      });
      map.addLayer({
        id: 'db-code-cluster-labels',
        type: 'symbol',
        source: SOURCE_CODE_CLUSTERS,
        layout: {
          'text-field': ['get', 'countLabel'],
          'text-size': 11,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#FFFFFF' },
      });

      map.addLayer({
        id: 'db-code-circles',
        type: 'circle',
        source: SOURCE_CODE,
        paint: {
          'circle-color': [
            'case',
            ['==', ['get', 'category'], 'ACTIVE_FEED'],
            '#DC2626',
            '#6D28D9',
          ],
          'circle-radius': 6.5,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#FFFFFF',
          'circle-opacity': 0.94,
        },
      });

      map.addLayer({
        id: 'db-311-symbols',
        type: 'symbol',
        source: SOURCE_311,
        layout: {
          'icon-image': 'db-311-dashed',
          'icon-size': 0.78,
          'icon-allow-overlap': true,
          'text-field': '311',
          'text-size': 8,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#92400E' },
      });

      map.addLayer({
        id: 'db-tax-sale-symbols',
        type: 'symbol',
        source: SOURCE_TAX_SALES,
        layout: {
          'icon-image': 'db-tax-diamond',
          'icon-size': 0.86,
          'icon-allow-overlap': true,
          'text-field': '$',
          'text-size': 10,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#FFFFFF' },
      });

      // Interactive pointer feedback
      const clickableLayers = [
        'db-cluster-circles',
        'db-point-symbols',
        'db-stack-symbols',
        'db-code-cluster-circles',
        'db-code-circles',
        'db-311-symbols',
        'db-tax-sale-symbols',
        'db-parcel-fill',
      ];
      for (const lid of clickableLayers) {
        map.on('mouseenter', lid, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', lid, () => {
          map.getCanvas().style.cursor = '';
        });
      }

      // Parcel hover highlight
      map.on('mousemove', 'db-parcel-fill', (e) => {
        const feat = e.features?.[0];
        const nextId = feat?.properties?.id ? String(feat.properties.id) : null;
        if (nextId !== hoveredParcelIdRef.current) {
          hoveredParcelIdRef.current = nextId;
          map.setFilter('db-parcel-hover', ['==', ['get', 'id'], nextId ?? '__none__']);
        }
      });
      map.on('mouseleave', 'db-parcel-fill', () => {
        hoveredParcelIdRef.current = null;
        map.setFilter('db-parcel-hover', ['==', ['get', 'id'], '__none__']);
      });

      // Unified prioritized click handler so overlapping markers, overlays & polygons remain accessible
      map.on('click', (e) => {
        const presentLayers = [
          'db-code-cluster-circles',
          'db-code-circles',
          'db-311-symbols',
          'db-tax-sale-symbols',
          'db-stack-symbols',
          'db-point-symbols',
          'db-cluster-circles',
          'db-parcel-fill',
          'db-nb-fill',
        ].filter((lid) => Boolean(map.getLayer(lid)));

        const hits = map.queryRenderedFeatures(e.point, { layers: presentLayers });
        if (!hits.length) return;

        const top = hits[0];
        const props = (top.properties ?? {}) as Record<string, any>;

        // A0. Code Enforcement Cluster Bubble -> Zoom smoothly to reveal individual code cases
        if (top.layer.id === 'db-code-cluster-circles' && top.geometry.type === 'Point') {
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
              { padding: 56, maxZoom: Math.min(17, Math.max(currentZoom + 2, 15)), duration: 450 }
            );
          } else {
            const coords = top.geometry.coordinates as [number, number];
            map.easeTo({ center: coords, zoom: Math.min(17, currentZoom + 2), duration: 450 });
          }
          return;
        }

        // A. Official Code Enforcement Popup
        if (top.layer.id === 'db-code-circles' && top.geometry.type === 'Point') {
          popupRef.current?.remove();
          const coords = top.geometry.coordinates as [number, number];
          const isActive = props.category === 'ACTIVE_FEED';
          const html = `
            <div style="font-family:system-ui,sans-serif;font-size:12px;max-width:250px;line-height:1.35">
              <div style="font-weight:700;color:${isActive ? '#B91C1C' : '#5B21B6'};margin-bottom:2px">
                ${isActive ? 'Official Code Case (Active Feed)' : 'Official Code Case (Historical/Closed)'}
              </div>
              <div style="font-weight:600;color:#0F172A">${escapeHtml(String(props.address ?? ''))}</div>
              <div style="font-family:monospace;font-size:11px;color:#475569">Case ${escapeHtml(String(props.caseNumber ?? ''))} · PIN ${escapeHtml(String(props.parcelId ?? ''))}</div>
              <div style="margin-top:4px;color:#334155">${escapeHtml(String(props.violationType ?? ''))} — ${escapeHtml(String(props.status ?? ''))}</div>
              ${props.openedDate ? `<div style="font-size:11px;color:#64748B;margin-top:2px">Opened: ${escapeHtml(String(props.openedDate))}</div>` : ''}
              <div style="font-size:10px;color:#64748B;margin-top:4px">Source: City of Omaha Accela</div>
            </div>`;
          popupRef.current = new maplibregl.Popup({ closeButton: true, maxWidth: '280px' })
            .setLngLat(coords)
            .setHTML(html)
            .addTo(map);
          if (props.propertyId) {
            callbacksRef.current.onSelectProperty(
              String(props.propertyId),
              props.coordinateKey ? String(props.coordinateKey) : null
            );
          }
          return;
        }

        // B. Unverified 311 Report Popup (Strictly 0 Score Points)
        if (top.layer.id === 'db-311-symbols' && top.geometry.type === 'Point') {
          popupRef.current?.remove();
          const coords = top.geometry.coordinates as [number, number];
          const html = `
            <div style="font-family:system-ui,sans-serif;font-size:12px;max-width:260px;line-height:1.35">
              <div style="font-weight:700;color:#92400E;margin-bottom:2px">Unverified 311 Report — 0 Score Points</div>
              <div style="font-weight:600;color:#0F172A">${escapeHtml(String(props.problemType || props.reportCategory || 'Resident Service Request'))}</div>
              ${props.address ? `<div style="font-size:11px;color:#475569">${escapeHtml(String(props.address))}</div>` : ''}
              ${props.reportedAt ? `<div style="font-size:11px;color:#64748B;margin-top:2px">Reported: ${escapeHtml(String(props.reportedAt))}</div>` : ''}
              <div style="font-size:10px;color:#92400E;background:#FFFBEB;border:1px solid #FDE68A;border-radius:6px;padding:4px 6px;margin-top:6px">
                ${escapeHtml(String(props.locationWarning || 'Unverified resident report — not an official municipal violation; contributes 0 points to Opportunity Score.'))}
              </div>
            </div>`;
          popupRef.current = new maplibregl.Popup({ closeButton: true, maxWidth: '290px' })
            .setLngLat(coords)
            .setHTML(html)
            .addTo(map);
          return;
        }

        // C. Historical Tax Sale Popup
        if (top.layer.id === 'db-tax-sale-symbols' && top.geometry.type === 'Point') {
          popupRef.current?.remove();
          const coords = top.geometry.coordinates as [number, number];
          const html = `
            <div style="font-family:system-ui,sans-serif;font-size:12px;max-width:260px;line-height:1.35">
              <div style="font-weight:700;color:#B45309;margin-bottom:2px">Historical Tax-Sale Record (${escapeHtml(String(props.taxYear ?? ''))})</div>
              <div style="font-weight:600;color:#0F172A">${escapeHtml(String(props.address ?? ''))}</div>
              <div style="font-family:monospace;font-size:11px;color:#475569">PIN ${escapeHtml(String(props.parcelId ?? ''))} · ${escapeHtml(String(props.amountFormatted ?? ''))}</div>
              <div style="font-size:10px;color:#92400E;background:#FFFBEB;border:1px solid #FDE68A;border-radius:6px;padding:4px 6px;margin-top:6px">
                Historical Douglas County snapshot only — does not establish current delinquency, redemption, or foreclosure.
              </div>
            </div>`;
          popupRef.current = new maplibregl.Popup({ closeButton: true, maxWidth: '290px' })
            .setLngLat(coords)
            .setHTML(html)
            .addTo(map);
          if (props.propertyId) {
            callbacksRef.current.onSelectProperty(
              String(props.propertyId),
              props.coordinateKey ? String(props.coordinateKey) : null
            );
          }
          return;
        }

        // D. Stacked Multi-Unit Coordinate Marker
        if (top.layer.id === 'db-stack-symbols' && props.representativeId && props.coordinateKey) {
          callbacksRef.current.onSelectStack(
            String(props.representativeId),
            String(props.coordinateKey)
          );
          return;
        }

        // E. Individual Property Marker
        if (top.layer.id === 'db-point-symbols' && props.id) {
          callbacksRef.current.onSelectProperty(
            String(props.id),
            props.coordinateKey ? String(props.coordinateKey) : null
          );
          return;
        }

        // F. Cluster Bubble -> Zoom into cluster bounds
        if (top.layer.id === 'db-cluster-circles' && top.geometry.type === 'Point') {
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
            const coords = top.geometry.coordinates as [number, number];
            map.easeTo({
              center: coords,
              zoom: Math.min(17.5, currentZoom + 2.2),
              duration: 500,
            });
          }
          return;
        }

        // G. Authoritative Parcel Boundary Click -> Open Canonical Property Preview
        if (top.layer.id === 'db-parcel-fill' && props.id) {
          callbacksRef.current.onSelectProperty(
            String(props.id),
            props.coordinateKey ? String(props.coordinateKey) : null
          );
          return;
        }

        // H. Omaha Neighborhood Association Boundary Click -> Prefer most specific polygon when associations overlap
        if (
          top.layer.id === 'db-nb-fill' &&
          dataRef.current.layers.neighborhoods
        ) {
          const nbHits = hits
            .filter((h) => h.layer.id === 'db-nb-fill' && h.properties?.slug)
            .sort((a, b) => {
              const ap = (a.properties ?? {}) as Record<string, unknown>;
              const bp = (b.properties ?? {}) as Record<string, unknown>;
              const areaA =
                Math.abs(Number(ap.east) - Number(ap.west)) *
                Math.abs(Number(ap.north) - Number(ap.south));
              const areaB =
                Math.abs(Number(bp.east) - Number(bp.west)) *
                Math.abs(Number(bp.north) - Number(bp.south));
              return (Number.isFinite(areaA) ? areaA : Infinity) -
                (Number.isFinite(areaB) ? areaB : Infinity);
            });
          const bestSlug = nbHits[0]?.properties?.slug ?? props.slug;
          if (bestSlug) {
            callbacksRef.current.onSelectNeighborhood(String(bestSlug));
          }
        }
      });

      syncAllSourcesAndVisibility(map);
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

    const ro = new ResizeObserver(() => {
      map.resize();
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      popupRef.current?.remove();
      mapLoadedRef.current = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basemapConfig.styleUrl]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && mapLoadedRef.current) {
      syncAllSourcesAndVisibility(map);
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
    selectedNeighborhoodSlug,
    layers,
    parcelsData,
    codeData,
    hotline311Data,
    taxSalesData,
  ]);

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

  useEffect(() => {
    if (!fitBoundsTarget || !mapRef.current || !mapLoadedRef.current) return;
    const b = fitBoundsTarget.bbox;
    mapRef.current.fitBounds(
      [
        [b.west, b.south],
        [b.east, b.north],
      ],
      { padding: 48, maxZoom: 16.5, duration: 500 }
    );
  }, [fitBoundsTarget]);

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

      {/* Top-Right Controls: Search-as-I-Move, Reset & Floating Layer Control */}
      <div className="absolute top-14 sm:top-3 right-3 flex flex-col items-end gap-2 z-20">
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

        <MapLayerControl
          open={layersOpen}
          onToggleOpen={() => setLayersOpen((v) => !v)}
          layers={layers}
          onChangeLayers={onChangeLayers}
          aerialConfig={aerialConfig}
          parcelsData={parcelsData}
          parcelsLoading={parcelsLoading}
          codeData={codeData}
          codeLoading={codeLoading}
          hotline311Data={hotline311Data}
          hotline311Loading={hotline311Loading}
          taxSalesData={taxSalesData}
          taxSalesLoading={taxSalesLoading}
        />
      </div>

      {/* Bottom-Left Accessible Score Legend */}
      <div className="absolute bottom-14 left-3 sm:bottom-3 z-10 max-w-[calc(100%-5.5rem)]">
        <MapLegend open={legendOpen} onToggle={() => setLegendOpen((v) => !v)} />
      </div>
    </div>
  );
}
