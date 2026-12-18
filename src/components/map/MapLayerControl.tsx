'use client';

import React from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Info,
  Layers,
  Loader2,
  Map as MapIcon,
  Satellite,
} from 'lucide-react';
import type { AerialOverlayConfig } from '@/lib/map/basemap-config';
import type {
  MapCodeEnforcementLayerResponseDTO,
  MapParcelsResponseDTO,
  MapTaxSalesLayerResponseDTO,
  MapUnverified311LayerResponseDTO,
} from '@/lib/map/types';
import { OMAHA_NEIGHBORHOOD_METADATA } from '@/lib/map/neighborhoods';

export interface ActiveMapLayersState {
  basemap: 'street' | 'aerial';
  parcels: boolean;
  codeEnforcement: boolean;
  codeMode: 'all' | 'active' | 'historical';
  unverified311: boolean;
  taxSales: boolean;
  taxSaleYear: string;
  minTaxSaleAmount: string;
  neighborhoods: boolean;
}

export interface MapLayerControlProps {
  open: boolean;
  onToggleOpen: () => void;
  layers: ActiveMapLayersState;
  onChangeLayers: (patch: Partial<ActiveMapLayersState>) => void;
  aerialConfig: AerialOverlayConfig;
  parcelsData: MapParcelsResponseDTO | null;
  parcelsLoading: boolean;
  codeData: MapCodeEnforcementLayerResponseDTO | null;
  codeLoading: boolean;
  hotline311Data: MapUnverified311LayerResponseDTO | null;
  hotline311Loading: boolean;
  taxSalesData: MapTaxSalesLayerResponseDTO | null;
  taxSalesLoading: boolean;
}

const DISABLED_FUTURE_LAYERS = [
  { id: 'permits', label: 'Building Permits' },
  { id: 'inspections', label: 'Municipal Inspections' },
  { id: 'vacant-registry', label: 'Vacant Property Registry' },
] as const;

