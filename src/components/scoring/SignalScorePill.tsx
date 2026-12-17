import React from 'react';
import { Clock, ShieldAlert } from 'lucide-react';
import type {
  CompactPropertyScoreSummaryV2,
  HydratedPropertyScoreV2,
} from '@/lib/scoring/v2';
import { formatShortDate } from '@/lib/code-enforcement/freshness';

interface SignalScorePillProps {
  summary?: CompactPropertyScoreSummaryV2 | HydratedPropertyScoreV2 | null;
  /** Compact inline mode for dense directory tables and saved-property lists */
  compact?: boolean;
}

function getTierDisplay(tier: string): {
  shortLabel: string;
  chipClass: string;
  scoreClass: string;
} {
  switch (tier) {
    case 'HIGH_SIGNAL_CLUSTER':
      return {
        shortLabel: 'High Signals',
        chipClass: 'bg-brand-navy text-white border-brand-navy',
        scoreClass: 'text-white',
      };
    case 'MODERATE_SIGNAL_CLUSTER':
      return {
        shortLabel: 'Moderate',
        chipClass: 'bg-amber-50 text-amber-950 border-amber-300',
        scoreClass: 'text-amber-950',
      };
    case 'MILD_SIGNAL_CLUSTER':
      return {
        shortLabel: 'Mild Signals',
        chipClass: 'bg-sky-50 text-sky-950 border-sky-200',
        scoreClass: 'text-sky-950',
      };
    default:
      return {
        shortLabel: 'Low Context',
        chipClass: 'bg-slate-50 text-slate-700 border-slate-200',
        scoreClass: 'text-slate-900',
      };
  }
}

function getConfidenceShortLabel(level: string): {
  label: string;
  dotClass: string;
} {
  switch (level) {
    case 'HIGH':
      return { label: 'High conf.', dotClass: 'bg-emerald-600' };
    case 'MEDIUM':
      return { label: 'Med. conf.', dotClass: 'bg-amber-500' };
    case 'LOW':
      return { label: 'Low conf.', dotClass: 'bg-slate-400' };
    default:
      return { label: 'N/A', dotClass: 'bg-slate-300' };
  }
}

/**
 * Compact, provenance-aware Signal Score Pill for /properties rows, mobile cards, and /saved.
 *
 * Safeguards:
 * - Never shows a misleading 0 for excluded (Not Ranked) or unscored/invalid (Score Unavailable) parcels.
 * - Clearly surfaces stale-publisher confidence caps without claiming real-time verification.
 */
export function SignalScorePill({ summary, compact = false }: SignalScorePillProps) {
  if (!summary || summary.status === 'UNSCORED') {
    const reasonText =
      summary?.status === 'UNSCORED'
        ? `Opportunity score unavailable (${summary.reason.replace(/_/g, ' ').toLowerCase()}).`
        : 'Opportunity score is not currently available for this parcel.';
    return (
      <span
        data-testid="signal-score-pill-unavailable"
        title={reasonText}
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-50 text-slate-500 border border-slate-200 text-[11px] font-medium whitespace-nowrap"
      >
        <span>Score Unavailable</span>
      </span>
    );
  }

  if (summary.status !== 'SCORED') {
    const reason =
      summary.status === 'EXCLUDED_NON_INVESTABLE'
        ? 'Not Ranked: Public, tax-exempt, or utility parcel excluded from investor rankings. Full public-record profile remains accessible.'
        : 'Not Ranked: Outside Omaha municipal limits.';
    return (
      <span
        data-testid="signal-score-pill-excluded"
        title={reason}
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 text-[11px] font-medium whitespace-nowrap"
      >
        <ShieldAlert className="w-3 h-3 text-slate-500 shrink-0" aria-hidden="true" />
        <span>Not Ranked</span>
      </span>
    );
  }

  const tierStyle = getTierDisplay(summary.tier);
  const confStyle = getConfidenceShortLabel(summary.dataConfidence);
  const activeCodePublisherUpdatedAt =
    'breakdown' in summary
      ? summary.breakdown.confidence.freshness.activeCodePublisherUpdatedAt
      : summary.activeCodePublisherUpdatedAt;
  const capReason =
    'breakdown' in summary ? summary.breakdown.confidence.capReason : summary.capReason;
  const scoreVersion =
    'breakdown' in summary ? summary.breakdown.scoreVersion : summary.scoreVersion;
  const pubDate = formatShortDate(activeCodePublisherUpdatedAt);
  const isStaleCap =
    summary.cappedByFreshness && capReason === 'ACTIVE_CODE_PUBLISHER_STALE';
  const isHistoricalCap =
    summary.cappedByFreshness && capReason === 'HISTORICAL_CODE_EVIDENCE_ONLY';

  const tooltipLines: string[] = [
    `Opportunity Signal Score: ${summary.score}/100 (${summary.tierLabel}) — Engine v${scoreVersion}`,
    `Confidence: ${summary.dataConfidence} (Completeness: ${summary.completenessScore ?? 'N/A'}/100)`,
  ];
  if (isStaleCap) {
    tooltipLines.push(
      `Confidence capped at MEDIUM: City of Omaha active code feed last updated ${pubDate || 'over 30 days ago'}.`
    );
  } else if (isHistoricalCap) {
    tooltipLines.push(
      'Confidence capped at MEDIUM: Code enforcement points derive from historical records only.'
    );
  }
  tooltipLines.push(
    'Summarizes public-record signal clustering only; not an appraisal or proof of vacancy, delinquency, foreclosure, or sale availability.'
  );

  return (
    <div
      data-testid="signal-score-pill"
      className="inline-flex flex-wrap items-center gap-1.5"
      title={tooltipLines.join('\n')}
    >
      <span
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold leading-tight whitespace-nowrap ${tierStyle.chipClass}`}
      >
        <span className={`tabular-nums font-bold ${tierStyle.scoreClass}`}>
          {summary.score}
          {!compact && <span className="font-normal opacity-75">/100</span>}
        </span>
        <span className="opacity-50" aria-hidden="true">
          ·
        </span>
        <span>{tierStyle.shortLabel}</span>
      </span>

      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-medium text-slate-600 whitespace-nowrap">
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${confStyle.dotClass}`}
          aria-hidden="true"
        />
        <span>{confStyle.label}</span>
      </span>

      {(isStaleCap || isHistoricalCap) && (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-medium text-amber-900 whitespace-nowrap">
          <Clock className="w-2.5 h-2.5 shrink-0 text-amber-700" aria-hidden="true" />
          <span>{isStaleCap ? 'Stale Code Feed' : 'Historical Code'}</span>
        </span>
      )}
    </div>
  );
}
