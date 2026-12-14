'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  CheckCircle2,
  Info,
  KeyRound,
  Loader2,
  LogIn,
  Mail,
  UserPlus,
} from 'lucide-react';
import { authClient } from '@/lib/auth-client';
import { sanitizeSafeRedirectPath } from '@/lib/auth-redirect';

interface AuthErrorLike {
  message?: string;
  code?: string;
  status?: number;
}

function formatAuthError(error: AuthErrorLike | null | undefined, fallback: string): string {
  if (!error) return fallback;
  if (error.status === 503 || error.code === 'MIGRATION_PENDING') {
    return 'Account authentication is temporarily unavailable while database setup is pending. Public Omaha property records remain freely accessible.';
  }
  if (error.status === 429 || error.code === 'TOO_MANY_REQUESTS') {
    return 'Too many attempts. Please wait a few minutes before trying again.';
  }
  return error.message || fallback;
}

export function LoginForm({ nextPath }: { nextPath?: string }) {
  const router = useRouter();
  const safeNext = sanitizeSafeRedirectPath(nextPath, '/saved');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);

    try {
      const result = await authClient.signIn.email({
        email: email.trim(),
        password,
      });

      if (result.error) {
        setErrorMsg(
          formatAuthError(
            result.error as AuthErrorLike,
            'Invalid email or password. Please check your credentials and try again.'
          )
        );
        return;
      }

      router.push(safeNext);
      router.refresh();
    } catch {
      setErrorMsg('Unable to complete sign-in right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="space-y-1.5">
        <label htmlFor="login-email" className="block text-xs font-semibold text-slate-700">
          Email address
        </label>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="investor@example.com"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700">
            Password
          </label>
          <Link
            href="/forgot-password"
            className="text-xs font-medium text-brand-navy hover:underline"
          >
            Forgot password?
          </Link>
        </div>
        <input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Enter your password"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
      </div>

      <button
        type="submit"
        disabled={submitting || !email.trim() || !password}
        className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm transition shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
      >
        {submitting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Signing in...</span>
          </>
        ) : (
          <>
            <LogIn className="w-4 h-4" aria-hidden="true" />
            <span>Sign in</span>
          </>
        )}
      </button>

      <p className="text-xs text-slate-600 text-center pt-1">
        Need an account?{' '}
        <Link
          href={safeNext !== '/saved' ? `/register?next=${encodeURIComponent(safeNext)}` : '/register'}
          className="font-semibold text-brand-navy hover:underline"
        >
          Create a free account
        </Link>
      </p>
    </form>
  );
}

export function RegisterForm({
  nextPath,
  emailDeliveryConfigured,
  isLocalDev,
}: {
  nextPath?: string;
  emailDeliveryConfigured: boolean;
  isLocalDev: boolean;
}) {
  const router = useRouter();
  const safeNext = sanitizeSafeRedirectPath(nextPath, '/saved');

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createdEmail, setCreatedEmail] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedEmail = email.trim();
    const trimmedName = name.trim() || trimmedEmail.split('@')[0] || 'Investor';

    if (password.length < 10) {
      setErrorMsg('Password must be at least 10 characters long.');
      return;
    }
    if (password.length > 128) {
      setErrorMsg('Password must be 128 characters or fewer.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await authClient.signUp.email({
        name: trimmedName,
        email: trimmedEmail,
        password,
      });

      if (result.error) {
        setErrorMsg(
          formatAuthError(
            result.error as AuthErrorLike,
            'Could not create your account. If an account already exists for this email, try signing in.'
          )
        );
        return;
      }

      setCreatedEmail(trimmedEmail);
      router.refresh();
    } catch {
      setErrorMsg('Unable to complete registration right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (createdEmail) {
    return (
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold">Account created and signed in</p>
            <p className="text-emerald-800 leading-relaxed">
              You are now signed in as <span className="font-semibold">{createdEmail}</span>.
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-amber-50/80 border border-amber-200 text-xs text-amber-900">
          <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold">Email verification pending</p>
            <p className="leading-relaxed">
              {emailDeliveryConfigured
                ? 'Check your inbox for a verification link to confirm your email address.'
                : isLocalDev
                  ? 'Local development mode: outbound email delivery is not configured yet. Your verification link has been written to the local server console.'
                  : 'Outbound email delivery is not yet configured in this environment. Your account is active, and email verification remains pending until email delivery is enabled.'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            router.push(safeNext);
            router.refresh();
          }}
          className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-sm transition shadow-xs"
        >
          <span>Continue to DealBeacon</span>
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="space-y-1.5">
        <label htmlFor="register-name" className="block text-xs font-semibold text-slate-700">
          Full name <span className="font-normal text-slate-400">(optional)</span>
        </label>
        <input
          id="register-name"
          name="name"
          type="text"
          autoComplete="name"
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Jordan Smith"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor="register-email" className="block text-xs font-semibold text-slate-700">
          Email address
        </label>
        <input
          id="register-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="investor@example.com"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor="register-password" className="block text-xs font-semibold text-slate-700">
          Password
        </label>
        <input
          id="register-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="At least 10 characters"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
        <p className="text-[11px] text-slate-500">
          Use at least 10 characters. Passwords are securely hashed with scrypt.
        </p>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="register-confirm-password"
          className="block text-xs font-semibold text-slate-700"
        >
          Confirm password
        </label>
        <input
          id="register-confirm-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={128}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder="Re-enter your password"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
      </div>

      <button
        type="submit"
        disabled={submitting || !email.trim() || !password || !confirmPassword}
        className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm transition shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
      >
        {submitting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Creating account...</span>
          </>
        ) : (
          <>
            <UserPlus className="w-4 h-4" aria-hidden="true" />
            <span>Create free account</span>
          </>
        )}
      </button>

      <p className="text-xs text-slate-600 text-center pt-1">
        Already have an account?{' '}
        <Link
          href={safeNext !== '/saved' ? `/login?next=${encodeURIComponent(safeNext)}` : '/login'}
          className="font-semibold text-brand-navy hover:underline"
        >
          Sign in
        </Link>
      </p>
    </form>
  );
}

