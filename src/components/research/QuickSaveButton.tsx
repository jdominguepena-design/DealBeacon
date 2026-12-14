'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bookmark, BookmarkCheck, Loader2 } from 'lucide-react';
import type { LeadStatus } from '@/types';
import { LEAD_STATUS_LABELS } from '@/lib/research/constants';
import type { PrivateSavedPropertyRecord } from '@/lib/repositories/investor-research-repository';
import {
  clearResearchSyncStore,
  getSavedPropertySyncEntry,
  recordSavedPropertyMutation,
  subscribeResearchSync,
  useSafeRouterRefresh,
} from '@/lib/research/sync-store';

export interface QuickSaveButtonProps {
  propertyId: string;
  isAuthenticated: boolean;
  initialSaved: boolean;
  initialStatus?: LeadStatus;
  returnPath?: string;
  size?: 'compact' | 'mobile';
}

export function QuickSaveButton({
  propertyId,
  isAuthenticated,
  initialSaved,
  initialStatus,
  returnPath = '/properties',
  size = 'compact',
}: QuickSaveButtonProps) {
  const safeRefresh = useSafeRouterRefresh();

  const [isSaved, setIsSaved] = useState(initialSaved);
  const [status, setStatus] = useState<LeadStatus | undefined>(initialStatus);
  const [busy, setBusy] = useState(false);
  const [errorNote, setErrorNote] = useState<string | null>(null);

  const mutationSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const appliedSyncVersionRef = useRef(0);
  const lastPropertyIdRef = useRef(propertyId);

  // Clear ephemeral sync cache when viewing as anonymous guest
  useEffect(() => {
    if (!isAuthenticated) {
      clearResearchSyncStore();
    }
  }, [isAuthenticated]);

  // Reconcile from fresh server props OR newer in-tab server-confirmed mutations
  useEffect(() => {
    if (lastPropertyIdRef.current !== propertyId) {
      lastPropertyIdRef.current = propertyId;
      appliedSyncVersionRef.current = 0;
    }
    if (!isAuthenticated || inFlightRef.current) return;

    const entry = getSavedPropertySyncEntry(propertyId);
    if (entry && entry.version > appliedSyncVersionRef.current) {
      appliedSyncVersionRef.current = entry.version;
      setIsSaved(entry.isSaved);
      setStatus(entry.status);
      return;
    }

    setIsSaved(initialSaved);
    setStatus(initialStatus);
  }, [isAuthenticated, propertyId, initialSaved, initialStatus]);

  // Stay synchronized across cross-route mutations and browser Back/Forward restoration
  useEffect(() => {
    if (!isAuthenticated) return;

    const reconcileFromSyncStore = () => {
      if (inFlightRef.current) return;
      const entry = getSavedPropertySyncEntry(propertyId);
      if (entry && entry.version > appliedSyncVersionRef.current) {
        appliedSyncVersionRef.current = entry.version;
        setIsSaved(entry.isSaved);
        setStatus(entry.status);
        setErrorNote(null);
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      reconcileFromSyncStore();
      if (event.persisted) {
        safeRefresh();
      }
    };

    reconcileFromSyncStore();
    const unsubscribe = subscribeResearchSync(reconcileFromSyncStore);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('popstate', reconcileFromSyncStore);

    return () => {
      unsubscribe();
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('popstate', reconcileFromSyncStore);
    };
  }, [isAuthenticated, propertyId, safeRefresh]);

  const loginHref = `/login?next=${encodeURIComponent(returnPath)}`;

  const baseClass =
    size === 'mobile'
      ? 'inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg text-xs font-semibold border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1'
      : 'inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1';

  if (!isAuthenticated) {
    return (
      <Link
        href={loginHref}
        title="Sign in to save this Omaha property"
        className={`${baseClass} bg-white hover:bg-slate-50 text-slate-700 hover:text-brand-navy border-slate-300`}
      >
        <Bookmark className="w-3.5 h-3.5 shrink-0 text-slate-500" aria-hidden="true" />
        <span>Save</span>
      </Link>
    );
  }

  const handleToggle = async () => {
    if (inFlightRef.current) return;
    const seq = ++mutationSeqRef.current;
    inFlightRef.current = true;
    setBusy(true);
    setErrorNote(null);

    try {
      if (isSaved) {
        const res = await fetch(
          `/api/properties/${encodeURIComponent(propertyId)}/save`,
          { method: 'DELETE' }
        );
        if (seq !== mutationSeqRef.current) return;

        if (res.status === 401) {
          clearResearchSyncStore();
          if (typeof window !== 'undefined') window.location.assign(loginHref);
          return;
        }
        if (res.status === 429) {
          const retryAfter = res.headers.get('retry-after');
          setErrorNote(retryAfter ? `Wait ${retryAfter}s` : 'Rate limited');
          return;
        }
        if (!res.ok) {
          setErrorNote('Failed — retry');
          return;
        }

        const nextVersion = recordSavedPropertyMutation(propertyId, {
          isSaved: false,
          savedRecord: null,
        });
        appliedSyncVersionRef.current = nextVersion;
        setIsSaved(false);
        setStatus(undefined);
        safeRefresh();
      } else {
        const res = await fetch(
          `/api/properties/${encodeURIComponent(propertyId)}/save`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          }
        );
        if (seq !== mutationSeqRef.current) return;

        if (res.status === 401) {
          clearResearchSyncStore();
          if (typeof window !== 'undefined') window.location.assign(loginHref);
          return;
        }
        if (res.status === 429) {
          const retryAfter = res.headers.get('retry-after');
          setErrorNote(retryAfter ? `Wait ${retryAfter}s` : 'Rate limited');
          return;
        }
        if (res.status === 409) {
          setErrorNote('500 limit');
          return;
        }
        if (!res.ok) {
          setErrorNote('Failed — retry');
          return;
        }

        const data = (await res.json()) as { saved: PrivateSavedPropertyRecord };
        const nextVersion = recordSavedPropertyMutation(propertyId, {
          isSaved: true,
          savedRecord: data.saved,
        });
        appliedSyncVersionRef.current = nextVersion;
        setIsSaved(true);
        setStatus(data.saved.status);
        safeRefresh();
      }
    } catch {
      if (seq === mutationSeqRef.current) {
        setErrorNote('Network error');
      }
    } finally {
      if (seq === mutationSeqRef.current) {
        inFlightRef.current = false;
        setBusy(false);
      }
    }
  };

  const savedLabel = status && status !== 'NEW' ? LEAD_STATUS_LABELS[status] : 'Saved';

  return (
    <div className="inline-flex flex-col items-end gap-0.5">
      <button
        type="button"
        onClick={handleToggle}
        disabled={busy}
        aria-pressed={isSaved}
        aria-label={isSaved ? 'Remove property from saved list' : 'Save property to workspace'}
        title={
          isSaved
            ? `Saved (${status ? LEAD_STATUS_LABELS[status] : 'New'}) — click to unsave`
            : 'Save property to your private workspace'
        }
        className={`${baseClass} disabled:opacity-60 ${
          isSaved
            ? 'bg-blue-50 hover:bg-blue-100 text-brand-navy border-blue-300'
            : 'bg-white hover:bg-slate-50 text-slate-700 hover:text-brand-navy border-slate-300'
        }`}
      >
        {busy ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
        ) : isSaved ? (
          <BookmarkCheck className="w-3.5 h-3.5 shrink-0 text-blue-700" aria-hidden="true" />
        ) : (
          <Bookmark className="w-3.5 h-3.5 shrink-0 text-slate-500" aria-hidden="true" />
        )}
        <span>{isSaved ? savedLabel : 'Save'}</span>
      </button>
      {errorNote && (
        <span role="alert" className="text-[10px] font-medium text-rose-700">
          {errorNote}
        </span>
      )}
    </div>
  );
}
