'use client';

import { useCallback, useContext } from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import type { LeadStatus, PriorityLevel } from '@/types';
import type { PrivateSavedPropertyRecord } from '@/lib/repositories/investor-research-repository';

export interface SavedPropertySyncEntry {
  isSaved: boolean;
  status?: LeadStatus;
  priority?: PriorityLevel;
  savedRecord: PrivateSavedPropertyRecord | null;
  version: number;
  updatedAtMs: number;
}

const MAX_SYNC_ENTRIES = 200;

let syncVersion = 0;
const syncMap = new Map<string, SavedPropertySyncEntry>();
const noteCountMap = new Map<string, number>();
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // Isolate listener errors
    }
  }
}

/**
 * Records a server-confirmed save, status/priority update, or unsave mutation
 * in an ephemeral in-memory per-tab cache (never persisted to localStorage/sessionStorage).
 *
 * Keeps `/properties`, `/properties/[id]`, and `/saved` synchronized across Next.js
 * App Router client-cache transitions and browser Back/Forward navigation with zero
 * per-row N+1 network requests.
 */
export function recordSavedPropertyMutation(
  propertyId: string,
  payload:
    | { isSaved: true; savedRecord: PrivateSavedPropertyRecord }
    | { isSaved: false; savedRecord: null }
): number {
  syncVersion += 1;

  // Bounded LRU eviction
  if (syncMap.has(propertyId)) {
    syncMap.delete(propertyId);
  } else if (syncMap.size >= MAX_SYNC_ENTRIES) {
    const oldestKey = syncMap.keys().next().value;
    if (oldestKey !== undefined) {
      syncMap.delete(oldestKey);
    }
  }

  syncMap.set(propertyId, {
    isSaved: payload.isSaved,
    status: payload.isSaved ? payload.savedRecord.status : undefined,
    priority: payload.isSaved ? payload.savedRecord.priority : undefined,
    savedRecord: payload.savedRecord,
    version: syncVersion,
    updatedAtMs: Date.now(),
  });

  notifyListeners();
  return syncVersion;
}

export function recordPropertyNoteCountMutation(
  propertyId: string,
  noteCount: number
): number {
  syncVersion += 1;

  if (noteCountMap.has(propertyId)) {
    noteCountMap.delete(propertyId);
  } else if (noteCountMap.size >= MAX_SYNC_ENTRIES) {
    const oldestKey = noteCountMap.keys().next().value;
    if (oldestKey !== undefined) {
      noteCountMap.delete(oldestKey);
    }
  }

  noteCountMap.set(propertyId, Math.max(0, noteCount));
  notifyListeners();
  return syncVersion;
}

export interface SavedListSyncComparisonItem {
  propertyId: string;
  status: LeadStatus;
  priority: PriorityLevel;
  noteCount: number;
}

export interface SavedListSyncComparisonFilters {
  status: LeadStatus | 'ALL';
  priority: PriorityLevel | 'ALL';
  q: string;
  page: number;
}

/**
 * Compares a rendered `/saved` list against server-confirmed in-tab mutations so
 * Next.js App Router cached history snapshots re-fetch once when stale, while fresh
 * server renders trigger zero redundant `/api/saved` requests.
 */
export function hasSavedListSyncDiscrepancy(
  items: readonly SavedListSyncComparisonItem[],
  filters: SavedListSyncComparisonFilters
): boolean {
  const byPropertyId = new Map<string, SavedListSyncComparisonItem>();
  for (const item of items) {
    byPropertyId.set(item.propertyId, item);
  }

  for (const [propertyId, entry] of syncMap.entries()) {
    const current = byPropertyId.get(propertyId);
    if (!entry.isSaved) {
      if (current) return true;
      continue;
    }

    if (current) {
      if (
        (entry.status && current.status !== entry.status) ||
        (entry.priority && current.priority !== entry.priority)
      ) {
        return true;
      }
    } else if (
      filters.q.trim() === '' &&
      filters.page === 1 &&
      (filters.status === 'ALL' || filters.status === entry.status) &&
      (filters.priority === 'ALL' || filters.priority === entry.priority)
    ) {
      return true;
    }
  }

  for (const [propertyId, expectedCount] of noteCountMap.entries()) {
    const current = byPropertyId.get(propertyId);
    if (current && current.noteCount !== expectedCount) {
      return true;
    }
  }

  return false;
}

export function getSavedPropertySyncEntry(
  propertyId: string
): SavedPropertySyncEntry | undefined {
  return syncMap.get(propertyId);
}

export function getResearchSyncVersion(): number {
  return syncVersion;
}

export function subscribeResearchSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Clears all ephemeral in-memory sync state (invoked when unauthenticated or on HTTP 401
 * so account switches or expired sessions never leak prior tab state).
 */
export function clearResearchSyncStore(): void {
  if (syncMap.size === 0 && noteCountMap.size === 0) return;
  syncMap.clear();
  noteCountMap.clear();
  syncVersion += 1;
  notifyListeners();
}

/**
 * Safe App Router refresh hook that works both inside Next.js App Router and in
 * standalone SSR unit tests (where AppRouterContext is null).
 */
export function useSafeRouterRefresh(): () => void {
  const router = useContext(AppRouterContext);
  return useCallback(() => {
    router?.refresh();
  }, [router]);
}
