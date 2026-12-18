'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Building2,
  Eye,
  EyeOff,
  Info,
  Layers,
  MapPin,
} from 'lucide-react';
import type { PropertyImageryAsset } from '@/lib/imagery/types';

export interface PropertyImageFrameProps {
  imagery: PropertyImageryAsset;
  address: string;
  variant: 'card' | 'preview' | 'detail';
  /**
   * When true (default for sidebar cards), tile `<img>` tags are NOT mounted
   * until IntersectionObserver confirms the frame is near the viewport — ensuring
   * offscreen property cards trigger zero imagery network requests.
   */
  lazy?: boolean;
  /** Optional millisecond guard before falling back to neutral placeholder on stall */
  timeoutMs?: number;
  className?: string;
}

const DEFAULT_TIMEOUT_MS = 8_000;

function formatMatchMethodLabel(
  method: PropertyImageryAsset['matchMethod']
): string {
  switch (method) {
    case 'CANONICAL_PARCEL_GEOMETRY':
      return 'Canonical Parcel Geometry';
    case 'CANONICAL_PARCEL_CENTROID':
      return 'Canonical Parcel Centroid';
    case 'STREET_CAMERA_HEADING_MATCH':
      return 'Approximate Street Camera';
    case 'UNAVAILABLE':
    default:
      return 'Unavailable';
  }
}

