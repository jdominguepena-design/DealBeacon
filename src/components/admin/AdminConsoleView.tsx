'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { IngestionRunDTO, SourceRecordDTO, SignalDTO } from '@/types';
import { SCORING_CONFIG_V2 } from '@/lib/scoring/v2';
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

      {/* Calibrated Opportunity Scoring v2 Configuration Matrix (Read-Only) */}
      <SectionCard id="scoring-v2-matrix">
        <SectionCardHeader
          title="Opportunity Scoring v2 Configuration Matrix"
          subtitle="Read-only reference of calibrated v2.0.0 weights (45 / 20 / 16 / 9 / 10), tier thresholds (50 / 30 / 15), and accuracy safeguards. Bulk HTTP recalculation remains disabled (501)."
          icon={<Sliders className="w-4 h-4" aria-hidden="true" />}
          action={
            <span className="text-[11px] font-mono text-slate-600 bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
              src/lib/scoring/v2/config.ts · v{SCORING_CONFIG_V2.scoreVersion}
            </span>
          }
        />

        <div className="p-4 sm:p-5 space-y-4 text-xs">
          {/* Five Calibrated Category Weight Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* 1. Code Enforcement (45 pts) */}
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">1. Code Enforcement</span>
                <span className="text-[11px] font-semibold text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200 tabular-nums">
                  Max {SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.maxPoints} pts
                </span>
              </div>
              <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
                <li className="flex justify-between gap-2">
                  <span>Active Severe / Demo (Fresh / Stale)</span>
                  <span className="text-emerald-700 font-semibold whitespace-nowrap">
                    +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_ACTIVE_SEVERE_FRESH.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_ACTIVE_SEVERE_STALE.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Active Confirmed (Fresh / Stale)</span>
                  <span className="text-emerald-700 font-semibold whitespace-nowrap">
                    +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_ACTIVE_CONFIRMED_FRESH.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_ACTIVE_CONFIRMED_STALE.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Active Pending (Fresh / Stale)</span>
                  <span className="text-slate-700 font-semibold whitespace-nowrap">
                    +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_ACTIVE_PENDING_FRESH.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_ACTIVE_PENDING_STALE.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Vacancy (Fresh / Stale / Same-Case)</span>
                  <span className="text-emerald-700 font-semibold whitespace-nowrap">
                    +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.VACANCY_ACTIVE_FRESH.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.VACANCY_ACTIVE_STALE.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.VACANCY_SAME_CASE_CAPPED_STALE.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Repeat Open 24m (Fresh / Stale / Hist.)</span>
                  <span className="text-slate-700 font-semibold whitespace-nowrap">
                    +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_REPEAT_ACTIVE_24M_FRESH.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_REPEAT_ACTIVE_24M_STALE.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_REPEAT_HISTORICAL_24M.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Historical 2024 (Severe / Open / Pend.)</span>
                  <span className="text-slate-700 font-semibold whitespace-nowrap">
                    +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_HISTORICAL_OPEN_SEVERE.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_HISTORICAL_OPEN_STANDARD.points} / +{SCORING_CONFIG_V2.categories.CODE_ENFORCEMENT.rules.CODE_HISTORICAL_OPEN_PENDING.points}
                  </span>
                </li>
              </ul>
            </div>

            {/* 2. Historical Tax Sale (20 pts) */}
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">2. Historical Tax Sale</span>
                <span className="text-[11px] font-semibold text-amber-900 bg-amber-50 px-2 py-0.5 rounded border border-amber-300 tabular-nums">
                  Max {SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.maxPoints} pts
                </span>
              </div>
              <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
                <li className="flex justify-between gap-2">
                  <span>Recent Annual Roll (≤{SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.recentRollMaxAgeYears} yrs)</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.rules.TAX_SALE_RECENT_ROLL.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Older Annual Roll (3–{SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.olderRollMaxAgeYears} yrs)</span>
                  <span className="text-slate-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.rules.TAX_SALE_OLDER_ROLL.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Aged / Unspecified Roll Year</span>
                  <span className="text-slate-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.rules.TAX_SALE_AGED_OR_UNSPECIFIED_ROLL.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Multi-Year Roll Appearance (2+ yrs)</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.rules.TAX_SALE_MULTI_YEAR_APPEARANCE.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Nominal Certificate (&lt;${SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.nominalCertificateThresholdDollars} Cap)</span>
                  <span className="text-amber-800 font-semibold">
                    +{SCORING_CONFIG_V2.categories.TAX_SALE_HISTORY.rules.TAX_SALE_NOMINAL_CERTIFICATE_CAPPED.points} max
                  </span>
                </li>
              </ul>
            </div>

            {/* 3. Ownership & Tenure (16 pts) */}
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">3. Ownership &amp; Tenure</span>
                <span className="text-[11px] font-semibold text-blue-900 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 tabular-nums">
                  Max {SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.maxPoints} pts ({SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.standaloneMaxPoints} solo)
                </span>
              </div>
              <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
                <li className="flex justify-between gap-2">
                  <span>Out-of-State Mailing (Est.)</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.rules.OWNER_OUT_OF_STATE.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>In-State Likely Absentee (Est.)</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.rules.OWNER_ABSENTEE_IN_STATE.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Valid Transfer Tenure ({SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.longTenureMinYears}+ yrs)</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.rules.TRANSFER_TENURE_LONG.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Valid Transfer Tenure ({SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.mediumTenureMinYears}–{SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.longTenureMinYears - 1} yrs)</span>
                  <span className="text-slate-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.OWNERSHIP_AND_TENURE.rules.TRANSFER_TENURE_MEDIUM.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>UNKNOWN Tri-State Classification</span>
                  <span className="text-slate-500 font-mono">0 pts</span>
                </li>
              </ul>
            </div>

            {/* 4. Authoritative Recency (9 pts) */}
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">4. Authoritative Recency</span>
                <span className="text-[11px] font-semibold text-indigo-900 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200 tabular-nums">
                  Max {SCORING_CONFIG_V2.categories.SIGNAL_RECENCY.maxPoints} pts
                </span>
              </div>
              <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
                <li className="flex justify-between gap-2">
                  <span>Municipal Event ≤ 30 Days</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.SIGNAL_RECENCY.rules.RECENCY_UNDER_30_DAYS.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Municipal Event 31–90 Days</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.SIGNAL_RECENCY.rules.RECENCY_31_TO_90_DAYS.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Municipal Event 91–180 Days</span>
                  <span className="text-slate-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.SIGNAL_RECENCY.rules.RECENCY_91_TO_180_DAYS.points}
                  </span>
                </li>
              </ul>
            </div>

            {/* 5. Independent Convergence (10 pts) */}
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">5. Independent Convergence</span>
                <span className="text-[11px] font-semibold text-white bg-brand-navy px-2 py-0.5 rounded border border-brand-navy tabular-nums">
                  Max {SCORING_CONFIG_V2.categories.SIGNAL_CONVERGENCE.maxPoints} pts
                </span>
              </div>
              <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
                <li className="flex justify-between gap-2">
                  <span>3-Way Independent Pillars</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.SIGNAL_CONVERGENCE.rules.CONVERGENCE_THREE_WAY.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>2-Way Independent Pillars</span>
                  <span className="text-emerald-700 font-semibold">
                    +{SCORING_CONFIG_V2.categories.SIGNAL_CONVERGENCE.rules.CONVERGENCE_TWO_WAY.points}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Quarantined / Closed / 311 Signals</span>
                  <span className="text-slate-500 font-mono">0 pts (excluded)</span>
                </li>
              </ul>
            </div>

            {/* Calibrated Score Tiers & Safeguards */}
            <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">Calibrated Tiers &amp; Safeguards</span>
                <span className="text-[11px] font-mono text-slate-600">
                  {SCORING_CONFIG_V2.tiers.highSignalMinScore} / {SCORING_CONFIG_V2.tiers.moderateSignalMinScore} / {SCORING_CONFIG_V2.tiers.mildSignalMinScore}
                </span>
              </div>
              <ul className="space-y-1.5 text-slate-600 text-xs pt-1 tabular-nums">
                <li className="flex justify-between gap-2">
                  <span>High Signal Cluster</span>
                  <span className="font-semibold text-brand-navy">
                    {SCORING_CONFIG_V2.tiers.highSignalMinScore}–{SCORING_CONFIG_V2.maxScore}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Moderate Signal Cluster</span>
                  <span className="font-semibold text-amber-900">
                    {SCORING_CONFIG_V2.tiers.moderateSignalMinScore}–{SCORING_CONFIG_V2.tiers.highSignalMinScore - 1}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Mild Signal Cluster</span>
                  <span className="font-semibold text-sky-900">
                    {SCORING_CONFIG_V2.tiers.mildSignalMinScore}–{SCORING_CONFIG_V2.tiers.moderateSignalMinScore - 1}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Low / Context Only</span>
                  <span className="font-semibold text-slate-700">
                    0–{SCORING_CONFIG_V2.tiers.mildSignalMinScore - 1}
                  </span>
                </li>
                <li className="flex justify-between gap-2">
                  <span>Public / Exempt / Utility</span>
                  <span className="font-semibold text-slate-600">Not Ranked</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
