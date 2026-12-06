import React from 'react';
import {
  Building2,
  Building,
  LandPlot,
  Briefcase,
  MailCheck,
  MapPinOff,
} from 'lucide-react';
import Link from 'next/link';

interface KPIStatsProps {
  stats: {
    totalEligible: number;
    withBuilding: number;
    noBuilding: number;
    probableBusiness: number;
    likelyAbsentee: number;
    unassignedAddress: number;
  };
}

export function KPIStats({ stats }: KPIStatsProps) {
  const cards = [
    {
      label: 'Eligible Omaha Parcels',
      value: stats.totalEligible.toLocaleString(),
      subtext: 'Inside municipal limits',
      icon: Building2,
      href: '/properties',
    },
    {
      label: 'Structures Recorded',
      value: stats.withBuilding.toLocaleString(),
      subtext: 'Assessor building on file',
      icon: Building,
      href: '/properties?hasBuilding=true',
    },
    {
      label: 'No Building Recorded',
      value: stats.noBuilding.toLocaleString(),
      subtext: 'Vacant or unimproved land',
      icon: LandPlot,
      href: '/properties?hasBuilding=false',
    },
    {
      label: 'Probable Business / Entity',
      value: stats.probableBusiness.toLocaleString(),
      subtext: 'Estimated from deed name',
      icon: Briefcase,
      href: '/properties?corporateStatus=PROBABLE_CORPORATE_NAME',
    },
    {
      label: 'Likely Absentee Owners',
      value: stats.likelyAbsentee.toLocaleString(),
      subtext: 'Mailing differs from situs',
      icon: MailCheck,
      href: '/properties?absenteeStatus=ABSENTEE',
    },
    {
      label: 'Unassigned Situs Parcels',
      value: stats.unassignedAddress.toLocaleString(),
      subtext: 'Identified by County PIN',
      icon: MapPinOff,
      href: '/properties?hasAuthoritativeAddress=false',
    },
  ];

  return (
    <section aria-label="Omaha Parcel Summary Metrics">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <Link
              key={card.label}
              href={card.href}
              className="group bg-white border border-slate-200 hover:border-blue-300 hover:shadow-sm rounded-xl p-4 transition flex flex-col justify-between gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 group-hover:text-brand-navy leading-snug transition-colors">
                  {card.label}
                </span>
                <span className="w-7 h-7 rounded-lg bg-slate-100 group-hover:bg-blue-50 text-brand-navy group-hover:text-blue-700 inline-flex items-center justify-center shrink-0 transition-colors">
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                </span>
              </div>

              <div className="space-y-0.5">
                <div className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
                  {card.value}
                </div>
                <p className="text-[11px] text-slate-600 leading-snug">
                  {card.subtext}
                </p>
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
