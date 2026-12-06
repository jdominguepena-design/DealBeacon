import React from 'react';
import Link from 'next/link';
import { BarChart3 } from 'lucide-react';
import { SectionCard, SectionCardHeader } from '@/components/ui/SectionCard';
import { formatPercentageOneDecimal } from '@/lib/ui-helpers';

interface PropertyTypeDistributionProps {
  distribution: Array<{
    type: string;
    label: string;
    count: number;
    percentage: number;
  }>;
}

export function PropertyTypeDistribution({
  distribution,
}: PropertyTypeDistributionProps) {
  return (
    <SectionCard>
      <SectionCardHeader
        title="Property Class Distribution"
        subtitle="Douglas County Assessor classifications inside Omaha."
        icon={<BarChart3 className="w-4 h-4" aria-hidden="true" />}
        headingAs="h2"
      />

      <div className="p-4 sm:p-5 space-y-2">
        {distribution.map((item) => (
          <Link
            key={item.type}
            href={`/properties?propertyType=${item.type}`}
            className="group block px-2.5 py-2 rounded-lg hover:bg-slate-50 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
              <span className="font-semibold text-slate-800 group-hover:text-blue-700 transition-colors">
                {item.label}
              </span>
              <div className="flex items-center gap-2 tabular-nums">
                <span className="text-slate-700 font-medium">
                  {item.count.toLocaleString()}
                </span>
                <span className="text-slate-500 w-11 text-right">
                  {formatPercentageOneDecimal(item.percentage)}
                </span>
              </div>
            </div>
            <div
              className="w-full bg-slate-100 rounded-full h-2 overflow-hidden"
              aria-hidden="true"
            >
              <div
                className="bg-brand-navy group-hover:bg-blue-600 h-2 rounded-full transition-colors"
                style={{ width: `${Math.max(2, item.percentage)}%` }}
              />
            </div>
          </Link>
        ))}
      </div>
    </SectionCard>
  );
}
