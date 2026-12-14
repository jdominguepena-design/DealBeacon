import { NextResponse } from 'next/server';
import {
  getOptionalSessionUser,
  UnauthenticatedError,
} from '@/lib/auth';
import { isEmailDeliveryConfigured } from '@/lib/auth-server';

export const dynamic = 'force-dynamic';

/**
 * Verified server-side session inspection endpoint.
 * - Returns HTTP 401 UNAUTHENTICATED when no valid session exists (never falls back to demo user).
 * - Returns only safe user metadata (never password hashes, session tokens, or verification secrets).
 */
export async function GET() {
  try {
    const user = await getOptionalSessionUser();
    if (!user) {
      return NextResponse.json(
        {
          authenticated: false,
          code: 'UNAUTHENTICATED',
          error: 'Authentication required.',
        },
        { status: 401 }
      );
    }

    return NextResponse.json(
      {
        authenticated: true,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          emailVerified: user.emailVerified,
        },
        emailDeliveryConfigured: isEmailDeliveryConfigured(),
      },
      { status: 200 }
    );
  } catch (err: unknown) {
    if (err instanceof UnauthenticatedError) {
      return NextResponse.json(
        {
          authenticated: false,
          code: err.code,
          error: err.message,
        },
        { status: 401 }
      );
    }
    return NextResponse.json(
      {
        authenticated: false,
        code: 'AUTH_ERROR',
        error: 'Unable to verify authentication state.',
      },
      { status: 500 }
    );
  }
}
