import type { NextRequest } from 'next/server';
import { handleGetMapProperties } from '@/lib/map/route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleGetMapProperties(req);
}
