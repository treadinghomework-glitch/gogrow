import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Laptop,
  MoreVertical,
  PlusSquare,
  RefreshCw,
  Share,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tablet,
  WifiOff,
  X,
} from 'lucide-react';
import { InstallPlatform, usePWAInstall } from '../utils/usePWAInstall';
import { useOnlineStatus } from '../utils/useOnlineStatus';
import { usePWAUpdate } from '../utils/pwaUpdater';
import { APP_GITHUB_REPO, APP_WINDOWS_INSTALL_DIR } from '../shared/appVersion';

interface PWAInstallButtonProps {
  variant?: 'header' | 'profile';
  onToast?: (msg: string, isError?: boolean) => void;
}

type ModalSection = 'install' | 'updates';

function formatCheckedTime(iso: string | null): string {
  if (!iso) return 'Not checked yet';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return 'Just now';
  }
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  onToast,
}) => {
  const {
    isInstallable,
    isInstalled,
    platform,
    deviceType,
    isInIframe,
    install,
  } = usePWAInstall();

  const {
    currentVersion,
    latestVersion,
    releaseNotes,
    updateAvailable,
    offlineReady,
    swRegistered,
    isChecking,
    isUpdating,
    lastCheckedAt,
    checkStatus,
    checkMessage,
    checkForUpdates,
    applyUpdate,
  } = usePWAUpdate();

  const [modalOpen, setModalOpen] = useState(false);
  const [modalSection, setModalSection] = useState<ModalSection>('install');
  const [activeTab, setActiveTab] = useState<InstallPlatform>(platform);
  const [installing, setInstalling] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setActiveTab(platform);
  }, [platform]);

  const openModal = (section: ModalSection) => {
    setModalSection(section);
    setModalOpen(true);
  };

  const handleDirectInstall = async () => {
    if (!isInstallable) {
      openModal('install');
      return;
    }
    setInstalling(true);
    try {
      const outcome = await install();
      if (outcome === 'accepted') {
        setModalOpen(false);
        onToast?.('GoForGrow installed on your device!');
      } else if (outcome === 'unavailable') {
        openModal('install');
      }
    } finally {
      setInstalling(false);
    }
  };

  const handleCheckUpdates = async () => {
    const found = await checkForUpdates({ silent: false });
    if (found) {
      onToast?.('New GoForGrow update found — ready to install.');
    } else {
      onToast?.(`GoForGrow v${currentVersion} is up to date.`);
    }
  };

  const handleApplyUpdate = async () => {
    onToast?.('Updating GoForGrow to the latest version...');
    await applyUpdate();
  };

  const handleCopyUrl = async () => {
    const url = window.location.origin;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      onToast?.('App link copied — open it in Chrome, Edge, or Safari to install.');
      setTimeout(() => setCopied(false), 2400);
    } catch {
      onToast?.('Copy the address bar URL to open on another device.', true);
    }
  };

  // Header button suppresses itself when already installed AND no update is waiting
  if (variant === 'header' && isInstalled && !updateAvailable) {
    return null;
  }

  const detectedLabel =
    platform === 'ios'
      ? deviceType === 'tablet'
        ? 'iPad (iPadOS)'
        : 'iPhone (iOS)'
      : platform === 'android'
      ? deviceType === 'tablet'
        ? 'Android Tablet'
        : 'Android Mobile'
      : 'PC / Desktop';

  return (
    <>
      {variant === 'header' ? (
        updateAvailable ? (
          <button
            type="button"
            disabled={isUpdating}
            onClick={() => openModal('updates')}
            className="min-h-[40px] px-3 sm:px-3.5 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100 hover:border-blue-300 active:scale-[0.99] disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            title="A new GoForGrow update is ready"
          >
            <ArrowUpCircle className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="hidden sm:inline">{isUpdating ? 'Updating...' : 'Update App'}</span>
            <span className="sm:hidden">{isUpdating ? '...' : 'Update'}</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={installing}
            onClick={handleDirectInstall}
            className="min-h-[40px] px-3 sm:px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 hover:text-slate-950 hover:border-slate-300 active:scale-[0.99] disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            title="Install GoForGrow on Mobile, Tablet, or PC"
          >
            <Download className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="hidden sm:inline">{installing ? 'Installing...' : 'Install App'}</span>
            <span className="sm:hidden">{installing ? '...' : 'Install'}</span>
          </button>
        )
      ) : (
        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5 min-w-0">
            <img
              src="/pwa-192x192.png"
              alt="GoForGrow App Icon"
              className="w-11 h-11 rounded-xl shrink-0 shadow-xs"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-sm font-bold text-slate-900">App Installer &amp; Updates</h3>
                <span className="font-mono text-xs font-semibold text-slate-500">v{currentVersion}</span>
                {isInstalled && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Installed
                  </span>
                )}
                {updateAvailable ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700">
                    <ArrowUpCircle className="w-3.5 h-3.5" />
                    Update Ready
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    Up to date
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Install GoForGrow on Android, iOS, Tablets &amp; PC, and keep every device updated automatically.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {updateAvailable && (
              <button
                type="button"
                disabled={isUpdating}
                onClick={handleApplyUpdate}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                <span>{isUpdating ? 'Updating...' : 'Update Now'}</span>
              </button>
            )}
            {!isInstalled && isInstallable && (
              <button
                type="button"
                disabled={installing}
                onClick={handleDirectInstall}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{installing ? 'Installing...' : 'Install Now'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={isChecking}
              onClick={handleCheckUpdates}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 hover:text-slate-900 disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-slate-500 ${isChecking ? 'animate-spin text-blue-600' : ''}`} />
              <span>{isChecking ? 'Checking...' : 'Check Updates'}</span>
            </button>
            <button
              type="button"
              onClick={() => openModal(updateAvailable ? 'updates' : 'install')}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 hover:text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Smartphone className="w-3.5 h-3.5 text-slate-500" />
              <span>Install &amp; Version Info</span>
            </button>
          </div>
        </div>
      )}

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gfg-installer-title"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-2xl border border-slate-200/90 shadow-[0_24px_60px_rgba(15,23,42,0.28)] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-6 py-5 border-b border-slate-100 flex items-start justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <img
                  src="/pwa-192x192.png"
                  alt="GoForGrow Icon"
                  className="w-12 h-12 rounded-2xl shrink-0 shadow-sm"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2
                      id="gfg-installer-title"
                      className="text-lg font-display font-bold tracking-tight text-slate-950"
                    >
                      GoForGrow Installer &amp; Updates
                    </h2>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Version <span className="font-mono font-semibold text-slate-700">v{currentVersion}</span>
                    {' · '}
                    <span className="font-medium text-slate-600">{detectedLabel}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close installer and updates"
                className="w-9 h-9 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 inline-flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Section Switcher: Install App vs App Updates */}
            <div className="px-6 pt-4">
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200/60">
                <button
                  type="button"
                  onClick={() => setModalSection('install')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                    modalSection === 'install'
                      ? 'bg-white text-slate-950 shadow-xs border border-slate-200/70'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Download className={`w-3.5 h-3.5 ${modalSection === 'install' ? 'text-blue-600' : 'text-slate-400'}`} />
                  <span>Install App</span>
                </button>
                <button
                  type="button"
                  onClick={() => setModalSection('updates')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                    modalSection === 'updates'
                      ? 'bg-white text-slate-950 shadow-xs border border-slate-200/70'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${modalSection === 'updates' ? 'text-blue-600' : 'text-slate-400'}`} />
                  <span>App Updates</span>
                  {updateAvailable && (
                    <span className="w-2 h-2 rounded-full bg-blue-600" aria-label="Update available" />
                  )}
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="p-6 space-y-5 max-h-[70vh] overflow-y-auto">
              {modalSection === 'install' ? (
                <>
                  {/* Native One-Click Installer Banner */}
                  {isInstallable && !isInstalled && (
                    <div className="rounded-xl bg-blue-50/90 border border-blue-200/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="text-sm font-bold text-slate-900">Ready for One-Tap Install</div>
                        <p className="text-xs text-slate-600">
                          Add GoForGrow directly to your {detectedLabel} home screen or app launcher.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={installing}
                        onClick={handleDirectInstall}
                        className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 active:scale-[0.99] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 shadow-sm whitespace-nowrap shrink-0"
                      >
                        <Download className="w-4 h-4" />
                        <span>{installing ? 'Installing...' : 'Install Now'}</span>
                      </button>
                    </div>
                  )}

                  {isInstalled && (
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200/80 p-3.5 flex items-center gap-2.5 text-xs font-medium text-emerald-900">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>
                        GoForGrow is already installed on this device. Use the steps below to install it on your other devices.
                      </span>
                    </div>
                  )}

                  {isInIframe && !isInstallable && !isInstalled && (
                    <div className="rounded-xl bg-amber-50 border border-amber-200/80 p-3.5 text-xs text-amber-900 leading-relaxed">
                      <strong className="font-semibold">Tip:</strong> Direct installation works when GoForGrow is opened in a standard browser tab (Chrome, Edge, or Safari) rather than inside an embedded preview frame. Copy the app link below and open it directly on your device.
                    </div>
                  )}

                  {/* Platform Switcher Tabs */}
                  <div>
                    <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200/60">
                      {(
                        [
                          { id: 'android', label: 'Android', sub: 'Mobile & Tab', Icon: Smartphone },
                          { id: 'ios', label: 'iOS', sub: 'iPhone & iPad', Icon: Tablet },
                          { id: 'pc', label: 'PC', sub: 'Win / Mac', Icon: Laptop },
                        ] as const
                      ).map(({ id, label, sub, Icon }) => {
                        const active = activeTab === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setActiveTab(id)}
                            className={`py-2 px-2 rounded-lg text-center transition-all flex flex-col items-center justify-center gap-0.5 ${
                              active
                                ? 'bg-white text-slate-950 shadow-xs border border-slate-200/70'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
                              <Icon className={`w-3.5 h-3.5 ${active ? 'text-blue-600' : 'text-slate-400'}`} />
                              <span>{label}</span>
                            </div>
                            <span className="text-[10px] text-slate-400 font-medium">{sub}</span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Android Instructions */}
                    {activeTab === 'android' && (
                      <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 space-y-3">
                        <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                          Android Phone &amp; Android Tablet
                        </div>
                        <ol className="space-y-2.5 text-sm text-slate-700">
                          <li className="flex items-start gap-2.5">
                            <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                              1
                            </span>
                            <span>
                              Open GoForGrow in <strong>Google Chrome</strong>, <strong>Edge</strong>, or <strong>Samsung Internet</strong>.
                            </span>
                          </li>
                          <li className="flex items-start gap-2.5">
                            <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                              2
                            </span>
                            <span>
                              Tap <strong>Install Now</strong> above if shown, or tap the browser menu{' '}
                              <MoreVertical className="w-3.5 h-3.5 inline text-slate-500 -mt-0.5" /> in the top-right corner.
                            </span>
                          </li>
                          <li className="flex items-start gap-2.5">
                            <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                              3
                            </span>
                            <span>
                              Select <strong>Install app</strong> (or <strong>Add to Home screen</strong>) and tap <strong>Install</strong>.
                            </span>
                          </li>
                        </ol>
                      </div>
                    )}

                    {/* iOS Instructions */}
                    {activeTab === 'ios' && (
                      <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 space-y-3">
                        <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                          iPhone &amp; iPad (Safari)
                        </div>
                        <ol className="space-y-2.5 text-sm text-slate-700">
                          <li className="flex items-start gap-2.5">
                            <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                              1
                            </span>
                            <span>
                              Open GoForGrow in Apple <strong>Safari</strong> on your iPhone or iPad.
                            </span>
                          </li>
                          <li className="flex items-start gap-2.5">
                            <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                              2
                            </span>
                            <span>
                              Tap the <strong>Share</strong> button{' '}
                              <Share className="w-3.5 h-3.5 inline text-blue-600 -mt-0.5" /> in the Safari toolbar.
                            </span>
                          </li>
                          <li className="flex items-start gap-2.5">
                            <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                              3
                            </span>
                            <span>
                              Scroll down and tap{' '}
                              <PlusSquare className="w-3.5 h-3.5 inline text-slate-700 -mt-0.5" />{' '}
                              <strong>Add to Home Screen</strong>, then tap <strong>Add</strong> in the top-right corner.
                            </span>
                          </li>
                        </ol>
                      </div>
                    )}

                    {/* PC / Desktop Instructions */}
                    {activeTab === 'pc' && (
                      <div className="mt-4 space-y-3">
                        <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 space-y-3">
                          <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                            Windows, macOS &amp; Linux PC (Browser App)
                          </div>
                          <ol className="space-y-2.5 text-sm text-slate-700">
                            <li className="flex items-start gap-2.5">
                              <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                                1
                              </span>
                              <span>
                                Open GoForGrow in <strong>Google Chrome</strong>, <strong>Microsoft Edge</strong>, or <strong>Brave</strong>.
                              </span>
                            </li>
                            <li className="flex items-start gap-2.5">
                              <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                                2
                              </span>
                              <span>
                                Click <strong>Install Now</strong> above, or click the <strong>Install icon</strong>{' '}
                                <Download className="w-3.5 h-3.5 inline text-blue-600 -mt-0.5" /> at the right end of the browser address bar.
                              </span>
                            </li>
                            <li className="flex items-start gap-2.5">
                              <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                                3
                              </span>
                              <span>
                                Click <strong>Install</strong> to add GoForGrow to your desktop, taskbar, or Start menu as a standalone app window.
                              </span>
                            </li>
                          </ol>
                        </div>

                        {/* Windows Local Folder Installer & GitHub Updater */}
                        <div className="rounded-xl border border-blue-200/80 bg-blue-50/60 p-4 space-y-2.5">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-900">
                                Windows PC Installer &amp; Auto-Updater (.bat)
                              </div>
                              <p className="text-[11px] text-slate-600 mt-0.5">
                                Installs &amp; updates GoForGrow from GitHub directly into{' '}
                                <span className="font-mono font-semibold text-slate-800">{APP_WINDOWS_INSTALL_DIR}</span>.
                              </p>
                            </div>
                            <a
                              href="/api/installer/windows"
                              download="GoForGrow-Install-Update.bat"
                              onClick={() =>
                                onToast?.('Downloading GoForGrow-Install-Update.bat — save & double-click to install into D:\\task goforgrow.')
                              }
                              className="min-h-[38px] px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Download .bat</span>
                            </a>
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono truncate">
                            Source: {APP_GITHUB_REPO}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Copy Link for Installing on Other Devices */}
                  <div className="pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-700">Install on another device</div>
                      <div className="text-[11px] text-slate-400 font-mono truncate">
                        {typeof window !== 'undefined' ? window.location.origin : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyUrl}
                      className="min-h-[38px] px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {copied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span className="text-emerald-700">Link Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-slate-500" />
                          <span>Copy App Link</span>
                        </>
                      )}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* Update Status Card */}
                  <div
                    className={`rounded-xl border p-4 space-y-3 ${
                      updateAvailable
                        ? 'bg-blue-50/90 border-blue-200/80'
                        : 'bg-slate-50/80 border-slate-200/80'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                          {updateAvailable ? (
                            <>
                              <ArrowUpCircle className="w-4 h-4 text-blue-600 shrink-0" />
                              <span>Update Available (v{latestVersion})</span>
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                              <span>GoForGrow is Up to Date</span>
                            </>
                          )}
                        </div>
                        <p className="text-xs text-slate-600">
                          {checkMessage ||
                            (updateAvailable
                              ? 'A newer version has been downloaded in the background and is ready to activate.'
                              : `Running GoForGrow v${currentVersion}. Automatic update checks are active.`)}
                        </p>
                      </div>

                      {updateAvailable ? (
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={handleApplyUpdate}
                          className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 active:scale-[0.99] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 shadow-sm whitespace-nowrap shrink-0"
                        >
                          <ArrowUpCircle className="w-4 h-4" />
                          <span>{isUpdating ? 'Updating...' : 'Update & Restart'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isChecking}
                          onClick={handleCheckUpdates}
                          className="min-h-[40px] px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 active:scale-[0.99] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
                          <span>{isChecking ? 'Checking...' : 'Check for Updates'}</span>
                        </button>
                      )}
                    </div>

                    {checkStatus === 'error' && (
                      <div className="text-xs font-medium text-amber-800">
                        Unable to reach the update server right now. You can continue using GoForGrow normally and retry when online.
                      </div>
                    )}
                  </div>

                  {/* Version & Offline Status Grid */}
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="rounded-xl border border-slate-200/80 bg-white p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Installed</div>
                      <div className="mt-1 font-mono text-sm font-bold text-slate-900">v{currentVersion}</div>
                    </div>
                    <div className="rounded-xl border border-slate-200/80 bg-white p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Offline Shell</div>
                      <div className="mt-1 text-xs font-semibold text-slate-800">
                        {offlineReady || swRegistered ? 'Ready' : 'Standard'}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200/80 bg-white p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Last Checked</div>
                      <div className="mt-1 font-mono text-xs font-semibold text-slate-800">
                        {formatCheckedTime(lastCheckedAt)}
                      </div>
                    </div>
                  </div>

                  {/* What's New / Release Notes */}
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 space-y-2.5">
                    <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">
                      <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                      <span>What&apos;s Included in v{latestVersion}</span>
                    </div>
                    <ul className="space-y-2 text-xs text-slate-700 leading-relaxed">
                      {releaseNotes.map((note, idx) => (
                        <li key={idx} className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
                          <span>{note}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Updates download safely in the background on Android, iOS, Tablets, and PC without interrupting your active tasks. Whenever a new release is ready, tap <strong>Update &amp; Restart</strong> to switch instantly.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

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
          <div className="text-[11px] text-slate-300 truncate">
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
          className="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 inline-flex items-center justify-center"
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
