export const DEFAULT_TASK_DECAY_RATE_PER_MIN = 0.005 / 60;

const PRE_ACCEPTANCE_STATUSES = new Set([
  'DRAFT',
  'PUBLISHED',
  'ASSIGNED',
  'RETURNED',
  'EXPIRED',
]);

export interface LiveDecayingTaskPoints {
  status: string;
  base_points: number;
  current_points: number;
  decay_rate_per_min: number;
  decay_floor_points: number;
  created_at: string;
  points_decay_started_at?: string | null;
}

export function hasLivePointDecay(task: Pick<LiveDecayingTaskPoints, 'status' | 'base_points'>): boolean {
  return PRE_ACCEPTANCE_STATUSES.has(task.status) && task.base_points > 0;
}

export function computeLiveDecayingPoints(task: LiveDecayingTaskPoints, nowMs: number): number {
  if (!hasLivePointDecay(task)) {
    return task.current_points;
  }

  const startMs = Date.parse(task.points_decay_started_at || task.created_at);
  if (!Number.isFinite(startMs)) return task.current_points;

  const decayRate =
    task.decay_rate_per_min > 0
      ? task.decay_rate_per_min
      : (task.base_points * DEFAULT_TASK_DECAY_RATE_PER_MIN);
  const elapsedMinutes = Math.max(0, nowMs - startMs) / 60_000;
  const floor = Math.max(0, Math.min(task.base_points, task.decay_floor_points));
  return Math.max(floor, task.base_points - elapsedMinutes * decayRate);
}
