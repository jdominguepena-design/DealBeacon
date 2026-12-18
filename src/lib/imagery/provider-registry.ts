/**
 * Provider-agnostic Property Imagery Registry (Stage 20b.5 Phase 4).
 *
 * Resolves verified parcel imagery strictly by canonical `(propertyId, parcelId)`
 * across enabled adapters in priority order. Never falls back to neighboring
 * parcels, scraped portals, or generated house images.
 */

import {
  buildUnavailableImageryAsset,
  dogisCountyAerialAdapter,
} from './dogis-aerial';
import { mapillaryStreetAdapter } from './adapters/mapillary';
import { googleStreetViewAdapter } from './adapters/google-street-view';
import type {
  PropertyImageryAdapter,
  PropertyImageryAsset,
  PropertyImageryProviderDescriptor,
  PropertyImageryResolveInput,
} from './types';

export const REGISTERED_IMAGERY_ADAPTERS: readonly PropertyImageryAdapter[] = [
  dogisCountyAerialAdapter,
  mapillaryStreetAdapter,
  googleStreetViewAdapter,
];

export function listRegisteredImageryProviders(
  env: Record<string, string | undefined> = process.env
): PropertyImageryProviderDescriptor[] {
  return REGISTERED_IMAGERY_ADAPTERS.map((adapter) => adapter.describe(env));
}

export function resolvePropertyImagery(
  input: PropertyImageryResolveInput,
  env: Record<string, string | undefined> = process.env
): PropertyImageryAsset {
  if (!input.propertyId?.trim() || !input.parcelId?.trim()) {
    return buildUnavailableImageryAsset({
      propertyId: input.propertyId ?? '',
      parcelId: input.parcelId ?? '',
      reason: 'Canonical property and parcel identifiers are required to resolve imagery.',
      isMultiParcelStack: input.isMultiParcelStack,
    });
  }

  let lastReason =
    'No enabled imagery provider returned verified parcel-specific imagery.';

  for (const adapter of REGISTERED_IMAGERY_ADAPTERS) {
    if (!adapter.isEnabled(env)) continue;
    const asset = adapter.resolve(input, env);
    if (asset.status === 'AVAILABLE' && asset.viewport) {
      return asset;
    }
    if (asset.unavailableReason) {
      lastReason = asset.unavailableReason;
    }
  }

  return buildUnavailableImageryAsset({
    propertyId: input.propertyId,
    parcelId: input.parcelId,
    reason: lastReason,
    isMultiParcelStack: input.isMultiParcelStack,
  });
}
