import React from 'react';
import { getDashboardMetrics } from '@/lib/repositories/property-repository';
import { KPIStats } from '@/components/dashboard/KPIStats';
import { RealPropertyPreviewFeed } from '@/components/dashboard/RealPropertyPreviewFeed';
import { PropertyTypeDistribution } from '@/components/dashboard/PropertyTypeDistribution';
import { HeroSearchForm } from '@/components/dashboard/HeroSearchForm';
import { DataNoticePopover } from '@/components/ui/DataNoticePopover';
import { ExpandableNotice } from '@/components/ui/ExpandableNotice';
import { ArrowRight, Building2, ShieldCheck } from 'lucide-react';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const metrics = await getDashboardMetrics();

  return (
    <div className="space-y-6">
      {/* Clean Light Hero with Direct Omaha Public-Record Search */}
      <section className="bg-white border border-slate-200 border-t-[3px] border-t-brand-navy rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-7 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-2 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-brand-navy border border-slate-200 text-xs font-semibold">
                <Building2 className="w-3.5 h-3.5 text-brand-navy" aria-hidden="true" />
                <span>Douglas County Public Records</span>
              </span>
              <span className="text-xs font-medium text-slate-600">
                City of Omaha Municipal Jurisdiction · Free Access
              </span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
              Omaha Public Property Records
            </h1>

            <p className="text-sm text-slate-600 leading-relaxed">
              Explore{' '}
              <strong className="font-semibold text-slate-900 tabular-nums">
                {metrics.totalEligible.toLocaleString()} verified Omaha parcels
              </strong>{' '}
              sourced from Douglas County Assessor, GIS, Treasurer tax-sale snapshots, and City of Omaha municipal datasets.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <DataNoticePopover label="Data & Source Notice" align="right" />
            <Link
              href="/properties"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-brand-navy border border-slate-200 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <span>Browse Directory</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>

        <HeroSearchForm />
      </section>

      {/* Top-Level Public Record KPI Summary Grid */}
      <KPIStats
        stats={{
          totalEligible: metrics.totalEligible,
          withBuilding: metrics.withBuilding,
          noBuilding: metrics.noBuilding,
          probableBusiness: metrics.probableBusiness,
          likelyAbsentee: metrics.likelyAbsentee,
          unassignedAddress: metrics.unassignedAddress,
        }}
      />

      {/* Main Content Grid: Featured Omaha Parcels (8 cols) + Class Distribution & Provenance (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8">
          <RealPropertyPreviewFeed
            properties={metrics.recentPreviewProperties}
            totalEligible={metrics.totalEligible}
          />
        </div>

        <div className="lg:col-span-4 space-y-6">
          <PropertyTypeDistribution
            distribution={metrics.propertyTypeDistribution}
          />

          <ExpandableNotice
            title="Public Records & Provenance Policy"
            summary="How DealBeacon separates official, historical, stale, and unverified records."
            icon={<ShieldCheck className="w-4 h-4 text-emerald-700" />}
            defaultOpen={false}
          >
            <p>
              <strong className="text-slate-900">Assessor &amp; GIS Parcels:</strong>{' '}
              Dimensions, classifications, and deed grantee names come directly from Douglas County public layers and are restricted to parcels inside Omaha municipal boundaries. Entity and absentee labels are algorithmic estimates, not certified title determinations.
            </p>
            <p>
              <strong className="text-slate-900">Code Enforcement Freshness:</strong>{' '}
              Cases observed in Omaha&apos;s latest imported active feed are labeled separately from static 2024 historical extracts and stale publisher snapshots. Always verify current enforcement status on the official City of Omaha Permits Portal.
            </p>
            <p>
              <strong className="text-slate-900">Unverified 311 &amp; Tax-Sale Snapshots:</strong>{' '}
              Omaha 311 citizen Hotline complaints are unverified citizen requests — never official code violations. Annual tax-sale records reflect historical listing snapshots rather than active foreclosure.
            </p>
          </ExpandableNotice>
        </div>
      </div>
    </div>
  );
}
