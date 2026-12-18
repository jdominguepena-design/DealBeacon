import type { NextRequest } from 'next/server';
import { handleGetUnverified311Layer } from '@/lib/map/layer-route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleGetUnverified311Layer(req);
}
