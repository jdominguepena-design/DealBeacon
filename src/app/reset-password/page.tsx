import React from 'react';
import { KeyRound } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { ResetPasswordForm } from '@/components/auth/AuthForms';

export const dynamic = 'force-dynamic';

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === 'string' ? params.token : undefined;
  const urlError = typeof params.error === 'string' ? params.error : undefined;

  return (
    <div className="max-w-md mx-auto py-4 sm:py-8 space-y-5">
      <div className="text-center space-y-1.5">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold">
          <KeyRound className="w-3.5 h-3.5 text-brand-navy" aria-hidden="true" />
          <span>Set New Password</span>
        </span>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Choose a new password
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          Resetting your password immediately revokes all existing sessions on other devices.
        </p>
      </div>

      <SectionCard>
        <div className="p-5 sm:p-6">
          <ResetPasswordForm token={token} urlError={urlError} />
        </div>
      </SectionCard>
    </div>
  );
}
