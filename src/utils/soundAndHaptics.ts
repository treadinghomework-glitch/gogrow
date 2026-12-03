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
    sharedAudioCtx.resume().catch(() => {
      // Autoplay blocked until user gesture
    });
  }
  return sharedAudioCtx;
}

export function playAlertChime(priority: PriorityLevel, enabled: boolean): void {
  if (!enabled || typeof window === 'undefined') return;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    const freq =
      priority === 'P0_CRITICAL'
        ? 880
        : priority === 'P1_URGENT'
        ? 740
        : priority === 'P2_HIGH'
        ? 620
        : 520;

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);

    osc.start();
    osc.stop(ctx.currentTime + 0.24);
  } catch {
    // Autoplay blocked before user gesture
  }
}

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
  } catch {
    // Ignore unsupported platforms
  }
}

/**
 * Formats a non-negative duration in seconds as Hr:Min:Sec (HH:MM:SS).
 */
export function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Formats a non-negative duration in seconds strictly as Day:Hr:Min:Sec (DD:HH:MM:SS).
 */
export function formatDhms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safe / 86400);
  const hrs = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(days).padStart(2, '0')}:${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatCountdown(
  isoDate: string | null,
  nowMs: number,
  createdAtIso?: string | null
): {
  label: string;
  dhms: string;
  hms: string;
  isUrgent: boolean;
  isExpired: boolean;
  remainingRatio: number;
} {
  if (!isoDate) {
    return {
      label: '--:--:--:--',
      dhms: '--:--:--:--',
      hms: '--:--:--',
      isUrgent: false,
      isExpired: false,
      remainingRatio: 0,
    };
  }
  const deadlineMs = new Date(isoDate).getTime();
  if (Number.isNaN(deadlineMs)) {
    return {
      label: '--:--:--:--',
      dhms: '--:--:--:--',
      hms: '--:--:--',
      isUrgent: false,
      isExpired: false,
      remainingRatio: 0,
    };
  }

  const diffMs = deadlineMs - nowMs;
  if (diffMs <= 0) {
    const overdueSec = Math.floor(Math.abs(diffMs) / 1000);
    const dhms = formatDhms(overdueSec);
    return {
      label: overdueSec > 0 ? `Overdue ${dhms}` : '00:00:00:00',
      dhms,
      hms: formatHms(overdueSec),
      isUrgent: true,
      isExpired: true,
      remainingRatio: 0,
    };
  }

  const totalSec = Math.floor(diffMs / 1000);
  const dhms = formatDhms(totalSec);

  let remainingRatio = 1;
  if (createdAtIso) {
    const startMs = new Date(createdAtIso).getTime();
    if (!Number.isNaN(startMs) && deadlineMs > startMs) {
      remainingRatio = Math.max(0, Math.min(1, diffMs / (deadlineMs - startMs)));
    }
  } else {
    // Fallback scale against 24 hours when creation timestamp is omitted
    remainingRatio = Math.max(0.04, Math.min(1, diffMs / (24 * 3600 * 1000)));
  }

  return {
    label: dhms,
    dhms,
    hms: formatHms(totalSec),
    isUrgent: totalSec < 1800,
    isExpired: false,
    remainingRatio,
  };
}

export function computeLiveDecayingPoints(
  task: {
    task_type: string;
    status: string;
    base_points: number;
    current_points: number;
    decay_rate_per_min: number;
    decay_floor_points: number;
    created_at: string;
  },
  _nowMs: number
): number {
  return task.current_points;
}
