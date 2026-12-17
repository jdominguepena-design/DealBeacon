'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { ChevronUp, GripVertical, List, Loader2, Map as MapIcon } from 'lucide-react';
import type { LeadStatus, PriorityLevel } from '@/types';
import type { BasemapProviderConfig } from '@/lib/map/basemap-config';
import type {
  MapBoundingBox,
  MapListItemDTO,
  MapPropertiesResponseDTO,
} from '@/lib/map/types';
import {
  OMAHA_DEFAULT_BBOX,
  OMAHA_DEFAULT_ZOOM,
} from '@/lib/map/validation';
import {
  buildMapApiQueryString,
  buildMapExplorerBrowserUrl,
  formatBboxParam,
  parseClientBboxParam,
  type MapExplorerUrlState,
} from '@/lib/map/url-state';
import { MapFilterBar } from './MapFilterBar';
import { MapResultsSidebar } from './MapResultsSidebar';
import { PropertyPreviewDrawer } from './PropertyPreviewDrawer';

const PropertyMapCanvas = dynamic(
  () => import('./PropertyMapCanvas').then((m) => m.PropertyMapCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-slate-100 text-slate-600 text-xs">
        <Loader2 className="w-5 h-5 animate-spin text-brand-navy" aria-hidden="true" />
        <span>Loading interactive Omaha map…</span>
      </div>
    ),
  }
);

export interface MapExplorerShellProps {
  initialUrlState: MapExplorerUrlState;
  basemapConfig: BasemapProviderConfig;
  isAuthenticated: boolean;
  initialSavedMap: Record<string, { status: LeadStatus; priority: PriorityLevel }>;
}

const MIN_SPLIT_PERCENT = 30;
const MAX_SPLIT_PERCENT = 50;
const DEFAULT_SPLIT_PERCENT = 38;
const VIEWPORT_DEBOUNCE_MS = 260;

