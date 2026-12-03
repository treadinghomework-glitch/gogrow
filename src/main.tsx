import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initPWAUpdater } from './utils/pwaUpdater';

// Capture early beforeinstallprompt events before React finishes mounting
declare global {
  interface Window {
    __gfgDeferredInstallPrompt?: Event | null;
  }
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__gfgDeferredInstallPrompt = e;
});

// Initialize PWA service worker & background update checks
initPWAUpdater();

createRoot(document.getElementById('root')!).render(<App />);
