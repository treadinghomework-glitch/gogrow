import React from 'react';
import { ArrowUpCircle, WifiOff, X } from 'lucide-react';
import { useOnlineStatus } from '../utils/useOnlineStatus';
import { usePWAUpdate } from '../utils/pwaUpdater';

export const AppUpdateBanner: React.FC<{ onToast?: (msg: string, isError?: boolean) => void }> = ({
  onToast,
}) => {
  const { updateAvailable, latestVersion, dismissedBanner, isUpdating, applyUpdate, dismissBanner } =
    usePWAUpdate();

  if (!updateAvailable || dismissedBanner) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-18 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-md rounded-2xl bg-slate-900 text-white border border-slate-700/90 shadow-[0_16px_40px_rgba(15,23,42,0.3)] px-4 py-3 flex items-center justify-between gap-3"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <ArrowUpCircle className="w-5 h-5 text-blue-400 shrink-0" />
        <div className="min-w-0">
          <div className="text-xs font-bold text-white truncate">
            GoForGrow v{latestVersion} Ready
          </div>
          <div className="text-[11px] text-white truncate">
            Restart to apply the latest update.
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={isUpdating}
          onClick={() => {
            onToast?.('Applying GoForGrow update...');
            void applyUpdate();
          }}
          className="min-h-[34px] px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-60 whitespace-nowrap"
        >
          {isUpdating ? 'Updating...' : 'Update Now'}
        </button>
        <button
          type="button"
          onClick={dismissBanner}
          aria-label="Dismiss update notification"
          className="w-8 h-8 rounded-lg text-white hover:bg-slate-800 inline-flex items-center justify-center"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-18 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Cached app shell active</span>
    </div>
  );
};
