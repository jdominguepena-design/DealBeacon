/**
 * Configurable basemap provider metadata for DealBeacon's Omaha Map Explorer.
 *
 * Approved Stage 20b.5 architecture:
 * - Default DEV/MVP vector basemap: OpenFreeMap (MIT styles + ODbL OSM data, zero API key).
 * - Production-ready self-hosted option: Protomaps PMTiles via environment configuration.
 * - Opt-in DOGIS 2025 County Aerial raster basemap & parcel preview configuration:
 *   Public ArcGIS tiled MapServer (`dcgis.org`, EPSG:3857 256x256 tiles,
 *   dynamic CORS `Access-Control-Allow-Origin` + `Vary: Origin`, `must-revalidate,max-age=0,public`).
 *   DISABLED BY DEFAULT when `NEXT_PUBLIC_ENABLE_DOGIS_AERIAL` is unset because
 *   ArcGIS `iteminfo` credits EagleView with empty `licenseInfo`. Only an explicit
 *   `NEXT_PUBLIC_ENABLE_DOGIS_AERIAL=true` enables direct browser tile display after
 *   written authorization from Douglas County GIS (DOGIS) / EagleView is obtained.
 *
 * Pure TypeScript config (no maplibre-gl runtime dependency).
 */

export type BasemapProviderId = 'openfreemap' | 'protomaps' | 'custom';

export interface BasemapProviderConfig {
  provider: BasemapProviderId;
  label: string;
  styleUrl: string;
  attributionHtml: string;
  attributionPlainText: string;
  licenseSummary: string;
  requiresApiKey: boolean;
}

export interface AerialOverlayConfig {
  id: 'dogis-county-aerial';
  label: string;
  enabled: boolean;
  permissionsVerified: boolean;
  tileUrlTemplate: string | null;
  tileSize: number;
  minZoom: number;
  maxZoom: number;
  attributionPlainText: string;
  sourceInfoUrl: string;
  unavailableReason: string;
}

export const OPENFREEMAP_DEFAULT_STYLE_URL =
  'https://tiles.openfreemap.org/styles/positron';

/**
 * Verified public Douglas County GIS (DOGIS) Spring 2025 1-inch GSD orthoimagery
 * Web Mercator (EPSG:3857) tile endpoint. Note ArcGIS `/tile/{z}/{y}/{x}` order.
 */
export const DOGIS_2025_AERIAL_TILE_URL =
  'https://dcgis.org/server/rest/services/2025_Douglas_County_NE_Imagery/MapServer/tile/{z}/{y}/{x}';

export function resolveBasemapProviderConfig(
  env: Record<string, string | undefined> = process.env
): BasemapProviderConfig {
  const configuredProvider = (env.NEXT_PUBLIC_MAP_BASEMAP_PROVIDER ?? 'openfreemap')
    .trim()
    .toLowerCase();
  const configuredStyleUrl = env.NEXT_PUBLIC_MAP_STYLE_URL?.trim();

  if (configuredProvider === 'protomaps' && configuredStyleUrl) {
    return {
      provider: 'protomaps',
      label: 'Protomaps (Self-Hosted)',
      styleUrl: configuredStyleUrl,
      attributionHtml:
        '<a href="https://protomaps.com" target="_blank" rel="noopener noreferrer">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>',
      attributionPlainText: 'Protomaps © OpenStreetMap contributors',
      licenseSummary: 'BSD-3-Clause (Protomaps) + ODbL (OpenStreetMap)',
      requiresApiKey: false,
    };
  }

  if (configuredProvider === 'custom' && configuredStyleUrl) {
    const customAttribution =
      env.NEXT_PUBLIC_MAP_ATTRIBUTION?.trim() || '© OpenStreetMap contributors';
    return {
      provider: 'custom',
      label: 'Configured Vector Basemap',
      styleUrl: configuredStyleUrl,
      attributionHtml: customAttribution,
      attributionPlainText: customAttribution,
      licenseSummary: 'Configured commercial/custom map tile provider',
      requiresApiKey: true,
    };
  }

  return {
    provider: 'openfreemap',
    label: 'OpenFreeMap Street',
    styleUrl: configuredStyleUrl || OPENFREEMAP_DEFAULT_STYLE_URL,
    attributionHtml:
      '<a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>',
    attributionPlainText: 'OpenFreeMap © OpenStreetMap contributors',
    licenseSummary: 'MIT (OpenFreeMap) + ODbL (OpenStreetMap)',
    requiresApiKey: false,
  };
}

/**
 * Resolves the Douglas County GIS (DOGIS) 2025 County Aerial overlay configuration.
 *
 * Disabled by default when `NEXT_PUBLIC_ENABLE_DOGIS_AERIAL` is unset, blank,
 * or any value other than an exact `'true'`. This fail-closed default applies
 * uniformly to the Map Explorer aerial basemap toggle, sidebar property cards,
 * preview drawer, and full property detail pages pending written DOGIS / EagleView
 * commercial display authorization.
 */
export function resolveDogisAerialOverlayConfig(
  env: Record<string, string | undefined> = process.env
): AerialOverlayConfig {
  const explicitlyEnabled = env.NEXT_PUBLIC_ENABLE_DOGIS_AERIAL?.trim() === 'true';
  const tileUrl =
    env.NEXT_PUBLIC_DOGIS_AERIAL_TILE_URL?.trim() || DOGIS_2025_AERIAL_TILE_URL;
  const enabled = explicitlyEnabled && Boolean(tileUrl);

  return {
    id: 'dogis-county-aerial',
    label: 'County Aerial (DOGIS 2025)',
    enabled,
    permissionsVerified: enabled,
    tileUrlTemplate: enabled ? tileUrl : null,
    tileSize: 256,
    minZoom: 11,
    maxZoom: 21,
    attributionPlainText: 'Aerial Imagery © Douglas County GIS (DOGIS) · Spring 2025',
    sourceInfoUrl: 'https://dcgis.org',
    unavailableReason:
      'County aerial imagery is disabled by default pending written Douglas County GIS (DOGIS) / EagleView authorization. Use official Douglas County Assessor and Treasurer links to inspect public records.',
  };
}
