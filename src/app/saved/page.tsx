import React from 'react';
import Link from 'next/link';
import {
  Bookmark,
  ArrowRight,
  FileWarning,
  Landmark,
  ShieldCheck,
} from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';

export const dynamic = 'force-dynamic';

export default async function SavedPage() {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Saved Properties
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          Organize and revisit verified Omaha parcels you are researching across Douglas County public records.
        </p>
      </div>

      {/* Honest Availability Notice (Feature-Disabled Backend Safeguard Preserved) */}
      <SectionCard className="max-w-2xl mx-auto">
        <div className="p-6 sm:p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto text-brand-navy">
            <Bookmark className="w-5 h-5" aria-hidden="true" />
          </div>

          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold">
              <ShieldCheck className="w-3.5 h-3.5 text-brand-navy" aria-hidden="true" />
              <span>Saving Not Yet Enabled · Free Public-Record Mode</span>
            </span>

            <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight pt-1">
              Personal Saved Lists Are Planned for a Future Phase
            </h2>
          </div>

          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-lg mx-auto">
            DealBeacon is currently operating in free public-record exploration mode across verified City of Omaha parcels. Server-backed saved property lists and research notes are intentionally disabled while core public-record coverage and verification are finalized.
          </p>

          <p className="text-xs text-slate-500 leading-relaxed max-w-lg mx-auto">
            In keeping with DealBeacon&apos;s data integrity standards, synthetic sample properties and temporary browser-only storage are not used as substitutes for real backend saved lists.
          </p>

          <div className="pt-2 flex flex-col items-center gap-3">
            <Link
              href="/properties"
              className="inline-flex items-center justify-center gap-2 min-h-[42px] px-5 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-xs sm:text-sm transition shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <span>Explore Omaha Property Directory</span>
              <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </Link>

            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Link
                href="/properties?codeEnforcementFilter=LATEST_ACTIVE_FEED"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50/70 hover:bg-rose-50 text-rose-800 border border-rose-200 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <FileWarning className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Code Cases (Latest Active Feed)</span>
              </Link>
              <Link
                href="/properties?hasTaxSaleRecord=true"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50/80 hover:bg-amber-50 text-amber-900 border border-amber-200 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <Landmark className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Annual Tax-Sale Snapshots</span>
              </Link>
            </div>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
