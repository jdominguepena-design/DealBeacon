import type { NextRequest } from 'next/server';
import {
  handleDeletePropertyNote,
  handleUpdatePropertyNote,
} from '@/lib/research/route-handlers';

export const dynamic = 'force-dynamic';

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; noteId: string }> }
) {
  const { id, noteId } = await params;
  return handleUpdatePropertyNote(req, id, noteId);
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; noteId: string }> }
) {
  const { id, noteId } = await params;
  return handleDeletePropertyNote(req, id, noteId);
}
