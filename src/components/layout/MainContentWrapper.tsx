'use client';

import React from 'react';
import { usePathname } from 'next/navigation';

interface MainContentWrapperProps {
  children: React.ReactNode;
}

/**
 * Provides a full-bleed viewport-height workspace for `/map` (no double scrollbars,
 * no outer max-w-7xl constraint, no trailing footer pushing past 100dvh) while keeping
 * every existing DealBeacon route pixel-identical.
 */
export function MainContentWrapper({ children }: MainContentWrapperProps) {
  const pathname = usePathname();
  const isFullBleedMap = pathname === '/map' || pathname.startsWith('/map/');

  if (isFullBleedMap) {
    return (
      <main
        id="main-content"
        className="w-full h-[calc(100dvh-7.1rem)] md:h-[calc(100dvh-4rem)] min-h-0 flex flex-col overflow-hidden"
      >
        {children}
      </main>
    );
  }

  return (
    <>
      <main
        id="main-content"
        className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8"
      >
        {children}
      </main>

      <footer className="bg-white border-t border-slate-200 py-6 text-xs text-slate-600">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2 text-center sm:text-left">
          <p className="font-medium text-slate-800">
            DealBeacon — Free Omaha Public Property Records (Douglas County, NE)
          </p>
          <p className="text-slate-500">
            Sourced from Douglas County Assessor, GIS, Treasurer, and City of Omaha public datasets. Verify current status with issuing offices.
          </p>
        </div>
      </footer>
    </>
  );
}