export function MapLayerControl({
  open,
  onToggleOpen,
  layers,
  onChangeLayers,
  aerialConfig,
  parcelsData,
  parcelsLoading,
  codeData,
  codeLoading,
  hotline311Data,
  hotline311Loading,
  taxSalesData,
  taxSalesLoading,
}: MapLayerControlProps) {
  const activeOverlayCount =
    (layers.parcels ? 1 : 0) +
    (layers.codeEnforcement ? 1 : 0) +
    (layers.unverified311 ? 1 : 0) +
    (layers.taxSales ? 1 : 0) +
    (layers.neighborhoods ? 1 : 0) +
    (layers.basemap === 'aerial' ? 1 : 0);

  return (
    <section
      aria-label="Map Layers and Basemap Controls"
      data-testid="map-layer-control"
      className="bg-white/95 backdrop-blur-xs border border-slate-200 rounded-xl shadow-md text-xs text-slate-700 w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden"
    >
      <button
        type="button"
        onClick={onToggleOpen}
        aria-expanded={open}
        data-testid="map-layer-control-toggle"
        className="w-full flex items-center justify-between gap-2 px-3 py-2 font-semibold text-slate-900 hover:bg-slate-50 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
      >
        <span className="inline-flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-brand-navy" aria-hidden="true" />
          <span>Map Layers</span>
          {activeOverlayCount > 0 && (
            <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-brand-navy text-white text-[10px] font-bold">
              {activeOverlayCount}
            </span>
          )}
        </span>
        {open ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div className="px-3 pb-3 pt-2 border-t border-slate-100 space-y-3 max-h-[46vh] sm:max-h-[62vh] overflow-y-auto">
          {/* Basemap Switcher */}
          <div className="space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Basemap
            </p>
            <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Map basemap">
              <button
                type="button"
                role="radio"
                aria-checked={layers.basemap === 'street'}
                onClick={() => onChangeLayers({ basemap: 'street' })}
                className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                  layers.basemap === 'street'
                    ? 'bg-brand-navy text-white border-brand-navy'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                <MapIcon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Street Map</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={layers.basemap === 'aerial'}
                disabled={!aerialConfig.enabled}
                onClick={() => onChangeLayers({ basemap: 'aerial' })}
                title={
                  aerialConfig.enabled
                    ? aerialConfig.attributionPlainText
                    : aerialConfig.unavailableReason
                }
                className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-semibold border transition disabled:opacity-45 disabled:cursor-not-allowed ${
                  layers.basemap === 'aerial'
                    ? 'bg-brand-navy text-white border-brand-navy'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                <Satellite className="w-3.5 h-3.5" aria-hidden="true" />
                <span>DOGIS Aerial</span>
              </button>
            </div>
            {layers.basemap === 'aerial' && aerialConfig.enabled && (
              <p className="text-[10px] text-slate-500 leading-snug">
                {aerialConfig.attributionPlainText} (live county tiles, zoom 11–21).
              </p>
            )}
          </div>

          {/* Authoritative Geographic Overlays */}
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Geographic Overlays
            </p>

            {/* 1. Parcel Boundaries */}
            <div className="space-y-1">
              <label className="flex items-start justify-between gap-2 cursor-pointer">
                <span className="flex items-start gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={layers.parcels}
                    onChange={(e) => onChangeLayers({ parcels: e.target.checked })}
                    data-testid="layer-toggle-parcels"
                    className="mt-0.5 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <span
                        aria-hidden="true"
                        className="w-3 h-3 rounded-xs border-2 border-blue-600 bg-blue-500/15 shrink-0"
                      />
                      <span>Parcel Boundaries</span>
                    </span>
                    <span className="block text-[10px] text-slate-500">
                      Douglas County GIS · Zoom 15.5+
                    </span>
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-mono text-slate-600">
                  {parcelsLoading ? (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  ) : layers.parcels && parcelsData ? (
                    parcelsData.zoomRequired ? (
                      'Zoom in'
                    ) : (
                      parcelsData.returnedCount.toLocaleString()
                    )
                  ) : null}
                </span>
              </label>
              {layers.parcels && parcelsData?.notice && (
                <p className="ml-6 text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 leading-snug">
                  {parcelsData.notice}
                </p>
              )}
            </div>

            {/* 2. Official Code Enforcement */}
            <div className="space-y-1">
              <label className="flex items-start justify-between gap-2 cursor-pointer">
                <span className="flex items-start gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={layers.codeEnforcement}
                    onChange={(e) =>
                      onChangeLayers({ codeEnforcement: e.target.checked })
                    }
                    data-testid="layer-toggle-code"
                    className="mt-0.5 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <span
                        aria-hidden="true"
                        className="w-3 h-3 rounded-full bg-red-600 border border-white shadow-2xs shrink-0"
                      />
                      <span>Official Code Enforcement</span>
                    </span>
                    <span className="block text-[10px] text-slate-500">
                      City of Omaha Accela · Deduplicated cases
                    </span>
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-mono text-slate-600">
                  {codeLoading ? (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  ) : layers.codeEnforcement && codeData ? (
                    codeData.zoomRequired ? (
                      'Zoom in'
                    ) : (
                      codeData.totalCasesInViewport.toLocaleString()
                    )
                  ) : null}
                </span>
              </label>

              {layers.codeEnforcement && (
                <div className="ml-6 space-y-1.5">
                  <div className="flex items-center gap-1 text-[10px]">
                    {(['all', 'active', 'historical'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => onChangeLayers({ codeMode: m })}
                        className={`px-2 py-0.5 rounded border font-medium transition ${
                          layers.codeMode === m
                            ? 'bg-slate-800 text-white border-slate-800'
                            : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {m === 'all' ? 'All' : m === 'active' ? 'Active Feed' : 'Historical'}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-3 text-[10px] text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-red-600" aria-hidden="true" />
                      Active ({codeData?.activeCount ?? 0})
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-violet-700" aria-hidden="true" />
                      Historical ({codeData?.historicalCount ?? 0})
                    </span>
                  </div>
                  {codeData?.zoomRequired && (
                    <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                      Zoom in to level {codeData.minZoom}+ to view municipal code cases.
                    </p>
                  )}
                  {codeData && !codeData.zoomRequired && codeData.notice && (
                    <p className="text-[10px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1 leading-snug">
                      {codeData.notice}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* 3. Unverified Omaha 311 Reports (Strictly Separate, Opt-In) */}
            <div className="space-y-1">
              <label className="flex items-start justify-between gap-2 cursor-pointer">
                <span className="flex items-start gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={layers.unverified311}
                    onChange={(e) =>
                      onChangeLayers({ unverified311: e.target.checked })
                    }
                    data-testid="layer-toggle-311"
                    className="mt-0.5 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <span
                        aria-hidden="true"
                        className="w-3 h-3 rounded-full border-2 border-dashed border-amber-600 bg-amber-50 shrink-0"
                      />
                      <span>Unverified 311 Reports — 0 Score Points</span>
                    </span>
                    <span className="block text-[10px] text-slate-500">
                      Opt-in resident complaints · Approximate location
                    </span>
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-mono text-slate-600">
                  {hotline311Loading ? (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  ) : layers.unverified311 && hotline311Data ? (
                    hotline311Data.zoomRequired ? (
                      'Zoom in'
                    ) : (
                      hotline311Data.totalReportsInViewport.toLocaleString()
                    )
                  ) : null}
                </span>
              </label>

              {layers.unverified311 && (
                <div className="ml-6 space-y-1">
                  <p className="text-[10px] text-slate-600 bg-slate-50 border border-slate-200 rounded px-2 py-1 leading-snug">
                    Not official code violations; contributes <strong>0 points</strong> to Opportunity Score.
                    {hotline311Data?.zoomRequired
                      ? ` Zoom to ${hotline311Data.minZoom}+ to inspect.`
                      : ''}
                  </p>
                  {hotline311Data && !hotline311Data.zoomRequired && hotline311Data.truncated && (
                    <p className="text-[10px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1 leading-snug">
                      Showing {hotline311Data.returnedCount.toLocaleString()} of{' '}
                      {hotline311Data.totalReportsInViewport.toLocaleString()} unverified 311 reports in view. Zoom in to inspect all reports.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* 4. Historical Tax Sales */}
            <div className="space-y-1">
              <label className="flex items-start justify-between gap-2 cursor-pointer">
                <span className="flex items-start gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={layers.taxSales}
                    onChange={(e) => onChangeLayers({ taxSales: e.target.checked })}
                    data-testid="layer-toggle-tax-sales"
                    className="mt-0.5 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <span
                        aria-hidden="true"
                        className="w-3 h-3 rotate-45 bg-amber-600 border border-white shadow-2xs shrink-0"
                      />
                      <span>Historical Tax Sales</span>
                    </span>
                    <span className="block text-[10px] text-slate-500">
                      Douglas County Treasurer snapshot
                    </span>
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-mono text-slate-600">
                  {taxSalesLoading ? (
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  ) : layers.taxSales && taxSalesData ? (
                    taxSalesData.totalRecordsInViewport.toLocaleString()
                  ) : null}
                </span>
              </label>

              {layers.taxSales && (
                <div className="ml-6 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Filter tax-sale overlay by year"
                      value={layers.taxSaleYear}
                      onChange={(e) => onChangeLayers({ taxSaleYear: e.target.value })}
                      className="flex-1 px-1.5 py-1 text-[10px] rounded border border-slate-300 bg-white text-slate-800"
                    >
                      <option value="">All Years</option>
                      {(taxSalesData?.availableYears ?? []).map((yr) => (
                        <option key={yr} value={yr}>
                          {yr} Roll
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={0}
                      step={100}
                      placeholder="Min $"
                      aria-label="Minimum historical tax-sale amount in dollars"
                      value={layers.minTaxSaleAmount}
                      onChange={(e) =>
                        onChangeLayers({ minTaxSaleAmount: e.target.value.trim() })
                      }
                      className="w-20 px-1.5 py-1 text-[10px] rounded border border-slate-300 bg-white text-slate-800"
                    />
                  </div>
                  <p className="flex items-start gap-1 text-[10px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1 leading-snug">
                    <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                    <span>
                      Historical records only — does not prove current delinquency or foreclosure.
                    </span>
                  </p>
                  {taxSalesData?.truncated && (
                    <p className="text-[10px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1 leading-snug">
                      Showing {taxSalesData.returnedCount.toLocaleString()} of{' '}
                      {taxSalesData.totalRecordsInViewport.toLocaleString()} historical tax-sale records in view. Zoom in to inspect all records.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* 5. Official Omaha Neighborhood Association Boundaries */}
            <div className="space-y-1">
              <label className="flex items-start justify-between gap-2 cursor-pointer">
                <span className="flex items-start gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={layers.neighborhoods}
                    onChange={(e) =>
                      onChangeLayers({ neighborhoods: e.target.checked })
                    }
                    data-testid="layer-toggle-neighborhoods"
                    className="mt-0.5 rounded border-slate-300 text-brand-navy focus:ring-blue-600"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <span
                        aria-hidden="true"
                        className="w-3 h-3 rounded-xs border-2 border-dashed border-indigo-600 bg-indigo-500/10 shrink-0"
                      />
                      <span>Omaha Neighborhoods</span>
                    </span>
                    <span className="block text-[10px] text-slate-500">
                      {OMAHA_NEIGHBORHOOD_METADATA.featureCount} registered City of Omaha associations
                    </span>
                  </span>
                </span>
              </label>
              {layers.neighborhoods && (
                <p className="ml-6 text-[10px] text-slate-500 leading-snug">
                  Click any boundary to filter by exact polygon containment. Registered associations may overlap; areas without a registered association (~32% of Omaha parcels) are not covered.
                </p>
              )}
            </div>
          </div>

          {/* Disabled Future Layers (Honest Unavailable State) */}
          <div className="space-y-1.5 pt-2 border-t border-slate-100">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Future Layers (Not Yet Ingested)
            </p>
            <ul className="space-y-1" role="list">
              {DISABLED_FUTURE_LAYERS.map((fl) => (
                <li
                  key={fl.id}
                  className="flex items-center justify-between gap-2 text-[11px] text-slate-400 select-none"
                >
                  <label className="inline-flex items-center gap-2 cursor-not-allowed">
                    <input
                      type="checkbox"
                      disabled
                      checked={false}
                      className="rounded border-slate-200 bg-slate-100"
                    />
                    <span>{fl.label}</span>
                  </label>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 font-medium">
                    Unavailable
                  </span>
                </li>
              ))}
            </ul>
            <p className="flex items-start gap-1 pt-1 text-[10px] text-slate-400 leading-snug">
              <Info className="w-3 h-3 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Sources: Douglas County GIS/Treasurer &amp; City of Omaha Planning. Public records only.
              </span>
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
