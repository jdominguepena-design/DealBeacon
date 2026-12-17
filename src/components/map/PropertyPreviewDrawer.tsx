'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Layers,
  Loader2,
  MapPin,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { LeadStatus, PriorityLevel } from '@/types';
import type { MapPropertyPreviewDTO } from '@/lib/map/types';
import { SCORE_MARKER_SPECS } from '@/lib/map/marker-styles';
import { formatDisplayPropertyType } from '@/lib/ui-helpers';
import { QuickSaveButton } from '@/components/research/QuickSaveButton';

export interface PropertyPreviewDrawerProps {
  propertyId: string | null;
  initialIncludeStack: boolean;
  isAuthenticated: boolean;
  savedStatusMap: Record<string, { status: LeadStatus; priority: PriorityLevel }>;
  returnPath: string;
  onClose: () => void;
  onSelectProperty: (propertyId: string, coordinateKey: string | null) => void;
}

const STACK_PAGE_SIZE = 20;

export function PropertyPreviewDrawer({
  propertyId,
  initialIncludeStack,
  isAuthenticated,
  savedStatusMap,
  returnPath,
  onClose,
  onSelectProperty,
}: PropertyPreviewDrawerProps) {
  const [preview, setPreview] = useState<MapPropertyPreviewDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stackOpen, setStackOpen] = useState(initialIncludeStack);
  const [stackPage, setStackPage] = useState(1);

  useEffect(() => {
    setStackOpen(initialIncludeStack);
    setStackPage(1);
  }, [propertyId, initialIncludeStack]);

  useEffect(() => {
    if (!propertyId) {
      setPreview(null);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const qs = new URLSearchParams();
    if (stackOpen) {
      qs.set('includeStack', 'true');
      qs.set('stackPage', String(stackPage));
      qs.set('stackPageSize', String(STACK_PAGE_SIZE));
    }
    const queryStr = qs.toString();
    const url = `/api/map/preview/${encodeURIComponent(propertyId)}${
      queryStr ? `?${queryStr}` : ''
    }`;

    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          throw new Error(errJson?.error || `Failed to load preview (${res.status}).`);
        }
        return (await res.json()) as MapPropertyPreviewDTO;
      })
      .then((data) => {
        if (!controller.signal.aborted) {
          setPreview(data);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error ? err.message : 'Unable to load property preview.'
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [propertyId, stackOpen, stackPage]);

  if (!propertyId) return null;

  const savedEntry = preview ? savedStatusMap[preview.id] : savedStatusMap[propertyId];
  const scoreSpec = preview ? SCORE_MARKER_SPECS[preview.scoreState] : null;

  return (
    <aside
      aria-label="Property Preview"
      data-testid="property-preview-drawer"
      className="absolute z-20 bottom-3 right-3 left-3 sm:left-auto sm:top-3 sm:bottom-3 sm:w-[370px] max-h-[72vh] sm:max-h-none bg-white border border-slate-200 rounded-2xl shadow-xl flex flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 px-4 py-3 border-b border-slate-200 bg-slate-50/90 shrink-0">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Omaha Public Record Preview
          </p>
          <h2 className="text-sm font-bold text-slate-900 truncate">
            {preview ? preview.address : 'Loading parcel…'}
          </h2>
          {preview && (
            <p className="text-[11px] font-mono text-slate-600 mt-0.5">
              PIN {preview.parcelId} · {preview.city}, {preview.state}{' '}
              {preview.zip ?? ''}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close property preview"
          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
        {loading && !preview && (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin text-brand-navy" aria-hidden="true" />
            <span>Loading verified parcel records…</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {preview && scoreSpec && (
          <>
            {/* Neutral Imagery Placeholder (Phase 2 — zero unverified house photos) */}
            <div className="rounded-xl bg-slate-100 border border-slate-200 px-3 py-4 flex flex-col items-center justify-center text-center gap-1.5">
              <Building2 className="w-6 h-6 text-slate-400" aria-hidden="true" />
              <p className="text-[11px] font-semibold text-slate-700">
                No Verified Street Photo Available
              </p>
              <p className="text-[10px] text-slate-500 leading-snug max-w-[260px]">
                {preview.imagery.disclaimerText}
              </p>
            </div>

            {/* Stacked Multi-Unit Banner & Paginated Selector */}
            {preview.stack.hasMultipleParcels && (
              <div
                className="rounded-xl bg-blue-50/80 border border-blue-200 p-3 space-y-2"
                data-testid="stacked-parcel-selector"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Layers className="w-4 h-4 text-brand-navy shrink-0" aria-hidden="true" />
                    <span className="font-semibold text-brand-navy">
                      {preview.stack.totalParcelsAtCoordinate.toLocaleString()} parcels at these exact coordinates
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStackOpen((v) => !v)}
                    className="text-[11px] font-semibold text-blue-700 hover:underline shrink-0"
                  >
                    {stackOpen ? 'Hide list' : 'Browse all'}
                  </button>
                </div>

                {stackOpen && (
                  <div className="space-y-2 pt-1 border-t border-blue-200/70">
                    {loading && !preview.stack.siblings ? (
                      <div className="py-3 flex items-center justify-center gap-1.5 text-slate-600">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        <span>Loading stacked parcels…</span>
                      </div>
                    ) : preview.stack.siblings ? (
                      <>
                        <div className="max-h-44 overflow-y-auto divide-y divide-blue-100 bg-white rounded-lg border border-blue-200/80">
                          {preview.stack.siblings.items.map((sib) => {
                            const sibSpec = SCORE_MARKER_SPECS[sib.scoreState];
                            const isCurrent = sib.id === preview.id;
                            return (
                              <button
                                key={sib.id}
                                type="button"
                                onClick={() =>
                                  onSelectProperty(
                                    sib.id,
                                    preview.location.coordinateKey
                                  )
                                }
                                className={`w-full text-left px-2.5 py-2 flex items-center justify-between gap-2 hover:bg-blue-50/70 transition ${
                                  isCurrent ? 'bg-blue-50 font-semibold' : ''
                                }`}
                              >
                                <div className="min-w-0">
                                  <p className="text-[11px] font-mono text-slate-800 truncate">
                                    PIN {sib.parcelId}
                                  </p>
                                  <p className="text-[10px] text-slate-500 truncate">
                                    {formatDisplayPropertyType(sib.propertyType)}
                                    {sib.totalAssessedValue !== null
                                      ? ` · $${sib.totalAssessedValue.toLocaleString()}`
                                      : ''}
                                  </p>
                                </div>
                                <span
                                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold border shrink-0 ${sibSpec.badgeClass}`}
                                >
                                  {sib.opportunityScore !== null
                                    ? sib.opportunityScore
                                    : sibSpec.shortLabel}
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-600">
                          <span className="tabular-nums">
                            Page {preview.stack.siblings.meta.page} of{' '}
                            {preview.stack.siblings.meta.totalPages}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={!preview.stack.siblings.meta.hasPreviousPage || loading}
                              onClick={() => setStackPage((p) => Math.max(1, p - 1))}
                              className="inline-flex items-center gap-0.5 px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 disabled:opacity-40 hover:bg-slate-50"
                            >
                              <ChevronLeft className="w-3 h-3" aria-hidden="true" />
                              Prev
                            </button>
                            <button
                              type="button"
                              disabled={!preview.stack.siblings.meta.hasNextPage || loading}
                              onClick={() => setStackPage((p) => p + 1)}
                              className="inline-flex items-center gap-0.5 px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 disabled:opacity-40 hover:bg-slate-50"
                            >
                              Next
                              <ChevronRight className="w-3 h-3" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </>
                    ) : null}
                  </div>
                )}
              </div>
            )}

            {/* Primary Action Row: Profile Link + Authenticated QuickSave */}
            <div className="flex items-center gap-2">
              <Link
                href={`/properties/${encodeURIComponent(preview.id)}`}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <span>View Full Profile</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
              <QuickSaveButton
                propertyId={preview.id}
                isAuthenticated={isAuthenticated}
                initialSaved={Boolean(savedEntry)}
                initialStatus={savedEntry?.status}
                returnPath={returnPath}
                size="mobile"
              />
            </div>

            {/* Opportunity Score v2 Card */}
            <div className="rounded-xl border border-slate-200 p-3 space-y-2 bg-white">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Opportunity Score v2
                  </p>
                  <p className="text-xs font-bold text-slate-900">
                    {scoreSpec.label}
                  </p>
                </div>
                <span
                  className={`inline-flex items-center px-2.5 py-1 rounded-lg text-sm font-bold border tabular-nums ${scoreSpec.badgeClass}`}
                >
                  {preview.opportunityScoreSummary.status === 'SCORED'
                    ? `${preview.opportunityScoreSummary.score}/100`
                    : scoreSpec.shortLabel}
                </span>
              </div>

              {preview.opportunityScoreSummary.status === 'SCORED' && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
                    <ShieldCheck className="w-3 h-3 text-slate-500" aria-hidden="true" />
                    Confidence: {preview.opportunityScoreSummary.dataConfidence}
                  </span>
                  {preview.opportunityScoreSummary.cappedByFreshness && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-medium">
                      <Clock className="w-3 h-3" aria-hidden="true" />
                      Freshness Capped
                    </span>
                  )}
                </div>
              )}

              {/* Top Contributing Signals */}
              {preview.scoreExplanation.topFactors.length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-1.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Top Contributing Signals
                  </p>
                  <ul className="space-y-1">
                    {preview.scoreExplanation.topFactors.map((f) => (
                      <li
                        key={`${f.ruleId}-${f.evidenceId ?? ''}`}
                        className="flex items-start justify-between gap-2 text-[11px]"
                      >
                        <span className="text-slate-700 leading-snug">
                          {f.label}
                        </span>
                        <span className="font-mono font-semibold text-brand-navy shrink-0">
                          +{f.points}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {preview.scoreExplanation.eligibilityReasons.length > 0 && (
                <p className="text-[11px] text-slate-600 pt-1 border-t border-slate-100">
                  {preview.scoreExplanation.eligibilityReasons[0]}
                </p>
              )}
            </div>

            {/* Key Public Property Facts */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                <p className="text-[10px] font-medium text-slate-500">
                  Assessed Value
                </p>
                <p className="text-xs font-bold text-slate-900 tabular-nums mt-0.5">
                  {preview.assessmentSummary?.totalAssessedValue !== null &&
                  preview.assessmentSummary?.totalAssessedValue !== undefined
                    ? `$${preview.assessmentSummary.totalAssessedValue.toLocaleString()}`
                    : 'Unavailable'}
                </p>
                <p className="text-[9px] text-slate-500 mt-0.5">
                  Not market value
                </p>
              </div>
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                <p className="text-[10px] font-medium text-slate-500">
                  Property Type
                </p>
                <p className="text-xs font-bold text-slate-900 mt-0.5 truncate">
                  {formatDisplayPropertyType(preview.propertyType)}
                </p>
                <p className="text-[10px] text-slate-500 mt-0.5">
                  {preview.yearBuilt ? `Built ${preview.yearBuilt}` : 'Year N/A'}
                  {preview.squareFeet
                    ? ` · ${preview.squareFeet.toLocaleString()} sf`
                    : ''}
                </p>
              </div>
            </div>

            {/* Historical Tax-Sale & Unverified 311 Disclosures */}
            {preview.signals.hasTaxSaleRecord && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-2.5 space-y-1 text-[11px] text-amber-950">
                <p className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                  Historical Tax-Sale Roll{' '}
                  {preview.signals.taxSaleYears.length > 0
                    ? `(${preview.signals.taxSaleYears.join(', ')})`
                    : ''}
                </p>
                <p className="text-[10px] leading-snug text-amber-900">
                  {preview.signals.taxSaleDisclaimer}
                </p>
              </div>
            )}

            {preview.signals.unverifiedConditionComplaintCount > 0 && (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5 text-[11px] text-slate-700 space-y-0.5">
                <p className="font-semibold">
                  {preview.signals.unverifiedConditionComplaintCount} Unverified 311 Condition{' '}
                  {preview.signals.unverifiedConditionComplaintCount === 1
                    ? 'Report'
                    : 'Reports'}{' '}
                  (0 Score Points)
                </p>
                <p className="text-[10px] text-slate-500 leading-snug">
                  {preview.signals.unverifiedComplaintDisclaimer}
                </p>
              </div>
            )}

            {/* Provenance & Official Links */}
            <div className="pt-2 border-t border-slate-200 space-y-1.5 text-[11px] text-slate-600">
              <p className="flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                <span>
                  Location:{' '}
                  <strong className="text-slate-800">
                    {preview.location.locationQuality === 'VERIFIED_PARCEL_GEOMETRY'
                      ? 'Verified Parcel Geometry (Douglas County GIS)'
                      : preview.location.locationQuality === 'AUTHORITATIVE_ADDRESS_POINT'
                      ? 'Authoritative Address Point'
                      : 'Location Unavailable'}
                  </strong>
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-0.5">
                {preview.assessorUrl && (
                  <a
                    href={preview.assessorUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
                  >
                    <span>County Assessor</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
                {preview.treasurerUrl && (
                  <a
                    href={preview.treasurerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
                  >
                    <span>County Treasurer</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
