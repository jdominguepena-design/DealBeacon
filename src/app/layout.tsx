import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { Navbar } from '@/components/layout/Navbar';
import { MainContentWrapper } from '@/components/layout/MainContentWrapper';
import {
  getOptionalSessionUser,
  isLocalDevAdminPreviewActive,
} from '@/lib/auth';
import {
  shouldShowAdminNavigation,
  shouldShowDevRoleSwitcher,
} from '@/lib/ui-helpers';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'DealBeacon | Omaha Public Property Records & Intelligence',
  description:
    'Free public-record property exploration and intelligence platform for Omaha, Nebraska (Douglas County).',
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [sessionUser, devAdminPreview] = await Promise.all([
    getOptionalSessionUser(),
    isLocalDevAdminPreviewActive(),
  ]);
  const effectiveDevRole =
    devAdminPreview || sessionUser?.role === 'ADMIN' ? 'ADMIN' : 'INVESTOR';
  const showRoleSwitcher = shouldShowDevRoleSwitcher(process.env.NODE_ENV);
  const showAdminNav = shouldShowAdminNavigation(
    effectiveDevRole,
    process.env.NODE_ENV
  );

  return (
    <html
      lang="en"
      className={`${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="bg-slate-50 text-slate-900 min-h-screen flex flex-col antialiased font-sans">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2 focus:rounded-lg focus:bg-brand-navy focus:text-white focus:text-sm focus:font-semibold focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:ring-offset-2"
        >
          Skip to main content
        </a>

        <Navbar
          currentRole={effectiveDevRole}
          authenticatedUser={
            sessionUser
              ? {
                  email: sessionUser.email,
                  name: sessionUser.name,
                  emailVerified: sessionUser.emailVerified,
                }
              : null
          }
          showRoleSwitcher={showRoleSwitcher}
          showAdminNav={showAdminNav}
        />

        <MainContentWrapper>{children}</MainContentWrapper>
      </body>
    </html>
  );
}
