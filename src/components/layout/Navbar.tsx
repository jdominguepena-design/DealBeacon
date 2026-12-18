'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Compass,
  Building2,
  Map as MapIcon,
  Bookmark,
  ShieldAlert,
  LayoutGrid,
  LogIn,
  LogOut,
  UserCheck,
} from 'lucide-react';
import { UserRole } from '@/types';
import { authClient } from '@/lib/auth-client';

interface NavbarProps {
  currentRole: UserRole;
  authenticatedUser?: {
    email: string;
    name: string | null;
    emailVerified: boolean;
  } | null;
  showRoleSwitcher?: boolean;
  showAdminNav?: boolean;
}

export function Navbar({
  currentRole,
  authenticatedUser = null,
  showRoleSwitcher = false,
  showAdminNav = false,
}: NavbarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [switching, setSwitching] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await authClient.signOut();
      router.refresh();
    } catch (e) {
      console.error(e);
    } finally {
      setSigningOut(false);
    }
  };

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

  const baseNavLinks = [
    { href: '/', label: 'Overview', shortLabel: 'Overview', icon: LayoutGrid, exact: true },
    { href: '/properties', label: 'Explore Properties', shortLabel: 'Properties', icon: Building2, exact: false },
    { href: '/map', label: 'Map Explorer', shortLabel: 'Map', icon: MapIcon, exact: false },
    { href: '/saved', label: 'Saved', shortLabel: 'Saved', icon: Bookmark, exact: false },
  ];

  // Admin navigation is strictly hidden from public visitors; server-side auth remains authoritative.
  const navLinks = showAdminNav
    ? [
        ...baseNavLinks,
        { href: '/admin', label: 'Admin', shortLabel: 'Admin', icon: ShieldAlert, exact: false },
      ]
    : baseNavLinks;

  const mobileGridClass = navLinks.length >= 5 ? 'grid-cols-5' : 'grid-cols-4';

  return (
    <header className="bg-white/95 backdrop-blur-sm border-b border-slate-200 sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-3 h-14 sm:h-16">
          {/* Brand & Market Scope */}
          <div className="flex items-center gap-4 lg:gap-6 min-w-0">
            <Link
              href="/"
              className="flex items-center gap-2 group shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <div className="w-8 h-8 rounded-lg bg-brand-navy flex items-center justify-center shadow-xs group-hover:bg-brand-navy-hover transition-colors shrink-0">
                <Compass className="w-4 h-4 text-white stroke-[2.25]" aria-hidden="true" />
              </div>
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-bold text-base sm:text-lg tracking-tight text-brand-navy">
                  DealBeacon
                </span>
                <span className="hidden sm:inline-flex text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 whitespace-nowrap">
                  Omaha, NE
                </span>
              </div>
            </Link>

            {/* Desktop Primary Navigation */}
            <nav
              className="hidden md:flex items-center gap-1"
              aria-label="Primary Navigation"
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
                    aria-current={isActive ? 'page' : undefined}
                    className={`relative flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 ${
                      isActive
                        ? 'text-brand-navy bg-blue-50/70 font-semibold'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive ? 'text-blue-600' : 'text-slate-500'
                      }`}
                      aria-hidden="true"
                    />
                    <span>{link.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Right-Side Civic Scope Pill, Account Controls & Local Dev-Only Admin Preview */}
          <div className="flex items-center gap-2 shrink-0">
            {!showRoleSwitcher && (
              <span className="hidden xl:inline-flex items-center px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 border border-slate-200 text-xs font-medium whitespace-nowrap">
                Free Public Records · Douglas County
              </span>
            )}

            {authenticatedUser ? (
              <div className="flex items-center gap-1.5">
                <span
                  title={authenticatedUser.email}
                  className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 border border-slate-200 text-xs font-medium max-w-[145px] truncate"
                >
                  <UserCheck className="w-3.5 h-3.5 text-brand-navy shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {authenticatedUser.name || authenticatedUser.email}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  disabled={signingOut}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold transition whitespace-nowrap disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
                </button>
              </div>
            ) : (
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-brand-navy border border-slate-300 text-xs font-semibold transition whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <LogIn className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Sign in</span>
              </Link>
            )}

            {showRoleSwitcher && (
              <div
                className="flex items-center bg-slate-100 border border-slate-200 rounded-lg p-0.5 text-xs"
                role="group"
                aria-label="Development Session Role Switcher"
              >
                <span className="hidden xl:inline px-2 py-1 text-slate-600 font-medium">
                  Dev Role:
                </span>
                <button
                  type="button"
                  onClick={() => handleRoleSwitch('INVESTOR')}
                  disabled={switching}
                  aria-pressed={currentRole === 'INVESTOR'}
                  className={`px-2.5 py-1 rounded-md transition font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    currentRole === 'INVESTOR'
                      ? 'bg-brand-navy text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Public
                </button>
                <button
                  type="button"
                  onClick={() => handleRoleSwitch('ADMIN')}
                  disabled={switching}
                  aria-pressed={currentRole === 'ADMIN'}
                  className={`px-2.5 py-1 rounded-md transition font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    currentRole === 'ADMIN'
                      ? 'bg-brand-navy text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Admin
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Mobile Navigation Strip (44px+ accessible touch targets, zero horizontal overflow) */}
        <nav
          className={`md:hidden grid ${mobileGridClass} gap-1 pb-2 pt-1.5 border-t border-slate-200/80`}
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
                aria-current={isActive ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] px-2 py-1.5 rounded-lg text-[11px] font-semibold transition text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  isActive
                    ? 'bg-blue-50 text-brand-navy border border-blue-200'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-transparent'
                }`}
              >
                <Icon
                  className={`w-4 h-4 ${
                    isActive ? 'text-blue-600' : 'text-slate-500'
                  }`}
                  aria-hidden="true"
                />
                <span className="truncate max-w-full">{link.shortLabel}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
