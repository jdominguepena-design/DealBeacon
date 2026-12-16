import React from 'react';
import {
  FileWarning,
  History,
  Clock,
  Landmark,
  FileQuestion,
  Briefcase,
  User,
  HelpCircle,
  CheckCircle2,
  AlertOctagon,
  AlertTriangle,
} from 'lucide-react';
import type { DisplayOwnerClassification } from '@/lib/repositories/property-repository';
import type { PropertyCodeEnforcementSummary } from '@/lib/code-enforcement/freshness';

type PrimaryBadge = NonNullable<PropertyCodeEnforcementSummary['primaryBadge']>;

/**
 * Provenance-safe light-theme badge for Code Enforcement summary states.
 * Visually distinguishes Latest Active Feed snapshots from Absent (unconfirmed),
 * Historical 2024 Baseline, and Officially Closed records with WCAG AA contrast.
 */
export function CodeEnforcementProvenanceBadge({
  badge,
}: {
  badge: PrimaryBadge;
}) {
  if (badge.variant === 'LATEST_ACTIVE_FEED') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-md bg-rose-50 text-rose-800 border border-rose-200 whitespace-nowrap"
        title={badge.tooltip}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-rose-600 shrink-0" aria-hidden="true" />
        <span>{badge.label}</span>
      </span>
    );
  }

  if (badge.variant === 'ABSENT_UNCONFIRMED') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300 whitespace-nowrap"
        title={badge.tooltip}
      >
        <Clock className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
        <span>{badge.label}</span>
      </span>
    );
  }

  if (badge.variant === 'HISTORICAL_UNCONFIRMED') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-300 whitespace-nowrap"
        title={badge.tooltip}
      >
        <History className="w-3 h-3 text-slate-600 shrink-0" aria-hidden="true" />
        <span>{badge.label}</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-50 text-slate-600 border border-slate-200 whitespace-nowrap"
      title={badge.tooltip}
    >
      <FileWarning className="w-3 h-3 text-slate-500 shrink-0" aria-hidden="true" />
      <span>{badge.label}</span>
    </span>
  );
}

/**
 * Formats observed Douglas County annual tax-sale roll years into a compact, accurate
 * badge label and tooltip without ever fabricating a missing year or implying foreclosure.
 */
export function formatTaxSaleBadgeCopy(taxYears?: string[] | null): {
  label: string;
  tooltip: string;
} {
  const uniqueYears = Array.from(
    new Set(
      (taxYears ?? [])
        .map((y) => (typeof y === 'string' ? y.trim() : ''))
        .filter((y) => y.length > 0)
    )
  ).sort((a, b) => {
    const numA = Number(a);
    const numB = Number(b);
    if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
      return numA - numB;
    }
    return a.localeCompare(b);
  });

  if (uniqueYears.length === 0) {
    return {
      label: 'Tax-Sale Snapshot (Year Unspecified)',
      tooltip:
        'Douglas County annual tax-sale snapshot record on file (roll year unspecified in source). Does not prove current unpaid delinquency or active foreclosure.',
    };
  }

  if (uniqueYears.length === 1) {
    const year = uniqueYears[0];
    return {
      label: `Tax-Sale (${year})`,
      tooltip: `Douglas County ${year} annual tax-sale snapshot record on file (roll year, not DealBeacon retrieval date). Does not prove current unpaid delinquency or active foreclosure.`,
    };
  }

  const first = uniqueYears[0];
  const last = uniqueYears[uniqueYears.length - 1];
  const allNumeric = uniqueYears.every((y) => /^\d{4}$/.test(y));
  const isContiguousRange =
    allNumeric && Number(last) - Number(first) === uniqueYears.length - 1;
  const label = isContiguousRange
    ? `Tax-Sale (${first}–${last})`
    : `Tax-Sale (${uniqueYears.join(', ')})`;

  return {
    label,
    tooltip: `Douglas County annual tax-sale snapshot records on file for roll years ${uniqueYears.join(', ')}. Does not prove current unpaid delinquency or active foreclosure.`,
  };
}

/**
 * Distinct light-theme badges for non-code public-record signals.
 * 311 complaints ALWAYS use a dashed border to visually separate unverified citizen input
 * from official municipal citations.
 */
