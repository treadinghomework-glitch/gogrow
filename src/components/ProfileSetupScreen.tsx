import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Lock,
  Mail,
  Smartphone,
  User,
  XCircle,
} from 'lucide-react';
import { UserProfile } from '../shared/types';

interface ProfileSetupScreenProps {
  initialMode: 'create' | 'login';
  onProfileCreated: (profile: UserProfile) => void;
}

export const ProfileSetupScreen: React.FC<ProfileSetupScreenProps> = ({ initialMode, onProfileCreated }) => {
  const [mode, setMode] = useState<'create' | 'login' | 'recover'>(initialMode);
  const [name, setName] = useState('');
  const [userIdInput, setUserIdInput] = useState('');
  const [mobileId, setMobileId] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryCodeSent, setRecoveryCodeSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recoveryMsg, setRecoveryMsg] = useState<string | null>(null);

  const [idCheck, setIdCheck] = useState<{
    checked: boolean;
    available: boolean;
    reason?: string;
  }>({ checked: false, available: false });

  useEffect(() => {
    if (mode !== 'create') return;
    const clean = userIdInput.trim().replace(/^@+/, '').toLowerCase();
    if (!clean) {
      setIdCheck({ checked: false, available: false });
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/users/check?userId=${encodeURIComponent(clean)}`);
        const data = (await res.json()) as {
          available: boolean;
          reason?: string;
        };
        if (!cancelled) {
          setIdCheck({ checked: true, available: Boolean(data.available), reason: data.reason });
        }
      } catch {
        // ignore transient check failures
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mode, userIdInput]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setRecoveryMsg(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: loginIdentifier.trim(), password }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          profile?: UserProfile;
          error?: string;
        };
        if (!res.ok || !data.profile) {
          setErrorMsg(data.error || 'Unable to sign in. Check your details and try again.');
          return;
        }
        onProfileCreated(data.profile);
        return;
      }

      if (mode === 'recover') {
        const res = await fetch('/api/auth/recover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: email.trim(),
            ...(recoveryCodeSent
              ? { code: recoveryCode.trim(), new_password: newPassword }
              : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          user_id?: string;
          password_reset?: boolean;
          message?: string;
          error?: string;
        };
        if (!res.ok) {
          setErrorMsg(data.error || 'Unable to process password recovery. Try again.');
          return;
        }
        if (!recoveryCodeSent) {
          setRecoveryCodeSent(true);
          setRecoveryMsg(data.message || 'If an account matches, a verification code has been emailed.');
          return;
        }
        if (!data.password_reset || !data.user_id) {
          setErrorMsg('Unable to verify the code. Request a new code and try again.');
          return;
        }
        if (data.password_reset) {
          setLoginIdentifier(data.user_id);
          setPassword('');
          setRecoveryCodeSent(false);
          setRecoveryCode('');
          setMode('login');
        }
        setRecoveryMsg('Password reset. Sign in with your User ID and new password.');
        return;
      }

      const res = await fetch('/api/app-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          user_id: userIdInput.trim(),
          mobile_id: mobileId.trim(),
          email: email.trim(),
          password,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        profile?: UserProfile;
        error?: string;
      };
      if (!res.ok || !data.profile) {
        setErrorMsg(data.error || 'Unable to create profile. Please verify your details.');
        return;
      }
      onProfileCreated(data.profile);
    } catch {
      setErrorMsg('Unable to reach server. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const normalizedPreview = userIdInput.trim().replace(/^@+/, '').toLowerCase();

  return (
    <div className="min-h-screen bg-[#F6F8FB] flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-lg space-y-6">
        {/* Clean Brand Header */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-slate-900 text-white font-display font-bold text-base inline-flex items-center justify-center shadow-[0_2px_8px_rgba(15,23,42,0.18)]">
              G
            </span>
            <span className="text-xl font-display font-bold tracking-tight text-slate-900">
              GoForGrow
            </span>
          </div>
          <h1 className="text-2xl sm:text-[28px] font-display font-bold tracking-tight text-slate-950">
            {mode === 'create' ? 'Create Your Profile' : mode === 'login' ? 'Welcome Back' : 'Forgot Password or User ID'}
          </h1>
        </div>

        {/* Profile Creation Form Card */}
        <form
          onSubmit={handleSubmit}
          className="bg-white border border-slate-200/80 rounded-2xl p-6 sm:p-7 shadow-[0_8px_30px_rgba(15,23,42,0.06)] space-y-5"
        >
          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-800"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {recoveryMsg && (
            <div role="status" className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-800">
              {recoveryMsg}
            </div>
          )}

          {mode === 'login' && (
            <div className="space-y-4">
              <div>
                <label htmlFor="login-identifier" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Unique User ID, mobile number, or email
                </label>
                <input
                  id="login-identifier"
                  required
                  autoComplete="username"
                  value={loginIdentifier}
                  onChange={(e) => setLoginIdentifier(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:border-blue-500"
                />
              </div>
              <div>
                <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Password
                </label>
                <input
                  id="login-password"
                  required
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:border-blue-500"
                />
              </div>
            </div>
          )}

          {mode === 'recover' && (
            <div className="space-y-4">
              <p className="text-xs text-slate-600">
                Verify access to your registered email before resetting your password. Codes expire after 15 minutes.
              </p>
              <div>
                <label htmlFor="recovery-email" className="block text-xs font-semibold text-slate-700 mb-1.5">Registered email</label>
                <input id="recovery-email" required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:border-blue-500" />
              </div>
              {recoveryCodeSent && (
                <>
                  <div>
                    <label htmlFor="recovery-code" className="block text-xs font-semibold text-slate-700 mb-1.5">Email verification code</label>
                    <input id="recovery-code" required inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value.replace(/\D/g, '').slice(0, 6))} className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm font-mono text-slate-900 focus:border-blue-500" />
                  </div>
                  <div>
                    <label htmlFor="recovery-new-password" className="block text-xs font-semibold text-slate-700 mb-1.5">New password (8-128 characters)</label>
                    <input id="recovery-new-password" required type="password" autoComplete="new-password" minLength={8} maxLength={128} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:border-blue-500" />
                  </div>
                </>
              )}
            </div>
          )}

          {mode === 'create' && <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label
                htmlFor="setup-name"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Full Name
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="setup-name"
                  required
                  minLength={2}
                  maxLength={80}
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Aarav Mehta"
                  className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
                />
              </div>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="setup-user-id"
                className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1.5"
              >
                <span>Unique User ID</span>
                <span className="inline-flex items-center gap-1 font-normal text-slate-400">
                  <Lock className="w-3 h-3" /> Permanent
                </span>
              </label>
              <input
                id="setup-user-id"
                required
                minLength={3}
                maxLength={32}
                type="text"
                value={userIdInput}
                onChange={(e) => setUserIdInput(e.target.value.replace(/\s+/g, ''))}
                placeholder="e.g., aarav_mehta"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
              />
              {idCheck.checked && (
                <div
                  className={`mt-1.5 flex items-center gap-1.5 text-xs font-medium ${
                    idCheck.available ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {idCheck.available ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>@{normalizedPreview} is available</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{idCheck.reason}</span>
                    </>
                  )}
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="setup-mobile"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Mobile ID
              </label>
              <div className="relative">
                <Smartphone className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="setup-mobile"
                  required
                  minLength={3}
                  maxLength={40}
                  type="text"
                  value={mobileId}
                  onChange={(e) => setMobileId(e.target.value)}
                  placeholder="e.g., MOB-5021"
                  className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl border border-slate-200 bg-white text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="setup-email"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Mail ID
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="setup-email"
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="e.g., aarav@company.com"
                  className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
                />
              </div>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="setup-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Password (at least 8 characters)
              </label>
              <input
                id="setup-password"
                required
                minLength={8}
                maxLength={128}
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:border-blue-500"
              />
            </div>
          </div>
          }

          <button
            type="submit"
            disabled={submitting || (mode === 'create' && idCheck.checked && !idCheck.available)}
            className="w-full min-h-[46px] px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 active:scale-[0.99] disabled:opacity-50 inline-flex items-center justify-center gap-2 shadow-[0_2px_6px_rgba(37,99,235,0.28)]"
          >
            <span>
              {submitting
                ? 'Please wait...'
                : mode === 'create'
                  ? 'Create Profile & Continue'
                  : mode === 'login'
                      ? 'Sign in'
                      : recoveryCodeSent
                        ? 'Reset password'
                        : 'Email verification code'}
            </span>
            <ArrowRight className="w-4 h-4" />
          </button>
          <div className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs">
            {mode !== 'create' && (
              <button type="button" onClick={() => { setMode('create'); setErrorMsg(null); setRecoveryMsg(null); }} className="font-semibold text-blue-700 hover:text-blue-900">
                Create a profile
              </button>
            )}
            {mode !== 'login' && (
              <button type="button" onClick={() => { setMode('login'); setErrorMsg(null); setRecoveryMsg(null); setRecoveryCodeSent(false); setRecoveryCode(''); }} className="font-semibold text-blue-700 hover:text-blue-900">
                Already logged in? Sign in
              </button>
            )}
            {mode !== 'recover' && (
              <button type="button" onClick={() => { setMode('recover'); setErrorMsg(null); setRecoveryMsg(null); setRecoveryCodeSent(false); setRecoveryCode(''); }} className="font-semibold text-slate-600 hover:text-slate-900">
                Forgot password or User ID?
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
