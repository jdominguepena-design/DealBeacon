/**
 * Pure visual encoding definitions and GeoJSON feature builders for
 * DealBeacon's Stage 20b.5 Interactive Property Map Explorer.
 *
 * Every Opportunity Scoring Engine v2 state uses BOTH high-contrast color
 * AND a distinct geometric shape + text label (never color-only).
 */

import type {
  MapClusterDTO,
  MapCoordinateStackDTO,
  MapPropertyPointDTO,
  MapScoreState,
} from './types';

export interface ScoreMarkerStyleSpec {
  state: MapScoreState;
  label: string;
  shortLabel: string;
  scoreRangeText: string;
  description: string;
  shape: 'circle-bold' | 'rounded-square' | 'hexagon' | 'circle-compact' | 'diamond-hollow' | 'circle-dashed';
  iconId: string;
  fillColor: string;
  strokeColor: string;
  textColor: string;
  badgeClass: string;
}

export const SCORE_MARKER_SPECS: Readonly<Record<MapScoreState, ScoreMarkerStyleSpec>> = {
  HIGH: {
    state: 'HIGH',
    label: 'High Signals',
    shortLabel: 'High',
    scoreRangeText: '50–100',
    description: 'Multiple strong public-record distress signals',
    shape: 'circle-bold',
    iconId: 'db-marker-high',
    fillColor: '#B91C1C',
    strokeColor: '#FFFFFF',
    textColor: '#FFFFFF',
    badgeClass: 'bg-red-700 text-white border-red-800',
  },
  MODERATE: {
    state: 'MODERATE',
    label: 'Moderate Signals',
    shortLabel: 'Moderate',
    scoreRangeText: '30–49',
    description: 'Notable verified public-record signal cluster',
    shape: 'rounded-square',
    iconId: 'db-marker-moderate',
    fillColor: '#C2410C',
    strokeColor: '#FFFFFF',
    textColor: '#FFFFFF',
    badgeClass: 'bg-orange-700 text-white border-orange-800',
  },
  MILD: {
    state: 'MILD',
    label: 'Mild Signals',
    shortLabel: 'Mild',
    scoreRangeText: '15–29',
    description: 'Early or secondary public-record signal indicators',
    shape: 'hexagon',
    iconId: 'db-marker-mild',
    fillColor: '#A16207',
    strokeColor: '#FFFFFF',
    textColor: '#FFFFFF',
    badgeClass: 'bg-amber-700 text-white border-amber-800',
  },
  LOW: {
    state: 'LOW',
    label: 'Low / Context Only',
    shortLabel: 'Low',
    scoreRangeText: '0–14',
    description: 'Eligible parcel with low or zero distress signals (including 0/100)',
    shape: 'circle-compact',
    iconId: 'db-marker-low',
    fillColor: '#334155',
    strokeColor: '#FFFFFF',
    textColor: '#FFFFFF',
    badgeClass: 'bg-slate-700 text-white border-slate-800',
  },
  NOT_RANKED: {
    state: 'NOT_RANKED',
    label: 'Not Ranked',
    shortLabel: 'NR',
    scoreRangeText: 'Excluded',
    description: 'Public, exempt, or utility parcel excluded from investor rankings',
    shape: 'diamond-hollow',
    iconId: 'db-marker-not-ranked',
    fillColor: '#F1F5F9',
    strokeColor: '#475569',
    textColor: '#334155',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-400',
  },
  UNAVAILABLE: {
    state: 'UNAVAILABLE',
    label: 'Score Unavailable',
    shortLabel: '—',
    scoreRangeText: 'Unscored',
    description: 'No valid v2 persisted score available (fail-closed, never shown as 0)',
    shape: 'circle-dashed',
    iconId: 'db-marker-unavailable',
    fillColor: '#FFFFFF',
    strokeColor: '#64748B',
    textColor: '#475569',
    badgeClass: 'bg-white text-slate-600 border-slate-300 border-dashed',
  },
} as const;

export const SCORE_LEGEND_ORDER: ReadonlyArray<MapScoreState> = [
  'HIGH',
  'MODERATE',
  'MILD',
  'LOW',
  'NOT_RANKED',
  'UNAVAILABLE',
] as const;

export function formatMarkerLabel(
  scoreState: MapScoreState,
  opportunityScore: number | null
): string {
  if (scoreState === 'NOT_RANKED') return 'NR';
  if (scoreState === 'UNAVAILABLE' || opportunityScore === null) return '—';
  return String(opportunityScore);
}

export interface ClusterGeoJsonFeature {
  type: 'Feature';
  geometry: {
    type: 'Point';
    coordinates: [number, number];
  };
  properties: {
    clusterId: string;
    count: number;
    countLabel: string;
    highCount: number;
    moderateCount: number;
    mildCount: number;
    otherCount: number;
    maxOpportunityScore: number;
    hasHigh: boolean;
    hasModerate: boolean;
    hasMild: boolean;
    west: number;
    south: number;
    east: number;
    north: number;
  };
}