export function PropertyImageFrame({
  imagery,
  address,
  variant,
  lazy = variant === 'card',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  className = '',
}: PropertyImageFrameProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const tileLayerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(!lazy);
  const [loadedTiles, setLoadedTiles] = useState<Record<string, boolean>>({});
  const [hasError, setHasError] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [showOutline, setShowOutline] = useState(true);

  const viewport = imagery.status === 'AVAILABLE' ? imagery.viewport : null;
  const tileKey = viewport
    ? `${imagery.propertyId}:${viewport.zoom}:${viewport.tiles.map((t) => `${t.x}_${t.y}`).join(',')}`
    : `${imagery.propertyId}:none`;
  const prevTileKeyRef = useRef<string>(tileKey);

  // Reset per-property loading/error state ONLY when the target tileKey actually changes
  useEffect(() => {
    if (prevTileKeyRef.current !== tileKey) {
      prevTileKeyRef.current = tileKey;
      setLoadedTiles({});
      setHasError(false);
      setTimedOut(false);
    }
  }, [tileKey]);

  // Reconcile tiles that already finished loading (browser cache) or failed during SSR
  // before React attached onLoad/onError handlers.
  useEffect(() => {
    if (!inView || !viewport) return;
    const layer = tileLayerRef.current;
    if (!layer) return;
    const imgs = Array.from(layer.querySelectorAll('img[data-tile-key]')) as HTMLImageElement[];
    if (imgs.length === 0) return;

    const alreadyLoaded: Record<string, boolean> = {};
    let anyFailed = false;
    for (const img of imgs) {
      if (!img.complete) continue;
      if (img.naturalWidth > 0) {
        const k = img.getAttribute('data-tile-key');
        if (k) alreadyLoaded[k] = true;
      } else {
        anyFailed = true;
      }
    }

    if (anyFailed) {
      setHasError(true);
      return;
    }
    if (Object.keys(alreadyLoaded).length > 0) {
      setLoadedTiles((prev) => ({ ...prev, ...alreadyLoaded }));
    }
  }, [inView, tileKey, viewport]);

  // Strict IntersectionObserver gating so offscreen cards fire zero image requests
  useEffect(() => {
    if (!lazy) {
      setInView(true);
      return;
    }
    if (inView) return;
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      // During SSR or environments without IntersectionObserver, remain deferred
      // until mounted on a real browser supporting IntersectionObserver.
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: '40px 0px', threshold: 0.01 }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [lazy, inView]);

  const totalTiles = viewport?.tiles.length ?? 0;
  const loadedCount = Object.keys(loadedTiles).length;
  const allLoaded = totalTiles > 0 && loadedCount >= totalTiles;

  // Timeout guard: if provider hangs or stalls before tiles load, degrade gracefully
  useEffect(() => {
    if (!inView || !viewport || totalTiles === 0 || allLoaded || hasError || timedOut) {
      return;
    }
    const timer = window.setTimeout(() => {
      setTimedOut(true);
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [inView, viewport, totalTiles, allLoaded, hasError, timedOut, timeoutMs]);

  const aspectClass =
    variant === 'card'
      ? 'aspect-[16/10]'
      : variant === 'preview'
      ? 'aspect-[5/3]'
      : 'aspect-[16/9]';

  const shouldRenderFallback =
    imagery.status !== 'AVAILABLE' || !viewport || hasError || timedOut;

  const fallbackHeading =
    hasError || timedOut
      ? 'County Aerial Temporarily Unavailable'
      : 'No Verified Imagery Available';

  const fallbackMessage = hasError
    ? 'Unable to load Douglas County GIS aerial tiles right now. Official Assessor and Treasurer links remain available.'
    : timedOut
    ? 'Douglas County GIS aerial tiles timed out. Official Assessor and Treasurer links remain available.'
    : imagery.unavailableReason || imagery.disclaimerText;

  return (
    <div
      ref={containerRef}
      data-testid={`property-image-frame-${variant}`}
      data-imagery-status={shouldRenderFallback ? 'UNAVAILABLE' : 'AVAILABLE'}
      data-imagery-provider={shouldRenderFallback ? 'NONE' : imagery.provider}
      data-imagery-mounted={inView && !shouldRenderFallback ? 'true' : 'false'}
      className={`w-full overflow-hidden ${className}`}
    >
      <div
        role="img"
        aria-label={
          shouldRenderFallback
            ? `${fallbackHeading} for ${address} (PIN ${imagery.parcelId})`
            : `${imagery.label} for ${address} (PIN ${imagery.parcelId})`
        }
        className={`relative w-full ${aspectClass} overflow-hidden select-none ${
          shouldRenderFallback
            ? 'bg-slate-100 border border-slate-200'
            : 'bg-slate-800'
        } ${variant === 'card' ? 'rounded-t-xl' : 'rounded-xl border border-slate-200'}`}
      >
        {shouldRenderFallback ? (
          <div
            data-testid="property-image-fallback"
            className="absolute inset-0 flex flex-col items-center justify-center text-center px-3 py-2.5 gap-1"
          >
            <Building2
              className={
                variant === 'card'
                  ? 'w-5 h-5 text-slate-400 shrink-0'
                  : 'w-6 h-6 text-slate-400 shrink-0'
              }
              aria-hidden="true"
            />
            <p
              className={
                variant === 'card'
                  ? 'text-[11px] font-semibold text-slate-700 leading-tight'
                  : 'text-xs font-semibold text-slate-800 leading-tight'
              }
            >
              {fallbackHeading}
            </p>
            <p
              className={
                variant === 'card'
                  ? 'text-[10px] text-slate-500 leading-snug line-clamp-2 max-w-[240px]'
                  : 'text-[11px] text-slate-500 leading-snug max-w-[300px]'
              }
            >
              {fallbackMessage}
            </p>
          </div>
        ) : (
          <>
            {/* Loading shimmer until visible tiles arrive */}
            {(!inView || !allLoaded) && (
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-br from-slate-700 via-slate-800 to-slate-900 animate-pulse flex items-center justify-center z-0"
              >
                <span className="text-[10px] font-medium text-slate-300/90 px-2 py-0.5 rounded bg-slate-900/60">
                  {inView ? 'Loading county aerial…' : 'County aerial ready'}
                </span>
              </div>
            )}

            {/* Direct browser tile mosaic (ONLY mounted when IntersectionObserver marks inView) */}
            {inView && (
              <div ref={tileLayerRef} className="absolute inset-0">
                {viewport.tiles.map((tile) => {
                  const key = `${tile.z}-${tile.y}-${tile.x}`;
                  return (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={key}
                      data-tile-key={key}
                      src={tile.url}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      draggable={false}
                      onLoad={() =>
                        setLoadedTiles((prev) =>
                          prev[key] ? prev : { ...prev, [key]: true }
                        )
                      }
                      onError={() => setHasError(true)}
                      style={{
                        position: 'absolute',
                        left: `${tile.leftPct}%`,
                        top: `${tile.topPct}%`,
                        width: `calc(${tile.widthPct}% + 0.75px)`,
                        height: `calc(${tile.heightPct}% + 0.75px)`,
                        maxWidth: 'none',
                      }}
                      className={`pointer-events-none select-none transition-opacity duration-200 ${
                        loadedTiles[key] ? 'opacity-100' : 'opacity-0'
                      }`}
                    />
                  );
                })}
              </div>
            )}

            {/* Pixel-aligned canonical Douglas County parcel outline overlay */}
            {showOutline && (
              <svg
                viewBox={`0 0 ${viewport.aspectWidth} ${viewport.aspectHeight}`}
                preserveAspectRatio="none"
                aria-hidden="true"
                data-testid="property-parcel-outline-svg"
                className="absolute inset-0 w-full h-full pointer-events-none z-10"
              >
                {viewport.parcelOutlineSvgPaths.length > 0 ? (
                  viewport.parcelOutlineSvgPaths.map((d, idx) => (
                    <g key={idx}>
                      <path
                        d={d}
                        fill="rgba(245, 158, 11, 0.14)"
                        fillRule="evenodd"
                        stroke="rgba(15, 23, 42, 0.85)"
                        strokeWidth={variant === 'card' ? 3 : 3.5}
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        d={d}
                        fill="none"
                        fillRule="evenodd"
                        stroke="#fbbf24"
                        strokeWidth={variant === 'card' ? 1.6 : 2}
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  ))
                ) : viewport.centroidMarker ? (
                  <g>
                    <circle
                      cx={viewport.centroidMarker.x}
                      cy={viewport.centroidMarker.y}
                      r={variant === 'card' ? 6 : 8}
                      fill="rgba(245, 158, 11, 0.35)"
                      stroke="#fbbf24"
                      strokeWidth="2"
                    />
                    <circle
                      cx={viewport.centroidMarker.x}
                      cy={viewport.centroidMarker.y}
                      r={2.5}
                      fill="#ffffff"
                    />
                  </g>
                ) : null}
              </svg>
            )}

            {/* Top-left multi-parcel indicator (condos / shared building footprint) */}
            {imagery.isMultiParcelStack && (
              <div className="absolute top-2 left-2 z-20 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900/80 backdrop-blur-[2px] text-[10px] font-semibold text-white border border-white/15">
                <Layers className="w-3 h-3 text-amber-300 shrink-0" aria-hidden="true" />
                <span>Shared Building Footprint</span>
              </div>
            )}

            {/* Top-right parcel outline visibility toggle on preview & detail variants */}
            {variant !== 'card' && viewport.parcelOutlineSvgPaths.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowOutline((v) => !v);
                }}
                aria-pressed={showOutline}
                aria-label={
                  showOutline ? 'Hide parcel outline' : 'Show parcel outline'
                }
                className="absolute top-2 right-2 z-20 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-900/80 hover:bg-slate-900/95 text-white text-[10px] font-semibold border border-white/15 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
              >
                {showOutline ? (
                  <>
                    <EyeOff className="w-3 h-3 text-amber-300" aria-hidden="true" />
                    <span>Hide Outline</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3 h-3 text-amber-300" aria-hidden="true" />
                    <span>Parcel Outline</span>
                  </>
                )}
              </button>
            )}

            {/* Mandatory Attribution Strip */}
            <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-slate-950/85 via-slate-950/55 to-transparent px-2.5 pt-4 pb-1.5 flex items-end justify-between gap-2 pointer-events-none">
              <span
                data-testid="property-image-attribution"
                className="text-[10px] font-semibold text-white drop-shadow-xs leading-tight"
              >
                {imagery.label}
              </span>
              {variant !== 'card' && imagery.isParcelOutlineShown && (
                <span className="inline-flex items-center gap-1 text-[9px] font-medium text-amber-200 shrink-0">
                  <span
                    className="w-2.5 h-1.5 border border-amber-300 bg-amber-400/30 rounded-[1px]"
                    aria-hidden="true"
                  />
                  Parcel Outline
                </span>
              )}
            </div>
          </>
        )}
      </div>

      {/* Explicit Provenance & Non-Street-Photo Caveat Footer (Preview & Detail) */}
      {variant !== 'card' && !shouldRenderFallback && (
        <div className="mt-2 rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-2 space-y-1 text-[10px] text-slate-600">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
              <MapPin className="w-3 h-3 text-brand-navy shrink-0" aria-hidden="true" />
              <span>{imagery.attributionText}</span>
            </span>
            <span className="text-slate-500">
              Match: <strong className="text-slate-700">{formatMatchMethodLabel(imagery.matchMethod)}</strong>
              {' · '}
              {imagery.matchConfidence}
            </span>
          </div>
          <p className="flex items-start gap-1 leading-snug text-slate-500">
            <Info className="w-3 h-3 text-slate-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{imagery.disclaimerText}</span>
          </p>
        </div>
      )}
    </div>
  );
}
