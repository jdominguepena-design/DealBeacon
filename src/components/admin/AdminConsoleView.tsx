'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { IngestionRunDTO, SourceRecordDTO, SignalDTO } from '@/types';
import { SCORING_CONFIG } from '@/lib/scoring/scoring.config';
import {
  ShieldAlert,
  Database,
  RotateCw,
  FileCode,
  Sliders,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { SectionCard, SectionCardHeader } from '@/components/ui/SectionCard';

interface AdminConsoleViewProps {
  runs: IngestionRunDTO[];
  sourceRecords: SourceRecordDTO[];
  signals: SignalDTO[];
  propertiesCount: number;
}

export function AdminConsoleView({
  runs,
  sourceRecords,
  signals,
  propertiesCount,
}: AdminConsoleViewProps) {
  const router = useRouter();
  const [recalculating, setRecalculating] = useState(false);
  const [recalcMessage, setRecalcMessage] = useState<{
    type: 'success' | 'notice';
    text: string;
  } | null>(null);
  const [selectedRecord, setSelectedRecord] = useState<SourceRecordDTO | null>(
    sourceRecords[0] || null
  );

  const handleRecalculate = async () => {
    setRecalculating(true);
    setRecalcMessage(null);
    try {
      const res = await fetch('/api/admin/recalculate', { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.success) {
        setRecalcMessage({
          type: 'success',
          text: `Successfully recalculated opportunity scores for ${data.updatedCount} properties.`,
        });
        router.refresh();
      } else {
        setRecalcMessage({
          type: 'notice',
          text:
            data.message ||
            data.error ||
            'Score recalculation is intentionally disabled by feature safeguards (HTTP 501).',
        });
      }
    } catch (err) {
      console.error(err);
      setRecalcMessage({
        type: 'notice',
        text: 'Unable to reach recalculation endpoint.',
      });
    } finally {
      setRecalculating(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner & Quick Actions */}
      <section className="bg-white border border-slate-200 border-t-[3px] border-t-brand-navy rounded-xl p-5 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-brand-navy shrink-0" aria-hidden="true" />
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              Data Ingestion &amp; Provenance Operations
            </h1>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-300">
              Local Dev Admin
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-600">
            Monitor ingestion runs, inspect immutable raw source payloads, and review scoring engine parameters.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Link
            href="/admin/hotline-review"
            className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-white hover:bg-slate-50 text-brand-navy font-semibold text-xs border border-slate-300 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Hotline Candidate Review</span>
          </Link>

          <button
            type="button"
            onClick={handleRecalculate}
            disabled={recalculating}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-xs transition shadow-xs disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            <RotateCw
              className={`w-4 h-4 ${recalculating ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{recalculating ? 'Recalculating...' : 'Recalculate All Scores'}</span>
          </button>
        </div>
      </section>

      {recalcMessage && (
        <div
          role="status"
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
            recalcMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-950'
          }`}
        >
          {recalcMessage.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
          )}
          <span>{recalcMessage.text}</span>
        </div>
      )}

      {/* Summary Ingestion Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-1">
          <span className="text-[11px] uppercase font-semibold text-slate-500 tracking-wider">
            Total Properties Resolved
          </span>
          <div className="text-2xl font-bold text-slate-900 tabular-nums">
            {propertiesCount.toLocaleString()}
          </div>
          <span className="text-xs text-slate-600">Douglas County Omaha Parcels</span>
        </div>

        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-1">
          <span className="text-[11px] uppercase font-semibold text-slate-500 tracking-wider">
            Immutable Source Records
          </span>
          <div className="text-2xl font-bold text-brand-navy tabular-nums">
            {sourceRecords.length.toLocaleString()}
          </div>
          <span className="text-xs text-slate-600">Preserved Raw Ingestion Payloads</span>
        </div>

        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-1">
          <span className="text-[11px] uppercase font-semibold text-slate-500 tracking-wider">
            Distress Signals Derived
          </span>
          <div className="text-2xl font-bold text-emerald-700 tabular-nums">
            {signals.length.toLocaleString()}
          </div>
          <span className="text-xs text-slate-600">Linked to Source Provenance</span>
        </div>
      </div>

      {/* Two Column: Ingestion Runs & Raw Source Record JSON Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <SectionCard>
          <SectionCardHeader
            title="Ingestion Runs Log"
            icon={<Database className="w-4 h-4" aria-hidden="true" />}
            action={
              <span className="text-xs font-medium text-slate-600 tabular-nums">
                {runs.length} Runs
              </span>
            }
          />
          <div className="p-4 sm:p-5 space-y-2.5 max-h-[420px] overflow-y-auto">
            {runs.map((run) => (
              <div
                key={run.id}
                className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 truncate">
                    {run.sourceName}
                  </span>
                  <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 shrink-0">
                    {run.status}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-slate-600 text-[11px] pt-0.5 tabular-nums">
                  <span>
                    Records: <strong className="text-slate-900">{run.recordsIngested}</strong> · Signals:{' '}
                    <strong className="text-slate-900">{run.signalsCreated}</strong>
                  </span>
                  <span>{new Date(run.startedAt).toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>
        </SectionCard>

        <SectionCard>
          <SectionCardHeader
            title="Source Record Provenance Inspector"
            icon={<FileCode className="w-4 h-4" aria-hidden="true" />}
            action={
              <span className="text-[11px] font-medium text-slate-500">
                Immutable Raw Payload
              </span>
            }
          />
          <div className="p-4 sm:p-5 space-y-3">
            <div>
              <label
                htmlFor="admin-source-record-select"
                className="text-xs font-medium text-slate-700 block mb-1"
              >
                Select Source Record to Inspect
              </label>
              <select
                id="admin-source-record-select"
                value={selectedRecord?.id || ''}
                onChange={(e) => {
                  const found = sourceRecords.find((s) => s.id === e.target.value);
                  setSelectedRecord(found || null);
                }}
                className="w-full h-9 bg-white border border-slate-300 rounded-lg px-3 text-xs text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
              >
                {sourceRecords.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.sourceName} — External ID: {s.sourceRecordId}
                  </option>
                ))}
              </select>
            </div>

            {selectedRecord ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span>
                    Ingested: {new Date(selectedRecord.ingestedAt).toLocaleString()}
                  </span>
                  <span className="text-emerald-700 font-semibold">
                    {selectedRecord.matchedStatus}
                  </span>
                </div>
                <pre className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono text-slate-800 overflow-x-auto max-h-64">
                  {JSON.stringify(selectedRecord.rawPayloadJson, null, 2)}
                </pre>
              </div>
            ) : (
              <p className="text-xs text-slate-600">No source records to display.</p>
            )}
          </div>
        </SectionCard>
      </div>

      {/* Configurable Scoring Engine Weights Matrix */}
      <SectionCard>
        <SectionCardHeader
          title="Opportunity Scoring Configuration Matrix"
          subtitle="Reference view of calibrated scoring parameters (stored scores remain disabled in public UI)."
          icon={<Sliders className="w-4 h-4" aria-hidden="true" />}
          action={
            <span className="text-[11px] font-mono text-slate-600 bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
              src/lib/scoring/scoring.config.ts
            </span>
          }
        />

        <div className="p-4 sm:p-5 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          {/* Financial Distress Rules */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">Financial Distress</span>
              <span className="text-[11px] font-semibold text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                Max {SCORING_CONFIG.categories.FINANCIAL_DISTRESS.maxPoints} pts
              </span>
            </div>
            <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
              <li className="flex justify-between gap-2">
                <span>Multi-Year Tax Delinquent</span>
                <span className="text-emerald-700 font-semibold">
                  +{SCORING_CONFIG.categories.FINANCIAL_DISTRESS.rules.TAX_DELINQUENT_MULTI_YEAR.points}
                </span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Single-Year Tax Delinquent</span>
                <span className="text-emerald-700 font-semibold">
                  +{SCORING_CONFIG.categories.FINANCIAL_DISTRESS.rules.TAX_DELINQUENT_SINGLE_YEAR.points}
                </span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Delinquent Balance &gt; $3k</span>
                <span className="text-emerald-700 font-semibold">
                  +{SCORING_CONFIG.categories.FINANCIAL_DISTRESS.rules.HIGH_DELINQUENT_BALANCE.points}
                </span>
              </li>
            </ul>
          </div>

          {/* Property Distress Rules */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">Property Distress</span>
              <span className="text-[11px] font-semibold text-amber-900 bg-amber-50 px-2 py-0.5 rounded border border-amber-300">
                Max {SCORING_CONFIG.categories.PROPERTY_DISTRESS.maxPoints} pts
              </span>
            </div>
            <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
              <li className="flex justify-between gap-2">
                <span>Severe / Demo (Active Fresh / Stale)</span>
                <span className="text-emerald-700 font-semibold whitespace-nowrap">
                  +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.CODE_ACTIVE_FEED_SEVERE.points} / +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.CODE_ACTIVE_FEED_SEVERE_STALE.points}
                </span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Confirmed Code (Active Fresh / Stale)</span>
                <span className="text-emerald-700 font-semibold whitespace-nowrap">
                  +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.CODE_ACTIVE_FEED_CONFIRMED.points} / +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.CODE_ACTIVE_FEED_CONFIRMED_STALE.points}
                </span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Historical Baseline (Severe / Open / Pend.)</span>
                <span className="text-slate-700 font-semibold whitespace-nowrap">
                  +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.CODE_HISTORICAL_UNCONFIRMED_SEVERE.points} / +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.CODE_HISTORICAL_UNCONFIRMED_STANDARD.points} / +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.CODE_HISTORICAL_UNCONFIRMED_PENDING.points}
                </span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Vacancy (Fresh / Stale / Capped)</span>
                <span className="text-emerald-700 font-semibold whitespace-nowrap">
                  +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.VACANCY_LATEST_ACTIVE_FEED.points} / +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.VACANCY_LATEST_ACTIVE_FEED_STALE.points} / +{SCORING_CONFIG.categories.PROPERTY_DISTRESS.rules.VACANCY_SAME_CASE_CAPPED_STALE.points}
                </span>
              </li>
            </ul>
          </div>

          {/* Ownership & Bonuses */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">Ownership &amp; Convergence</span>
              <span className="text-[11px] font-semibold text-sky-900 bg-sky-50 px-2 py-0.5 rounded border border-sky-200">
                Max {SCORING_CONFIG.categories.OWNERSHIP_SIGNALS.maxPoints} pts
              </span>
            </div>
            <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
              <li className="flex justify-between gap-2">
                <span>Absentee (Out-of-State)</span>
                <span className="text-emerald-700 font-semibold">
                  +{SCORING_CONFIG.categories.OWNERSHIP_SIGNALS.rules.ABSENTEE_OUT_OF_STATE.points}
                </span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Absentee (In-State)</span>
                <span className="text-emerald-700 font-semibold">
                  +{SCORING_CONFIG.categories.OWNERSHIP_SIGNALS.rules.ABSENTEE_IN_STATE.points}
                </span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Long Tenure (&gt;15 Years)</span>
                <span className="text-emerald-700 font-semibold">
                  +{SCORING_CONFIG.categories.OWNERSHIP_SIGNALS.rules.LONG_TERM_OWNERSHIP.points}
                </span>
              </li>
              <li className="flex justify-between gap-2">
                <span>Multi-Distress Convergence Bonus</span>
                <span className="text-emerald-700 font-semibold">
                  +{SCORING_CONFIG.categories.COMPOUND_BONUS.points}
                </span>
              </li>
            </ul>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
