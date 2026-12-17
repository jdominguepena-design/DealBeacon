import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '@/lib/db';
import { INVESTOR_ELIGIBLE_WHERE } from '@/lib/geo/eligibility';
import type { LeadStatus, PriorityLevel } from '@/types';
import {
  DEFAULT_SAVED_LIST_PAGE_SIZE,
  LEAD_STATUS_VALUES,
  MAX_NOTES_PER_PROPERTY_PER_USER,
  MAX_SAVED_LIST_PAGE_SIZE,
  MAX_SAVED_PROPERTIES_PER_USER,
  ResearchLimitReachedError,
  ResearchNotFoundError,
  ResearchValidationError,
  type SavedListSortOption,
  validateEntityId,
  validateNoteContent,
} from '@/lib/research/constants';
import { isPrismaMissingTableError } from '@/lib/repositories/property-repository';
import {
  hydratePersistedScoreV2,
  type HydratedPropertyScoreV2,
} from '@/lib/scoring/v2';

export interface PrivateSavedPropertyRecord {
  id: string;
  propertyId: string;
  status: LeadStatus;
  priority: PriorityLevel;
  createdAt: string;
  updatedAt: string;
}

export interface PrivatePropertyNoteRecord {
  id: string;
  propertyId: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface SavedPropertyListItem {
  id: string;
  propertyId: string;
  status: LeadStatus;
  priority: PriorityLevel;
  createdAt: string;
  updatedAt: string;
  noteCount: number;
  latestNotePreview: string | null;
  property: {
    id: string;
    parcelId: string;
    address: string;
    hasAuthoritativeAddress: boolean;
    city: string;
    state: string;
    zip: string;
    propertyType: string;
    yearBuilt: number | null;
    squareFeet: number | null;
    ownerName: string | null;
    assessment: {
      totalAssessedValue: number | null;
      assessmentYear: number | null;
      valuationState: 'ASSESSED_POSITIVE' | 'ZERO_ASSESSED_OR_EXEMPT' | 'UNAVAILABLE' | 'UNMATCHED';
    };
    opportunityScoreSummary?: HydratedPropertyScoreV2;
  };
}

export interface SavedPropertiesListResult {
  items: SavedPropertyListItem[];
  meta: {
    page: number;
    pageSize: number;
    totalRecords: number;
    totalPages: number;
    hasPreviousPage: boolean;
    hasNextPage: boolean;
  };
  statusCounts: Record<LeadStatus, number>;
  totalSavedCount: number;
}

export interface ListSavedPropertiesFilters {
  status?: LeadStatus;
  priority?: PriorityLevel;
  query?: string;
  sortBy?: SavedListSortOption;
  page?: number;
  pageSize?: number;
}

type PrismaTx = Prisma.TransactionClient | PrismaClient;

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2002'
  );
}

