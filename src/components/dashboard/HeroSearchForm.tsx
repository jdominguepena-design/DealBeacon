'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Search, FileWarning, History, Landmark, FileQuestion, Briefcase } from 'lucide-react';
import { normalizeSearchQuery } from '@/lib/ui-helpers';

/**
 * Direct public-record lookup form mounted in the Dashboard hero.
 * Navigates cleanly to /properties preserving exact repository query semantics.
 */
export function HeroSearchForm() {
  const router = useRouter();
  const [query, setQuery] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeSearchQuery(query);
    if (normalized) {
      router.push(`/properties?query=${encodeURIComponent(normalized)}`);
    } else {
      router.push('/properties');
    }
  };

  const quickFilters = [
    {
      href: '/properties?codeEnforcementFilter=LATEST_ACTIVE_FEED',
      label: 'Code Case (Latest Active Feed)',
      icon: FileWarning,
      classes:
        'bg-rose-50/70 hover:bg-rose-50 text-rose-800 border-rose-200',
    },
    {
      href: '/properties?codeEnforcementFilter=HISTORICAL_ONLY',
      label: 'Historical Code Only (2024)',
      icon: History,
      classes:
        'bg-slate-100 hover:bg-slate-200/70 text-slate-700 border-slate-200',
    },
    {
      href: '/properties?hasTaxSaleRecord=true',
      label: 'Tax-Sale Snapshot',
      icon: Landmark,
      classes:
        'bg-amber-50/80 hover:bg-amber-50 text-amber-900 border-amber-200',
    },
    {
      href: '/properties?hasPropertyConditionComplaint=true',
      label: '311 Unverified Complaint',
      icon: FileQuestion,
      classes:
        'bg-sky-50/80 hover:bg-sky-50 text-sky-900 border-dashed border-sky-300',
    },
    {
      href: '/properties?corporateStatus=PROBABLE_CORPORATE_NAME',
      label: 'Probable Business / Entity',
      icon: Briefcase,
      classes:
        'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200',
    },
  ];

  return (
    <div className="space-y-3">
      <form
        onSubmit={handleSubmit}
        role="search"
        aria-label="Search Omaha public property records"
        className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
      >
        <div className="relative flex-1">
          <Search
            className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by Omaha street address, 10-digit PIN, or owner name..."
            aria-label="Search by Omaha street address, 10-digit PIN, or owner name"
            className="w-full h-11 bg-white border border-slate-300 rounded-lg pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 transition"
          />
        </div>
        <button
          type="submit"
          className="h-11 px-5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-sm transition shadow-xs inline-flex items-center justify-center gap-2 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
        >
          <Search className="w-4 h-4" aria-hidden="true" />
          <span>Search Records</span>
        </button>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-medium text-slate-500 mr-0.5">
          Quick filters:
        </span>
        {quickFilters.map((chip) => {
          const Icon = chip.icon;
          return (
            <Link
              key={chip.href}
              href={chip.href}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${chip.classes}`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{chip.label}</span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
