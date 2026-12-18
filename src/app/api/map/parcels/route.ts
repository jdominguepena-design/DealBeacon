import type { NextRequest } from 'next/server';
import { handleGetMapParcels } from '@/lib/map/layer-route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleGetMapParcels(req);
}
