import type { NextRequest } from 'next/server';
import { handleExportSavedProperties } from '@/lib/export/route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleExportSavedProperties(req);
}
