import type { NextRequest } from 'next/server';
import {
  handleGetSavedProperty,
  handleSaveProperty,
  handleUnsaveProperty,
  handleUpdateSavedProperty,
} from '@/lib/research/route-handlers';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleGetSavedProperty(id);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleSaveProperty(req, id);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleUpdateSavedProperty(req, id);
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleUnsaveProperty(req, id);
}
