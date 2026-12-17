'use client';

import React from 'react';
import { ChevronDown, ChevronUp, Info, Layers } from 'lucide-react';
import {
  SCORE_LEGEND_ORDER,
  SCORE_MARKER_SPECS,
  type ScoreMarkerStyleSpec,
} from '@/lib/map/marker-styles';

function MarkerShapeIcon({ spec }: { spec: ScoreMarkerStyleSpec }) {
  switch (spec.shape) {
    case 'circle-bold':
      return (
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8" fill={spec.fillColor} stroke="#7F1D1D" strokeWidth="1.5" />
          <text x="10" y="13" textAnchor="middle" fontSize="8" fontWeight="700" fill="#FFFFFF">
            50
          </text>
        </svg>
      );
    case 'rounded-square':
      return (
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 20 20" aria-hidden="true">
          <rect
            x="2.5"
            y="2.5"
            width="15"
            height="15"
            rx="3.5"
            fill={spec.fillColor}
            stroke="#9A3412"
            strokeWidth="1.4"
          />
          <text x="10" y="13" textAnchor="middle" fontSize="8" fontWeight="700" fill="#FFFFFF">
            35
          </text>
        </svg>
      );
    case 'hexagon':
      return (
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 20 20" aria-hidden="true">
          <polygon
            points="10,1.8 17.2,5.9 17.2,14.1 10,18.2 2.8,14.1 2.8,5.9"
            fill={spec.fillColor}
            stroke="#713F12"
            strokeWidth="1.4"
          />
          <text x="10" y="13" textAnchor="middle" fontSize="8" fontWeight="700" fill="#FFFFFF">
            20
          </text>
        </svg>
      );
    case 'circle-compact':
      return (
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="6.5" fill={spec.fillColor} stroke="#1E293B" strokeWidth="1.4" />
          <text x="10" y="12.8" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="#FFFFFF">
            0
          </text>
        </svg>
      );
    case 'diamond-hollow':
      return (
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 20 20" aria-hidden="true">
          <polygon
            points="10,2 18,10 10,18 2,10"
            fill={spec.fillColor}
            stroke={spec.strokeColor}
            strokeWidth="1.8"
          />
          <text x="10" y="12.5" textAnchor="middle" fontSize="6.5" fontWeight="700" fill={spec.textColor}>
            NR
          </text>
        </svg>
      );
    case 'circle-dashed':
    default:
      return (
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 20 20" aria-hidden="true">
          <circle
            cx="10"
            cy="10"
            r="7"
            fill={spec.fillColor}
            stroke={spec.strokeColor}
            strokeWidth="1.6"
            strokeDasharray="3 2"
          />
          <text x="10" y="13" textAnchor="middle" fontSize="9" fontWeight="700" fill={spec.textColor}>
            —
          </text>
        </svg>
      );
  }
}

interface MapLegendProps {
  open: boolean;
  onToggle: () => void;
}

export function MapLegend({ open, onToggle }: MapLegendProps) {
  return (
    <section
      aria-label="Opportunity Score Map Legend"
      className="bg-white/95 backdrop-blur-xs border border-slate-200 rounded-xl shadow-md text-xs text-slate-700 w-60 sm:w-64 overflow-hidden"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 font-semibold text-slate-900 hover:bg-slate-50 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
      >
        <span className="inline-flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-brand-navy" aria-hidden="true" />
          <span>Signal Score Legend</span>
        </span>
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
        ) : (
          <ChevronUp className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div className="px-3 pb-3 pt-1.5 border-t border-slate-100 space-y-2">
          <ul className="space-y-1.5" role="list">
            {SCORE_LEGEND_ORDER.map((state) => {
              const spec = SCORE_MARKER_SPECS[state];
              return (
                <li
                  key={state}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <MarkerShapeIcon spec={spec} />
                    <span className="font-medium text-slate-800 truncate">
                      {spec.label}
                    </span>
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                    {spec.scoreRangeText}
                  </span>
                </li>
              );
            })}

            <li className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
              <span className="inline-flex items-center gap-2 min-w-0">
                <span
                  aria-hidden="true"
                  className="inline-flex items-center justify-center px-1.5 py-0.5 rounded-full bg-slate-900 text-white text-[9px] font-bold leading-none border border-white shadow-xs"
                >
                  ×12
                </span>
                <span className="font-medium text-slate-800 truncate">
                  Stacked Multi-Unit
                </span>
              </span>
              <span className="text-[11px] text-slate-500 shrink-0">Exact coords</span>
            </li>

            <li className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 min-w-0">
                <span
                  aria-hidden="true"
                  className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-brand-navy/90 text-white text-[9px] font-bold leading-none"
                >
                  #
                </span>
                <span className="font-medium text-slate-800 truncate">
                  Area Cluster
                </span>
              </span>
              <span className="text-[11px] text-slate-500 shrink-0">Click to zoom</span>
            </li>
          </ul>

          <p className="flex items-start gap-1.5 pt-1.5 border-t border-slate-100 text-[10px] leading-snug text-slate-500">
            <Info className="w-3 h-3 shrink-0 mt-0.5 text-slate-400" aria-hidden="true" />
            <span>
              Opportunity Score v2 summarizes verified public-record signals only; not an appraisal or proof of vacancy, delinquency, or sale availability.
            </span>
          </p>
        </div>
      )}
    </section>
  );
}
