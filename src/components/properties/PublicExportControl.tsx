'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  LogIn,
} from 'lucide-react';
import type { DiscoveryFilterParams } from '@/lib/properties/filter-helpers';
import { MAX_PUBLIC_EXPORT_ROWS } from '@/lib/research/constants';
import { clearResearchSyncStore } from '@/lib/research/sync-store';
import {
  EXCEL_PIN_IMPORT_NOTE,
  buildPublicExportUrl,
  downloadCsvFromEndpoint,
} from '@/lib/export/client-download';

export interface PublicExportControlProps {
  currentFilters: DiscoveryFilterParams;
  isAuthenticated: boolean;
  totalRecords: number;
  returnPath: string;
  hasRangeWarnings?: boolean;
}

interface ExportFeedbackState {
  kind: 'success' | 'warning' | 'error';
  text: string;
  authExpired?: boolean;
}

export function PublicExportControl({
  currentFilters,
  isAuthenticated,
  totalRecords,
  returnPath,
  hasRangeWarnings = false,
}: PublicExportControlProps) {
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState<ExportFeedbackState | null>(null);
  const inFlightRef = useRef(false);

  const exportUrl = buildPublicExportUrl(currentFilters);
  const loginHref = `/login?next=${encodeURIComponent(returnPath)}`;
  const registerHref = `/register?next=${encodeURIComponent(returnPath)}`;
  const willTruncate = totalRecords > MAX_PUBLIC_EXPORT_ROWS;
  const exportDisabled = exporting || totalRecords === 0 || hasRangeWarnings;

  const handleExport = async () => {
    if (!isAuthenticated || inFlightRef.current || exportDisabled) return;

    inFlightRef.current = true;
    setExporting(true);
    setFeedback(null);

    try {
      const result = await downloadCsvFromEndpoint(exportUrl, {
        fallbackFilename: 'dealbeacon-omaha-properties.csv',
      });

      if (!result.ok) {
        if (result.kind === 'auth_expired') {
          clearResearchSyncStore();
          setFeedback({
            kind: 'error',
            text: result.message,
            authExpired: true,
          });
          return;
        }
        setFeedback({
          kind: 'error',
          text: result.message,
        });
        return;
      }

      const { rowCount, totalMatches, truncated, filename } = result.meta;
      const exportedDisplay =
        rowCount !== null ? rowCount.toLocaleString() : 'matching';
      const totalDisplay =
        totalMatches !== null
          ? totalMatches.toLocaleString()
          : totalRecords.toLocaleString();

      if (truncated) {
        setFeedback({
          kind: 'warning',
          text: `Exported ${exportedDisplay} of ${totalDisplay} matching properties to ${filename}. This CSV contains only the first ${MAX_PUBLIC_EXPORT_ROWS.toLocaleString()} sorted rows — narrow your filters to export all matches.`,
        });
      } else {
        setFeedback({
          kind: 'success',
          text: `Exported ${exportedDisplay} matching ${
            rowCount === 1 ? 'property' : 'properties'
          } to ${filename}.`,
        });
      }
    } finally {
      inFlightRef.current = false;
      setExporting(false);
    }
  };

  return (
    <section
      aria-label="Property Directory CSV Export"
      className="bg-white border border-slate-200 rounded-xl px-3.5 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-2.5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="space-y-0.5 min-w-0">
          <div className="text-xs font-semibold text-slate-900">
            CSV Export{' '}
            <span className="font-normal text-slate-500">
              (up to {MAX_PUBLIC_EXPORT_ROWS.toLocaleString()} matching Omaha properties)
            </span>
          </div>
          {isAuthenticated ? (
            <p className="text-[11px] text-slate-600 leading-relaxed">
              {hasRangeWarnings
                ? 'Fix the inverted filter range above before exporting.'
                : totalRecords === 0
                ? 'No matching Omaha properties to export for the current filters.'
                : willTruncate
                ? `Exports the top ${MAX_PUBLIC_EXPORT_ROWS.toLocaleString()} of ${totalRecords.toLocaleString()} matching properties using your current filters and sort order.`
                : `Exports all ${totalRecords.toLocaleString()} matching ${
                    totalRecords === 1 ? 'property' : 'properties'
                  } using your current filters and sort order.`}
            </p>
          ) : (
            <p className="text-[11px] text-slate-600 leading-relaxed">
              Public browsing is always free. A free DealBeacon account is required to download CSV exports (up to{' '}
              {MAX_PUBLIC_EXPORT_ROWS.toLocaleString()} matching properties).
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAuthenticated ? (
            <button
              type="button"
              disabled={exportDisabled}
              data-export-url={exportUrl}
              onClick={handleExport}
              className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-brand-navy border border-slate-300 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
            >
              {exporting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                  <span>Exporting CSV...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Export CSV</span>
                </>
              )}
            </button>
          ) : (
            <>
              <Link
                href={loginHref}
                className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 whitespace-nowrap"
              >
                <LogIn className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Sign in to Export CSV</span>
              </Link>
              <Link
                href={registerHref}
                className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 whitespace-nowrap"
              >
                Create free account
              </Link>
            </>
          )}
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-snug">
        {EXCEL_PIN_IMPORT_NOTE}
      </p>

      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          aria-live={feedback.kind === 'error' ? 'assertive' : 'polite'}
          className={`flex items-start gap-2 px-3 py-2 rounded-lg border text-xs ${
            feedback.kind === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : feedback.kind === 'warning'
              ? 'bg-amber-50 border-amber-200 text-amber-950'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          {feedback.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
          ) : feedback.kind === 'warning' ? (
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <div className="space-y-1 min-w-0">
            <p className="leading-snug">{feedback.text}</p>
            {feedback.authExpired && (
              <Link
                href={loginHref}
                className="inline-flex items-center font-semibold text-brand-navy underline"
              >
                Sign in again
              </Link>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
