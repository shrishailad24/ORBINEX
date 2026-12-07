'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import {
  getLandWatchFirebaseClientStatus,
  mapFirebaseAuthError,
  registerLandWatchWithFirebaseEmail,
  sendLandWatchPasswordReset,
  signInLandWatchWithFirebaseEmail,
  signInLandWatchWithGoogle,
  verifyAndConfirmLandWatchPasswordReset,
} from '@/lib/landwatch/firebase-client';
import type { PublicCustomerProfile } from '@/lib/landwatch/types';

type PortalView = 'signin' | 'register' | 'forgot' | 'reset';

interface LandWatchLoginPortalProps {
  onAuthenticated: (customer: PublicCustomerProfile) => Promise<void> | void;
}

export function LandWatchLoginPortal({ onAuthenticated }: LandWatchLoginPortalProps) {
  const [view, setView] = useState<PortalView>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [serverStatus, setServerStatus] = useState<{
    firebaseClientConfigured: boolean;
    firebaseAdminConfigured: boolean;
    missingClientKeys: string[];
    missingAdminKeys: string[];
  } | null>(null);
  const [showLegacyFallback, setShowLegacyFallback] = useState(false);
  const [legacyMode, setLegacyMode] = useState<'login' | 'register'>('login');

  const clientStatus = getLandWatchFirebaseClientStatus();

  useEffect(() => {
    // Detect Firebase password reset code (`?mode=resetPassword&oobCode=...`) if linked from email
    if (typeof window !== 'undefined') {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('mode') === 'resetPassword' && qs.get('oobCode')) {
        setResetCode(qs.get('oobCode') || '');
        setView('reset');
      }
    }

    fetch('/api/customers/firebase-session', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok) {
          setServerStatus({
            firebaseClientConfigured: Boolean(data.firebaseClientConfigured),
            firebaseAdminConfigured: Boolean(data.firebaseAdminConfigured),
            missingClientKeys: data.missingClientKeys || [],
            missingAdminKeys: data.missingAdminKeys || [],
          });
        }
      })
      .catch(() => {
        // Ignore transient status fetch failure
      });
  }, []);

  const firebaseReady = clientStatus.configured && (serverStatus ? serverStatus.firebaseAdminConfigured : true);

  const exchangeFirebaseToken = async (idToken: string, infoNote?: string) => {
    const res = await fetch('/api/customers/firebase-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Server rejected Firebase authentication.');
    }
    if (infoNote) {
      setFeedback({ kind: 'ok', text: infoNote });
    }
    await onAuthenticated(data.customer);
  };

  const handleGoogleSignIn = async () => {
    setFeedback(null);
    if (!clientStatus.configured) {
      setFeedback({
        kind: 'err',
        text: `Firebase Web SDK is not configured (${clientStatus.missingKeys.join(', ')}). Use Offline Demo Login below or add Firebase keys to .env.local.`,
      });
      return;
    }
    setBusy(true);
    try {
      const { idToken } = await signInLandWatchWithGoogle();
      await exchangeFirebaseToken(idToken);
    } catch (err) {
      setFeedback({ kind: 'err', text: mapFirebaseAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const trimmedEmail = email.trim();

    if (view === 'forgot') {
      if (!trimmedEmail || !trimmedEmail.includes('@')) {
        setFeedback({ kind: 'err', text: 'Enter a valid email address to receive a password reset link.' });
        return;
      }
      if (!clientStatus.configured) {
        setFeedback({ kind: 'err', text: 'Firebase client credentials are missing in .env.local.' });
        return;
      }
      setBusy(true);
      try {
        await sendLandWatchPasswordReset(trimmedEmail);
        setFeedback({
          kind: 'ok',
          text: `Password reset email dispatched to ${trimmedEmail}. Follow the link in your inbox or paste the reset code below.`,
        });
      } catch (err) {
        setFeedback({ kind: 'err', text: mapFirebaseAuthError(err) });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (view === 'reset') {
      if (!resetCode.trim()) {
        setFeedback({ kind: 'err', text: 'Paste the password reset code (`oobCode`) from your email link.' });
        return;
      }
      if (password.length < 8) {
        setFeedback({ kind: 'err', text: 'New password must be at least 8 characters long.' });
        return;
      }
      if (password !== confirmPassword) {
        setFeedback({ kind: 'err', text: 'Passwords do not match.' });
        return;
      }
      setBusy(true);
      try {
        const verifiedEmail = await verifyAndConfirmLandWatchPasswordReset(resetCode, password);
        setEmail(verifiedEmail);
        setPassword('');
        setConfirmPassword('');
        setView('signin');
        setFeedback({ kind: 'ok', text: `Password updated for ${verifiedEmail}. You can sign in now.` });
      } catch (err) {
        setFeedback({ kind: 'err', text: mapFirebaseAuthError(err) });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setFeedback({ kind: 'err', text: 'Please enter a valid email address.' });
      return;
    }
    if (password.length < 8) {
      setFeedback({ kind: 'err', text: 'Password must be at least 8 characters long.' });
      return;
    }

    if (!clientStatus.configured) {
      setFeedback({
        kind: 'err',
        text: `Firebase Authentication is not configured (${clientStatus.missingKeys.join(', ')}). Open "Offline Demo Login" below to continue testing offline.`,
      });
      return;
    }

    setBusy(true);
    try {
      if (view === 'register') {
        if (displayName.trim().length < 2) {
          throw new Error('Please enter your name or organization (at least 2 characters).');
        }
        const { idToken, verificationSent } = await registerLandWatchWithFirebaseEmail(
          displayName,
          trimmedEmail,
          password,
        );
        await exchangeFirebaseToken(
          idToken,
          verificationSent
            ? `Account created! Verification email sent to ${trimmedEmail}.`
            : 'Account created cleanly.',
        );
      } else {
        const { idToken } = await signInLandWatchWithFirebaseEmail(trimmedEmail, password);
        await exchangeFirebaseToken(idToken);
      }
    } catch (err) {
      setFeedback({ kind: 'err', text: mapFirebaseAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleLegacyOfflineAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setBusy(true);
    try {
      const ep = legacyMode === 'register' ? '/api/customers/register' : '/api/customers/login';
      const payload =
        legacyMode === 'register'
          ? { email, password, displayName: displayName || 'LandWatch Analyst', subscriptionTier: 'basic' }
          : { email, password };
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFeedback({ kind: 'err', text: data.error || 'Legacy offline authentication failed.' });
        return;
      }
      await onAuthenticated(data.customer);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Network error during offline login.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-md mx-auto p-6 rounded-2xl bg-gradient-to-b from-[#0A1424] to-[#060C16] border border-[#00E5FF]/35 shadow-[0_0_50px_rgba(0,229,255,0.12)] space-y-4">
      {/* Portal Branding */}
      <div className="text-center space-y-1">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#00E5FF]/10 border border-[#00E5FF]/30 text-[#00E5FF] text-[10px] font-bold tracking-[0.18em] uppercase">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Secure Monitoring Portal</span>
        </div>
        <h3 className="text-lg font-extrabold text-white tracking-tight pt-1">ORBINEX LandWatch</h3>
        <p className="text-[11px] text-slate-400">
          {view === 'signin' && 'Sign in with Google or email to manage monitored areas and reports'}
          {view === 'register' && 'Create a LandWatch account with email verification'}
          {view === 'forgot' && 'Reset your LandWatch account password via email'}
          {view === 'reset' && 'Enter your email reset code and choose a new password'}
        </p>
      </div>

      {/* Honest Firebase Config Banner if Credentials Are Absent */}
      {!firebaseReady && (
        <div className="p-2.5 rounded-lg bg-amber-950/35 border border-amber-500/35 text-[10.5px] text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <strong>Firebase Credentials Pending:</strong> Google &amp; Firebase Email auth require Firebase keys in <code>.env.local</code>
            {clientStatus.missingKeys.length > 0 && ` (missing: ${clientStatus.missingKeys.join(', ')})`}.
            Offline demo login remains available below without modifying main ORBINEX.
          </div>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`p-2.5 rounded-lg border text-[11px] flex items-start gap-2 ${
            feedback.kind === 'ok'
              ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-200'
              : feedback.kind === 'info'
                ? 'bg-cyan-950/35 border-cyan-500/40 text-cyan-200'
                : 'bg-rose-950/35 border-rose-500/40 text-rose-200'
          }`}
        >
          {feedback.kind === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Primary Google Auth Button */}
      {(view === 'signin' || view === 'register') && (
        <>
          <button
            type="button"
            disabled={busy || !clientStatus.configured}
            onClick={() => void handleGoogleSignIn()}
            className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed text-slate-900 font-bold text-xs flex items-center justify-center gap-2.5 shadow transition-colors"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
              <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
              <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
              <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
            </svg>
            <span>Continue with Google</span>
          </button>

          <div className="relative flex items-center py-0.5">
            <div className="flex-grow border-t border-white/15" />
            <span className="shrink mx-3 text-[10px] font-semibold tracking-widest text-slate-500 uppercase">
              Or sign in with email
            </span>
            <div className="flex-grow border-t border-white/15" />
          </div>
        </>
      )}

      {/* Email Auth Form */}
      <form onSubmit={handleEmailSubmit} className="space-y-3">
        {view === 'register' && (
          <div>
            <label className="block text-[11px] text-slate-300 mb-1">Full Name or Organization</label>
            <input
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g. Devanahalli Farm Watch"
              className="w-full px-3 py-2 rounded-lg bg-black/70 border border-white/20 text-white text-xs focus:outline-none focus:border-[#00E5FF]"
            />
          </div>
        )}

        {view === 'reset' && (
          <div>
            <label className="block text-[11px] text-slate-300 mb-1">Reset Code (`oobCode`)</label>
            <input
              required
              value={resetCode}
              onChange={(e) => setResetCode(e.target.value)}
              placeholder="Paste oobCode from email reset URL"
              className="w-full px-3 py-2 rounded-lg bg-black/70 border border-white/20 text-white text-xs font-mono focus:outline-none focus:border-[#00E5FF]"
            />
          </div>
        )}

        {view !== 'reset' && (
          <div>
            <label className="block text-[11px] text-slate-300 mb-1">Email address</label>
            <div className="relative">
              <Mail className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="user@example.com"
                className="w-full pl-8 pr-3 py-2 rounded-lg bg-black/70 border border-white/20 text-white text-xs focus:outline-none focus:border-[#00E5FF]"
              />
            </div>
          </div>
        )}

        {(view === 'signin' || view === 'register' || view === 'reset') && (
          <div>
            <label className="block text-[11px] text-slate-300 mb-1">
              {view === 'reset' ? 'New Password (8+ characters)' : 'Password'}
            </label>
            <div className="relative">
              <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                required
                type={showPassword ? 'text' : 'password'}
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••"
                className="w-full pl-8 pr-9 py-2 rounded-lg bg-black/70 border border-white/20 text-white text-xs focus:outline-none focus:border-[#00E5FF]"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        )}

        {view === 'reset' && (
          <div>
            <label className="block text-[11px] text-slate-300 mb-1">Confirm New Password</label>
            <input
              required
              type={showPassword ? 'text' : 'password'}
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••••"
              className="w-full px-3 py-2 rounded-lg bg-black/70 border border-white/20 text-white text-xs focus:outline-none focus:border-[#00E5FF]"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="w-full py-2.5 rounded-xl bg-[#00E5FF] hover:bg-cyan-300 disabled:opacity-50 text-black font-bold text-xs tracking-wide flex items-center justify-center gap-2 transition-colors"
        >
          {view === 'register' ? <UserPlus className="w-4 h-4" /> : <KeyRound className="w-4 h-4" />}
          <span>
            {busy
              ? 'Authenticating...'
              : view === 'signin'
                ? 'Sign In'
                : view === 'register'
                  ? 'Create Account'
                  : view === 'forgot'
                    ? 'Send Password Reset Email'
                    : 'Confirm Password Reset'}
          </span>
        </button>
      </form>

      {/* Portal Mode Links */}
      <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-400 pt-1">
        {view !== 'forgot' && (
          <button type="button" onClick={() => { setView('forgot'); setFeedback(null); }} className="hover:text-[#00E5FF] underline">
            Forgot password?
          </button>
        )}
        {view === 'signin' && <span>·</span>}
        {view !== 'register' && (
          <button type="button" onClick={() => { setView('register'); setFeedback(null); }} className="hover:text-[#00E5FF] underline">
            Create account
          </button>
        )}
        {view !== 'signin' && (
          <>
            <span>·</span>
            <button type="button" onClick={() => { setView('signin'); setFeedback(null); }} className="hover:text-[#00E5FF] underline">
              Back to Sign In
            </button>
          </>
        )}
        {view === 'forgot' && (
          <>
            <span>·</span>
            <button type="button" onClick={() => { setView('reset'); setFeedback(null); }} className="hover:text-[#00E5FF] underline">
              Have reset code?
            </button>
          </>
        )}
      </div>

      {/* Preserved Legacy Local Demo Login Fallback (Explicitly Separated) */}
      <div className="pt-2 border-t border-white/10">
        <button
          type="button"
          onClick={() => setShowLegacyFallback((v) => !v)}
          className="w-full text-center text-[10.5px] text-slate-500 hover:text-slate-300"
        >
          {showLegacyFallback ? 'Hide Offline Local Demo Sign-In ▲' : 'Offline Local Demo Sign-In (Preserve Demo Data) ▼'}
        </button>
        {showLegacyFallback && (
          <form onSubmit={handleLegacyOfflineAuth} className="mt-2.5 p-3 rounded-lg bg-black/50 border border-white/10 space-y-2">
            <div className="flex items-center justify-between text-[10.5px] text-slate-400">
              <span>{legacyMode === 'login' ? 'Legacy Demo Account Sign-In' : 'Create Offline Test Account'}</span>
              <button
                type="button"
                onClick={() => setLegacyMode((m) => (m === 'login' ? 'register' : 'login'))}
                className="text-[#00E5FF] underline"
              >
                {legacyMode === 'login' ? 'Register offline' : 'Existing offline account'}
              </button>
            </div>
            {legacyMode === 'register' && (
              <input
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Demo Display Name"
                className="w-full px-2.5 py-1.5 rounded bg-black/70 border border-white/15 text-white text-[11px]"
              />
            )}
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="demo_faculty@orbinex.test"
              className="w-full px-2.5 py-1.5 rounded bg-black/70 border border-white/15 text-white text-[11px]"
            />
            <input
              required
              type="password"
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (8+ chars)"
              className="w-full px-2.5 py-1.5 rounded bg-black/70 border border-white/15 text-white text-[11px]"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full py-1.5 rounded bg-white/10 hover:bg-white/15 border border-white/20 text-slate-200 text-[11px] font-semibold"
            >
              {busy ? 'Please wait...' : legacyMode === 'login' ? 'Sign In Offline (Non-Firebase)' : 'Register Offline'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