function toSavedRecord(row: {
  id: string;
  propertyId: string;
  status: string;
  priority: string;
  createdAt: Date;
  updatedAt: Date;
}): PrivateSavedPropertyRecord {
  return {
    id: row.id,
    propertyId: row.propertyId,
    status: row.status as LeadStatus,
    priority: row.priority as PriorityLevel,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toNoteRecord(row: {
  id: string;
  propertyId: string;
  content: string;
  createdAt: Date;
  updatedAt: Date;
}): PrivatePropertyNoteRecord {
  return {
    id: row.id,
    propertyId: row.propertyId,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const SAVED_CAP_LOCK_NAMESPACE = 'dealbeacon:saved-cap';
const NOTE_CAP_LOCK_NAMESPACE = 'dealbeacon:note-cap';

/**
 * Acquires a deterministic, transaction-scoped PostgreSQL advisory lock using the
 * two-integer `pg_advisory_xact_lock(int4, int4)` overload (64-bit namespaced key space).
 *
 * Uses `$queryRaw` wrapping the void-returning function inside a `FROM` subquery so
 * Prisma receives a clean integer column (`locked: 1`) instead of PostgreSQL's `void` type.
 * Automatically released when the enclosing transaction commits or rolls back.
 */
async function acquireTransactionAdvisoryLock(
  tx: PrismaTx,
  namespace: string,
  entityKey: string
): Promise<void> {
  await tx.$queryRaw<Array<{ locked: number }>>`
    SELECT 1 AS locked
    FROM (
      SELECT pg_advisory_xact_lock(hashtext(${namespace}), hashtext(${entityKey}))
    ) AS _advisory_lock
  `;
}

/**
 * Verifies a property exists in the canonical database AND passes strict
 * Omaha-only investor eligibility (`INSIDE_OMAHA`). Fails closed with 404.
 */
async function assertCanonicalOmahaProperty(
  tx: PrismaTx,
  propertyId: string
): Promise<void> {
  const prop = await tx.property.findFirst({
    where: {
      id: propertyId,
      ...INVESTOR_ELIGIBLE_WHERE,
    },
    select: { id: true },
  });

  if (!prop) {
    throw new ResearchNotFoundError('Property not found.');
  }
}

export async function getSavedPropertyForUser(
  userId: string,
  rawPropertyId: string,
  db: PrismaClient = defaultPrisma
): Promise<PrivateSavedPropertyRecord | null> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const propertyId = validateEntityId(rawPropertyId, 'property ID');

  await assertCanonicalOmahaProperty(db, propertyId);

  const existing = await db.savedProperty.findUnique({
    where: {
      userId_propertyId: {
        userId: safeUserId,
        propertyId,
      },
    },
  });

  return existing ? toSavedRecord(existing) : null;
}

/**
 * Idempotently saves an Omaha-eligible property for the authenticated user,
 * optionally applying status/priority updates. Safe against concurrent duplicate
 * POST requests via the database unique constraint `(userId, propertyId)`.
 */
export async function savePropertyForUser(
  userId: string,
  rawPropertyId: string,
  input: {
    status?: LeadStatus;
    priority?: PriorityLevel;
  } = {},
  db: PrismaClient = defaultPrisma
): Promise<{ saved: PrivateSavedPropertyRecord; created: boolean }> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const propertyId = validateEntityId(rawPropertyId, 'property ID');

  try {
    return await db.$transaction(async (tx) => {
      await assertCanonicalOmahaProperty(tx, propertyId);

      // Serialize per-user cap check & creation deterministically across concurrent requests
      await acquireTransactionAdvisoryLock(tx, SAVED_CAP_LOCK_NAMESPACE, safeUserId);

      const existing = await tx.savedProperty.findUnique({
        where: {
          userId_propertyId: {
            userId: safeUserId,
            propertyId,
          },
        },
      });

      if (existing) {
        const updateData: { status?: LeadStatus; priority?: PriorityLevel } = {};
        if (input.status !== undefined) updateData.status = input.status;
        if (input.priority !== undefined) updateData.priority = input.priority;

        if (Object.keys(updateData).length === 0) {
          return { saved: toSavedRecord(existing), created: false };
        }

        const updated = await tx.savedProperty.update({
          where: {
            userId_propertyId: {
              userId: safeUserId,
              propertyId,
            },
          },
          data: updateData,
        });
        return { saved: toSavedRecord(updated), created: false };
      }

      const currentCount = await tx.savedProperty.count({
        where: { userId: safeUserId },
      });
      if (currentCount >= MAX_SAVED_PROPERTIES_PER_USER) {
        throw new ResearchLimitReachedError(
          `Saved property limit reached (${MAX_SAVED_PROPERTIES_PER_USER} properties per account).`
        );
      }

      const created = await tx.savedProperty.create({
        data: {
          userId: safeUserId,
          propertyId,
          status: input.status ?? 'NEW',
          priority: input.priority ?? 'NORMAL',
        },
      });

      return { saved: toSavedRecord(created), created: true };
    });
  } catch (err) {
    // Handle concurrent duplicate save race on @@unique([userId, propertyId]) idempotently
    if (isUniqueConstraintError(err)) {
      const winner = await db.savedProperty.findUnique({
        where: {
          userId_propertyId: {
            userId: safeUserId,
            propertyId,
          },
        },
      });
      if (winner) {
        const updateData: { status?: LeadStatus; priority?: PriorityLevel } = {};
        if (input.status !== undefined) updateData.status = input.status;
        if (input.priority !== undefined) updateData.priority = input.priority;

        if (Object.keys(updateData).length === 0) {
          return { saved: toSavedRecord(winner), created: false };
        }
        const updated = await db.savedProperty.update({
          where: {
            userId_propertyId: {
              userId: safeUserId,
              propertyId,
            },
          },
          data: updateData,
        });
        return { saved: toSavedRecord(updated), created: false };
      }
    }
    throw err;
  }
}

export async function updateSavedPropertyForUser(
  userId: string,
  rawPropertyId: string,
  input: {
    status?: LeadStatus;
    priority?: PriorityLevel;
  },
  db: PrismaClient = defaultPrisma
): Promise<PrivateSavedPropertyRecord> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const propertyId = validateEntityId(rawPropertyId, 'property ID');

  const updateData: { status?: LeadStatus; priority?: PriorityLevel } = {};
  if (input.status !== undefined) updateData.status = input.status;
  if (input.priority !== undefined) updateData.priority = input.priority;

  if (Object.keys(updateData).length === 0) {
    throw new ResearchValidationError(
      'At least one field (status or priority) must be provided.'
    );
  }

  return db.$transaction(async (tx) => {
    await assertCanonicalOmahaProperty(tx, propertyId);

    const updated = await tx.savedProperty.updateMany({
      where: {
        userId: safeUserId,
        propertyId,
      },
      data: updateData,
    });

    if (updated.count === 0) {
      throw new ResearchNotFoundError('Saved property not found.');
    }

    const refreshed = await tx.savedProperty.findUnique({
      where: {
        userId_propertyId: {
          userId: safeUserId,
          propertyId,
        },
      },
    });

    if (!refreshed) {
      throw new ResearchNotFoundError('Saved property not found.');
    }

    return toSavedRecord(refreshed);
  });
}

/**
 * Idempotently removes a SavedProperty bookmark for the authenticated user.
 * Product requirement: NEVER deletes or modifies PropertyNote records.
 */
export async function unsavePropertyForUser(
  userId: string,
  rawPropertyId: string,
  db: PrismaClient = defaultPrisma
): Promise<{ isSaved: false; removed: boolean }> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const propertyId = validateEntityId(rawPropertyId, 'property ID');

  await assertCanonicalOmahaProperty(db, propertyId);

  const deleted = await db.savedProperty.deleteMany({
    where: {
      userId: safeUserId,
      propertyId,
    },
  });

  return {
    isSaved: false,
    removed: deleted.count > 0,
  };
}

