import React from 'react';
import Link from 'next/link';
import {
  Bookmark,
  ArrowRight,
  CheckCircle2,
  FileWarning,
  Info,
  Landmark,
  LogIn,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { getOptionalSessionUser } from '@/lib/auth';
import {
  isEmailDeliveryConfigured,
  isExplicitLocalDevelopment,
} from '@/lib/auth-server';
import { SectionCard } from '@/components/ui/SectionCard';
import { ResendVerificationButton } from '@/components/auth/AuthForms';

export const dynamic = 'force-dynamic';

export default async function SavedPage() {
  const sessionUser = await getOptionalSessionUser();
  const emailDeliveryConfigured = isEmailDeliveryConfigured();
  const isLocalDev = isExplicitLocalDevelopment();

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Saved Properties
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          Organize and revisit verified Omaha parcels you are researching across Douglas County public records.
        </p>
      </div>

      {/* Authenticated Account Status OR Guest Sign-In CTA (Save/Note Writes Remain Disabled Until Stage 20b.2) */}
      <SectionCard className="max-w-2xl mx-auto">
        <div className="p-6 sm:p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto text-brand-navy">
            <Bookmark className="w-5 h-5" aria-hidden="true" />
          </div>

          {sessionUser ? (
            <>
              <div className="space-y-1.5">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                  <span>Signed in as {sessionUser.email}</span>
                </span>

                <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight pt-1">
                  Your Account Is Ready · Saving Unlocks in Stage 20b.2
                </h2>
              </div>

              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-lg mx-auto">
                Your private DealBeacon investor account is active and verified via database-backed sessions. Saving properties, lead status tracking, and private research notes remain intentionally disabled while Stage 20b.1 authentication verification completes.
              </p>

              {!sessionUser.emailVerified && (
                <div className="text-left max-w-lg mx-auto p-3.5 rounded-lg bg-amber-50/80 border border-amber-200 space-y-2.5">
                  <div className="flex items-start gap-2 text-xs text-amber-900">
                    <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                    <div className="space-y-1">
                      <p className="font-semibold">Email verification pending</p>
                      <p className="leading-relaxed">
                        {emailDeliveryConfigured
                          ? 'Your email address has not been verified yet. Check your inbox or request a fresh verification link below.'
                          : isLocalDev
                            ? 'Local development mode: outbound email delivery is not configured. Requesting a verification link logs it to the local server console.'
                            : 'Outbound email delivery is not yet configured in this environment. Email verification remains pending until email delivery is enabled.'}
                      </p>
                    </div>
                  </div>
                  <ResendVerificationButton
                    email={sessionUser.email}
                    emailDeliveryConfigured={emailDeliveryConfigured}
                    isLocalDev={isLocalDev}
                  />
                </div>
              )}
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5 text-brand-navy" aria-hidden="true" />
                  <span>Private Investor Workspace · Sign-In Required</span>
                </span>

                <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight pt-1">
                  Sign In for Private Saved Properties &amp; Notes
                </h2>
              </div>

              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-lg mx-auto">
                Public Omaha property records remain completely free to search without an account. Create a free account or sign in so your saved lists and private research notes stay isolated to your account once saving activates in Stage 20b.2.
              </p>

              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <Link
                  href="/login?next=/saved"
                  className="inline-flex items-center justify-center gap-2 min-h-[42px] px-5 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-xs sm:text-sm transition shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                >
                  <LogIn className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Sign in</span>
                </Link>
                <Link
                  href="/register?next=/saved"
                  className="inline-flex items-center justify-center gap-2 min-h-[42px] px-5 py-2.5 rounded-lg bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-semibold text-xs sm:text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                >
                  <UserPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Create free account</span>
                </Link>
              </div>
            </>
          )}

          <p className="text-xs text-slate-500 leading-relaxed max-w-lg mx-auto">
            In keeping with DealBeacon&apos;s data integrity standards, shared demo accounts and temporary browser-only storage are never used for private investor data.
          </p>

          <div className="pt-2 flex flex-col items-center gap-3">
            <Link
              href="/properties"
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-xs sm:text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <span>Explore Omaha Property Directory</span>
              <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </Link>

            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Link
                href="/properties?codeEnforcementFilter=LATEST_ACTIVE_FEED"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50/70 hover:bg-rose-50 text-rose-800 border border-rose-200 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <FileWarning className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Code Cases (Latest Active Feed)</span>
              </Link>
              <Link
                href="/properties?hasTaxSaleRecord=true"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50/80 hover:bg-amber-50 text-amber-900 border border-amber-200 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <Landmark className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Annual Tax-Sale Snapshots</span>
              </Link>
            </div>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
