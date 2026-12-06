'use client';

import React, { useId, useState } from 'react';
import { ChevronDown, ChevronUp, Info } from 'lucide-react';

interface ExpandableNoticeProps {
  title: string;
  summary: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  icon?: React.ReactNode;
}

/**
 * Accessible collapsible disclosure strip for provenance notes and
 * future compact empty-record explanations (e.g., 0 linked 311 or tax-sale rows).
 */
export function ExpandableNotice({
  title,
  summary,
  children,
  defaultOpen = false,
  icon,
}: ExpandableNoticeProps) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const contentId = useId();

  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50/80 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
      >
        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
          <span className="text-brand-navy shrink-0 mt-0.5 sm:mt-0" aria-hidden="true">
            {icon ?? <Info className="w-4 h-4" />}
          </span>
          <div className="min-w-0">
            <span className="text-xs sm:text-sm font-semibold text-slate-900 block">
              {title}
            </span>
            <span className="text-xs text-slate-600 block">{summary}</span>
          </div>
        </div>
        <span className="text-slate-500 shrink-0" aria-hidden="true">
          {expanded ? (
            <ChevronUp className="w-4 h-4" />
          ) : (
            <ChevronDown className="w-4 h-4" />
          )}
        </span>
      </button>

      {expanded && (
        <div
          id={contentId}
          className="px-4 sm:px-5 pb-4 pt-3 border-t border-slate-200/80 bg-slate-50/60 text-xs text-slate-600 leading-relaxed space-y-2"
        >
          {children}
        </div>
      )}
    </div>
  );
}
