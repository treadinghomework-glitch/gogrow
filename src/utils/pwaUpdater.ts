import { useSyncExternalStore } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { APP_RELEASE_NOTES, APP_VERSION } from '../shared/appVersion';

interface ServerVersionPayload {
  name?: string;
  version?: string;
  buildId?: string;
  releaseNotes?: string[];
  checkedAt?: string;
}

export interface PWAUpdateState {
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string[];
  updateAvailable: boolean;
  swWaiting: boolean;
  offlineReady: boolean;
  swSupported: boolean;
  swRegistered: boolean;
  isChecking: boolean;
  isUpdating: boolean;
  lastCheckedAt: string | null;
  checkStatus: 'idle' | 'up_to_date' | 'update_available' | 'error';
  checkMessage: string | null;
  dismissedBanner: boolean;
}

type Listener = () => void;

const listeners = new Set<Listener>();

let swUpdateFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let swRegistration: ServiceWorkerRegistration | null = null;
let initialBuildId: string | null = null;
let initialized = false;
let lastVisibilityCheckMs = 0;

let state: PWAUpdateState = {
  currentVersion: APP_VERSION,
  latestVersion: APP_VERSION,
  releaseNotes: APP_RELEASE_NOTES,
  updateAvailable: false,
  swWaiting: false,
  offlineReady: false,
  swSupported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
  swRegistered: false,
  isChecking: false,
  isUpdating: false,
  lastCheckedAt: null,
  checkStatus: 'idle',
  checkMessage: null,
  dismissedBanner: false,
};

function emit(patch: Partial<PWAUpdateState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    listener();
  }
}

async function fetchServerVersion(): Promise<ServerVersionPayload | null> {
  try {
    const res = await fetch(`/api/app-version?_t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) return null;
    return (await res.json()) as ServerVersionPayload;
  } catch {
    return null;
  }
}

export async function checkForAppUpdates(options?: { silent?: boolean }): Promise<boolean> {
  const silent = Boolean(options?.silent);
  if (state.isChecking) return state.updateAvailable;

  emit({
    isChecking: true,
    ...(silent ? {} : { checkMessage: null }),
  });

  try {
    // 1. Ask the active service worker registration to check for a newer bundle
    if (swRegistration) {
      try {
        await swRegistration.update();
      } catch {
        // Ignore transient network errors when checking SW script
      }
    } else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        const existing = await navigator.serviceWorker.getRegistration();
        if (existing) {
          swRegistration = existing;
          await existing.update();
        }
      } catch {
        // Ignore
      }
    }

    const hasWaitingWorker = Boolean(swRegistration?.waiting) || state.swWaiting;

    // 2. Compare live server version & build ID against running app
    const remote = await fetchServerVersion();
    const nowIso = new Date().toISOString();

    if (!remote) {
      if (hasWaitingWorker) {
        emit({
          isChecking: false,
          swWaiting: true,
          updateAvailable: true,
          dismissedBanner: false,
          lastCheckedAt: nowIso,
          checkStatus: 'update_available',
          checkMessage: 'A new update is ready to install.',
        });
        return true;
      }
      emit({
        isChecking: false,
        lastCheckedAt: nowIso,
        checkStatus: silent ? state.checkStatus : 'error',
        checkMessage: silent ? state.checkMessage : 'Could not reach update server. Check your internet connection.',
      });
      return false;
    }

    if (!initialBuildId && remote.buildId) {
      initialBuildId = remote.buildId;
    }

    const remoteVersion = remote.version || APP_VERSION;
    const remoteNotes =
      Array.isArray(remote.releaseNotes) && remote.releaseNotes.length > 0
        ? remote.releaseNotes
        : APP_RELEASE_NOTES;

    const versionChanged = remoteVersion !== APP_VERSION;
    const buildChanged = Boolean(initialBuildId && remote.buildId && remote.buildId !== initialBuildId);
    const foundUpdate = hasWaitingWorker || versionChanged || buildChanged;

    emit({
      isChecking: false,
      latestVersion: remoteVersion,
      releaseNotes: remoteNotes,
      swWaiting: hasWaitingWorker,
      updateAvailable: foundUpdate,
      dismissedBanner: foundUpdate ? false : state.dismissedBanner,
      lastCheckedAt: nowIso,
      checkStatus: foundUpdate ? 'update_available' : 'up_to_date',
      checkMessage: foundUpdate
        ? `GoForGrow v${remoteVersion} is ready to install.`
        : `You're up to date on GoForGrow v${APP_VERSION}.`,
    });

    return foundUpdate;
  } catch {
    emit({
      isChecking: false,
      checkStatus: silent ? state.checkStatus : 'error',
      checkMessage: silent ? state.checkMessage : 'Unable to check for updates right now.',
    });
    return false;
  }
}

