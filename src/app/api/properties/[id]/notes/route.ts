import type { NextRequest } from 'next/server';
import {
  handleCreatePropertyNote,
  handleListPropertyNotes,
} from '@/lib/research/route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleListPropertyNotes(id);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleCreatePropertyNote(req, id);
}
