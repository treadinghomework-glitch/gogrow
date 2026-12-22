import { useSyncExternalStore } from 'react';

type Listener = () => void;

const listeners = new Set<Listener>();
let currentNowMs = Date.now();
let intervalId: ReturnType<typeof setInterval> | null = null;
let visibilityBound = false;

function notifyAll() {
  currentNowMs = Date.now();
  for (const listener of listeners) {
    listener();
  }
}

function startTimer() {
  if (intervalId !== null) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  currentNowMs = Date.now();
  intervalId = setInterval(notifyAll, 1000);
}

function stopTimer() {
  if (intervalId !== null) {
    clearInterval(intervalId);
    intervalId = null;
  }
}

function handleVisibilityChange() {
  if (typeof document === 'undefined') return;
  if (document.hidden) {
    stopTimer();
  } else if (listeners.size > 0) {
    notifyAll();
    startTimer();
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  if (!visibilityBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityBound = true;
  }
  startTimer();

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopTimer();
      if (visibilityBound && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        visibilityBound = false;
      }
    }
  };
}

function getSnapshot(): number {
  return currentNowMs;
}

function subscribeDisabled(): () => void {
  return () => {};
}

function getDisabledSnapshot(): number {
  return 0;
}

/**
 * Shared 1-second clock hook backed by a single global interval that automatically
 * pauses when the browser tab is hidden so only subscribed timers re-render.
 */
export function useSecondClock(enabled = true): number {
  const getCurrentSnapshot = enabled ? getSnapshot : getDisabledSnapshot;
  return useSyncExternalStore(enabled ? subscribe : subscribeDisabled, getCurrentSnapshot, getCurrentSnapshot);
}
