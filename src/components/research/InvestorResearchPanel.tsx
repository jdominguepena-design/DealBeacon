'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  Edit3,
  Info,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  Plus,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { LeadStatus, PriorityLevel } from '@/types';
import {
  LEAD_STATUS_LABELS,
  LEAD_STATUS_VALUES,
  MAX_NOTE_CONTENT_LENGTH,
  PRIORITY_LEVEL_LABELS,
  PRIORITY_LEVEL_VALUES,
} from '@/lib/research/constants';
import type {
  PrivatePropertyNoteRecord,
  PrivateSavedPropertyRecord,
} from '@/lib/repositories/investor-research-repository';
import {
  clearResearchSyncStore,
  getSavedPropertySyncEntry,
  recordPropertyNoteCountMutation,
  recordSavedPropertyMutation,
  subscribeResearchSync,
  useSafeRouterRefresh,
} from '@/lib/research/sync-store';

export interface InvestorResearchPanelProps {
  propertyId: string;
  isAuthenticated: boolean;
  emailVerified?: boolean;
  initialSaved: PrivateSavedPropertyRecord | null;
  initialNotes: PrivatePropertyNoteRecord[];
}

function formatNoteTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(dt);
}

async function extractApiError(
  res: Response,
  fallback: string
): Promise<{ message: string; isAuthExpired: boolean }> {
  if (res.status === 401) {
    clearResearchSyncStore();
    return {
      message: 'Your session has expired. Please sign in again to save changes.',
      isAuthExpired: true,
    };
  }
  if (res.status === 429) {
    const retryAfter = res.headers.get('retry-after');
    return {
      message: retryAfter
        ? `Too many requests. Please wait ${retryAfter} seconds before trying again.`
        : 'Too many requests. Please wait a moment before trying again.',
      isAuthExpired: false,
    };
  }
  try {
    const data = (await res.json()) as { error?: string };
    return {
      message: data.error || fallback,
      isAuthExpired: false,
    };
  } catch {
    return { message: fallback, isAuthExpired: false };
  }
}

