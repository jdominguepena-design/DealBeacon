'use client';

import { createAuthClient } from 'better-auth/react';

/**
 * Client-side Better Auth helper targeting same-origin `/api/auth/*` endpoints.
 * Uses relative origin so it works cleanly across localhost ports and deployments.
 */
export const authClient = createAuthClient({});
