import { NextResponse, type NextRequest } from 'next/server';
import { prisma as defaultPrisma } from '@/lib/db';
import { handleResearchApiError } from '@/lib/research/http';
import {
  parseCodeEnforcementLayerQuery,
  parseMapParcelsQuery,
  parseTaxSalesLayerQuery,
  parseUnverified311LayerQuery,
} from '@/lib/map/validation';
import {
  queryCodeEnforcementMapLayer,
  queryMapParcelPolygons,
  queryTaxSalesMapLayer,
  queryUnverified311MapLayer,
} from '@/lib/repositories/map-layers-repository';
import {
  enforcePublicMapRateLimit,
  PUBLIC_MAP_HEADERS,
  type MapRouteDeps,
} from '@/lib/map/route-handlers';
import { MAP_LAYER_RATE_LIMIT } from '@/lib/map/rate-limit';

export async function handleGetMapParcels(
  req: NextRequest | Request,
  deps?: MapRouteDeps
): Promise<NextResponse> {
  try {
    const limited = enforcePublicMapRateLimit(req, MAP_LAYER_RATE_LIMIT, deps);
    if (limited) return limited;

    const db = deps?.db ?? defaultPrisma;
    const url = new URL(req.url);
    const parsed = parseMapParcelsQuery(url.searchParams, {
      referenceDateIso: deps?.referenceDateIso,
    });
    const data = await queryMapParcelPolygons(parsed, db);
    return NextResponse.json(data, { status: 200, headers: PUBLIC_MAP_HEADERS });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

export async function handleGetCodeEnforcementLayer(
  req: NextRequest | Request,
  deps?: MapRouteDeps
): Promise<NextResponse> {
  try {
    const limited = enforcePublicMapRateLimit(req, MAP_LAYER_RATE_LIMIT, deps);
    if (limited) return limited;

    const db = deps?.db ?? defaultPrisma;
    const url = new URL(req.url);
    const parsed = parseCodeEnforcementLayerQuery(url.searchParams);
    const data = await queryCodeEnforcementMapLayer(parsed, db);
    return NextResponse.json(data, { status: 200, headers: PUBLIC_MAP_HEADERS });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

export async function handleGetUnverified311Layer(
  req: NextRequest | Request,
  deps?: MapRouteDeps
): Promise<NextResponse> {
  try {
    const limited = enforcePublicMapRateLimit(req, MAP_LAYER_RATE_LIMIT, deps);
    if (limited) return limited;

    const db = deps?.db ?? defaultPrisma;
    const url = new URL(req.url);
    const parsed = parseUnverified311LayerQuery(url.searchParams);
    const data = await queryUnverified311MapLayer(parsed, db);
    return NextResponse.json(data, { status: 200, headers: PUBLIC_MAP_HEADERS });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

export async function handleGetTaxSalesLayer(
  req: NextRequest | Request,
  deps?: MapRouteDeps
): Promise<NextResponse> {
  try {
    const limited = enforcePublicMapRateLimit(req, MAP_LAYER_RATE_LIMIT, deps);
    if (limited) return limited;

    const db = deps?.db ?? defaultPrisma;
    const url = new URL(req.url);
    const parsed = parseTaxSalesLayerQuery(url.searchParams);
    const data = await queryTaxSalesMapLayer(parsed, db);
    return NextResponse.json(data, { status: 200, headers: PUBLIC_MAP_HEADERS });
  } catch (err) {
    return handleResearchApiError(err);
  }
}
