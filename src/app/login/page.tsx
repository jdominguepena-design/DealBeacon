import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import { getOptionalSessionUser } from '@/lib/auth';
import { sanitizeSafeRedirectPath } from '@/lib/auth-redirect';
import { SectionCard } from '@/components/ui/SectionCard';
import { LoginForm } from '@/components/auth/AuthForms';

export const dynamic = 'force-dynamic';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const rawNext = typeof params.next === 'string' ? params.next : undefined;
  const safeNext = sanitizeSafeRedirectPath(rawNext, '/saved');

  const sessionUser = await getOptionalSessionUser();
  if (sessionUser) {
    redirect(safeNext);
  }

  return (
    <div className="max-w-md mx-auto py-4 sm:py-8 space-y-5">
      <div className="text-center space-y-1.5">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold">
          <ShieldCheck className="w-3.5 h-3.5 text-brand-navy" aria-hidden="true" />
          <span>Investor Account Sign-In</span>
        </span>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Sign in to DealBeacon
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          Sign in to access your private investor workspace. Public Omaha property records remain free without an account.
        </p>
      </div>

      <SectionCard>
        <div className="p-5 sm:p-6">
          <LoginForm nextPath={safeNext} />
        </div>
      </SectionCard>

      <p className="text-center text-xs text-slate-500">
        Just researching public records?{' '}
        <Link href="/properties" className="font-medium text-brand-navy hover:underline">
          Browse Omaha Properties freely
        </Link>
      </p>
    </div>
  );
}
