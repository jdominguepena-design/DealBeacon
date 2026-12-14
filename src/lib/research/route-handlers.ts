import type { PrismaClient } from '@prisma/client';
import type { NextRequest } from 'next/server';
import { prisma as defaultPrisma } from '@/lib/db';
import {
  assertSameOriginRequest,
  requireAuthenticatedUser,
  type AuthenticatedUser,
} from '@/lib/auth';
import {
  ALLOWED_NOTE_BODY_KEYS,
  ALLOWED_SAVE_BODY_KEYS,
  ALLOWED_SAVED_LIST_QUERY_PARAMS,
  DEFAULT_SAVED_LIST_PAGE_SIZE,
  MAX_NOTE_BODY_BYTES,
  MAX_SAVE_BODY_BYTES,
  MAX_SAVED_LIST_PAGE_SIZE,
  assertAllowedBodyKeys,
  assertAllowedQueryParams,
  parseLeadStatus,
  parsePositiveIntQueryParam,
  parsePriorityLevel,
  parseSavedListSort,
  validateEntityId,
  validateSavedSearchQuery,
} from '@/lib/research/constants';
import {
  handleResearchApiError,
  parseBoundedJsonObject,
  privateJsonResponse,
} from '@/lib/research/http';
import {
  enforceUserWriteRateLimit,
  type ResearchRateLimitConfig,
} from '@/lib/research/rate-limit';
import {
  createPropertyNoteForUser,
  deletePropertyNoteForUser,
  getSavedPropertyForUser,
  listPropertyNotesForUser,
  listSavedPropertiesForUser,
  savePropertyForUser,
  unsavePropertyForUser,
  updatePropertyNoteForUser,
  updateSavedPropertyForUser,
} from '@/lib/repositories/investor-research-repository';

export interface ResearchRouteDeps {
  db?: PrismaClient;
  requireUser?: () => Promise<AuthenticatedUser>;
  nowMs?: () => number;
  saveRateLimitConfig?: ResearchRateLimitConfig;
  noteRateLimitConfig?: ResearchRateLimitConfig;
}

function resolveDeps(deps?: ResearchRouteDeps) {
  return {
    db: deps?.db ?? defaultPrisma,
    requireUser: deps?.requireUser ?? requireAuthenticatedUser,
    nowMs: deps?.nowMs ?? (() => Date.now()),
    saveRateLimitConfig: deps?.saveRateLimitConfig,
    noteRateLimitConfig: deps?.noteRateLimitConfig,
  };
}

/**
 * GET /api/saved
 */
