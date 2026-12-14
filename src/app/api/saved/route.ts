import type { NextRequest } from 'next/server';
import { handleListSavedProperties } from '@/lib/research/route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleListSavedProperties(req);
}
