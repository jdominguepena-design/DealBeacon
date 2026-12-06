'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import {
  HotlineReviewDatasetDTO,
  HotlineReviewItemDTO,
} from '@/lib/matching/hotline-review-service';
import { CandidateMatchClassification } from '@/lib/matching/hotline-matcher';
import {
  ShieldAlert,
  Search,
  CheckCircle2,
  AlertTriangle,
  Building2,
  FileText,
  Filter,
  Eye,
} from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';

interface HotlineReviewWorkspaceViewProps {
  dataset: HotlineReviewDatasetDTO;
}

type FilterTier = 'ALL' | 'VALIDATION_SAMPLE' | CandidateMatchClassification;

function formatDistance(meters: number | null): string {
  if (meters === null) return 'No distance';
  if (meters === 0) return 'Inside Polygon';
  if (meters < 0.1) return '<0.1m to edge';
  return `${meters.toFixed(1)}m to edge`;
}

export function HotlineReviewWorkspaceView({ dataset }: HotlineReviewWorkspaceViewProps) {
  const [activeTier, setActiveTier] = useState<FilterTier>('VALIDATION_SAMPLE');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItem, setSelectedItem] = useState<HotlineReviewItemDTO | null>(
    dataset.items.find((i) => i.isValidationSample) || dataset.items[0] || null
  );

  // Filtered list based on tier tab and search input
  const filteredItems = useMemo(() => {
    return dataset.items.filter((item) => {
      if (activeTier === 'VALIDATION_SAMPLE' && !item.isValidationSample) {
        return false;
      }
      if (activeTier !== 'ALL' && activeTier !== 'VALIDATION_SAMPLE') {
        if (item.evaluation.classification !== activeTier) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesReq = (item.requestId || '').toLowerCase().includes(q);
        const matchesCat = (item.reportCategory || '').toLowerCase().includes(q);
        const matchesProb = (item.problemType || '').toLowerCase().includes(q);
        const matchesLoc = (item.originalLocationText || '').toLowerCase().includes(q);
        const matchesPin = (item.evaluation.candidatePin || '').toLowerCase().includes(q);
        const matchesAddr = (item.evaluation.candidateAddress || '').toLowerCase().includes(q);
        if (!matchesReq && !matchesCat && !matchesProb && !matchesLoc && !matchesPin && !matchesAddr) {
          return false;
        }
      }

      return true;
    });
  }, [dataset.items, activeTier, searchQuery]);

  const counts = dataset.classificationCounts;

  const getBadgeStyle = (classification: CandidateMatchClassification) => {
    switch (classification) {
      case 'DUAL_EVIDENCE_CANDIDATE':
        return 'bg-emerald-50 text-emerald-800 border-emerald-200';
      case 'SPATIAL_ONLY_CANDIDATE':
        return 'bg-sky-50 text-sky-900 border-sky-200';
      case 'ADDRESS_ONLY_CANDIDATE':
        return 'bg-amber-50 text-amber-900 border-amber-300';
      case 'AMBIGUOUS_MULTI_PARCEL':
      case 'AMBIGUOUS_CONFLICT':
        return 'bg-rose-50 text-rose-800 border-rose-200';
      case 'EXCLUDED_PUBLIC_INFRASTRUCTURE':
      case 'EXCLUDED_RIGHT_OF_WAY':
        return 'bg-indigo-50 text-indigo-800 border-indigo-200';
      case 'UNMATCHED':
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner & Context Header */}
      <section className="bg-white border border-slate-200 border-t-[3px] border-t-brand-navy rounded-xl p-5 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-brand-navy shrink-0" aria-hidden="true" />
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Hotline Candidate Review Workspace
            </h1>
            <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-300">
              Read-Only Audit Mode
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-600">
            Local-development audit workspace for inspecting deterministic Hotline-to-parcel match candidates before permanent association.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <Link
            href="/admin"
            className="inline-flex items-center min-h-[38px] px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs border border-slate-300 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            ← Admin Console
          </Link>
          <div className="px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-right">
            <div className="text-[10px] text-slate-500 uppercase font-semibold">
              Neon DEV Status
            </div>
            <div className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5 justify-end">
              <span className="w-2 h-2 rounded-full bg-emerald-600" aria-hidden="true" />
              <span>0 Mutations (Pure Read-Only)</span>
            </div>
          </div>
        </div>
      </section>

      {/* Disclaimers & Invariant Distinctions Card */}
      <div className="bg-amber-50/70 border border-amber-200 border-l-4 border-l-amber-500 rounded-xl p-4 sm:p-5 text-xs space-y-3">
        <div className="flex items-center gap-2 font-semibold text-amber-950">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" aria-hidden="true" />
          <span>Strict Legal &amp; Data Integrity Classifications</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-slate-700">
          <div className="p-3 rounded-lg bg-white border border-slate-200 space-y-1">
            <span className="font-semibold text-slate-900 block">
              1. Unverified Citizen Complaints
            </span>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              Every Hotline report is an unconfirmed citizen call. It does <strong>not</strong> establish legal property-owner responsibility or constitute an official violation.
            </p>
          </div>
          <div className="p-3 rounded-lg bg-white border border-slate-200 space-y-1">
            <span className="font-semibold text-slate-900 block">
              2. Geographic Candidates Only
            </span>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              Dual-evidence or spatial matches represent spatial consistency with a parcel boundary, not legal culpability for the reported condition.
            </p>
          </div>
          <div className="p-3 rounded-lg bg-white border border-slate-200 space-y-1">
            <span className="font-semibold text-slate-900 block">
              3. Right-of-Way &amp; Infrastructure
            </span>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              Street parking, curbs, potholes, and sidewalks occur in the public domain and are excluded or flagged even when geocoded to an adjacent parcel.
            </p>
          </div>
        </div>
      </div>

      {/* Tier Summary Counters & Filter Bar */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Candidate Tiers &amp; Stratified Samples</span>
          </h2>
          <span className="text-xs text-slate-600 tabular-nums">
            Showing {filteredItems.length} of {dataset.totalReports} records
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          {[
            {
              tier: 'VALIDATION_SAMPLE' as FilterTier,
              label: '50-Sample',
              count: dataset.validationSampleCount,
              sub: 'Stratified Packet',
            },
            {
              tier: 'DUAL_EVIDENCE_CANDIDATE' as FilterTier,
              label: 'Dual Evidence',
              count: counts.DUAL_EVIDENCE_CANDIDATE,
              sub: 'Address + Poly',
            },
            {
              tier: 'SPATIAL_ONLY_CANDIDATE' as FilterTier,
              label: 'Spatial Only',
              count: counts.SPATIAL_ONLY_CANDIDATE,
              sub: 'Poly Containment',
            },
            {
              tier: 'ADDRESS_ONLY_CANDIDATE' as FilterTier,
              label: 'Address Only',
              count: counts.ADDRESS_ONLY_CANDIDATE,
              sub: 'Curbside Offset',
            },
            {
              tier: 'AMBIGUOUS_CONFLICT' as FilterTier,
              label: 'Conflict',
              count: counts.AMBIGUOUS_CONFLICT,
              sub: 'Addr vs Point',
            },
            {
              tier: 'EXCLUDED_PUBLIC_INFRASTRUCTURE' as FilterTier,
              label: 'Infrastructure',
              count: counts.EXCLUDED_PUBLIC_INFRASTRUCTURE,
              sub: 'Pothole / Signal',
            },
            {
              tier: 'EXCLUDED_RIGHT_OF_WAY' as FilterTier,
              label: 'ROW / Corridors',
              count: counts.EXCLUDED_RIGHT_OF_WAY,
              sub: 'Intersections',
            },
            {
              tier: 'ALL' as FilterTier,
              label: 'All Reports',
              count: dataset.totalReports,
              sub: 'Full Inventory',
            },
          ].map((item) => {
            const active = activeTier === item.tier;
            return (
              <button
                key={item.tier}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveTier(item.tier)}
                className={`p-3 rounded-xl border text-left transition flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  active
                    ? 'bg-blue-50/80 border-brand-navy text-brand-navy shadow-xs'
                    : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span className="text-[11px] font-semibold leading-tight">
                  {item.label}
                </span>
                <div className="text-xl font-bold text-slate-900 my-1 tabular-nums">
                  {item.count}
                </div>
                <span className="text-[11px] text-slate-500">{item.sub}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Review Layout: Split Pane Master-Detail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Candidates Table & Search (7 Cols) */}
        <SectionCard className="lg:col-span-7 flex flex-col">
          {/* Search Bar */}
          <div className="p-4 border-b border-slate-200 bg-slate-50/60 flex items-center gap-3">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by RequestID, category, location, PIN, or address..."
                aria-label="Search Hotline review candidates"
                className="w-full h-9 pl-9 pr-3 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-xs font-medium text-blue-700 hover:text-blue-800 hover:underline px-2 py-1"
              >
                Clear
              </button>
            )}
          </div>

          {/* Records List */}
          <div className="overflow-x-auto max-h-[700px] overflow-y-auto divide-y divide-slate-200/80 text-xs">
            {filteredItems.length === 0 ? (
              <div className="p-12 text-center text-slate-600 space-y-2">
                <FileText className="w-8 h-8 mx-auto text-slate-400" aria-hidden="true" />
                <p>No candidate records match your current filter and search query.</p>
              </div>
            ) : (
              filteredItems.map((item) => {
                const isSelected = selectedItem?.reportId === item.reportId;
                const cls = item.evaluation.classification;
                return (
                  <button
                    key={item.reportId}
                    type="button"
                    onClick={() => setSelectedItem(item)}
                    className={`w-full text-left p-3.5 transition flex items-center justify-between gap-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 ${
                      isSelected
                        ? 'bg-blue-50/70 border-l-4 border-l-brand-navy'
                        : 'hover:bg-slate-50 border-l-4 border-l-transparent'
                    }`}
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-semibold text-brand-navy text-xs">
                          #{item.requestId || 'NO-ID'}
                        </span>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded border uppercase tracking-wider ${getBadgeStyle(
                            cls
                          )}`}
                        >
                          {cls.replace('_CANDIDATE', '').replace('EXCLUDED_', '')}
                        </span>
                        {item.isValidationSample && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-300 uppercase">
                            50-Sample
                          </span>
                        )}
                        {item.evaluation.hasRightOfWayProblemTypeWarning && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 uppercase">
                            ROW Issue
                          </span>
                        )}
                      </div>

                      <div className="text-slate-900 font-medium truncate">
                        {item.originalLocationText || 'No location description'}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-600">
                        <span>{item.reportCategory}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.problemType}</span>
                        {item.evaluation.distanceToPolygonMeters !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-slate-700">
                              {formatDistance(item.evaluation.distanceToPolygonMeters)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      {item.evaluation.candidatePin ? (
                        <div className="space-y-0.5">
                          <span className="text-[10px] uppercase font-semibold text-slate-500 block">
                            Candidate PIN
                          </span>
                          <span className="font-mono font-semibold text-slate-900 text-xs">
                            {item.evaluation.candidatePin}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-500 italic">No Parcel</span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </SectionCard>

        {/* Right Column: Read-Only Side-by-Side Comparison Inspector (5 Cols) */}
        <div className="lg:col-span-5 space-y-4">
          {selectedItem ? (
            <SectionCard className="p-5 sm:p-6 space-y-5 lg:sticky lg:top-20">
              {/* Header */}
              <div className="border-b border-slate-200 pb-4 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-mono font-semibold text-brand-navy">
                    Request #{selectedItem.requestId}
                  </span>
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded border uppercase ${getBadgeStyle(
                      selectedItem.evaluation.classification
                    )}`}
                  >
                    {selectedItem.evaluation.classification}
                  </span>
                </div>
                <h3 className="text-base font-semibold text-slate-900">
                  Candidate Association Audit
                </h3>
              </div>

              {/* Side-by-Side Comparison Box */}
              <div className="space-y-2.5">
                <span className="text-[11px] uppercase font-semibold text-slate-500 tracking-wider block">
                  Side-by-Side Location &amp; Geometry Comparison
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  {/* Left: Citizen Report Source */}
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    <div className="flex items-center gap-1.5 text-brand-navy font-semibold text-[11px]">
                      <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Citizen Report Source</span>
                    </div>
                    <div className="space-y-0.5">
                      <span className="text-[10px] text-slate-500 uppercase font-semibold">
                        Location Text
                      </span>
                      <p className="text-slate-900 font-medium text-xs break-words">
                        {selectedItem.originalLocationText || 'None'}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <span className="text-[10px] text-slate-500 uppercase font-semibold">
                        Category / Problem
                      </span>
                      <p className="text-slate-700 text-xs">
                        {selectedItem.reportCategory} / {selectedItem.problemType}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <span className="text-[10px] text-slate-500 uppercase font-semibold">
                        Normalized Address
                      </span>
                      <p className="font-mono text-brand-navy text-[11px] break-words">
                        {selectedItem.evaluation.normalizedReportAddress || 'None'}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <span className="text-[10px] text-slate-500 uppercase font-semibold">
                        WGS84 Coordinates
                      </span>
                      <p className="font-mono text-slate-600 text-[11px]">
                        {selectedItem.latitude
                          ? `${selectedItem.latitude.toFixed(5)}, ${selectedItem.longitude?.toFixed(5)}`
                          : 'No coordinates'}
                      </p>
                    </div>
                  </div>

                  {/* Right: Douglas County Assessor Parcel */}
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    <div className="flex items-center gap-1.5 text-emerald-800 font-semibold text-[11px]">
                      <Building2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Candidate Parcel</span>
                    </div>
                    <div className="space-y-0.5">
                      <span className="text-[10px] text-slate-500 uppercase font-semibold">
                        Assessor PIN
                      </span>
                      <p className="font-mono text-slate-900 font-bold text-xs">
                        {selectedItem.evaluation.candidatePin || 'None Resolved'}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <span className="text-[10px] text-slate-500 uppercase font-semibold">
                        Assessor Situs Address
                      </span>
                      <p className="font-mono text-emerald-800 text-[11px] break-words">
                        {selectedItem.evaluation.candidateAddress || 'No Situs Match'}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <span className="text-[10px] text-slate-500 uppercase font-semibold">
                        Polygon Relationship
                      </span>
                      <p className="text-xs font-semibold">
                        {selectedItem.evaluation.spatialContainment ? (
                          <span className="text-emerald-700 inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>Point Inside Polygon</span>
                          </span>
                        ) : selectedItem.evaluation.distanceToPolygonMeters !== null ? (
                          <span className="text-amber-800 inline-flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{formatDistance(selectedItem.evaluation.distanceToPolygonMeters)}</span>
                          </span>
                        ) : (
                          <span className="text-slate-600">No Spatial Overlap</span>
                        )}
                      </p>
                    </div>
                    <div className="space-y-0.5">
                      <span className="text-[10px] text-slate-500 uppercase font-semibold">
                        Address Matching
                      </span>
                      <p className="text-xs font-semibold">
                        {selectedItem.evaluation.addressMatch ? (
                          <span className="text-emerald-700">Authoritative Situs Match</span>
                        ) : (
                          <span className="text-slate-600">Address Mismatch or None</span>
                        )}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Rationale & Warnings Box */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                <span className="text-[11px] uppercase font-semibold text-slate-500 tracking-wider block">
                  Matching Engine Evaluation Rationale
                </span>
                <p className="text-slate-800 leading-relaxed font-mono text-[11px] break-words">
                  {selectedItem.evaluation.locationConsistencyNotes}
                </p>

                {selectedItem.evaluation.hasRightOfWayProblemTypeWarning && (
                  <div className="mt-2 p-2.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-950 text-[11px] flex items-start gap-2">
                    <AlertTriangle
                      className="w-4 h-4 shrink-0 text-indigo-700 mt-0.5"
                      aria-hidden="true"
                    />
                    <span>
                      <strong>Public Right-of-Way Warning:</strong> Complaint problem type (
                      {selectedItem.problemType}) refers to on-street vehicles, curbs, or sidewalks. Do not assume property owner responsibility.
                    </span>
                  </div>
                )}
              </div>

              {/* Audit Decision Safeguard Notice */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-center text-xs space-y-1">
                <span className="text-[11px] uppercase font-semibold text-slate-600 tracking-wider block">
                  Decision Persistence Status
                </span>
                <p className="text-slate-600 text-[11px]">
                  No approval buttons or database update handlers are enabled. All associations remain read-only in-memory candidates.
                </p>
              </div>
            </SectionCard>
          ) : (
            <SectionCard className="p-8 text-center text-slate-600 space-y-2">
              <Eye className="w-8 h-8 mx-auto text-slate-400" aria-hidden="true" />
              <p className="text-xs">Select any candidate record from the table to inspect details.</p>
            </SectionCard>
          )}
        </div>
      </div>
    </div>
  );
}