export async function listPropertyNotesForUser(
  userId: string,
  rawPropertyId: string,
  db: PrismaClient = defaultPrisma
): Promise<PrivatePropertyNoteRecord[]> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const propertyId = validateEntityId(rawPropertyId, 'property ID');

  await assertCanonicalOmahaProperty(db, propertyId);

  const notes = await db.propertyNote.findMany({
    where: {
      userId: safeUserId,
      propertyId,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });

  return notes.map(toNoteRecord);
}

export async function createPropertyNoteForUser(
  userId: string,
  rawPropertyId: string,
  rawContent: unknown,
  db: PrismaClient = defaultPrisma
): Promise<PrivatePropertyNoteRecord> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const propertyId = validateEntityId(rawPropertyId, 'property ID');
  const content = validateNoteContent(rawContent);

  return db.$transaction(async (tx) => {
    await assertCanonicalOmahaProperty(tx, propertyId);

    // Serialize per-user per-property note cap check & creation across concurrent requests
    await acquireTransactionAdvisoryLock(
      tx,
      NOTE_CAP_LOCK_NAMESPACE,
      `${safeUserId}:${propertyId}`
    );

    const existingCount = await tx.propertyNote.count({
      where: {
        userId: safeUserId,
        propertyId,
      },
    });
    if (existingCount >= MAX_NOTES_PER_PROPERTY_PER_USER) {
      throw new ResearchLimitReachedError(
        `Note limit reached (${MAX_NOTES_PER_PROPERTY_PER_USER} private notes per property).`
      );
    }

    const created = await tx.propertyNote.create({
      data: {
        userId: safeUserId,
        propertyId,
        content,
      },
    });

    return toNoteRecord(created);
  });
}

