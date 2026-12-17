import React from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Info,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { SectionCard, SectionCardHeader } from '@/components/ui/SectionCard';
import {
  SCORING_CONFIG_V2,
  type CompletenessDimensionV2,
  type ExcludedSignalReasonV2,
  type HydratedPropertyScoreV2,
  type ScoreCategoryV2,
} from '@/lib/scoring/v2';
import { formatShortDate } from '@/lib/code-enforcement/freshness';

interface OpportunityScoreCardProps {
  summary?: HydratedPropertyScoreV2 | null;
}

const CATEGORY_META: ReadonlyArray<{
  key: 'codeEnforcement' | 'taxSaleHistory' | 'ownershipAndTenure' | 'signalRecency' | 'signalConvergence';
  category: ScoreCategoryV2;
  label: string;
  barClass: string;
}> = [
  {
    key: 'codeEnforcement',
    category: 'CODE_ENFORCEMENT',
    label: 'Code Enforcement',
    barClass: 'bg-rose-600',
  },
  {
    key: 'taxSaleHistory',
    category: 'TAX_SALE_HISTORY',
    label: 'Historical Tax Sale',
    barClass: 'bg-amber-600',
  },
  {
    key: 'ownershipAndTenure',
    category: 'OWNERSHIP_AND_TENURE',
    label: 'Ownership & Tenure',
    barClass: 'bg-blue-700',
  },
  {
    key: 'signalRecency',
    category: 'SIGNAL_RECENCY',
    label: 'Authoritative Recency',
    barClass: 'bg-indigo-600',
  },
  {
    key: 'signalConvergence',
    category: 'SIGNAL_CONVERGENCE',
    label: 'Independent Convergence',
    barClass: 'bg-brand-navy',
  },
];

const CATEGORY_LABEL_MAP: Record<ScoreCategoryV2, string> = {
  CODE_ENFORCEMENT: 'Code Enforcement',
  TAX_SALE_HISTORY: 'Historical Tax Sale',
  OWNERSHIP_AND_TENURE: 'Ownership & Tenure',
  SIGNAL_RECENCY: 'Authoritative Recency',
  SIGNAL_CONVERGENCE: 'Independent Convergence',
};

const COMPLETENESS_DIMENSION_LABELS: Record<CompletenessDimensionV2, string> = {
  ASSESSMENT_SNAPSHOT: 'Assessment snapshot',
  VALID_TRANSFER_DATE: 'Valid transfer date',
  ABSENTEE_CLASSIFICATION: 'Absentee classification',
  OUT_OF_STATE_CLASSIFICATION: 'Mailing state classification',
};

const EXCLUDED_REASON_LABELS: Record<ExcludedSignalReasonV2, string> = {
  QUARANTINED_PIN_DISPUTE: 'Quarantined PIN dispute',
  UNMATCHED_CODE_VIOLATION: 'Unmatched code violation',
  DUPLICATE_CASE_SUPPRESSED: 'Duplicate municipal case',
  OFFICIALLY_CLOSED_CASE: 'Officially closed case',
  OFFICIALLY_UNFOUNDED_CASE: 'Officially unfounded case',
  UNVERIFIED_311_COMPLAINT: 'Unverified 311 complaint',
  UNMATCHED_OR_QUARANTINED_TAX_LIEN: 'Unmatched / quarantined tax lien',
  OFFICIALLY_RELEASED_TAX_LIEN: 'Officially released tax lien',
  DUPLICATE_TAX_LIEN_SUPPRESSED: 'Duplicate tax-sale roll entry',
  QUARANTINED_TRANSFER_DATE: 'Quarantined transfer date',
};

