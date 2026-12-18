import React from 'react';
import type { Metadata } from 'next';
import { prisma } from '@/lib/db';
import { getOptionalSessionUser } from '@/lib/auth';
import {
  resolveBasemapProviderConfig,
  resolveDogisAerialOverlayConfig,
} from '@/lib/map/basemap-config';
import type { MapExplorerUrlState } from '@/lib/map/url-state';
import { MapExplorerShell } from '@/components/map/MapExplorerShell';
import type { LeadStatus, PriorityLevel } from '@/types';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Omaha Property Map Explorer | DealBeacon',
  description:
    'Interactive Omaha, Nebraska public-record property map explorer with Opportunity Scoring Engine v2 signals, clustering, and parcel previews.',
};

interface MapPageProps {
  searchParams: Promise<MapExplorerUrlState>;
}

export default async function MapPage({ searchParams }: MapPageProps) {
  const params = await searchParams;
  const basemapConfig = resolveBasemapProviderConfig();
  const aerialConfig = resolveDogisAerialOverlayConfig();
  const sessionUser = await getOptionalSessionUser();

  // For authenticated users ONLY, load their bounded (<= 500) saved-property status map
  // server-side so QuickSaveButton renders accurately with zero private API calls during map panning.
  // Anonymous visitors trigger 0 private queries; `/api/map/*` remains strictly public-data-only.
  const initialSavedMap: Record<
    string,
    { status: LeadStatus; priority: PriorityLevel }
  > = {};

  if (sessionUser) {
    try {
      const savedRows = await prisma.savedProperty.findMany({
        where: { userId: sessionUser.id },
        take: 500,
        select: {
          propertyId: true,
          status: true,
          priority: true,
        },
      });
      for (const row of savedRows) {
        initialSavedMap[row.propertyId] = {
          status: row.status as LeadStatus,
          priority: row.priority as PriorityLevel,
        };
      }
    } catch (err) {
      console.error('Failed to preload user saved map for /map:', err);
    }
  }

  return (
    <MapExplorerShell
      initialUrlState={params}
      basemapConfig={basemapConfig}
      aerialConfig={aerialConfig}
      isAuthenticated={Boolean(sessionUser)}
      initialSavedMap={initialSavedMap}
    />
  );
}