export async function updatePropertyNoteForUser(
  userId: string,
  rawPropertyId: string,
  rawNoteId: string,
  rawContent: unknown,
  db: PrismaClient = defaultPrisma
): Promise<PrivatePropertyNoteRecord> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const propertyId = validateEntityId(rawPropertyId, 'property ID');
  const noteId = validateEntityId(rawNoteId, 'note ID');
  const content = validateNoteContent(rawContent);

  return db.$transaction(async (tx) => {
    await assertCanonicalOmahaProperty(tx, propertyId);

    // Atomic anti-IDOR ownership filter inside WHERE clause
    const updated = await tx.propertyNote.updateMany({
      where: {
        id: noteId,
        propertyId,
        userId: safeUserId,
      },
      data: {
        content,
      },
    });

    if (updated.count === 0) {
      throw new ResearchNotFoundError('Note not found.');
    }

    const refreshed = await tx.propertyNote.findFirst({
      where: {
        id: noteId,
        propertyId,
        userId: safeUserId,
      },
    });

    if (!refreshed) {
      throw new ResearchNotFoundError('Note not found.');
    }

    return toNoteRecord(refreshed);
  });
}

export async function deletePropertyNoteForUser(
  userId: string,
  rawPropertyId: string,
  rawNoteId: string,
  db: PrismaClient = defaultPrisma
): Promise<{ deleted: true; id: string }> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const propertyId = validateEntityId(rawPropertyId, 'property ID');
  const noteId = validateEntityId(rawNoteId, 'note ID');

  return db.$transaction(async (tx) => {
    await assertCanonicalOmahaProperty(tx, propertyId);

    // Atomic anti-IDOR ownership filter inside WHERE clause
    const deleted = await tx.propertyNote.deleteMany({
      where: {
        id: noteId,
        propertyId,
        userId: safeUserId,
      },
    });

    if (deleted.count === 0) {
      throw new ResearchNotFoundError('Note not found.');
    }

    return { deleted: true, id: noteId };
  });
}

/**
 * Single-query batch lookup of saved statuses for a page of property IDs.
 * Designed for authenticated directory views without N+1 queries.
 */
export async function getSavedStatusMapForProperties(
  userId: string,
  propertyIds: string[],
  db: PrismaClient = defaultPrisma
): Promise<Record<string, { status: LeadStatus; priority: PriorityLevel }>> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const uniqueIds = Array.from(new Set(propertyIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return {};
  }

  const rows = await db.savedProperty.findMany({
    where: {
      userId: safeUserId,
      propertyId: { in: uniqueIds },
    },
    select: {
      propertyId: true,
      status: true,
      priority: true,
    },
  });

  const result: Record<string, { status: LeadStatus; priority: PriorityLevel }> = {};
  for (const r of rows) {
    result[r.propertyId] = {
      status: r.status as LeadStatus,
      priority: r.priority as PriorityLevel,
    };
  }
  return result;
}

function createEmptyStatusCounts(): Record<LeadStatus, number> {
  const counts = {} as Record<LeadStatus, number>;
  for (const s of LEAD_STATUS_VALUES) {
    counts[s] = 0;
  }
  return counts;
}

