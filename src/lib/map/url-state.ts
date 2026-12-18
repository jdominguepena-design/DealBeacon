/**
 * Pure URL-state helpers for DealBeacon's Stage 20b.5 Map Explorer.
 *
 * Keeps `/map` filters, map camera bounds, and `/properties` Table View
 * synchronized with zero filter loss and zero private-user query params.
 */

import {
  ALL_DISCOVERY_FILTER_KEYS,
  type DiscoveryFilterParams,
} from '@/lib/properties/filter-helpers';
import {
  OMAHA_DEFAULT_BBOX,
  OMAHA_DEFAULT_ZOOM,
} from './validation';
import type { MapBoundingBox } from './types';

export interface MapExplorerUrlState extends DiscoveryFilterParams {
  bbox?: string;
  zoom?: string;
  searchInBounds?: string;
  minScore?: string;
  confidence?: string;
  freshness?: string;
  taxSaleYear?: string;
  minTaxSaleAmount?: string;
  neighborhood?: string;
  page?: string;
  selected?: string;
}

export const MAP_SPECIFIC_URL_KEYS: ReadonlyArray<
  Exclude<keyof MapExplorerUrlState, keyof DiscoveryFilterParams>
> = [
  'bbox',
  'zoom',
  'searchInBounds',
  'minScore',
  'confidence',
  'freshness',
  'taxSaleYear',
  'minTaxSaleAmount',
  'neighborhood',
  'page',
  'selected',
];

export function formatBboxParam(bbox: MapBoundingBox): string {
  return [
    bbox.west.toFixed(5),
    bbox.south.toFixed(5),
    bbox.east.toFixed(5),
    bbox.north.toFixed(5),
  ].join(',');
}

/**
 * Builds a `/map` URL carrying over every active discovery filter from `/properties`.
 */
export function buildMapUrlFromDiscoveryParams(
  params: DiscoveryFilterParams
): string {
  const qs = new URLSearchParams();
  for (const key of ALL_DISCOVERY_FILTER_KEYS) {
    const val = params[key];
    if (typeof val === 'string' && val.trim() !== '') {
      qs.set(key, val.trim());
    }
  }
  const str = qs.toString();
  return str ? `/map?${str}` : '/map';
}

/**
 * Builds a `/properties` Table View URL preserving all active discovery filters
 * while stripping map-only viewport params (`bbox`, `zoom`, `selected`, etc.).
 */
export function buildTableUrlFromMapState(
  state: MapExplorerUrlState
): string {
  const qs = new URLSearchParams();
  for (const key of ALL_DISCOVERY_FILTER_KEYS) {
    const val = state[key];
    if (typeof val === 'string' && val.trim() !== '') {
      qs.set(key, val.trim());
    }
  }
  const str = qs.toString();
  return str ? `/properties?${str}` : '/properties';
}

/**
 * Builds a clean `/map?...` browser URL from the current explorer state.
 */
export function buildMapExplorerBrowserUrl(state: MapExplorerUrlState): string {
  const qs = new URLSearchParams();
  for (const key of ALL_DISCOVERY_FILTER_KEYS) {
    const val = state[key];
    if (typeof val === 'string' && val.trim() !== '') {
      qs.set(key, val.trim());
    }
  }
  for (const key of MAP_SPECIFIC_URL_KEYS) {
    const val = state[key];
    if (typeof val === 'string' && val.trim() !== '') {
      if (key === 'page' && val.trim() === '1') continue;
      qs.set(key, val.trim());
    }
  }
  const str = qs.toString();
  return str ? `/map?${str}` : '/map';
}

/**
 * Builds the `GET /api/map/properties?...` query string from client explorer state.
 * Strips UI-only keys (`selected`) and attaches `include` scope for fast sidebar pagination.
 */
export function buildMapApiQueryString(
  state: MapExplorerUrlState,
  options?: {
    bbox?: MapBoundingBox;
    zoom?: number;
    include?: 'all' | 'map' | 'list';
    pageSize?: number;
  }
): string {
  const qs = new URLSearchParams();
  for (const key of ALL_DISCOVERY_FILTER_KEYS) {
    const val = state[key];
    if (typeof val === 'string' && val.trim() !== '') {
      qs.set(key, val.trim());
    }
  }

  const bbox = options?.bbox;
  if (bbox) {
    qs.set('bbox', formatBboxParam(bbox));
  } else if (state.bbox && state.bbox.trim() !== '') {
    qs.set('bbox', state.bbox.trim());
  } else {
    qs.set('bbox', formatBboxParam(OMAHA_DEFAULT_BBOX));
  }

  const zoom = options?.zoom ?? (state.zoom ? Number(state.zoom) : OMAHA_DEFAULT_ZOOM);
  qs.set('zoom', Number.isFinite(zoom) ? zoom.toFixed(2) : String(OMAHA_DEFAULT_ZOOM));

  const searchInBounds =
    state.searchInBounds === 'false' ? 'false' : 'true';
  qs.set('searchInBounds', searchInBounds);

  if (state.minScore && state.minScore.trim() !== '') {
    qs.set('minScore', state.minScore.trim());
  }
  if (state.confidence && state.confidence.trim() !== '') {
    qs.set('confidence', state.confidence.trim());
  }
  if (state.freshness && state.freshness.trim() !== '') {
    qs.set('freshness', state.freshness.trim());
  }
  if (state.taxSaleYear && state.taxSaleYear.trim() !== '') {
    qs.set('taxSaleYear', state.taxSaleYear.trim());
  }
  if (state.minTaxSaleAmount && state.minTaxSaleAmount.trim() !== '') {
    qs.set('minTaxSaleAmount', state.minTaxSaleAmount.trim());
  }
  if (state.neighborhood && state.neighborhood.trim() !== '') {
    qs.set('neighborhood', state.neighborhood.trim());
  }

  if (state.page && state.page.trim() !== '' && state.page.trim() !== '1') {
    qs.set('page', state.page.trim());
  }
  if (options?.pageSize) {
    qs.set('pageSize', String(options.pageSize));
  }
  if (options?.include && options.include !== 'all') {
    qs.set('include', options.include);
  }

  return qs.toString();
}

/**
 * Counts how many investor filters are currently active (excluding viewport/sort/page).
 */
export function countActiveMapFilters(state: MapExplorerUrlState): number {
  let count = 0;
  for (const key of ALL_DISCOVERY_FILTER_KEYS) {
    if (key === 'sortBy') continue;
    const val = state[key];
    if (typeof val === 'string' && val.trim() !== '' && val !== 'ALL') {
      count++;
    }
  }
  for (const key of ['minScore', 'confidence', 'freshness', 'taxSaleYear', 'minTaxSaleAmount', 'neighborhood'] as const) {
    const val = state[key];
    if (typeof val === 'string' && val.trim() !== '') {
      count++;
    }
  }
  return count;
}

/**
 * Parses an optional `west,south,east,north` string safely on the client.
 */
export function parseClientBboxParam(raw?: string): MapBoundingBox | null {
  if (!raw) return null;
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [west, south, east, north] = parts;
  if (west >= east || south >= north) return null;
  return { west, south, east, north };
}
