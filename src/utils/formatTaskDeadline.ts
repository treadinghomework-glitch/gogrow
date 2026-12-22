import { TaskDTO } from '../shared/types';

// Formats a non-negative duration in seconds as "D Days: H Hours: M Min: S Sec"
export const formatDhms = (s: number): string => {
  const safe = Math.max(0, Math.floor(s));
  const d = Math.floor(safe / 86400), h = Math.floor((safe % 86400) / 3600), m = Math.floor((safe % 3600) / 60), sec = safe % 60;
  return `${d} Days: ${h} Hours: ${m} Min: ${sec} Sec`;
};

export function formatTaskDeadline(iso?: string | null): string {
  if (!iso) return 'No deadline';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'No deadline';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatCompletionDuration(m: number): string {
  return m % 1440 === 0 ? `${m / 1440} ${m === 1440 ? 'day' : 'days'}` : m % 60 === 0 ? `${m / 60} hr` : `${m} min`;
}

export function taskHasRunningDeadline(task: Pick<TaskDTO, 'completion_deadline' | 'status'>): boolean {
  return !!(task.completion_deadline && !['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED', 'COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status));
}

export function getTaskDeadlineDisplay(
  task: Pick<TaskDTO, 'completion_deadline' | 'completion_duration_minutes' | 'status' | 'created_at'>,
  nowMs: number
): { label: string; remaining: string | null } {
  const preAccept = ['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'].includes(task.status);
  if (preAccept && task.completion_duration_minutes) {
    return { label: `${formatCompletionDuration(task.completion_duration_minutes)} after acceptance`, remaining: null };
  }
  if (!task.completion_deadline) return { label: 'No deadline', remaining: null };
  const deadlineMs = new Date(task.completion_deadline).getTime();
  if (Number.isNaN(deadlineMs)) return { label: 'No deadline', remaining: null };
  const isClosed = ['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status);
  if (isClosed) return { label: formatTaskDeadline(task.completion_deadline), remaining: null };
  const refMs = preAccept ? new Date(task.created_at).getTime() : nowMs;
  const diffSec = Math.floor(Math.abs(deadlineMs - refMs) / 1000);
  const remaining = deadlineMs <= refMs ? (preAccept ? formatDhms(diffSec) : `Overdue ${formatDhms(diffSec)}`) : formatDhms(diffSec);
  return { label: formatTaskDeadline(task.completion_deadline), remaining };
}