function classifyAssessmentSnapshot(snap?: {
  totalAssessedValue: number | null;
  assessmentYear: number | null;
  valuationState?: string | null;
} | null): SavedPropertyListItem['property']['assessment'] {
  if (!snap) {
    return {
      totalAssessedValue: null,
      assessmentYear: null,
      valuationState: 'UNMATCHED',
    };
  }
  if (snap.valuationState === 'ZERO_ASSESSED_OR_EXEMPT' || snap.totalAssessedValue === 0) {
    return {
      totalAssessedValue: 0,
      assessmentYear: snap.assessmentYear ?? null,
      valuationState: 'ZERO_ASSESSED_OR_EXEMPT',
    };
  }
  if (snap.totalAssessedValue !== null && snap.totalAssessedValue > 0) {
    return {
      totalAssessedValue: snap.totalAssessedValue,
      assessmentYear: snap.assessmentYear ?? null,
      valuationState: 'ASSESSED_POSITIVE',
    };
  }
  return {
    totalAssessedValue: null,
    assessmentYear: snap.assessmentYear ?? null,
    valuationState: 'UNAVAILABLE',
  };
}

/**
 * Lists the authenticated user's saved Omaha-eligible properties with optional
 * status, priority, search, sort, and pagination. Uses bounded batch queries
 * (no N+1) and strictly isolates results to `userId`.
 */