export async function applyAppUpdate(): Promise<void> {
  if (state.isUpdating) return;
  emit({ isUpdating: true, checkMessage: 'Applying update and restarting GoForGrow...' });

  try {
    // Trigger waiting Service Worker activation if present
    if (swUpdateFn && state.swWaiting) {
      await swUpdateFn(true);
      // Fallback reload in case browser didn't trigger controllerchange reload
      setTimeout(() => {
        window.location.reload();
      }, 1500);
      return;
    }

    // Also handle raw waiting registration if available
    if (swRegistration?.waiting) {
      swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
      setTimeout(() => {
        window.location.reload();
      }, 600);
      return;
    }

    // If update was detected via server buildId (e.g., iOS Safari or non-SW update), refresh caches cleanly and reload
    if ('caches' in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((k) => !k.includes('google-fonts') && !k.includes('gstatic-fonts'))
            .map((k) => caches.delete(k))
        );
      } catch {
        // Ignore cache cleanup errors
      }
    }

    window.location.reload();
  } catch {
    window.location.reload();
  }
}

export function dismissUpdateBanner(): void {
  emit({ dismissedBanner: true });
}

export function initPWAUpdater(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  // Establish baseline server build ID silently on startup
  void fetchServerVersion().then((remote) => {
    if (!remote) return;
    if (remote.buildId) {
      initialBuildId = remote.buildId;
    }
    const remoteVersion = remote.version || APP_VERSION;
    const versionMismatch = remoteVersion !== APP_VERSION;
    emit({
      latestVersion: remoteVersion,
      releaseNotes:
        Array.isArray(remote.releaseNotes) && remote.releaseNotes.length > 0
          ? remote.releaseNotes
          : APP_RELEASE_NOTES,
      lastCheckedAt: new Date().toISOString(),
      updateAvailable: state.updateAvailable || versionMismatch,
      checkStatus: versionMismatch ? 'update_available' : 'up_to_date',
    });
  });

  if ('serviceWorker' in navigator) {
    swUpdateFn = registerSW({
      immediate: true,
      onNeedRefresh() {
        emit({
          swWaiting: true,
          updateAvailable: true,
          dismissedBanner: false,
          checkStatus: 'update_available',
          checkMessage: 'A new version of GoForGrow is ready to install.',
          lastCheckedAt: new Date().toISOString(),
        });
      },
      onOfflineReady() {
        emit({ offlineReady: true, swRegistered: true });
      },
      onRegisteredSW(_swUrl, registration) {
        if (registration) {
          swRegistration = registration;
          emit({
            swRegistered: true,
            swWaiting: Boolean(registration.waiting) || state.swWaiting,
            updateAvailable: Boolean(registration.waiting) || state.updateAvailable,
          });
        }
      },
      onRegisterError() {
        emit({ swRegistered: false });
      },
    });
  }

  // Periodic background update checks (every 15 minutes)
  const CHECK_INTERVAL_MS = 15 * 60 * 1000;
  window.setInterval(() => {
    if (navigator.onLine) {
      void checkForAppUpdates({ silent: true });
    }
  }, CHECK_INTERVAL_MS);

  // Check for updates when returning to the installed app (throttled to 5 min)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      const now = Date.now();
      if (now - lastVisibilityCheckMs > 5 * 60 * 1000) {
        lastVisibilityCheckMs = now;
        void checkForAppUpdates({ silent: true });
      }
    }
  });
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): PWAUpdateState {
  return state;
}

export function usePWAUpdate() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    ...snapshot,
    checkForUpdates: checkForAppUpdates,
    applyUpdate: applyAppUpdate,
    dismissBanner: dismissUpdateBanner,
  };
}
