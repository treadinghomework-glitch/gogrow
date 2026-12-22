import { PriorityLevel } from '../shared/types';

let sharedAudioCtx: AudioContext | null = null;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

// Trigger audio alert based on priority level
export function playAlertChime(priority: PriorityLevel, enabled: boolean): void {
  if (!enabled || typeof window === 'undefined') return;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const freq = priority === 'P0_CRITICAL' ? 880 : priority === 'P1_URGENT' ? 740 : priority === 'P2_HIGH' ? 620 : 520;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
    osc.start();
    osc.stop(ctx.currentTime + 0.24);
  } catch {}
}

// Trigger haptic vibration based on priority level
export function triggerHapticAlert(priority: PriorityLevel, enabled: boolean): void {
  if (!enabled || typeof navigator === 'undefined' || !navigator.vibrate) return;
  try {
    if (priority === 'P0_CRITICAL') {
      navigator.vibrate([120, 60, 120]);
    } else if (priority === 'P1_URGENT') {
      navigator.vibrate([90, 40, 90]);
    } else {
      navigator.vibrate(50);
    }
  } catch {}
}
