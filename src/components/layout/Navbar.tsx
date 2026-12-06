'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Compass,
  Building2,
  Bookmark,
  ShieldAlert,
  Flame,
  MapPin,
} from 'lucide-react';
import { UserRole } from '@/types';

interface NavbarProps {
  currentRole: UserRole;
  userName: string;
  showRoleSwitcher?: boolean;
}

export function Navbar({
  currentRole,
  showRoleSwitcher = false,
}: NavbarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [switching, setSwitching] = useState(false);

  const handleRoleSwitch = async (role: UserRole) => {
    if (!showRoleSwitcher || role === currentRole || switching) return;
    setSwitching(true);
    try {
      const res = await fetch('/api/auth/switch-role', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      if (res.ok) {
        router.refresh();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setSwitching(false);
    }
  };

  const navLinks = [
    { href: '/', label: 'Daily Dashboard', shortLabel: 'Dashboard', icon: Flame, exact: true },
    { href: '/properties', label: 'Property Intelligence', shortLabel: 'Properties', icon: Building2 },
    { href: '/saved', label: 'Saved Pipeline', shortLabel: 'Saved', icon: Bookmark },
    { href: '/admin', label: 'Admin & Provenance', shortLabel: 'Admin', icon: ShieldAlert },
  ];

  return (
    <header className="bg-slate-900 border-b border-slate-800 sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-2 min-h-14 sm:min-h-16 py-2">
          {/* Brand & Market Identifier */}
          <div className="flex items-center gap-4 lg:gap-8 min-w-0">
            <Link href="/" className="flex items-center gap-2 sm:gap-2.5 group shrink-0">
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-gradient-to-tr from-amber-500 to-amber-400 flex items-center justify-center shadow-lg shadow-amber-500/20 group-hover:scale-105 transition-transform shrink-0">
                <Compass className="w-4 h-4 sm:w-5 sm:h-5 text-slate-950 stroke-[2.5]" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-base sm:text-lg tracking-tight text-white">
                    DealBeacon
                  </span>
                  <span className="text-[10px] uppercase font-bold tracking-widest px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/30 whitespace-nowrap">
                    Omaha MVP
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 flex items-center gap-1">
                  <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                  <span className="truncate">Douglas County, NE</span>
                </p>
              </div>
            </Link>

            {/* Desktop Navigation links */}
            <nav className="hidden md:flex items-center gap-1" aria-label="Primary Navigation">
              {navLinks.map((link) => {
                const isActive = link.exact
                  ? pathname === link.href
                  : pathname.startsWith(link.href);
                const Icon = link.icon;
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium transition whitespace-nowrap ${
                      isActive
                        ? 'bg-slate-800 text-amber-400 border border-slate-700'
                        : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
                    }`}
                  >
                    <Icon className={`w-4 h-4 ${isActive ? 'text-amber-400' : 'text-slate-400'}`} />
                    {link.label}
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Development-only Session Switcher (strictly hidden in production builds) */}
          {showRoleSwitcher && (
            <div className="flex items-center shrink-0">
              <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-1 text-xs">
                <span className="hidden sm:inline px-2 py-1 text-slate-400 font-medium">
                  Session Role:
                </span>
                <button
                  type="button"
                  onClick={() => handleRoleSwitch('INVESTOR')}
                  disabled={switching}
                  className={`px-2 py-1 rounded transition font-medium ${
                    currentRole === 'INVESTOR'
                      ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Investor
                </button>
                <button
                  type="button"
                  onClick={() => handleRoleSwitch('ADMIN')}
                  disabled={switching}
                  className={`px-2 py-1 rounded transition font-medium ${
                    currentRole === 'ADMIN'
                      ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Admin
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Mobile Navigation Bar (visible below md breakpoint; compact 4-column grid prevents 390px overflow) */}
        <nav
          className="md:hidden grid grid-cols-4 gap-1 pb-2.5 pt-1 border-t border-slate-800/80"
          aria-label="Mobile Navigation"
        >
          {navLinks.map((link) => {
            const isActive = link.exact
              ? pathname === link.href
              : pathname.startsWith(link.href);
            const Icon = link.icon;
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`flex flex-col items-center justify-center gap-0.5 px-1.5 py-1.5 rounded-lg text-[11px] font-semibold transition text-center ${
                  isActive
                    ? 'bg-slate-800 text-amber-400 border border-slate-700'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800/60 border border-transparent'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-amber-400' : 'text-slate-400'}`} />
                <span className="truncate max-w-full">{link.shortLabel}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