export function InvestorResearchPanel({
  propertyId,
  isAuthenticated,
  emailVerified = true,
  initialSaved,
  initialNotes,
}: InvestorResearchPanelProps) {
  const safeRefresh = useSafeRouterRefresh();

  const [saved, setSaved] = useState<PrivateSavedPropertyRecord | null>(initialSaved);
  const [notes, setNotes] = useState<PrivatePropertyNoteRecord[]>(initialNotes);

  const [togglingSave, setTogglingSave] = useState(false);
  const [updatingField, setUpdatingField] = useState<'status' | 'priority' | null>(null);

  const [newNoteText, setNewNoteText] = useState('');
  const [creatingNote, setCreatingNote] = useState(false);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
    authExpired?: boolean;
  } | null>(null);

  const saveSeqRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const noteInFlightRef = useRef(false);
  const appliedSyncVersionRef = useRef(0);
  const lastPropertyIdRef = useRef(propertyId);

  // Clear ephemeral sync store on unauthenticated view
  useEffect(() => {
    if (!isAuthenticated) {
      clearResearchSyncStore();
    }
  }, [isAuthenticated]);

  // Reconcile saved record when fresh server props arrive without discarding active note drafts
  useEffect(() => {
    if (lastPropertyIdRef.current !== propertyId) {
      lastPropertyIdRef.current = propertyId;
      appliedSyncVersionRef.current = 0;
    }
    if (!isAuthenticated || saveInFlightRef.current) return;
    const entry = getSavedPropertySyncEntry(propertyId);
    if (entry && entry.version > appliedSyncVersionRef.current) {
      appliedSyncVersionRef.current = entry.version;
      setSaved(entry.savedRecord);
      return;
    }
    setSaved(initialSaved);
  }, [isAuthenticated, propertyId, initialSaved]);

  // Reconcile server notes list when fresh server props arrive; NEVER resets newNoteText/editingNoteId/editingText
  useEffect(() => {
    if (!isAuthenticated || noteInFlightRef.current) return;
    setNotes(initialNotes);
  }, [isAuthenticated, propertyId, initialNotes]);

  // Synchronize saved state across same-tab route mutations and browser Back/Forward restoration
  useEffect(() => {
    if (!isAuthenticated) return;

    const reconcileFromSyncStore = () => {
      if (saveInFlightRef.current) return;
      const entry = getSavedPropertySyncEntry(propertyId);
      if (entry && entry.version > appliedSyncVersionRef.current) {
        appliedSyncVersionRef.current = entry.version;
        setSaved(entry.savedRecord);
      }
    };

    const reconcileFromServerOnHistoryRestore = async () => {
      if (saveInFlightRef.current) return;
      const seq = ++saveSeqRef.current;
      try {
        const res = await fetch(
          `/api/properties/${encodeURIComponent(propertyId)}/save`,
          { cache: 'no-store' }
        );
        if (seq !== saveSeqRef.current) return;
        if (res.status === 401) {
          clearResearchSyncStore();
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as {
          isSaved: boolean;
          saved: PrivateSavedPropertyRecord | null;
        };
        if (seq !== saveSeqRef.current) return;
        setSaved(data.saved);
      } catch {
        // Non-blocking background history reconciliation
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      reconcileFromSyncStore();
      if (event.persisted) {
        void reconcileFromServerOnHistoryRestore();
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
  }, [isAuthenticated, propertyId]);

  const loginNextHref = `/login?next=${encodeURIComponent(`/properties/${propertyId}`)}`;
  const registerNextHref = `/register?next=${encodeURIComponent(`/properties/${propertyId}`)}`;

  const handleToggleSave = async () => {
    if (saveInFlightRef.current) return;
    const seq = ++saveSeqRef.current;
    saveInFlightRef.current = true;
    setTogglingSave(true);
    setFeedback(null);

    try {
      if (saved) {
        const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/save`, {
          method: 'DELETE',
        });
        if (seq !== saveSeqRef.current) return;
        if (!res.ok) {
          const err = await extractApiError(res, 'Could not remove property from saved list.');
          setFeedback({ kind: 'error', text: err.message, authExpired: err.isAuthExpired });
          return;
        }
        const nextVersion = recordSavedPropertyMutation(propertyId, {
          isSaved: false,
          savedRecord: null,
        });
        appliedSyncVersionRef.current = nextVersion;
        setSaved(null);
        setFeedback({
          kind: 'success',
          text:
            notes.length > 0
              ? 'Removed from Saved Properties. Your private notes remain preserved below.'
              : 'Removed from Saved Properties.',
        });
        safeRefresh();
      } else {
        const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'NEW', priority: 'NORMAL' }),
        });
        if (seq !== saveSeqRef.current) return;
        if (!res.ok) {
          const err = await extractApiError(res, 'Could not save property.');
          setFeedback({ kind: 'error', text: err.message, authExpired: err.isAuthExpired });
          return;
        }
        const data = (await res.json()) as { saved: PrivateSavedPropertyRecord };
        const nextVersion = recordSavedPropertyMutation(propertyId, {
          isSaved: true,
          savedRecord: data.saved,
        });
        appliedSyncVersionRef.current = nextVersion;
        setSaved(data.saved);
        setFeedback({ kind: 'success', text: 'Property saved to your private workspace.' });
        safeRefresh();
      }
    } catch {
      if (seq === saveSeqRef.current) {
        setFeedback({ kind: 'error', text: 'Network error while updating saved status.' });
      }
    } finally {
      if (seq === saveSeqRef.current) {
        saveInFlightRef.current = false;
        setTogglingSave(false);
      }
    }
  };

  const handleUpdateSavedField = async (
    field: 'status' | 'priority',
    value: LeadStatus | PriorityLevel
  ) => {
    if (!saved || saveInFlightRef.current) return;
    const seq = ++saveSeqRef.current;
    saveInFlightRef.current = true;
    setUpdatingField(field);
    setFeedback(null);

    try {
      const payload = field === 'status' ? { status: value } : { priority: value };
      const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/save`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (seq !== saveSeqRef.current) return;
      if (!res.ok) {
        const err = await extractApiError(res, `Could not update ${field}.`);
        setFeedback({ kind: 'error', text: err.message, authExpired: err.isAuthExpired });
        return;
      }
      const data = (await res.json()) as { saved: PrivateSavedPropertyRecord };
      const nextVersion = recordSavedPropertyMutation(propertyId, {
        isSaved: true,
        savedRecord: data.saved,
      });
      appliedSyncVersionRef.current = nextVersion;
      setSaved(data.saved);
      setFeedback({
        kind: 'success',
        text: field === 'status' ? 'Lead status updated.' : 'Priority updated.',
      });
      safeRefresh();
    } catch {
      if (seq === saveSeqRef.current) {
        setFeedback({ kind: 'error', text: `Network error while updating ${field}.` });
      }
    } finally {
      if (seq === saveSeqRef.current) {
        saveInFlightRef.current = false;
        setUpdatingField(null);
      }
    }
  };

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newNoteText.trim();
    if (!trimmed || creatingNote) return;

    if (trimmed.length > MAX_NOTE_CONTENT_LENGTH) {
      setFeedback({
        kind: 'error',
        text: `Note content must be ${MAX_NOTE_CONTENT_LENGTH.toLocaleString()} characters or fewer.`,
      });
      return;
    }

    noteInFlightRef.current = true;
    setCreatingNote(true);
    setFeedback(null);

    try {
      const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: trimmed }),
      });
      if (!res.ok) {
        const err = await extractApiError(res, 'Could not add private note.');
        setFeedback({ kind: 'error', text: err.message, authExpired: err.isAuthExpired });
        return;
      }
      const data = (await res.json()) as { note: PrivatePropertyNoteRecord };
      setNotes((prev) => {
        const next = [data.note, ...prev];
        recordPropertyNoteCountMutation(propertyId, next.length);
        return next;
      });
      setNewNoteText('');
      setFeedback({ kind: 'success', text: 'Private note added.' });
      safeRefresh();
    } catch {
      setFeedback({ kind: 'error', text: 'Network error while saving private note.' });
    } finally {
      noteInFlightRef.current = false;
      setCreatingNote(false);
    }
  };

  const handleStartEdit = (note: PrivatePropertyNoteRecord) => {
    setEditingNoteId(note.id);
    setEditingText(note.content);
    setConfirmDeleteId(null);
    setFeedback(null);
  };

  const handleSaveEdit = async (noteId: string) => {
    const trimmed = editingText.trim();
    if (!trimmed || savingEdit) return;

    if (trimmed.length > MAX_NOTE_CONTENT_LENGTH) {
      setFeedback({
        kind: 'error',
        text: `Note content must be ${MAX_NOTE_CONTENT_LENGTH.toLocaleString()} characters or fewer.`,
      });
      return;
    }

    noteInFlightRef.current = true;
    setSavingEdit(true);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/properties/${encodeURIComponent(propertyId)}/notes/${encodeURIComponent(noteId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: trimmed }),
        }
      );
      if (!res.ok) {
        const err = await extractApiError(res, 'Could not update private note.');
        setFeedback({ kind: 'error', text: err.message, authExpired: err.isAuthExpired });
        return;
      }
      const data = (await res.json()) as { note: PrivatePropertyNoteRecord };
      setNotes((prev) => prev.map((n) => (n.id === noteId ? data.note : n)));
      setEditingNoteId(null);
      setEditingText('');
      setFeedback({ kind: 'success', text: 'Private note updated.' });
      safeRefresh();
    } catch {
      setFeedback({ kind: 'error', text: 'Network error while updating note.' });
    } finally {
      noteInFlightRef.current = false;
      setSavingEdit(false);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (deletingNoteId) return;
    noteInFlightRef.current = true;
    setDeletingNoteId(noteId);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/properties/${encodeURIComponent(propertyId)}/notes/${encodeURIComponent(noteId)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) {
        const err = await extractApiError(res, 'Could not delete private note.');
        setFeedback({ kind: 'error', text: err.message, authExpired: err.isAuthExpired });
        return;
      }
      setNotes((prev) => {
        const next = prev.filter((n) => n.id !== noteId);
        recordPropertyNoteCountMutation(propertyId, next.length);
        return next;
      });
      setConfirmDeleteId(null);
      if (editingNoteId === noteId) {
        setEditingNoteId(null);
        setEditingText('');
      }
      setFeedback({ kind: 'success', text: 'Private note deleted.' });
      safeRefresh();
    } catch {
      setFeedback({ kind: 'error', text: 'Network error while deleting note.' });
    } finally {
      noteInFlightRef.current = false;
      setDeletingNoteId(null);
    }
  };

  return (
    <section
      id="private-research"
      aria-label="Private Investor Research"
      className="bg-white border border-slate-200 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden"
    >
      {/* Header clearly separating private user research from official public records */}
      <div className="px-4 py-3.5 bg-slate-50/90 border-b border-slate-200 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Lock className="w-4 h-4 text-brand-navy shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900 tracking-tight truncate">
              Private Investor Research
            </h2>
          </div>
          <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-blue-50 text-brand-navy border border-blue-200 text-[10px] font-semibold whitespace-nowrap shrink-0">
            Your Account Only
          </span>
        </div>
        <p className="text-[11px] text-slate-600 leading-snug">
          Personal bookmark, lead stage, and notes — strictly private to your account and separate from Douglas County public records.
        </p>
      </div>

      <div className="p-4 space-y-4">
        {!isAuthenticated ? (
          <div className="space-y-3">
            <p className="text-xs text-slate-600 leading-relaxed">
              Sign in to save this Omaha parcel, track lead status and priority, and keep private research notes. Public county records remain free without an account.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={loginNextHref}
                className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                <LogIn className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Sign in to save &amp; add notes</span>
              </Link>
              <Link
                href={registerNextHref}
                className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <UserPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Create free account</span>
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* Compact pending email verification notice (non-blocking) */}
            {!emailVerified && (
              <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50/80 border border-amber-200 text-[11px] text-amber-900">
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                <span>
                  Email verification pending. Saving properties and private notes remain enabled for your account.
                </span>
              </div>
            )}

            {/* Status / Error Feedback */}
            {feedback && (
              <div
                role={feedback.kind === 'error' ? 'alert' : 'status'}
                className={`flex items-start gap-2 p-2.5 rounded-lg border text-xs ${
                  feedback.kind === 'error'
                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                {feedback.kind === 'error' ? (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
                )}
                <div className="space-y-1 min-w-0">
                  <p className="leading-snug">{feedback.text}</p>
                  {feedback.authExpired && (
                    <Link
                      href={loginNextHref}
                      className="inline-flex items-center gap-1 font-semibold text-brand-navy underline"
                    >
                      Sign in again
                    </Link>
                  )}
                </div>
              </div>
            )}

            {/* Save / Unsave Control + Current Saved Status */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleToggleSave}
                  disabled={togglingSave || updatingField !== null}
                  aria-pressed={Boolean(saved)}
                  className={`flex-1 inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-semibold border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 ${
                    saved
                      ? 'bg-blue-50 hover:bg-blue-100/80 text-brand-navy border-blue-300'
                      : 'bg-brand-navy hover:bg-brand-navy-hover text-white border-transparent shadow-2xs'
                  }`}
                >
                  {togglingSave ? (
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                  ) : saved ? (
                    <BookmarkCheck className="w-4 h-4 shrink-0 text-blue-700" aria-hidden="true" />
                  ) : (
                    <Bookmark className="w-4 h-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>
                    {togglingSave
                      ? saved
                        ? 'Removing...'
                        : 'Saving...'
                      : saved
                        ? 'Saved to Workspace (Unsave)'
                        : 'Save Property'}
                  </span>
                </button>
              </div>

              {saved && (
                <div className="grid grid-cols-2 gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200/80">
                  <div className="space-y-1">
                    <label
                      htmlFor="detail-lead-status"
                      className="block text-[11px] font-semibold text-slate-700"
                    >
                      Lead Status
                    </label>
                    <select
                      id="detail-lead-status"
                      value={saved.status}
                      disabled={updatingField !== null || togglingSave}
                      onChange={(e) =>
                        handleUpdateSavedField('status', e.target.value as LeadStatus)
                      }
                      className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-60"
                    >
                      {LEAD_STATUS_VALUES.map((val) => (
                        <option key={val} value={val}>
                          {LEAD_STATUS_LABELS[val]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="detail-priority"
                      className="block text-[11px] font-semibold text-slate-700"
                    >
                      Priority
                    </label>
                    <select
                      id="detail-priority"
                      value={saved.priority}
                      disabled={updatingField !== null || togglingSave}
                      onChange={(e) =>
                        handleUpdateSavedField('priority', e.target.value as PriorityLevel)
                      }
                      className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-60"
                    >
                      {PRIORITY_LEVEL_VALUES.map((val) => (
                        <option key={val} value={val}>
                          {PRIORITY_LEVEL_LABELS[val]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Private Notes Section (Always Accessible Even If Property Is Unsaved) */}
            <div className="pt-3 border-t border-slate-200 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5 text-brand-navy" aria-hidden="true" />
                  <span>Private Notes ({notes.length})</span>
                </h3>
                <Link
                  href="/saved"
                  className="text-[11px] font-semibold text-brand-navy hover:underline"
                >
                  View Saved List
                </Link>
              </div>

              <form onSubmit={handleCreateNote} className="space-y-2">
                <label htmlFor="new-private-note" className="sr-only">
                  Add a private research note
                </label>
                <textarea
                  id="new-private-note"
                  rows={3}
                  maxLength={MAX_NOTE_CONTENT_LENGTH}
                  value={newNoteText}
                  onChange={(e) => setNewNoteText(e.target.value)}
                  placeholder="Add private due-diligence notes, drive-by observations, or owner outreach follow-ups..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 resize-y"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    {newNoteText.trim().length.toLocaleString()} /{' '}
                    {MAX_NOTE_CONTENT_LENGTH.toLocaleString()}
                  </span>
                  <button
                    type="submit"
                    disabled={creatingNote || newNoteText.trim().length === 0}
                    className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    {creatingNote ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{creatingNote ? 'Adding...' : 'Add Note'}</span>
                  </button>
                </div>
              </form>

              {notes.length === 0 ? (
                <p className="text-xs text-slate-500 italic py-1">
                  No private notes on this parcel yet.
                </p>
              ) : (
                <ul className="space-y-2.5" aria-label="Private research notes">
                  {notes.map((note) => {
                    const isEditing = editingNoteId === note.id;
                    const isConfirmingDelete = confirmDeleteId === note.id;
                    const isEdited = note.updatedAt !== note.createdAt;

                    return (
                      <li
                        key={note.id}
                        className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-2"
                      >
                        {isEditing ? (
                          <div className="space-y-2">
                            <textarea
                              aria-label="Edit private note"
                              rows={3}
                              maxLength={MAX_NOTE_CONTENT_LENGTH}
                              value={editingText}
                              onChange={(e) => setEditingText(e.target.value)}
                              className="w-full px-2.5 py-2 rounded-md border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 resize-y"
                            />
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] text-slate-500 tabular-nums">
                                {editingText.trim().length.toLocaleString()} /{' '}
                                {MAX_NOTE_CONTENT_LENGTH.toLocaleString()}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingNoteId(null);
                                    setEditingText('');
                                  }}
                                  disabled={savingEdit}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-semibold transition"
                                >
                                  <X className="w-3 h-3" aria-hidden="true" />
                                  <span>Cancel</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSaveEdit(note.id)}
                                  disabled={savingEdit || editingText.trim().length === 0}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-brand-navy hover:bg-brand-navy-hover text-white text-[11px] font-semibold transition disabled:opacity-50"
                                >
                                  {savingEdit ? (
                                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                  ) : null}
                                  <span>{savingEdit ? 'Saving...' : 'Save'}</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <>
                            <p className="text-xs text-slate-800 whitespace-pre-wrap break-words leading-relaxed">
                              {note.content}
                            </p>
                            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
                              <span className="text-[10px] text-slate-500">
                                {formatNoteTimestamp(note.createdAt)}
                                {isEdited ? ' · edited' : ''}
                              </span>

                              {isConfirmingDelete ? (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    disabled={deletingNoteId === note.id}
                                    className="px-2 py-0.5 rounded bg-white border border-slate-300 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteNote(note.id)}
                                    disabled={deletingNoteId === note.id}
                                    className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-semibold disabled:opacity-50"
                                  >
                                    {deletingNoteId === note.id ? 'Deleting...' : 'Confirm delete'}
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEdit(note)}
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-brand-navy transition"
                                  >
                                    <Edit3 className="w-3 h-3" aria-hidden="true" />
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteId(note.id);
                                      setEditingNoteId(null);
                                    }}
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-rose-700 transition"
                                  >
                                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                                    <span>Delete</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
