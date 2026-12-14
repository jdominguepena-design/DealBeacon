import React from 'react';
import Link from 'next/link';
import { Lock, ArrowLeft } from 'lucide-react';
import { getAdminData } from '@/lib/db';
import {
  getOptionalSessionUser,
  isLocalDevAdminPreviewActive,
} from '@/lib/auth';
import { AdminConsoleView } from '@/components/admin/AdminConsoleView';
import { SectionCard } from '@/components/ui/SectionCard';

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
  const isLocalDev = process.env.NODE_ENV === 'development';
  const [sessionUser, devAdminPreview] = await Promise.all([
    getOptionalSessionUser(),
    isLocalDevAdminPreviewActive(),
  ]);
  const effectiveRole =
    devAdminPreview || sessionUser?.role === 'ADMIN' ? 'ADMIN' : sessionUser ? sessionUser.role : 'PUBLIC_GUEST';

  if (!isLocalDev || effectiveRole !== 'ADMIN') {
    return (
      <div className="py-6 sm:py-10">
        <SectionCard className="max-w-xl mx-auto">
          <div className="p-6 sm:p-8 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center mx-auto text-rose-700">
              <Lock className="w-5 h-5" aria-hidden="true" />
            </div>

            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Administrator Access Restricted
            </h1>

            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Your active session role is currently{' '}
              <span className="font-mono font-semibold text-brand-navy bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                {effectiveRole}
              </span>
              . Ingestion run inspection and administrative provenance tools require administrator authorization.
            </p>

            <p className="text-xs text-slate-500 leading-relaxed">
              {isLocalDev
                ? 'In local development, switch your session role to Admin in the top navigation bar to access this console.'
                : 'In production environments, administrative consoles fail closed and development role switching is disabled.'}
            </p>

            <div className="pt-2">
              <Link
                href="/"
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Return to Omaha Property Records</span>
              </Link>
            </div>
          </div>
        </SectionCard>
      </div>
    );
  }

  const adminData = await getAdminData();

  return (
    <AdminConsoleView
      runs={adminData.runs}
      sourceRecords={adminData.sourceRecords}
      signals={adminData.signals}
      propertiesCount={adminData.propertiesCount}
    />
  );
}
