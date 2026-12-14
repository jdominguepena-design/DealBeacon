import { NextResponse } from 'next/server';
import { toNextJsHandler } from 'better-auth/next-js';
import { getAuth } from '@/lib/auth-server';
import { isPrismaMissingTableError } from '@/lib/repositories/property-repository';

async function dispatchAuth(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  request: Request
): Promise<Response> {
  try {
    const handlers = toNextJsHandler(getAuth());
    return await handlers[method](request);
  } catch (err: unknown) {
    if (isPrismaMissingTableError(err)) {
      return NextResponse.json(
        {
          code: 'MIGRATION_PENDING',
          error:
            'Authentication database tables are not yet migrated on this environment.',
        },
        { status: 503 }
      );
    }
    throw err;
  }
}

export async function GET(request: Request) {
  return dispatchAuth('GET', request);
}

export async function POST(request: Request) {
  return dispatchAuth('POST', request);
}

export async function PATCH(request: Request) {
  return dispatchAuth('PATCH', request);
}

export async function PUT(request: Request) {
  return dispatchAuth('PUT', request);
}

export async function DELETE(request: Request) {
  return dispatchAuth('DELETE', request);
}