export async function listSavedPropertiesForUser(
  userId: string,
  filters: ListSavedPropertiesFilters = {},
  db: PrismaClient = defaultPrisma
): Promise<SavedPropertiesListResult> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(
    MAX_SAVED_LIST_PAGE_SIZE,
    Math.max(1, filters.pageSize ?? DEFAULT_SAVED_LIST_PAGE_SIZE)
  );
  const sortBy: SavedListSortOption = filters.sortBy ?? 'updated_desc';
  const trimmedQuery = filters.query?.trim();

  // Compute funnel counts across all of THIS user's eligible saved properties
  const allUserSavedStatuses = await db.savedProperty.findMany({
    where: {
      userId: safeUserId,
      property: INVESTOR_ELIGIBLE_WHERE,
    },
    select: {
      status: true,
    },
  });

  const statusCounts = createEmptyStatusCounts();
  for (const row of allUserSavedStatuses) {
    const st = row.status as LeadStatus;
    if (st in statusCounts) {
      statusCounts[st]++;
    }
  }
  const totalSavedCount = allUserSavedStatuses.length;

  const where: Prisma.SavedPropertyWhereInput = {
    userId: safeUserId,
    property: {
      ...INVESTOR_ELIGIBLE_WHERE,
      ...(trimmedQuery
        ? {
            OR: [
              { address: { contains: trimmedQuery, mode: 'insensitive' } },
              { parcelId: { contains: trimmedQuery, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.priority ? { priority: filters.priority } : {}),
  };

  // Fetch matching saved rows + canonical property summary fields (bounded by MAX_SAVED_PROPERTIES_PER_USER=500)
  const orderBy: Prisma.SavedPropertyOrderByWithRelationInput[] =
    sortBy === 'created_desc'
      ? [{ createdAt: 'desc' }, { id: 'desc' }]
      : [{ updatedAt: 'desc' }, { id: 'desc' }];

  const totalRecords = await db.savedProperty.count({ where });
  const totalPages = totalRecords === 0 ? 0 : Math.ceil(totalRecords / pageSize);

  const savedRows = await db.savedProperty.findMany({
    where,
    orderBy,
    skip: sortBy !== 'assessed_desc' ? (page - 1) * pageSize : 0,
    take: sortBy !== 'assessed_desc' ? pageSize : MAX_SAVED_PROPERTIES_PER_USER,
    include: {
      property: {
        select: {
          id: true,
          parcelId: true,
          address: true,
          hasAuthoritativeAddress: true,
          city: true,
          state: true,
          zip: true,
          propertyType: true,
          yearBuilt: true,
          squareFeet: true,
          opportunityScore: true,
          dataConfidence: true,
          scoreBreakdownJson: true,
          lastScoredAt: true,
          ownershipRecords: {
            where: { isCurrent: true },
            take: 1,
            select: { ownerName: true },
          },
        },
      },
    },
  });

  const propertyIds = savedRows.map((r) => r.propertyId);

  // Batch load latest NebraskaMAP assessment snapshots (degrades safely strictly on P2021)
  const latestAssessmentByProperty = new Map<
    string,
    { totalAssessedValue: number | null; assessmentYear: number | null; valuationState: string }
  >();
  if (propertyIds.length > 0 && db.parcelAssessmentSnapshot) {
    try {
      const snaps = await db.parcelAssessmentSnapshot.findMany({
        where: { propertyId: { in: propertyIds }, isLatest: true },
        orderBy: [{ assessmentEffectiveDate: 'desc' }, { extractedAt: 'desc' }],
        select: {
          propertyId: true,
          totalAssessedValue: true,
          assessmentYear: true,
          valuationState: true,
        },
      });
      for (const s of snaps) {
        if (!latestAssessmentByProperty.has(s.propertyId)) {
          latestAssessmentByProperty.set(s.propertyId, {
            totalAssessedValue:
              s.totalAssessedValue !== null && s.totalAssessedValue !== undefined
                ? Number(s.totalAssessedValue)
                : null,
            assessmentYear: s.assessmentYear,
            valuationState: s.valuationState,
          });
        }
      }
    } catch (err) {
      if (!isPrismaMissingTableError(err)) {
        throw err;
      }
    }
  }

  let pageSavedRows = savedRows;
  if (sortBy === 'assessed_desc') {
    pageSavedRows = [...savedRows].sort((a, b) => {
      const av = latestAssessmentByProperty.get(a.propertyId)?.totalAssessedValue ?? -1;
      const bv = latestAssessmentByProperty.get(b.propertyId)?.totalAssessedValue ?? -1;
      if (bv !== av) return bv - av;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });
    const start = (page - 1) * pageSize;
    pageSavedRows = pageSavedRows.slice(start, start + pageSize);
  }

  // Batch load THIS user's notes ONLY for the final page's property IDs (strict userId isolation)
  const pagePropertyIds = pageSavedRows.map((r) => r.propertyId);
  const noteCountByProperty = new Map<string, number>();
  const latestNoteByProperty = new Map<string, string>();
  if (pagePropertyIds.length > 0) {
    const userNotes = await db.propertyNote.findMany({
      where: {
        userId: safeUserId,
        propertyId: { in: pagePropertyIds },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        propertyId: true,
        content: true,
      },
    });
    for (const n of userNotes) {
      noteCountByProperty.set(n.propertyId, (noteCountByProperty.get(n.propertyId) ?? 0) + 1);
      if (!latestNoteByProperty.has(n.propertyId)) {
        latestNoteByProperty.set(
          n.propertyId,
          n.content.length > 160 ? `${n.content.slice(0, 157)}...` : n.content
        );
      }
    }
  }

  const items: SavedPropertyListItem[] = pageSavedRows.map((row) => ({
    id: row.id,
    propertyId: row.propertyId,
    status: row.status as LeadStatus,
    priority: row.priority as PriorityLevel,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    noteCount: noteCountByProperty.get(row.propertyId) ?? 0,
    latestNotePreview: latestNoteByProperty.get(row.propertyId) ?? null,
    property: {
      id: row.property.id,
      parcelId: row.property.parcelId,
      address: row.property.address,
      hasAuthoritativeAddress: row.property.hasAuthoritativeAddress,
      city: row.property.city,
      state: row.property.state,
      zip: row.property.zip,
      propertyType: row.property.propertyType,
      yearBuilt: row.property.yearBuilt,
      squareFeet: row.property.squareFeet,
      ownerName: row.property.ownershipRecords?.[0]?.ownerName ?? null,
      assessment: classifyAssessmentSnapshot(latestAssessmentByProperty.get(row.propertyId)),
      opportunityScoreSummary: hydratePersistedScoreV2({
        opportunityScore: row.property.opportunityScore,
        dataConfidence: row.property.dataConfidence,
        scoreBreakdownJson: row.property.scoreBreakdownJson,
        lastScoredAt: row.property.lastScoredAt,
      }),
    },
  }));

  return {
    items,
    meta: {
      page,
      pageSize,
      totalRecords,
      totalPages,
      hasPreviousPage: page > 1,
      hasNextPage: page < totalPages,
    },
    statusCounts,
    totalSavedCount,
  };
}

export interface SavedPropertyExportRow {
  propertyId: string;
  status: LeadStatus;
  priority: PriorityLevel;
  createdAt: string;
  updatedAt: string;
  noteCount: number;
  property: SavedPropertyListItem['property'];
}

export interface SavedPropertiesExportResult {
  items: SavedPropertyExportRow[];
  totalMatches: number;
  exportedCount: number;
  limit: number;
  truncated: boolean;
}

export interface ExportSavedPropertiesFilters {
  status?: LeadStatus;
  priority?: PriorityLevel;
  query?: string;
  sortBy?: SavedListSortOption;
  limit?: number;
}

/**
 * Bounded export query for an authenticated investor's saved Omaha properties.
 *
 * Security & Privacy Guarantees:
 * - Strictly isolates both `saved_properties` and `property_notes` counts to `userId`.
 * - Enforces Omaha-only eligibility (`INVESTOR_ELIGIBLE_WHERE`).
 * - Never selects `property_notes.content` — aggregates per-user note counts only.
 * - Matches `listSavedPropertiesForUser()` filtering and sorting semantics 1:1.
 * - Capped at `MAX_SAVED_PROPERTIES_PER_USER` (500 rows).
 */
export async function listSavedPropertiesForExport(
  userId: string,
  filters: ExportSavedPropertiesFilters = {},
  db: PrismaClient = defaultPrisma
): Promise<SavedPropertiesExportResult> {
  const safeUserId = validateEntityId(userId, 'user ID');
  const rawLimit = filters.limit ?? MAX_SAVED_PROPERTIES_PER_USER;
  if (
    !Number.isInteger(rawLimit) ||
    rawLimit < 1 ||
    rawLimit > MAX_SAVED_PROPERTIES_PER_USER
  ) {
    throw new ResearchValidationError(
      `Export limit must be an integer between 1 and ${MAX_SAVED_PROPERTIES_PER_USER}.`
    );
  }
  const limit = rawLimit;
  const sortBy: SavedListSortOption = filters.sortBy ?? 'updated_desc';
  const trimmedQuery = filters.query?.trim();

  const where: Prisma.SavedPropertyWhereInput = {
    userId: safeUserId,
    property: {
      ...INVESTOR_ELIGIBLE_WHERE,
      ...(trimmedQuery
        ? {
            OR: [
              { address: { contains: trimmedQuery, mode: 'insensitive' } },
              { parcelId: { contains: trimmedQuery, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.priority ? { priority: filters.priority } : {}),
  };

  const orderBy: Prisma.SavedPropertyOrderByWithRelationInput[] =
    sortBy === 'created_desc'
      ? [{ createdAt: 'desc' }, { id: 'desc' }]
      : [{ updatedAt: 'desc' }, { id: 'desc' }];

  const totalMatches = await db.savedProperty.count({ where });

  const savedRows = await db.savedProperty.findMany({
    where,
    orderBy,
    skip: 0,
    take: sortBy !== 'assessed_desc' ? limit : MAX_SAVED_PROPERTIES_PER_USER,
    include: {
      property: {
        select: {
          id: true,
          parcelId: true,
          address: true,
          hasAuthoritativeAddress: true,
          city: true,
          state: true,
          zip: true,
          propertyType: true,
          yearBuilt: true,
          squareFeet: true,
          opportunityScore: true,
          dataConfidence: true,
          scoreBreakdownJson: true,
          lastScoredAt: true,
          ownershipRecords: {
            where: { isCurrent: true },
            take: 1,
            select: { ownerName: true },
          },
        },
      },
    },
  });

  const propertyIds = savedRows.map((r) => r.propertyId);

  // Batch-load latest NebraskaMAP assessment snapshots (degrades safely strictly on P2021)
  const latestAssessmentByProperty = new Map<
    string,
    { totalAssessedValue: number | null; assessmentYear: number | null; valuationState: string }
  >();
  if (propertyIds.length > 0 && db.parcelAssessmentSnapshot) {
    try {
      const snaps = await db.parcelAssessmentSnapshot.findMany({
        where: { propertyId: { in: propertyIds }, isLatest: true },
        orderBy: [{ assessmentEffectiveDate: 'desc' }, { extractedAt: 'desc' }],
        select: {
          propertyId: true,
          totalAssessedValue: true,
          assessmentYear: true,
          valuationState: true,
        },
      });
      for (const s of snaps) {
        if (!latestAssessmentByProperty.has(s.propertyId)) {
          latestAssessmentByProperty.set(s.propertyId, {
            totalAssessedValue:
              s.totalAssessedValue !== null && s.totalAssessedValue !== undefined
                ? Number(s.totalAssessedValue)
                : null,
            assessmentYear: s.assessmentYear,
            valuationState: s.valuationState,
          });
        }
      }
    } catch (err) {
      if (!isPrismaMissingTableError(err)) {
        throw err;
      }
    }
  }

  let orderedSavedRows = savedRows;
  if (sortBy === 'assessed_desc') {
    orderedSavedRows = [...savedRows]
      .sort((a, b) => {
        const av = latestAssessmentByProperty.get(a.propertyId)?.totalAssessedValue ?? -1;
        const bv = latestAssessmentByProperty.get(b.propertyId)?.totalAssessedValue ?? -1;
        if (bv !== av) return bv - av;
        return b.updatedAt.getTime() - a.updatedAt.getTime();
      })
      .slice(0, limit);
  }

  // Batch-aggregate THIS user's private note counts ONLY (never selects PropertyNote.content)
  const finalPropertyIds = orderedSavedRows.map((r) => r.propertyId);
  const noteCountByProperty = new Map<string, number>();
  if (finalPropertyIds.length > 0) {
    if (typeof db.propertyNote.groupBy === 'function') {
      const grouped = await db.propertyNote.groupBy({
        by: ['propertyId'],
        where: {
          userId: safeUserId,
          propertyId: { in: finalPropertyIds },
        },
        _count: { _all: true },
      });
      for (const g of grouped) {
        noteCountByProperty.set(g.propertyId, g._count._all);
      }
    } else {
      const noteRefs = await db.propertyNote.findMany({
        where: {
          userId: safeUserId,
          propertyId: { in: finalPropertyIds },
        },
        select: { propertyId: true },
      });
      for (const ref of noteRefs) {
        noteCountByProperty.set(
          ref.propertyId,
          (noteCountByProperty.get(ref.propertyId) ?? 0) + 1
        );
      }
    }
  }

  const items: SavedPropertyExportRow[] = orderedSavedRows.map((row) => ({
    propertyId: row.propertyId,
    status: row.status as LeadStatus,
    priority: row.priority as PriorityLevel,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    noteCount: noteCountByProperty.get(row.propertyId) ?? 0,
    property: {
      id: row.property.id,
      parcelId: row.property.parcelId,
      address: row.property.address,
      hasAuthoritativeAddress: row.property.hasAuthoritativeAddress,
      city: row.property.city,
      state: row.property.state,
      zip: row.property.zip,
      propertyType: row.property.propertyType,
      yearBuilt: row.property.yearBuilt,
      squareFeet: row.property.squareFeet,
      ownerName: row.property.ownershipRecords?.[0]?.ownerName ?? null,
      assessment: classifyAssessmentSnapshot(latestAssessmentByProperty.get(row.propertyId)),
      opportunityScoreSummary: hydratePersistedScoreV2({
        opportunityScore: row.property.opportunityScore,
        dataConfidence: row.property.dataConfidence,
        scoreBreakdownJson: row.property.scoreBreakdownJson,
        lastScoredAt: row.property.lastScoredAt,
      }),
    },
  }));

  return {
    items,
    totalMatches,
    exportedCount: items.length,
    limit,
    truncated: totalMatches > items.length,
  };
}