export function formatCompactClusterCount(count: number): string {
  if (count >= 10_000) return `${(count / 1000).toFixed(0)}k`;
  if (count >= 1_000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

export function buildClustersGeoJson(clusters: MapClusterDTO[]): {
  type: 'FeatureCollection';
  features: ClusterGeoJsonFeature[];
} {
  return {
    type: 'FeatureCollection',
    features: clusters.map((c) => ({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [c.centroidLon, c.centroidLat],
      },
      properties: {
        clusterId: c.clusterId,
        count: c.count,
        countLabel: formatCompactClusterCount(c.count),
        highCount: c.highCount,
        moderateCount: c.moderateCount,
        mildCount: c.mildCount,
        otherCount: c.otherCount,
        maxOpportunityScore: c.maxOpportunityScore ?? -1,
        hasHigh: c.highCount > 0,
        hasModerate: c.moderateCount > 0,
        hasMild: c.mildCount > 0,
        west: c.bounds.west,
        south: c.bounds.south,
        east: c.bounds.east,
        north: c.bounds.north,
      },
    })),
  };
}

export interface PointGeoJsonFeature {
  type: 'Feature';
  geometry: {
    type: 'Point';
    coordinates: [number, number];
  };
  properties: {
    id: string;
    parcelId: string;
    address: string;
    coordinateKey: string;
    scoreState: MapScoreState;
    iconId: string;
    label: string;
    textColor: string;
    opportunityScore: number;
    isSelected: boolean;
    isHovered: boolean;
  };
}

export interface StackGeoJsonFeature {
  type: 'Feature';
  geometry: {
    type: 'Point';
    coordinates: [number, number];
  };
  properties: {
    coordinateKey: string;
    representativeId: string;
    primaryAddress: string;
    totalCount: number;
    label: string;
    highestScoreState: MapScoreState;
    accentColor: string;
    isSelected: boolean;
    isHovered: boolean;
  };
}

/**
 * Separates single-parcel markers from stacked multi-unit coordinates so stacked
 * buildings (e.g., 405 condo parcels at 604 S 22 ST) render as one crisp parcel-count
 * badge without overlapping pins or fabricated coordinate offsets.
 */
export function buildPointsAndStacksGeoJson(
  points: MapPropertyPointDTO[],
  stacks: MapCoordinateStackDTO[],
  selection: {
    selectedPropertyId?: string | null;
    selectedCoordinateKey?: string | null;
    hoveredPropertyId?: string | null;
    hoveredCoordinateKey?: string | null;
  }
): {
  singlePoints: { type: 'FeatureCollection'; features: PointGeoJsonFeature[] };
  stackMarkers: { type: 'FeatureCollection'; features: StackGeoJsonFeature[] };
} {
  const stackedCoordKeys = new Set(stacks.map((s) => s.coordinateKey));

  const pointFeatures: PointGeoJsonFeature[] = [];
  for (const p of points) {
    if (stackedCoordKeys.has(p.coordinateKey) || p.stackCount >= 2) continue;
    const spec = SCORE_MARKER_SPECS[p.scoreState];
    pointFeatures.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [p.longitude, p.latitude],
      },
      properties: {
        id: p.id,
        parcelId: p.parcelId,
        address: p.address,
        coordinateKey: p.coordinateKey,
        scoreState: p.scoreState,
        iconId: spec.iconId,
        label: formatMarkerLabel(p.scoreState, p.opportunityScore),
        textColor: spec.textColor,
        opportunityScore: p.opportunityScore ?? -1,
        isSelected: selection.selectedPropertyId === p.id,
        isHovered: selection.hoveredPropertyId === p.id,
      },
    });
  }

  const stackFeatures: StackGeoJsonFeature[] = stacks.map((s) => {
    const spec = SCORE_MARKER_SPECS[s.highestScoreState];
    const isSelected =
      selection.selectedCoordinateKey === s.coordinateKey ||
      Boolean(
        selection.selectedPropertyId &&
          s.samplePropertyIds.includes(selection.selectedPropertyId)
      );
    const isHovered =
      selection.hoveredCoordinateKey === s.coordinateKey ||
      Boolean(
        selection.hoveredPropertyId &&
          s.samplePropertyIds.includes(selection.hoveredPropertyId)
      );

    return {
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [s.longitude, s.latitude],
      },
      properties: {
        coordinateKey: s.coordinateKey,
        representativeId: s.samplePropertyIds[0] ?? '',
        primaryAddress: s.primaryAddress,
        totalCount: s.totalCount,
        label: `×${s.totalCount}`,
        highestScoreState: s.highestScoreState,
        accentColor: spec.fillColor,
        isSelected,
        isHovered,
      },
    };
  });

  return {
    singlePoints: { type: 'FeatureCollection', features: pointFeatures },
    stackMarkers: { type: 'FeatureCollection', features: stackFeatures },
  };
}
