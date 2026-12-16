'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { Info, X, ShieldCheck, Clock, FileQuestion, Landmark } from 'lucide-react';
import {
  ACTIVE_FEED_PUBLISHER_STALE_DAYS,
  type DirectoryCodeFreshnessContext,
} from '@/lib/code-enforcement/freshness';

interface DataNoticePopoverProps {
  label?: string;
  align?: 'left' | 'right';
  activeCodeFreshness?: DirectoryCodeFreshnessContext | null;
}

/**
 * Contextual, accessible Public Records & Provenance disclosure popover.
 * Replaces the persistent dark top warning banner while keeping provenance,
 * stale-source, and unverified-complaint explanations one click away.
 */
export function DataNoticePopover({
  label = 'Data & Source Notice',
  align = 'right',
  activeCodeFreshness = null,
}: DataNoticePopoverProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
      >
        <Info className="w-3.5 h-3.5 text-brand-navy shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </button>

      {open && (
        <div
          id={panelId}
          role="region"
          aria-label="Public Records Provenance and Methodology Notice"
          className={`absolute z-50 mt-2 w-[min(calc(100vw-2rem),440px)] rounded-xl bg-white border border-slate-200 shadow-lg p-4 text-left space-y-3 ${
            align === 'right' ? 'left-0 sm:left-auto sm:right-0' : 'left-0'
          }`}
        >
          <div className="flex items-start justify-between gap-2 pb-2 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Omaha Public Records &amp; Provenance Notice
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Free public-record exploration — City of Omaha (Douglas County, NE)
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                buttonRef.current?.focus();
              }}
              aria-label="Close data notice"
              className="p-1 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <ul className="space-y-2.5 text-xs text-slate-600 leading-relaxed">
            <li className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong className="text-slate-900">Douglas County Assessor &amp; GIS:</strong>{' '}
                Parcel boundaries, property specs, and deed grantee names are sourced from official Douglas County datasets and filtered strictly to Omaha municipal limits. Entity and absentee labels are conservative estimates, not certified title determinations.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong className="text-slate-900">Publisher Update vs. DealBeacon Retrieval Dates:</strong>{' '}
                DealBeacon tracks municipal publisher update/roll dates separately from DealBeacon retrieval dates.
                {activeCodeFreshness?.publisherDateFormatted && (
                  <>
                    {' '}
                    City active code feed last edited{' '}
                    <strong className="text-slate-900">
                      {activeCodeFreshness.publisherDateFormatted}
                    </strong>
                    {activeCodeFreshness.hasStaleActiveFeed &&
                    activeCodeFreshness.daysSinceUpdate !== null
                      ? ` (stale: ${Math.round(activeCodeFreshness.daysSinceUpdate)}d > ${ACTIVE_FEED_PUBLISHER_STALE_DAYS}d)`
                      : ''}
                    {activeCodeFreshness.retrievedDateFormatted
                      ? ` · DealBeacon last checked ${activeCodeFreshness.retrievedDateFormatted}`
                      : ''}
                    .
                  </>
                )}{' '}
                Always verify live case status with the City of Omaha Permits Portal.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <FileQuestion className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong className="text-slate-900">311 Citizen Hotline (Unverified):</strong>{' '}
                Omaha Mayor&apos;s Hotline requests reflect citizen reports and are strictly separated from official municipal housing violations.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <Landmark className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong className="text-slate-900">Annual Tax-Sale Snapshot:</strong>{' '}
                Badges display the observed Douglas County Treasurer annual tax-sale roll year (distinct from DealBeacon&apos;s retrieval date); a listing does not prove current unpaid delinquency or active foreclosure.
              </span>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
