/**
 * Configurable basemap provider metadata for DealBeacon's Omaha Map Explorer.
 *
 * Approved Stage 20b.5 architecture:
 * - Default DEV/MVP vector basemap: OpenFreeMap (MIT styles + ODbL OSM data, zero API key).
 * - Production-ready self-hosted option: Protomaps PMTiles via environment configuration.
 * - Optional DOGIS county aerial overlay: gated until live tile access and usage
 *   permissions are explicitly verified and enabled.
 *
 * Pure TypeScript config (no maplibre-gl runtime dependency in Phase 1).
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
  attributionPlainText: string;
  unavailableReason: string;
}

export const OPENFREEMAP_DEFAULT_STYLE_URL =
  'https://tiles.openfreemap.org/styles/positron';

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
 * Resolves the optional Douglas County GIS (DOGIS) aerial overlay configuration.
 * Defaults to disabled until tile access and usage permissions are verified.
 */
export function resolveDogisAerialOverlayConfig(
  env: Record<string, string | undefined> = process.env
): AerialOverlayConfig {
  const explicitEnable = env.NEXT_PUBLIC_ENABLE_DOGIS_AERIAL === 'true';
  const tileUrl = env.NEXT_PUBLIC_DOGIS_AERIAL_TILE_URL?.trim() || null;
  const enabled = explicitEnable && Boolean(tileUrl);

  return {
    id: 'dogis-county-aerial',
    label: 'County Aerial (DOGIS)',
    enabled,
    permissionsVerified: enabled,
    tileUrlTemplate: enabled ? tileUrl : null,
    attributionPlainText: 'Aerial Imagery © Douglas County GIS (DOGIS)',
    unavailableReason:
      'County aerial imagery toggle is disabled until DOGIS live tile endpoint access and usage permissions are verified.',
  };
}