export function MapExplorerShell({
  initialUrlState,
  basemapConfig,
  isAuthenticated,
  initialSavedMap,
}: MapExplorerShellProps) {
  const [urlState, setUrlState] = useState<MapExplorerUrlState>(() => ({
    ...initialUrlState,
    sortBy: initialUrlState.sortBy || 'score_desc',
    searchInBounds: initialUrlState.searchInBounds ?? 'true',
  }));

  const initialBbox = useMemo(
    () => parseClientBboxParam(initialUrlState.bbox),
    [initialUrlState.bbox]
  );
  const initialZoom = useMemo(() => {
    const z = Number(initialUrlState.zoom);
    return Number.isFinite(z) && z >= 8 && z <= 22 ? z : OMAHA_DEFAULT_ZOOM;
  }, [initialUrlState.zoom]);

  const [viewport, setViewport] = useState<{
    bbox: MapBoundingBox;
    zoom: number;
  }>({
    bbox: initialBbox ?? { ...OMAHA_DEFAULT_BBOX },
    zoom: initialZoom,
  });

  const [response, setResponse] = useState<MapPropertiesResponseDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [listLoading, setListLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedPropertyId, setSelectedPropertyId] = useState<string | null>(
    initialUrlState.selected ?? null
  );
  const [selectedCoordinateKey, setSelectedCoordinateKey] = useState<string | null>(
    null
  );
  const [previewOpenWithStack, setPreviewOpenWithStack] = useState(false);
  const [hoveredPropertyId, setHoveredPropertyId] = useState<string | null>(null);
  const [hoveredCoordinateKey, setHoveredCoordinateKey] = useState<string | null>(null);
  const [flyToTarget, setFlyToTarget] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    seq: number;
  } | null>(null);

  // Desktop resizable divider state (38% left / 62% right default)
  const [splitPercent, setSplitPercent] = useState(DEFAULT_SPLIT_PERCENT);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const isDraggingRef = useRef(false);

  // Mobile sheet state: 'map' | 'list'
  const [mobileView, setMobileView] = useState<'map' | 'list'>('map');

  // Request lifecycle refs for debouncing + AbortController cancellation
  const abortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasMapSettledRef = useRef(false);

  // Sync browser URL cleanly without causing full server round-trips
  const syncBrowserUrl = useCallback((nextState: MapExplorerUrlState) => {
    if (typeof window === 'undefined') return;
    const nextUrl = buildMapExplorerBrowserUrl(nextState);
    window.history.replaceState(null, '', nextUrl);
  }, []);

  const executeFetch = useCallback(
    async (
      nextState: MapExplorerUrlState,
      nextViewport: { bbox: MapBoundingBox; zoom: number },
      include: 'all' | 'list' = 'all'
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (include === 'list') {
        setListLoading(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const qs = buildMapApiQueryString(nextState, {
          bbox: nextViewport.bbox,
          zoom: nextViewport.zoom,
          include,
          pageSize: 25,
        });
        const res = await fetch(`/api/map/properties?${qs}`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          throw new Error(
            errJson?.error || `Map request failed with HTTP ${res.status}.`
          );
        }
        const data = (await res.json()) as MapPropertiesResponseDTO;
        if (controller.signal.aborted) return;

        if (include === 'list') {
          // Preserve existing map clusters/points while updating sidebar page
          setResponse((prev) =>
            prev
              ? {
                  ...prev,
                  list: data.list,
                  summary: {
                    ...prev.summary,
                    totalMatching: data.summary.totalMatching,
                  },
                }
              : data
          );
        } else {
          setResponse(data);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load Omaha map properties.'
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setListLoading(false);
        }
      }
    },
    []
  );

  const scheduleFetch = useCallback(
    (
      nextState: MapExplorerUrlState,
      nextViewport: { bbox: MapBoundingBox; zoom: number },
      immediate = false
    ) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      if (immediate) {
        void executeFetch(nextState, nextViewport, 'all');
      } else {
        debounceTimerRef.current = setTimeout(() => {
          void executeFetch(nextState, nextViewport, 'all');
        }, VIEWPORT_DEBOUNCE_MS);
      }
    },
    [executeFetch]
  );

  // Fallback initial fetch if MapLibre WebGL takes longer or fails on headless client
  useEffect(() => {
    const fallbackTimer = setTimeout(() => {
      if (!hasMapSettledRef.current) {
        hasMapSettledRef.current = true;
        void executeFetch(urlState, viewport, 'all');
      }
    }, 1200);
    return () => {
      clearTimeout(fallbackTimer);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Desktop split-view pointer drag handler
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!isDraggingRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(
        MIN_SPLIT_PERCENT,
        Math.min(MAX_SPLIT_PERCENT, Math.round(rawPct))
      );
      setSplitPercent(clamped);
    };
    const handlePointerUp = () => {
      isDraggingRef.current = false;
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const handleViewportChange = useCallback(
    (nextViewport: { bbox: MapBoundingBox; zoom: number }) => {
      const isInitial = !hasMapSettledRef.current;
      hasMapSettledRef.current = true;
      setViewport(nextViewport);

      setUrlState((prev) => {
        const next: MapExplorerUrlState = {
          ...prev,
          bbox: formatBboxParam(nextViewport.bbox),
          zoom: nextViewport.zoom.toFixed(2),
          page: isInitial ? prev.page : '1',
        };
        syncBrowserUrl(next);
        scheduleFetch(next, nextViewport, isInitial);
        return next;
      });
    },
    [scheduleFetch, syncBrowserUrl]
  );

  const handleUpdateFilters = useCallback(
    (patch: Partial<MapExplorerUrlState>) => {
      setUrlState((prev) => {
        const next: MapExplorerUrlState = { ...prev, ...patch };
        syncBrowserUrl(next);
        scheduleFetch(next, viewport, true);
        return next;
      });
    },
    [scheduleFetch, syncBrowserUrl, viewport]
  );

  const handleResetFilters = useCallback(() => {
    setUrlState((prev) => {
      const next: MapExplorerUrlState = {
        bbox: prev.bbox,
        zoom: prev.zoom,
        searchInBounds: prev.searchInBounds,
        sortBy: 'score_desc',
      };
      syncBrowserUrl(next);
      scheduleFetch(next, viewport, true);
      return next;
    });
  }, [scheduleFetch, syncBrowserUrl, viewport]);

  const handleToggleSearchInBounds = useCallback(
    (nextSearchInBounds: boolean) => {
      setUrlState((prev) => {
        const next: MapExplorerUrlState = {
          ...prev,
          searchInBounds: nextSearchInBounds ? 'true' : 'false',
          page: '1',
        };
        syncBrowserUrl(next);
        scheduleFetch(next, viewport, true);
        return next;
      });
    },
    [scheduleFetch, syncBrowserUrl, viewport]
  );

  const handleManualSearchThisArea = useCallback(
    (nextViewport: { bbox: MapBoundingBox; zoom: number }) => {
      setViewport(nextViewport);
      setUrlState((prev) => {
        const next: MapExplorerUrlState = {
          ...prev,
          bbox: formatBboxParam(nextViewport.bbox),
          zoom: nextViewport.zoom.toFixed(2),
          searchInBounds: 'true',
          page: '1',
        };
        syncBrowserUrl(next);
        scheduleFetch(next, nextViewport, true);
        return next;
      });
    },
    [scheduleFetch, syncBrowserUrl]
  );

  const handlePageChange = useCallback(
    (nextPage: number) => {
      setUrlState((prev) => {
        const next: MapExplorerUrlState = {
          ...prev,
          page: String(nextPage),
        };
        syncBrowserUrl(next);
        // Fast sidebar-only pagination (zero map re-clustering or marker churn!)
        void executeFetch(next, viewport, 'list');
        return next;
      });
    },
    [executeFetch, syncBrowserUrl, viewport]
  );

  const handleSelectProperty = useCallback(
    (propertyId: string, coordinateKey: string | null) => {
      setSelectedPropertyId(propertyId);
      setSelectedCoordinateKey(coordinateKey);
      setPreviewOpenWithStack(false);
      setUrlState((prev) => {
        const next = { ...prev, selected: propertyId };
        syncBrowserUrl(next);
        return next;
      });
    },
    [syncBrowserUrl]
  );

  const handleSelectStack = useCallback(
    (representativeId: string, coordinateKey: string) => {
      setSelectedPropertyId(representativeId);
      setSelectedCoordinateKey(coordinateKey);
      setPreviewOpenWithStack(true);
      setUrlState((prev) => {
        const next = { ...prev, selected: representativeId };
        syncBrowserUrl(next);
        return next;
      });
    },
    [syncBrowserUrl]
  );

  const handleSelectCard = useCallback(
    (item: MapListItemDTO) => {
      setSelectedPropertyId(item.id);
      setSelectedCoordinateKey(item.coordinateKey);
      setPreviewOpenWithStack(false);
      if (item.latitude !== null && item.longitude !== null) {
        setFlyToTarget((prev) => ({
          lat: item.latitude!,
          lon: item.longitude!,
          zoom: 16.2,
          seq: (prev?.seq ?? 0) + 1,
        }));
      }
      setMobileView('map');
      setUrlState((prev) => {
        const next = { ...prev, selected: item.id };
        syncBrowserUrl(next);
        return next;
      });
    },
    [syncBrowserUrl]
  );

  const handleClosePreview = useCallback(() => {
    setSelectedPropertyId(null);
    setSelectedCoordinateKey(null);
    setPreviewOpenWithStack(false);
    setUrlState((prev) => {
      const next = { ...prev, selected: undefined };
      syncBrowserUrl(next);
      return next;
    });
  }, [syncBrowserUrl]);

  const handleDividerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setSplitPercent((p) => Math.max(MIN_SPLIT_PERCENT, p - 2));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setSplitPercent((p) => Math.min(MAX_SPLIT_PERCENT, p + 2));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSplitPercent(MIN_SPLIT_PERCENT);
    } else if (e.key === 'End') {
      e.preventDefault();
      setSplitPercent(MAX_SPLIT_PERCENT);
    }
  };

  const returnPath = buildMapExplorerBrowserUrl(urlState);
  const totalMatching = response?.summary.totalMatching ?? 0;
  const listMeta = response?.list.meta ?? {
    page: 1,
    pageSize: 25,
    totalRecords: 0,
    totalPages: 0,
    hasPreviousPage: false,
    hasNextPage: false,
  };

  return (
    <div
      ref={splitContainerRef}
      className="relative w-full h-full min-h-0 flex flex-col lg:flex-row overflow-hidden bg-slate-100"
      data-testid="map-explorer-shell"
    >
      {/* LEFT PANEL (Desktop Resizable Split Sidebar / Mobile Collapsible Full List Sheet) */}
      <section
        aria-label="Omaha Property Results and Filters"
        style={{ ['--split-width' as string]: `${splitPercent}%` }}
        className={`flex flex-col h-full min-h-0 overflow-hidden bg-white border-r border-slate-200 z-20 lg:w-[var(--split-width)] lg:shrink-0 lg:flex ${
          mobileView === 'list'
            ? 'flex flex-1 w-full h-full'
            : 'hidden lg:flex'
        }`}
      >
        <MapFilterBar
          state={urlState}
          onUpdateFilters={handleUpdateFilters}
          onResetFilters={handleResetFilters}
        />

        <MapResultsSidebar
          items={response?.list.items ?? []}
          meta={listMeta}
          totalMatching={totalMatching}
          unmappableCount={response?.summary.unmappableCount ?? 0}
          loading={loading}
          listLoading={listLoading}
          error={error}
          selectedPropertyId={selectedPropertyId}
          isAuthenticated={isAuthenticated}
          savedStatusMap={initialSavedMap}
          returnPath={returnPath}
          onSelectCard={handleSelectCard}
          onHoverCard={(item) => {
            setHoveredPropertyId(item?.id ?? null);
            setHoveredCoordinateKey(item?.coordinateKey ?? null);
          }}
          onPageChange={handlePageChange}
          onRetry={() => void executeFetch(urlState, viewport, 'all')}
          onResetFilters={handleResetFilters}
        />
      </section>

      {/* DESKTOP KEYBOARD-ACCESSIBLE RESIZABLE DIVIDER */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize property list and map panels"
        aria-valuemin={MIN_SPLIT_PERCENT}
        aria-valuemax={MAX_SPLIT_PERCENT}
        aria-valuenow={splitPercent}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          isDraggingRef.current = true;
        }}
        onKeyDown={handleDividerKeyDown}
        className="hidden lg:flex items-center justify-center w-2 bg-slate-200/80 hover:bg-blue-500/30 active:bg-blue-500/50 cursor-col-resize shrink-0 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 z-30"
      >
        <GripVertical className="w-3 h-3 text-slate-500 pointer-events-none" aria-hidden="true" />
      </div>

      {/* MOBILE COMPACT TOP BAR WHEN MAP IS ACTIVE */}
      {mobileView === 'map' && (
        <div className="lg:hidden shrink-0 z-20">
          <MapFilterBar
            state={urlState}
            onUpdateFilters={handleUpdateFilters}
            onResetFilters={handleResetFilters}
          />
        </div>
      )}

      {/* RIGHT PANEL (Sticky Full-Height Interactive MapLibre Canvas + Floating Preview Drawer) */}
      <div
        className={`relative flex-1 min-w-0 min-h-0 ${
          mobileView === 'list' ? 'hidden lg:block' : 'block'
        }`}
      >
        <PropertyMapCanvas
          basemapConfig={basemapConfig}
          initialBbox={initialBbox}
          initialZoom={initialZoom}
          mode={response?.mode ?? 'clusters'}
          clusters={response?.clusters ?? []}
          points={response?.points ?? []}
          stacks={response?.stacks ?? []}
          totalMatching={totalMatching}
          adaptiveClusterActive={Boolean(response?.summary.adaptiveClusterActive)}
          truncatedPoints={Boolean(response?.summary.truncatedPoints)}
          loading={loading}
          searchInBounds={urlState.searchInBounds !== 'false'}
          selectedPropertyId={selectedPropertyId}
          selectedCoordinateKey={selectedCoordinateKey}
          hoveredPropertyId={hoveredPropertyId}
          hoveredCoordinateKey={hoveredCoordinateKey}
          flyToTarget={flyToTarget}
          onViewportChange={handleViewportChange}
          onToggleSearchInBounds={handleToggleSearchInBounds}
          onManualSearchThisArea={handleManualSearchThisArea}
          onSelectProperty={handleSelectProperty}
          onSelectStack={handleSelectStack}
        />

        <PropertyPreviewDrawer
          propertyId={selectedPropertyId}
          initialIncludeStack={previewOpenWithStack}
          isAuthenticated={isAuthenticated}
          savedStatusMap={initialSavedMap}
          returnPath={returnPath}
          onClose={handleClosePreview}
          onSelectProperty={handleSelectProperty}
        />
      </div>

      {/* MOBILE COLLAPSIBLE BOTTOM SHEET TOGGLE BAR (<lg) */}
      <div className="lg:hidden shrink-0 bg-white border-t border-slate-200 px-3 py-2 flex items-center justify-between gap-2 z-30">
        <button
          type="button"
          onClick={() => setMobileView((v) => (v === 'map' ? 'list' : 'map'))}
          data-testid="mobile-sheet-toggle"
          className="w-full inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold shadow-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          {mobileView === 'map' ? (
            <>
              <List className="w-4 h-4" aria-hidden="true" />
              <span>
                Show Results List ({totalMatching.toLocaleString()})
              </span>
              <ChevronUp className="w-4 h-4" aria-hidden="true" />
            </>
          ) : (
            <>
              <MapIcon className="w-4 h-4" aria-hidden="true" />
              <span>Back to Interactive Map</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
