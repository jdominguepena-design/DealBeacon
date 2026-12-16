import React from 'react';
import { PropertyTaxLienDTO } from '@/lib/repositories/property-repository';
import { Landmark, AlertCircle, Calendar, ExternalLink } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { ExpandableNotice } from '@/components/ui/ExpandableNotice';

interface TaxLiensCardProps {
  taxLiens?: PropertyTaxLienDTO[];
  treasurerUrl?: string | null;
  assessorUrl?: string | null;
}

export function TaxLiensCard({
  taxLiens = [],
  treasurerUrl = null,
  assessorUrl = null,
}: TaxLiensCardProps) {
  const liens = taxLiens || [];

  // Approved Stage 18a/18e pattern: compact expandable disclosure when 0 tax-sale listings exist
  if (liens.length === 0) {
    return (
      <div id="tax-records">
        <ExpandableNotice
          title="Assessments & Delinquent Tax-Sale Snapshots"
          summary="0 observed listings in imported annual tax-sale snapshots · Verify current taxes with Douglas County Treasurer"
          icon={<Landmark className="w-4 h-4 text-brand-navy" aria-hidden="true" />}
          defaultOpen={false}
        >
          <p>
            <strong className="text-slate-900">No matching record in imported annual tax-sale snapshot:</strong>{' '}
            This parcel does not appear in DealBeacon&apos;s currently imported Douglas County Treasurer annual delinquent tax-sale snapshot rolls (primarily 2024 roll records). Absence from this imported snapshot does <strong>not</strong> certify that all general property taxes, special assessments, or municipal fees are current.
          </p>
          <p>
            Full historical tax assessment ledgers and real-time payment balances are maintained directly by Douglas County:
          </p>
          {(treasurerUrl || assessorUrl) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {treasurerUrl && (
                <a
                  href={treasurerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-brand-navy border border-slate-300 font-semibold text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <span>Douglas County Treasurer Tax Lookup</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
              {assessorUrl && (
                <a
                  href={assessorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-medium text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <span>Assessor Valuation Record</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
          )}
        </ExpandableNotice>
      </div>
    );
  }

  return (
    <SectionCard id="tax-records">
      {/* Header */}
      <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 shrink-0">
            <Landmark className="w-4 h-4" aria-hidden="true" />
          </span>
          <h2 className="text-base font-semibold text-slate-900 tracking-tight">
            Assessments &amp; Delinquent Tax-Sale Snapshots
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-300 tabular-nums">
            {liens.length} Observed Listing{liens.length === 1 ? '' : 's'}
          </span>
          {treasurerUrl && (
            <a
              href={treasurerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-800 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <span>Treasurer Lookup</span>
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        {/* Snapshot Nature & Non-Foreclosure Notice */}
        <div className="p-3.5 rounded-lg bg-amber-50/70 border border-amber-200 border-l-4 border-l-amber-500 text-xs space-y-1">
          <div className="flex items-center gap-2 text-amber-950 font-semibold">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-700" aria-hidden="true" />
            <span>ANNUAL TAX-SALE SNAPSHOT OBSERVATION — NOT ACTIVE FORECLOSURE</span>
          </div>
          <p className="text-slate-700 text-[11px] leading-relaxed">
            Records represent appearances in the Douglas County Treasurer annual delinquent tax-sale listing. A snapshot observation indicates that a tax-sale certificate was offered or issued for the specified <strong>Tax-Sale Roll Year</strong>. It does not prove a current unpaid balance, active judicial foreclosure, sheriff sale, or deed forfeiture. The <strong>Retrieved by DealBeacon</strong> date reflects when DealBeacon imported the County snapshot, not the date of a tax sale or current payment status.
          </p>
        </div>

        {/* Desktop Table (md+) */}
        <div className="hidden md:block overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[11px] font-semibold uppercase tracking-wider">
                <th scope="col" className="py-2.5 px-3.5">Tax-Sale Roll Year (Publisher)</th>
                <th scope="col" className="py-2.5 px-3.5">Certificate Amount</th>
                <th scope="col" className="py-2.5 px-3.5">Snapshot Status</th>
                <th scope="col" className="py-2.5 px-3.5">Retrieved by DealBeacon</th>
                <th scope="col" className="py-2.5 px-3.5">Source Match</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 text-slate-700 bg-white">
              {liens.map((lien) => {
                const firstObserved = lien.firstObservedAt
                  ? new Date(lien.firstObservedAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                      timeZone: 'UTC',
                    })
                  : '—';

                const lastObserved = lien.lastObservedAt
                  ? new Date(lien.lastObservedAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                      timeZone: 'UTC',
                    })
                  : null;

                return (
                  <tr key={lien.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-3.5 font-semibold text-slate-900 font-mono tabular-nums">
                      {lien.taxYear || 'Unspecified'}
                    </td>
                    <td className="py-3 px-3.5 font-semibold text-brand-navy font-mono tabular-nums">
                      {lien.amountFormatted ||
                        (lien.amountCents !== null
                          ? `$${(lien.amountCents / 100).toFixed(2)}`
                          : 'Amount Unlisted')}
                    </td>
                    <td className="py-3 px-3.5">
                      <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300">
                        {lien.observationStatus}
                      </span>
                    </td>
                    <td className="py-3 px-3.5 text-slate-600 text-[11px] tabular-nums">
                      <div className="inline-flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                        <span>
                          {firstObserved}
                          {lastObserved && lastObserved !== firstObserved
                            ? ` to ${lastObserved}`
                            : ''}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-3.5">
                      <div className="space-y-0.5">
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 inline-block">
                          PIN {lien.sourcePin} ({lien.matchStatus})
                        </span>
                        <span className="text-[10px] font-mono text-slate-500 block">
                          {lien.sourceName} OID #{lien.sourceObjectId}
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards (<md) — zero horizontal overflow from 320px upwards */}
        <div className="md:hidden space-y-2.5">
          {liens.map((lien) => {
            const firstObserved = lien.firstObservedAt
              ? new Date(lien.firstObservedAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  timeZone: 'UTC',
                })
              : '—';

            const lastObserved = lien.lastObservedAt
              ? new Date(lien.lastObservedAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  timeZone: 'UTC',
                })
              : null;

            return (
              <div
                key={lien.id}
                className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-900">
                    Tax-Sale Roll Year: {lien.taxYear || 'Unspecified'}
                  </span>
                  <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300">
                    {lien.observationStatus}
                  </span>
                </div>
                <div className="text-sm font-bold font-mono text-brand-navy tabular-nums">
                  {lien.amountFormatted ||
                    (lien.amountCents !== null
                      ? `$${(lien.amountCents / 100).toFixed(2)}`
                      : 'Amount Unlisted')}
                </div>
                <div className="text-[11px] text-slate-600 tabular-nums">
                  Retrieved by DealBeacon: {firstObserved}
                  {lastObserved && lastObserved !== firstObserved
                    ? ` (re-checked ${lastObserved})`
                    : ''}
                </div>
                <div className="text-[10px] font-mono text-slate-500 break-all">
                  PIN {lien.sourcePin} ({lien.matchStatus}) · OID #{lien.sourceObjectId}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </SectionCard>
  );
}