export async function handleListSavedProperties(
  req: NextRequest | Request,
  deps?: ResearchRouteDeps
) {
  try {
    const { db, requireUser } = resolveDeps(deps);
    const user = await requireUser();

    const url = new URL(req.url);
    assertAllowedQueryParams(url.searchParams, ALLOWED_SAVED_LIST_QUERY_PARAMS);

    const rawStatus = url.searchParams.get('status');
    const rawPriority = url.searchParams.get('priority');
    const rawQuery = url.searchParams.get('q') ?? url.searchParams.get('query');
    const rawSort = url.searchParams.get('sort') ?? url.searchParams.get('sortBy');
    const rawPage = url.searchParams.get('page');
    const rawPageSize = url.searchParams.get('pageSize');

    const status = rawStatus && rawStatus !== 'ALL' ? parseLeadStatus(rawStatus) : undefined;
    const priority =
      rawPriority && rawPriority !== 'ALL' ? parsePriorityLevel(rawPriority) : undefined;
    const sortBy = parseSavedListSort(rawSort);
    const page = parsePositiveIntQueryParam(rawPage, 1, 10_000, 'page');
    const pageSize = parsePositiveIntQueryParam(
      rawPageSize,
      DEFAULT_SAVED_LIST_PAGE_SIZE,
      MAX_SAVED_LIST_PAGE_SIZE,
      'pageSize'
    );
    const query = validateSavedSearchQuery(rawQuery);

    const result = await listSavedPropertiesForUser(
      user.id,
      { status, priority, query, sortBy, page, pageSize },
      db
    );

    return privateJsonResponse(result, { status: 200 });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * GET /api/properties/[id]/save
 */
export async function handleGetSavedProperty(
  propertyId: string,
  deps?: ResearchRouteDeps
) {
  try {
    const { db, requireUser } = resolveDeps(deps);
    const user = await requireUser();
    const validPropertyId = validateEntityId(propertyId, 'property ID');

    const saved = await getSavedPropertyForUser(user.id, validPropertyId, db);
    return privateJsonResponse(
      {
        isSaved: Boolean(saved),
        saved,
      },
      { status: 200 }
    );
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * POST /api/properties/[id]/save
 * Idempotently saves an Omaha-eligible property (or updates status/priority if already saved).
 */
export async function handleSaveProperty(
  req: NextRequest | Request,
  propertyId: string,
  deps?: ResearchRouteDeps
) {
  try {
    assertSameOriginRequest(req);
    const { db, requireUser, nowMs, saveRateLimitConfig } = resolveDeps(deps);
    const user = await requireUser();
    const validPropertyId = validateEntityId(propertyId, 'property ID');

    const body = await parseBoundedJsonObject(req, MAX_SAVE_BODY_BYTES, {
      allowEmpty: true,
    });
    assertAllowedBodyKeys(body, ALLOWED_SAVE_BODY_KEYS);

    const status =
      body.status !== undefined ? parseLeadStatus(body.status) : undefined;
    const priority =
      body.priority !== undefined ? parsePriorityLevel(body.priority) : undefined;

    await enforceUserWriteRateLimit(user.id, 'save', {
      db,
      nowMs: nowMs(),
      config: saveRateLimitConfig,
    });

    const { saved, created } = await savePropertyForUser(
      user.id,
      validPropertyId,
      { status, priority },
      db
    );

    return privateJsonResponse(
      {
        isSaved: true,
        created,
        saved,
      },
      { status: created ? 201 : 200 }
    );
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * PATCH /api/properties/[id]/save
 * Updates lead status and/or priority for an already-saved property.
 */
export async function handleUpdateSavedProperty(
  req: NextRequest | Request,
  propertyId: string,
  deps?: ResearchRouteDeps
) {
  try {
    assertSameOriginRequest(req);
    const { db, requireUser, nowMs, saveRateLimitConfig } = resolveDeps(deps);
    const user = await requireUser();
    const validPropertyId = validateEntityId(propertyId, 'property ID');

    const body = await parseBoundedJsonObject(req, MAX_SAVE_BODY_BYTES, {
      allowEmpty: false,
    });
    assertAllowedBodyKeys(body, ALLOWED_SAVE_BODY_KEYS);

    const status =
      body.status !== undefined ? parseLeadStatus(body.status) : undefined;
    const priority =
      body.priority !== undefined ? parsePriorityLevel(body.priority) : undefined;

    await enforceUserWriteRateLimit(user.id, 'save', {
      db,
      nowMs: nowMs(),
      config: saveRateLimitConfig,
    });

    const saved = await updateSavedPropertyForUser(
      user.id,
      validPropertyId,
      { status, priority },
      db
    );

    return privateJsonResponse(
      {
        isSaved: true,
        saved,
      },
      { status: 200 }
    );
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * DELETE /api/properties/[id]/save
 * Idempotently unsaves a property while preserving all private PropertyNote records.
 */
export async function handleUnsaveProperty(
  req: NextRequest | Request,
  propertyId: string,
  deps?: ResearchRouteDeps
) {
  try {
    assertSameOriginRequest(req);
    const { db, requireUser, nowMs, saveRateLimitConfig } = resolveDeps(deps);
    const user = await requireUser();
    const validPropertyId = validateEntityId(propertyId, 'property ID');

    await enforceUserWriteRateLimit(user.id, 'save', {
      db,
      nowMs: nowMs(),
      config: saveRateLimitConfig,
    });

    const result = await unsavePropertyForUser(user.id, validPropertyId, db);
    return privateJsonResponse(result, { status: 200 });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * GET /api/properties/[id]/notes
 */
export async function handleListPropertyNotes(
  propertyId: string,
  deps?: ResearchRouteDeps
) {
  try {
    const { db, requireUser } = resolveDeps(deps);
    const user = await requireUser();
    const validPropertyId = validateEntityId(propertyId, 'property ID');

    const notes = await listPropertyNotesForUser(user.id, validPropertyId, db);
    return privateJsonResponse({ notes }, { status: 200 });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * POST /api/properties/[id]/notes
 */
export async function handleCreatePropertyNote(
  req: NextRequest | Request,
  propertyId: string,
  deps?: ResearchRouteDeps
) {
  try {
    assertSameOriginRequest(req);
    const { db, requireUser, nowMs, noteRateLimitConfig } = resolveDeps(deps);
    const user = await requireUser();
    const validPropertyId = validateEntityId(propertyId, 'property ID');

    const body = await parseBoundedJsonObject(req, MAX_NOTE_BODY_BYTES, {
      allowEmpty: false,
    });
    assertAllowedBodyKeys(body, ALLOWED_NOTE_BODY_KEYS);

    await enforceUserWriteRateLimit(user.id, 'note', {
      db,
      nowMs: nowMs(),
      config: noteRateLimitConfig,
    });

    const note = await createPropertyNoteForUser(
      user.id,
      validPropertyId,
      body.content,
      db
    );

    return privateJsonResponse({ note }, { status: 201 });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * PATCH /api/properties/[id]/notes/[noteId]
 */
export async function handleUpdatePropertyNote(
  req: NextRequest | Request,
  propertyId: string,
  noteId: string,
  deps?: ResearchRouteDeps
) {
  try {
    assertSameOriginRequest(req);
    const { db, requireUser, nowMs, noteRateLimitConfig } = resolveDeps(deps);
    const user = await requireUser();
    const validPropertyId = validateEntityId(propertyId, 'property ID');
    const validNoteId = validateEntityId(noteId, 'note ID');

    const body = await parseBoundedJsonObject(req, MAX_NOTE_BODY_BYTES, {
      allowEmpty: false,
    });
    assertAllowedBodyKeys(body, ALLOWED_NOTE_BODY_KEYS);

    await enforceUserWriteRateLimit(user.id, 'note', {
      db,
      nowMs: nowMs(),
      config: noteRateLimitConfig,
    });

    const note = await updatePropertyNoteForUser(
      user.id,
      validPropertyId,
      validNoteId,
      body.content,
      db
    );

    return privateJsonResponse({ note }, { status: 200 });
  } catch (err) {
    return handleResearchApiError(err);
  }
}

/**
 * DELETE /api/properties/[id]/notes/[noteId]
 */
export async function handleDeletePropertyNote(
  req: NextRequest | Request,
  propertyId: string,
  noteId: string,
  deps?: ResearchRouteDeps
) {
  try {
    assertSameOriginRequest(req);
    const { db, requireUser, nowMs, noteRateLimitConfig } = resolveDeps(deps);
    const user = await requireUser();
    const validPropertyId = validateEntityId(propertyId, 'property ID');
    const validNoteId = validateEntityId(noteId, 'note ID');

    await enforceUserWriteRateLimit(user.id, 'note', {
      db,
      nowMs: nowMs(),
      config: noteRateLimitConfig,
    });

    const result = await deletePropertyNoteForUser(
      user.id,
      validPropertyId,
      validNoteId,
      db
    );

    return privateJsonResponse(result, { status: 200 });
  } catch (err) {
    return handleResearchApiError(err);
  }
}
