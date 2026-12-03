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
  onProfileCreated: (profile: UserProfile) => void;
}

export const ProfileSetupScreen: React.FC<ProfileSetupScreenProps> = ({ onProfileCreated }) => {
  const [name, setName] = useState('');
  const [userIdInput, setUserIdInput] = useState('');
  const [mobileId, setMobileId] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [idCheck, setIdCheck] = useState<{
    checked: boolean;
    available: boolean;
    reason?: string;
  }>({ checked: false, available: false });

  useEffect(() => {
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
  }, [userIdInput]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/app-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          user_id: userIdInput.trim(),
          mobile_id: mobileId.trim(),
          email: email.trim(),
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
            Create Your Profile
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
          </div>

          <button
            type="submit"
            disabled={submitting || (idCheck.checked && !idCheck.available)}
            className="w-full min-h-[46px] px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 active:scale-[0.99] disabled:opacity-50 inline-flex items-center justify-center gap-2 shadow-[0_2px_6px_rgba(37,99,235,0.28)]"
          >
            <span>{submitting ? 'Creating Profile...' : 'Create Profile & Continue'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