export function ForgotPasswordForm({
  emailDeliveryConfigured,
  isLocalDev,
}: {
  emailDeliveryConfigured: boolean;
  isLocalDev: boolean;
}) {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);

    try {
      const redirectTo =
        typeof window !== 'undefined'
          ? `${window.location.origin}/reset-password`
          : '/reset-password';

      const result = await authClient.requestPasswordReset({
        email: email.trim(),
        redirectTo,
      });

      if (result.error) {
        setErrorMsg(
          formatAuthError(
            result.error as AuthErrorLike,
            'Could not process the password reset request right now.'
          )
        );
        return;
      }

      setSubmitted(true);
    } catch {
      setErrorMsg('Unable to request a password reset right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold">Reset request received</p>
            <p className="leading-relaxed text-emerald-800">
              {emailDeliveryConfigured
                ? 'If an account matches that email address, a password reset link has been sent. Reset links expire after 30 minutes.'
                : isLocalDev
                  ? 'Local development mode: if an account matches that email address, a password reset link has been written to the local server console (expires in 30 minutes).'
                  : 'Your request was recorded, but outbound email delivery is not yet configured in this environment so automated reset emails cannot be delivered yet.'}
            </p>
          </div>
        </div>

        <Link
          href="/login"
          className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-sm transition"
        >
          <span>Return to sign in</span>
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {!emailDeliveryConfigured && (
        <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50/80 border border-amber-200 text-xs text-amber-900">
          <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <p className="leading-relaxed">
            {isLocalDev
              ? 'Local development mode: outbound email delivery is not configured. Reset links are printed only to the local server console.'
              : 'Password-reset email delivery is pending transactional email provider configuration in this environment.'}
          </p>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="space-y-1.5">
        <label htmlFor="forgot-email" className="block text-xs font-semibold text-slate-700">
          Account email address
        </label>
        <input
          id="forgot-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="investor@example.com"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
      </div>

      <button
        type="submit"
        disabled={submitting || !email.trim() || (!emailDeliveryConfigured && !isLocalDev)}
        className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm transition shadow-xs"
      >
        {submitting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Requesting reset...</span>
          </>
        ) : (
          <>
            <Mail className="w-4 h-4" aria-hidden="true" />
            <span>
              {emailDeliveryConfigured
                ? 'Send password reset link'
                : isLocalDev
                  ? 'Generate local dev reset link'
                  : 'Password reset via email unavailable'}
            </span>
          </>
        )}
      </button>

      <p className="text-xs text-slate-600 text-center pt-1">
        Remembered your password?{' '}
        <Link href="/login" className="font-semibold text-brand-navy hover:underline">
          Back to sign in
        </Link>
      </p>
    </form>
  );
}

export function ResetPasswordForm({
  token,
  urlError,
}: {
  token?: string;
  urlError?: string;
}) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(
    urlError === 'INVALID_TOKEN'
      ? 'This password reset link is invalid or has expired. Please request a new reset link.'
      : null
  );
  const [completed, setCompleted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!token) {
      setErrorMsg('A valid reset token is required. Please use the link from your reset request.');
      return;
    }
    if (newPassword.length < 10) {
      setErrorMsg('New password must be at least 10 characters long.');
      return;
    }
    if (newPassword.length > 128) {
      setErrorMsg('New password must be 128 characters or fewer.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await authClient.resetPassword({
        newPassword,
        token,
      });

      if (result.error) {
        setErrorMsg(
          formatAuthError(
            result.error as AuthErrorLike,
            'This reset link may have expired or already been used. Please request a new one.'
          )
        );
        return;
      }

      setCompleted(true);
    } catch {
      setErrorMsg('Unable to reset your password right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (completed) {
    return (
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold">Password updated</p>
            <p className="leading-relaxed text-emerald-800">
              Your password has been reset and all prior sessions have been signed out for security.
            </p>
          </div>
        </div>

        <Link
          href="/login"
          className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-sm transition shadow-xs"
        >
          <LogIn className="w-4 h-4" aria-hidden="true" />
          <span>Sign in with new password</span>
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {!token && !errorMsg && (
        <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <span>
            No reset token was provided in this URL.{' '}
            <Link href="/forgot-password" className="font-semibold underline">
              Request a new reset link
            </Link>
            .
          </span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="space-y-1.5">
        <label htmlFor="reset-password" className="block text-xs font-semibold text-slate-700">
          New password
        </label>
        <input
          id="reset-password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={128}
          disabled={!token}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="At least 10 characters"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 disabled:bg-slate-50 disabled:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="reset-confirm-password"
          className="block text-xs font-semibold text-slate-700"
        >
          Confirm new password
        </label>
        <input
          id="reset-confirm-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={128}
          disabled={!token}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder="Re-enter your new password"
          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 disabled:bg-slate-50 disabled:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
        />
      </div>

      <button
        type="submit"
        disabled={submitting || !token || !newPassword || !confirmPassword}
        className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm transition shadow-xs"
      >
        {submitting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Updating password...</span>
          </>
        ) : (
          <>
            <KeyRound className="w-4 h-4" aria-hidden="true" />
            <span>Reset password</span>
          </>
        )}
      </button>
    </form>
  );
}

export function ResendVerificationButton({
  email,
  emailDeliveryConfigured,
  isLocalDev,
}: {
  email: string;
  emailDeliveryConfigured: boolean;
  isLocalDev: boolean;
}) {
  const [sending, setSending] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleResend = async () => {
    setSending(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const callbackURL =
        typeof window !== 'undefined' ? `${window.location.origin}/saved` : '/saved';
      const result = await authClient.sendVerificationEmail({
        email,
        callbackURL,
      });
      if (result.error) {
        setErrorMsg(
          formatAuthError(
            result.error as AuthErrorLike,
            'Could not generate a new verification link right now.'
          )
        );
        return;
      }
      setStatusMsg(
        emailDeliveryConfigured
          ? 'Verification email sent. Check your inbox.'
          : isLocalDev
            ? 'Local dev: verification link logged to the local server console.'
            : 'Verification request recorded (email delivery pending configuration).'
      );
    } catch {
      setErrorMsg('Unable to request email verification right now.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={handleResend}
        disabled={sending || (!emailDeliveryConfigured && !isLocalDev)}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white hover:bg-amber-50 border border-amber-300 text-amber-900 text-xs font-semibold transition disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {sending ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Mail className="w-3.5 h-3.5" aria-hidden="true" />
        )}
        <span>
          {sending
            ? 'Sending...'
            : emailDeliveryConfigured
              ? 'Request verification email'
              : isLocalDev
                ? 'Generate local dev verification link'
                : 'Email verification delivery unavailable'}
        </span>
      </button>
      {statusMsg && <p className="text-[11px] text-emerald-800 font-medium">{statusMsg}</p>}
      {errorMsg && <p className="text-[11px] text-rose-700 font-medium">{errorMsg}</p>}
    </div>
  );
}
