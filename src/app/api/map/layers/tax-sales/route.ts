import type { NextRequest } from 'next/server';
import { handleGetTaxSalesLayer } from '@/lib/map/layer-route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleGetTaxSalesLayer(req);
}
