import React from 'react';
import Link from 'next/link';
import { RealPropertySummaryDTO } from '@/lib/repositories/property-repository';
import { ArrowRight } from 'lucide-react';
import { SectionCard, SectionCardHeader } from '@/components/ui/SectionCard';
import {
  ActiveDemoOrderBadge,
  CodeEnforcementProvenanceBadge,
  OmahaJurisdictionBadge,
  OwnerClassificationBadge,
  TaxSaleSnapshotBadge,
  UnverifiedHotlineBadge,
} from '@/components/ui/ProvenanceBadge';
import { formatDisplayPropertyType } from '@/lib/ui-helpers';

interface RealPropertyPreviewFeedProps {
  properties: RealPropertySummaryDTO[];
  totalEligible?: number;
}

export function RealPropertyPreviewFeed({
  properties,
  totalEligible,
}: RealPropertyPreviewFeedProps) {
  return (
    <SectionCard>
      <SectionCardHeader
        title="Douglas County Parcel Previews"
        subtitle="Sample inventory from official Douglas County GIS and Assessor records inside Omaha limits."
        badge={<OmahaJurisdictionBadge />}
        action={
          <Link
            href="/properties"
            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-800 hover:underline transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 rounded"
          >
            <span>
              {totalEligible
                ? `View All ${totalEligible.toLocaleString()}`
                : 'Explore All Parcels'}
            </span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        }
      />

      <div className="divide-y divide-slate-200/80">
        {properties.map((prop) => {
          const owner = prop.owner;
          const displayAddress = prop.hasAuthoritativeAddress
            ? prop.address
            : 'Address not assigned';

          return (
            <article
              key={prop.id}
              className="px-5 py-4 hover:bg-slate-50/80 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 group"
            >
              <div className="space-y-1.5 flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/properties/${prop.id}`}
                    className={`text-sm font-semibold tracking-tight transition truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 rounded ${
                      prop.hasAuthoritativeAddress
                        ? 'text-brand-navy hover:text-blue-700 hover:underline'
                        : 'text-slate-600 italic hover:text-brand-navy hover:underline'
                    }`}
                  >
                    {displayAddress}
                  </Link>

                  <span className="font-mono text-[11px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded border border-slate-200 font-medium whitespace-nowrap">
                    PIN {prop.parcelId}
                  </span>

                  <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
                    {formatDisplayPropertyType(prop.propertyType)}
                  </span>

                  {prop.codeEnforcementSummary?.primaryBadge && (
                    <CodeEnforcementProvenanceBadge
                      badge={prop.codeEnforcementSummary.primaryBadge}
                    />
                  )}
                  {prop.codeEnforcementSummary?.hasLatestActiveFeedDemoOrder && (
                    <ActiveDemoOrderBadge />
                  )}
                  {prop.hasTaxSaleRecord && <TaxSaleSnapshotBadge />}
                  {prop.hasPropertyConditionComplaint && (
                    <UnverifiedHotlineBadge />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600">
                  <span className="text-slate-800 font-medium">
                    Owner: {owner?.ownerName || 'Public Record Unspecified'}
                  </span>

                  <OwnerClassificationBadge
                    classification={owner?.ownerClassification}
                  />

                  <span className="text-slate-400" aria-hidden="true">
                    ·
                  </span>

                  <span className="tabular-nums">
                    {prop.squareFeet
                      ? `${prop.squareFeet.toLocaleString()} sq ft`
                      : 'No building recorded'}
                  </span>

                  {prop.yearBuilt && (
                    <>
                      <span className="text-slate-400" aria-hidden="true">
                        ·
                      </span>
                      <span className="tabular-nums">Built {prop.yearBuilt}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                <Link
                  href={`/properties/${prop.id}`}
                  className="inline-flex items-center justify-center px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-brand-navy border border-slate-300 font-semibold text-xs transition shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                >
                  View Profile
                </Link>
              </div>
            </article>
          );
        })}
      </div>
    </SectionCard>
  );
}
