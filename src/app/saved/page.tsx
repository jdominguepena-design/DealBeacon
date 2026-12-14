import React from 'react';
import Link from 'next/link';
import {
  Bookmark,
  ArrowRight,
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
import {
  isValidLeadStatus,
  isValidPriorityLevel,
  MAX_SAVED_SEARCH_QUERY_LENGTH,
  SAVED_LIST_SORT_VALUES,
  type SavedListSortOption,
} from '@/lib/research/constants';
import { listSavedPropertiesForUser } from '@/lib/repositories/investor-research-repository';
import { SectionCard } from '@/components/ui/SectionCard';
import { ResendVerificationButton } from '@/components/auth/AuthForms';
import { SavedPropertiesDashboard } from '@/components/research/SavedPropertiesDashboard';

export const dynamic = 'force-dynamic';

interface SavedPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function SavedPage({ searchParams }: SavedPageProps) {
  const sessionUser = await getOptionalSessionUser();
  const emailDeliveryConfigured = isEmailDeliveryConfigured();
  const isLocalDev = isExplicitLocalDevelopment();

  if (!sessionUser) {
    return (
      <div className="space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Saved Properties
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            Organize and revisit verified Omaha parcels you are researching across Douglas County public records.
          </p>
        </div>

        <SectionCard className="max-w-2xl mx-auto">
          <div className="p-6 sm:p-10 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto text-brand-navy">
              <Bookmark className="w-5 h-5" aria-hidden="true" />
            </div>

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
              Public Omaha property records remain completely free to search without an account. Create a free account or sign in to save parcels, track lead status and priority, and keep private research notes isolated to your account.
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

  // Parse optional URL filters safely for SSR initial load
  const rawParams = await searchParams;
  const rawStatus = typeof rawParams.status === 'string' ? rawParams.status : undefined;
  const rawPriority = typeof rawParams.priority === 'string' ? rawParams.priority : undefined;
  const rawQ = typeof rawParams.q === 'string' ? rawParams.q.trim() : undefined;
  const rawSort = typeof rawParams.sort === 'string' ? rawParams.sort : undefined;
  const rawPage = typeof rawParams.page === 'string' ? rawParams.page : undefined;

  const status = rawStatus && isValidLeadStatus(rawStatus) ? rawStatus : undefined;
  const priority = rawPriority && isValidPriorityLevel(rawPriority) ? rawPriority : undefined;
  const query =
    rawQ && rawQ.length > 0 && rawQ.length <= MAX_SAVED_SEARCH_QUERY_LENGTH
      ? rawQ
      : undefined;
  const sortBy: SavedListSortOption =
    rawSort && (SAVED_LIST_SORT_VALUES as readonly string[]).includes(rawSort)
      ? (rawSort as SavedListSortOption)
      : 'updated_desc';
  const parsedPage = rawPage && /^\d+$/.test(rawPage) ? Math.max(1, Number.parseInt(rawPage, 10)) : 1;

  const initialData = await listSavedPropertiesForUser(sessionUser.id, {
    status,
    priority,
    query,
    sortBy,
    page: parsedPage,
  });

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Saved Properties
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          Manage your private Omaha lead pipeline, priorities, and due-diligence notes.
        </p>
      </div>

      {!sessionUser.emailVerified && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-amber-50/80 border border-amber-200">
          <div className="flex items-start gap-2 text-xs text-amber-900">
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-semibold">Email verification pending</p>
              <p className="leading-relaxed">
                {emailDeliveryConfigured
                  ? 'Verify your email address using the link sent to your inbox.'
                  : isLocalDev
                    ? 'Local development mode: outbound email delivery is not configured. Saving properties and private notes remain enabled.'
                    : 'Outbound email delivery is not yet configured in this environment. Saving properties and private notes remain enabled.'}
              </p>
            </div>
          </div>
          <div className="shrink-0">
            <ResendVerificationButton
              email={sessionUser.email}
              emailDeliveryConfigured={emailDeliveryConfigured}
              isLocalDev={isLocalDev}
            />
          </div>
        </div>
      )}

      <SavedPropertiesDashboard
        initialData={initialData}
        initialFilters={{
          status: status ?? 'ALL',
          priority: priority ?? 'ALL',
          q: query ?? '',
          sort: sortBy,
        }}
      />
    </div>
  );
}