const SOURCE_DISPLAY_NAMES: Record<string, string> = {
  OMAHA_CODE_VIOLATIONS_ACTIVE: 'City of Omaha Active Code Feed',
  OMAHA_ACCELA_CODE_ENFORCEMENT: 'City of Omaha Accela Historical Extract',
  OMAHA_MAYORS_HOTLINE_311: 'Omaha 311 Mayor’s Hotline (Unverified)',
  DOUGLAS_COUNTY_TAX_SALE: 'Douglas County Tax-Sale Snapshot',
  DOUGLAS_COUNTY_ASSESSOR: 'Douglas County Assessor Ownership Record',
  NEBRASKAMAP_PARCELS: 'NebraskaMAP Parcel Assessment Snapshot',
  DEALBEACON_DERIVED_CONVERGENCE: 'DealBeacon Cross-Source Convergence',
};

function formatSourceDisplayName(sourceName: string): string {
  return SOURCE_DISPLAY_NAMES[sourceName] || sourceName.replace(/_/g, ' ');
}

function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Unavailable';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Unavailable';
  return `${new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(dt)} UTC`;
}

function getTierBadgeClasses(tier: string): string {
  switch (tier) {
    case 'HIGH_SIGNAL_CLUSTER':
      return 'bg-brand-navy text-white border-brand-navy';
    case 'MODERATE_SIGNAL_CLUSTER':
      return 'bg-amber-50 text-amber-950 border-amber-300';
    case 'MILD_SIGNAL_CLUSTER':
      return 'bg-sky-50 text-sky-950 border-sky-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function getConfidenceBadgeClasses(level: string): string {
  switch (level) {
    case 'HIGH':
      return 'bg-emerald-50 text-emerald-900 border-emerald-200';
    case 'MEDIUM':
      return 'bg-amber-50 text-amber-900 border-amber-200';
    case 'LOW':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

function getFreshnessStateLabel(state: string): { label: string; badgeClass: string } {
  switch (state) {
    case 'CURRENT':
    case 'FRESH':
      return {
        label: 'Current (≤30 days)',
        badgeClass: 'bg-emerald-50 text-emerald-900 border-emerald-200',
      };
    case 'STALE':
      return {
        label: 'Stale (>30 days)',
        badgeClass: 'bg-amber-50 text-amber-950 border-amber-300',
      };
    case 'HISTORICAL_EXTRACT':
      return {
        label: 'Historical Extract',
        badgeClass: 'bg-slate-100 text-slate-700 border-slate-300',
      };
    case 'UNKNOWN':
      return {
        label: 'Publisher Date Unknown',
        badgeClass: 'bg-amber-50 text-amber-900 border-amber-200',
      };
    case 'NOT_PRESENT':
      return {
        label: 'No Active Code Feed Signal',
        badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
      };
    default:
      return {
        label: 'Not Applicable',
        badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
      };
  }
}

/**
 * Explainable Opportunity Signal Score Card for /properties/[id].
 *
 * Strictly distinguishes:
 * - Scored eligible Omaha parcels (0–100 + 5-category breakdown + itemized evidence)
 * - Excluded public/exempt/utility parcels ("Not Ranked", never a misleading 0)
 * - Unscored or invalid/version-mismatched records ("Score Unavailable", never a misleading 0)
 */
export function OpportunityScoreCard({ summary }: OpportunityScoreCardProps) {
  // 1. Fail-closed Unscored / Invalid state
  if (!summary || summary.status === 'UNSCORED') {
    return (
      <SectionCard id="opportunity-score">
        <SectionCardHeader
          title="Opportunity Signal Score"
          subtitle="Explainable public-record signal clustering — separate from market valuation and private investor notes."
          icon={<Activity className="w-4 h-4" aria-hidden="true" />}
          badge={
            <span
              data-testid="opportunity-score-unavailable-badge"
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 text-xs font-semibold"
            >
              Score Unavailable
            </span>
          }
          headingAs="h2"
        />
        <div className="p-4 sm:p-5 space-y-3 text-xs text-slate-700">
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
            <p className="font-semibold text-slate-900">
              No verified v{SCORING_CONFIG_V2.scoreVersion} opportunity score is currently persisted for this parcel.
            </p>
            <p className="text-slate-600 leading-relaxed">
              DealBeacon does not display a fallback zero when a scoring snapshot is missing, stale, or mismatched. All underlying Douglas County and City of Omaha public records below remain directly inspectable.
            </p>
            {summary?.status === 'UNSCORED' && (
              <p className="text-[11px] text-slate-500 font-mono">
                Status: {summary.reason}
              </p>
            )}
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed border-t border-slate-200/80 pt-3">
            {SCORING_CONFIG_V2.disclaimer}
          </p>
        </div>
      </SectionCard>
    );
  }

  // 2. Excluded Non-Investable (Public / Tax-Exempt / Utility) or Outside Omaha state
  if (
    summary.status === 'EXCLUDED_NON_INVESTABLE' ||
    summary.status === 'EXCLUDED_OUTSIDE_OMAHA'
  ) {
    const bd = summary.breakdown;
    return (
      <SectionCard id="opportunity-score">
        <SectionCardHeader
          title="Opportunity Signal Score"
          subtitle="Explainable public-record signal clustering — separate from market valuation and private investor notes."
          icon={<ShieldAlert className="w-4 h-4" aria-hidden="true" />}
          badge={
            <span
              data-testid="opportunity-score-excluded-badge"
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold"
            >
              Not Ranked
            </span>
          }
          action={
            <span className="text-[11px] font-mono text-slate-500">
              Engine v{bd.scoreVersion}
            </span>
          }
          headingAs="h2"
        />
        <div className="p-4 sm:p-5 space-y-4 text-xs text-slate-700">
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                {summary.tierLabel}
              </span>
              <span className="text-[11px] text-slate-500 tabular-nums">
                Evaluated {formatUtcTimestamp(summary.lastScoredAt)}
              </span>
            </div>
            <p className="text-slate-600 leading-relaxed">
              This parcel is excluded from investor opportunity rankings so public, tax-exempt, or utility properties do not distort investor discovery. Full official county and municipal public records remain accessible on this profile.
            </p>
            {bd.eligibilityReasons.length > 0 && (
              <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-700">
                {bd.eligibilityReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>

          {bd.excludedSignals.length > 0 && (
            <details className="rounded-lg border border-slate-200 bg-white">
              <summary className="cursor-pointer list-none px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 rounded-lg select-none">
                <span>
                  Excluded Public Records (0 pts) · {bd.excludedSignals.length} item
                  {bd.excludedSignals.length === 1 ? '' : 's'}
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              </summary>
              <div className="px-3.5 pb-3 pt-1 border-t border-slate-200/80 divide-y divide-slate-100">
                {bd.excludedSignals.map((ex, idx) => (
                  <div
                    key={`${ex.reason}-${ex.evidenceId ?? idx}-${idx}`}
                    className="py-2 flex flex-col sm:flex-row sm:items-start justify-between gap-1.5"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-slate-800">
                          {EXCLUDED_REASON_LABELS[ex.reason] ?? ex.reason}
                        </span>
                        {ex.evidenceId && (
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                            {ex.evidenceId}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 leading-snug">{ex.note}</p>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 shrink-0">
                      0 pts
                    </span>
                  </div>
                ))}
              </div>
            </details>
          )}

          <p className="text-[11px] text-slate-500 leading-relaxed border-t border-slate-200/80 pt-3">
            {bd.disclaimer}
          </p>
        </div>
      </SectionCard>
    );
  }

  // 3. Eligible Scored Parcel (0–100)
  const bd = summary.breakdown;
  const conf = bd.confidence;
  const freshness = conf.freshness;
  const completeness = conf.completeness;
  const freshnessBadge = getFreshnessStateLabel(freshness.activeCodeFeedState);
  const pubUpdatedStr = formatShortDate(freshness.activeCodePublisherUpdatedAt);
  const retrievedStr = formatShortDate(freshness.activeCodeRetrievedAt);
  const assessEffStr = formatShortDate(freshness.assessmentEffectiveDate);

  return (
    <SectionCard id="opportunity-score">
      <SectionCardHeader
        title="Opportunity Signal Score"
        subtitle="Explainable public-record signal clustering — separate from market valuation and private investor notes."
        icon={<Activity className="w-4 h-4" aria-hidden="true" />}
        badge={
          <span
            data-testid="opportunity-score-tier-badge"
            className={`inline-flex items-center px-2.5 py-0.5 rounded-md border text-xs font-semibold ${getTierBadgeClasses(
              summary.tier
            )}`}
          >
            {summary.tierLabel}
          </span>
        }
        action={
          <div className="text-right text-[11px] text-slate-500 leading-tight">
            <div className="font-mono font-semibold text-slate-700">
              Engine v{bd.scoreVersion}
            </div>
            <div className="tabular-nums">
              Calculated {formatUtcTimestamp(summary.lastScoredAt)}
            </div>
          </div>
        }
        headingAs="h2"
      />

      <div className="p-4 sm:p-5 space-y-5">
        {/* Top Row: Numeric Score + Confidence Summary + Completeness & Freshness Cards */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-stretch">
          {/* Numeric Score Display */}
          <div className="md:col-span-4 p-4 rounded-xl bg-slate-50 border border-slate-200/90 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                Composite Signal Score
              </span>
              <div className="flex items-baseline gap-1.5">
                <span
                  data-testid="opportunity-score-value"
                  className="text-4xl font-bold text-slate-900 tabular-nums tracking-tight"
                >
                  {summary.score}
                </span>
                <span className="text-sm font-medium text-slate-500 tabular-nums">
                  / 100
                </span>
              </div>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-slate-200/80">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-600 font-medium">
                  Overall Confidence:
                </span>
                <span
                  data-testid="opportunity-score-confidence"
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold ${getConfidenceBadgeClasses(
                    conf.level
                  )}`}
                >
                  <ShieldCheck className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>{conf.level}</span>
                </span>
              </div>
              {conf.cappedByFreshness && (
                <div className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-900">
                  <Clock className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
                  <span>Capped by source freshness</span>
                </div>
              )}
            </div>
          </div>

          {/* Separate Data Completeness & Source Freshness Indicators */}
          <div className="md:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Data Completeness Card */}
            <div
              data-testid="opportunity-score-completeness"
              className="p-3.5 rounded-xl bg-white border border-slate-200 space-y-2.5 flex flex-col justify-between"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Data Completeness
                  </span>
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold ${getConfidenceBadgeClasses(
                      completeness.level
                    )}`}
                  >
                    {completeness.score ?? 0}/100 · {completeness.level}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-brand-navy rounded-full"
                    style={{ width: `${Math.min(100, Math.max(0, completeness.score ?? 0))}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1 text-[11px]">
                {completeness.presentDimensions.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {completeness.presentDimensions.map((dim) => (
                      <span
                        key={dim}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-900 border border-emerald-200/80 text-[10px]"
                      >
                        <CheckCircle2 className="w-2.5 h-2.5 text-emerald-700 shrink-0" aria-hidden="true" />
                        <span>{COMPLETENESS_DIMENSION_LABELS[dim] ?? dim}</span>
                      </span>
                    ))}
                  </div>
                )}
                {completeness.missingDimensions.length > 0 && (
                  <div className="text-[10px] text-slate-500 leading-snug">
                    Missing:{' '}
                    {completeness.missingDimensions
                      .map((dim) => COMPLETENESS_DIMENSION_LABELS[dim] ?? dim)
                      .join(', ')}
                  </div>
                )}
              </div>
            </div>

            {/* Source Freshness Card */}
            <div
              data-testid="opportunity-score-freshness"
              className="p-3.5 rounded-xl bg-white border border-slate-200 space-y-2 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Source Freshness
                </span>
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold ${freshnessBadge.badgeClass}`}
                >
                  {freshnessBadge.label}
                </span>
              </div>

              <dl className="space-y-1 text-[11px] text-slate-600">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Active code publisher:</dt>
                  <dd className="font-medium text-slate-800 tabular-nums text-right">
                    {pubUpdatedStr
                      ? `${pubUpdatedStr}${
                          typeof freshness.activeCodeDaysSincePublisherUpdate === 'number'
                            ? ` (${freshness.activeCodeDaysSincePublisherUpdate}d)`
                            : ''
                        }`
                      : 'Not applicable'}
                  </dd>
                </div>
                {retrievedStr && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500">DealBeacon retrieved:</dt>
                    <dd className="font-medium text-slate-800 tabular-nums text-right">
                      {retrievedStr}
                    </dd>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Tax-sale snapshot:</dt>
                  <dd className="font-medium text-slate-800 tabular-nums text-right">
                    {freshness.taxSaleLatestRollYear
                      ? `${freshness.taxSaleLatestRollYear} annual roll`
                      : 'None recorded'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Assessment effective:</dt>
                  <dd className="font-medium text-slate-800 tabular-nums text-right">
                    {assessEffStr || 'Unavailable'}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>

        {/* Confidence Limitation / Stale-Publisher Cap Notice */}
        <div
          className={`flex items-start gap-2.5 p-3 rounded-lg border text-xs leading-relaxed ${
            conf.cappedByFreshness
              ? 'bg-amber-50/80 border-amber-200 text-amber-950'
              : 'bg-slate-50 border-slate-200 text-slate-700'
          }`}
        >
          {conf.cappedByFreshness ? (
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <div className="space-y-1 min-w-0">
            <p className="font-medium">{conf.explanation}</p>
            {bd.limitations.length > 0 && (
              <ul className="list-disc pl-4 space-y-0.5 text-[11px] opacity-90">
                {bd.limitations.map((lim) => (
                  <li key={lim}>{lim}</li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Five-Category Scoring Breakdown (45 / 20 / 16 / 9 / 10) */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              Five-Category Score Breakdown
            </h3>
            <span className="text-[11px] text-slate-500 tabular-nums">
              Max 100 pts (45 / 20 / 16 / 9 / 10)
            </span>
          </div>

          <div
            data-testid="opportunity-score-categories"
            className="grid grid-cols-1 sm:grid-cols-5 gap-2.5"
          >
            {CATEGORY_META.map((cat) => {
              const earned = bd.categoryTotals[cat.key];
              const cap = bd.categoryCaps[cat.key];
              const pct = cap > 0 ? Math.min(100, Math.round((earned / cap) * 100)) : 0;
              return (
                <div
                  key={cat.key}
                  className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1.5"
                >
                  <div className="text-[11px] font-medium text-slate-700 leading-tight min-h-[28px]">
                    {cat.label}
                  </div>
                  <div className="flex items-baseline justify-between gap-1 tabular-nums">
                    <span className="text-sm font-bold text-slate-900">{earned}</span>
                    <span className="text-[11px] text-slate-500">/ {cap}</span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-200/80 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${earned > 0 ? cat.barClass : 'bg-transparent'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Itemized "Why This Score?" Evidence Explanation */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              Why This Score?
            </h3>
            <span className="text-[11px] text-slate-500 tabular-nums">
              {bd.factors.length} contributing factor{bd.factors.length === 1 ? '' : 's'}
            </span>
          </div>

          {bd.factors.length === 0 ? (
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
              No positive public-record distress or ownership-context signals currently contributed points to this parcel. Absence of scored signals reflects the currently ingested public datasets and does not guarantee property condition or status.
            </div>
          ) : (
            <div
              data-testid="opportunity-score-factors"
              className="divide-y divide-slate-200/80 border border-slate-200 rounded-xl overflow-hidden bg-white"
            >
              {bd.factors.map((factor, idx) => {
                const eventDateStr = formatShortDate(factor.authoritativeEventDate);
                const factorPubStr = formatShortDate(factor.publisherUpdatedAt);
                const factorRetrStr = formatShortDate(factor.retrievedAt);
                return (
                  <div
                    key={`${factor.ruleId}-${factor.evidenceId ?? idx}-${idx}`}
                    className="p-3.5 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-slate-900">
                            {factor.label}
                          </span>
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-medium">
                            {CATEGORY_LABEL_MAP[factor.category] ?? factor.category}
                          </span>
                          {factor.evidenceId && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-brand-navy border border-blue-200">
                              ID: {factor.evidenceId}
                            </span>
                          )}
                          {factor.sameCaseCapApplied && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-medium">
                              Same-case capped
                              {typeof factor.uncappedPoints === 'number'
                                ? ` (from +${factor.uncappedPoints})`
                                : ''}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed">
                          {factor.description}
                        </p>
                      </div>

                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-brand-navy/10 text-brand-navy border border-brand-navy/20 text-xs font-bold tabular-nums shrink-0">
                        +{factor.points} pts
                      </span>
                    </div>

                    {/* Provenance & Strictly Separated Dates */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                      <span>
                        <strong className="font-medium text-slate-700">Source:</strong>{' '}
                        {formatSourceDisplayName(factor.sourceName)}
                      </span>
                      {eventDateStr && (
                        <span className="tabular-nums">
                          <strong className="font-medium text-slate-700">Event / Roll Date:</strong>{' '}
                          {eventDateStr}
                        </span>
                      )}
                      {factorPubStr && (
                        <span className="tabular-nums">
                          <strong className="font-medium text-slate-700">Publisher Updated:</strong>{' '}
                          {factorPubStr}
                        </span>
                      )}
                      {factorRetrStr && (
                        <span className="tabular-nums">
                          <strong className="font-medium text-slate-700">Retrieved:</strong>{' '}
                          {factorRetrStr}
                        </span>
                      )}
                    </div>

                    {factor.limitationNote && (
                      <p className="text-[11px] text-slate-500 italic leading-snug">
                        {factor.limitationNote}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Excluded Records Contributing Zero Points (Quarantined, Closed/Unfounded, 311, Duplicates) */}
        <div className="space-y-2">
          {bd.excludedSignals.length === 0 ? (
            <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-[11px] text-slate-600">
              No excluded public-record entries (quarantined cases, closed/unfounded violations, or unverified 311 reports) were found for this parcel.
            </div>
          ) : (
            <details
              data-testid="opportunity-score-excluded-records"
              className="rounded-xl border border-slate-200 bg-slate-50/60 group"
              open={bd.excludedSignals.length <= 4}
            >
              <summary className="cursor-pointer list-none px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-800 hover:bg-slate-100/70 rounded-xl select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
                <div className="flex items-center gap-1.5 min-w-0">
                  <ChevronRight
                    className="w-3.5 h-3.5 text-slate-500 transition-transform group-open:rotate-90 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    Excluded Records Contributing 0 Points ({bd.excludedSignals.length})
                  </span>
                </div>
                <span className="text-[11px] font-normal text-slate-500 shrink-0">
                  Quarantined, closed/unfounded &amp; 311
                </span>
              </summary>

              <div className="px-3.5 pb-3 pt-1 border-t border-slate-200/80 divide-y divide-slate-200/60">
                {bd.excludedSignals.map((ex, idx) => (
                  <div
                    key={`${ex.reason}-${ex.evidenceId ?? idx}-${idx}`}
                    className="py-2 flex flex-col sm:flex-row sm:items-start justify-between gap-1.5"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-slate-800">
                          {EXCLUDED_REASON_LABELS[ex.reason] ?? ex.reason}
                        </span>
                        {ex.evidenceId && (
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white text-slate-700 border border-slate-200">
                            {ex.evidenceId}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-500">
                          {formatSourceDisplayName(ex.sourceName)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 leading-snug">{ex.note}</p>
                    </div>
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-600 shrink-0 self-start">
                      0 pts
                    </span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>

        {/* Neutral Public-Record Scoring Disclaimer */}
        <p
          data-testid="opportunity-score-disclaimer"
          className="text-[11px] text-slate-500 leading-relaxed border-t border-slate-200/80 pt-3"
        >
          {bd.disclaimer}
        </p>
      </div>
    </SectionCard>
  );
}
