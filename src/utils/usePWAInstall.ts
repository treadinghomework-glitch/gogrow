import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type InstallPlatform = 'android' | 'ios' | 'pc';
export type DeviceFormFactor = 'mobile' | 'tablet' | 'pc';

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function detectEnvironment(): {
  isIOS: boolean;
  isAndroid: boolean;
  isDesktop: boolean;
  platform: InstallPlatform;
  deviceType: DeviceFormFactor;
  isInIframe: boolean;
} {
  if (typeof window === 'undefined') {
    return {
      isIOS: false,
      isAndroid: false,
      isDesktop: true,
      platform: 'pc',
      deviceType: 'pc',
      isInIframe: false,
    };
  }

  const ua = window.navigator.userAgent.toLowerCase();
  const isIPadDesktopMode =
    window.navigator.platform === 'MacIntel' && (window.navigator.maxTouchPoints ?? 0) > 1;
  const isIOS = /iphone|ipad|ipod/.test(ua) || isIPadDesktopMode;
  const isAndroid = /android/.test(ua);
  const isDesktop = !isIOS && !isAndroid;

  let deviceType: DeviceFormFactor = 'pc';
  if (isIOS) {
    deviceType = /ipad/.test(ua) || isIPadDesktopMode ? 'tablet' : 'mobile';
  } else if (isAndroid) {
    deviceType = /mobile/.test(ua) ? 'mobile' : 'tablet';
  } else {
    deviceType = 'pc';
  }

  const platform: InstallPlatform = isIOS ? 'ios' : isAndroid ? 'android' : 'pc';

  let isInIframe = false;
  try {
    isInIframe = window.self !== window.top;
  } catch {
    isInIframe = true;
  }

  return { isIOS, isAndroid, isDesktop, platform, deviceType, isInIframe };
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(() => {
    if (typeof window !== 'undefined' && window.__gfgDeferredInstallPrompt) {
      return window.__gfgDeferredInstallPrompt as BeforeInstallPromptEvent;
    }
    return null;
  });
  const [isInstalled, setIsInstalled] = useState<boolean>(() => detectStandalone());
  const [env] = useState(() => detectEnvironment());

  useEffect(() => {
    setIsInstalled(detectStandalone());

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      window.__gfgDeferredInstallPrompt = e;
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      window.__gfgDeferredInstallPrompt = null;
    };

    const standaloneMql = window.matchMedia('(display-mode: standalone)');
    const handleDisplayModeChange = () => {
      setIsInstalled(detectStandalone());
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    standaloneMql.addEventListener?.('change', handleDisplayModeChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      standaloneMql.removeEventListener?.('change', handleDisplayModeChange);
    };
  }, []);

  const install = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    const promptEvent =
      deferredPrompt ||
      (typeof window !== 'undefined'
        ? (window.__gfgDeferredInstallPrompt as BeforeInstallPromptEvent | null | undefined)
        : null);

    if (!promptEvent) return 'unavailable';

    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      window.__gfgDeferredInstallPrompt = null;
      return 'accepted';
    }
    return 'dismissed';
  }, [deferredPrompt]);

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    ...env,
    install,
  };
}