export function TaxSaleSnapshotBadge({
  taxYears,
}: {
  taxYears?: string[] | null;
}) {
  const { label, tooltip } = formatTaxSaleBadgeCopy(taxYears);
  return (
    <span
      className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300 whitespace-nowrap"
      title={tooltip}
    >
      <Landmark className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function UnverifiedHotlineBadge() {
  return (
    <span
      className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-md bg-sky-50 text-sky-900 border border-dashed border-sky-300 whitespace-nowrap"
      title="Unverified Omaha 311 citizen request concerning property condition — NOT an official municipal code violation."
    >
      <FileQuestion className="w-3 h-3 text-sky-700 shrink-0" aria-hidden="true" />
      <span>311 Unverified Complaint</span>
    </span>
  );
}

export function ActiveDemoOrderBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md bg-rose-100 text-rose-900 border border-rose-300 whitespace-nowrap"
      title="Demolition order present in Omaha's latest imported active code snapshot. Verify current municipal status."
    >
      <AlertOctagon className="w-3 h-3 text-rose-700 shrink-0" aria-hidden="true" />
      <span>Demo Order (Active Feed)</span>
    </span>
  );
}

export function ActiveVacancyFlagBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-300 whitespace-nowrap"
      title="Vacancy flag present in Omaha's latest imported active code snapshot. Snapshot record — not verified today."
    >
      <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
      <span>Vacancy Flag (Active Feed)</span>
    </span>
  );
}

export function AbsenteeStatusBadge({
  absenteeStatus,
  outOfStateStatus,
}: {
  absenteeStatus?: string | null;
  outOfStateStatus?: string | null;
}) {
  if (
    absenteeStatus === 'ABSENTEE' ||
    absenteeStatus === 'LIKELY_ABSENTEE_ESTIMATED'
  ) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-50 text-amber-900 border border-amber-200 whitespace-nowrap"
          title="Owner tax mailing address differs from parcel situs address; conservative algorithmic estimate, not verified occupancy."
        >
          Likely Absentee (Est.)
        </span>
        {outOfStateStatus === 'OUT_OF_STATE' && (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
            Out of State
          </span>
        )}
      </div>
    );
  }

  if (
    absenteeStatus === 'OWNER_OCCUPIED' ||
    absenteeStatus === 'OWNER_OCCUPIED_ESTIMATED'
  ) {
    return (
      <span
        className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap"
        title="County mailing address strictly matches residential situs for an individual owner; algorithmic estimate, not verified occupancy."
      >
        Owner-Occupied (Est.)
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200 whitespace-nowrap"
      title="Occupancy/absentee status cannot be reliably estimated from available county mailing records."
    >
      Unconfirmed
    </span>
  );
}

export function OmahaJurisdictionBadge() {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap">
      <CheckCircle2 className="w-3 h-3 text-emerald-700 shrink-0" aria-hidden="true" />
      <span>Inside Omaha</span>
    </span>
  );
}

/**
 * Conservative, clearly labeled badge for derived ownership entity categories.
 */
export function OwnerClassificationBadge({
  classification,
}: {
  classification?: DisplayOwnerClassification | null;
}) {
  if (classification === 'GOVERNMENT_OR_PUBLIC') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-800 border border-indigo-200 whitespace-nowrap">
        <Landmark className="w-3 h-3 text-indigo-700 shrink-0" aria-hidden="true" />
        <span>Government / Public</span>
      </span>
    );
  }

  if (classification === 'PROBABLE_BUSINESS') {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap"
        title="Estimated from corporate/entity tokens in public deed grantee strings; not a certified title determination."
      >
        <Briefcase className="w-3 h-3 text-slate-600 shrink-0" aria-hidden="true" />
        <span>Probable Business (Est.)</span>
      </span>
    );
  }

  if (classification === 'PROBABLE_INDIVIDUAL') {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap"
        title="Estimated based on absence of corporate entity tokens in public deed records."
      >
        <User className="w-3 h-3 text-slate-600 shrink-0" aria-hidden="true" />
        <span>Probable Individual (Est.)</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-50 text-slate-600 border border-slate-200 whitespace-nowrap">
      <HelpCircle className="w-3 h-3 text-slate-500 shrink-0" aria-hidden="true" />
      <span>Owner Type Unknown</span>
    </span>
  );
}
