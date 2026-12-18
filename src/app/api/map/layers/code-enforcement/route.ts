import type { NextRequest } from 'next/server';
import { handleGetCodeEnforcementLayer } from '@/lib/map/layer-route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleGetCodeEnforcementLayer(req);
}
