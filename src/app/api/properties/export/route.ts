import type { NextRequest } from 'next/server';
import { handleExportPublicProperties } from '@/lib/export/route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleExportPublicProperties(req);
}
