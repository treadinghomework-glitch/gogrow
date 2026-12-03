import React from 'react';
import { Clock, Coins } from 'lucide-react';
import { TaskDTO } from '../shared/types';
import { formatCountdown } from '../utils/soundAndHaptics';
import { useSecondClock } from '../utils/useSecondClock';

interface TaskMetricLinesProps {
  task: TaskDTO;
  maxPoints?: number;
  creditedPoints?: number;
  rewardFlashUntilMs?: number;
  compact?: boolean;
}

/**
 * Two sleek thin indicator lines rendered inside every task box:
 * 1. Time line showing live Hr:Min:Sec (HH:MM:SS) countdown & remaining time bar.
 * 2. Points line showing task reward points & proportional value bar.
 *
 * Subscribes directly to the shared 1-second clock so ticking updates only
 * re-render this lightweight metric bar instead of the full page tree.
 */
export const TaskMetricLines: React.FC<TaskMetricLinesProps> = React.memo(
  ({ task, maxPoints = 1000, creditedPoints, rewardFlashUntilMs, compact = false }) => {
    const nowMs = useSecondClock();
    const isCompleted = task.status === 'COMPLETED';
    const isClosed = isCompleted || task.status === 'CANCELLED' || task.status === 'ARCHIVED';

    const countdown = formatCountdown(task.completion_deadline, nowMs, task.created_at);
    const displayPoints = creditedPoints !== undefined ? creditedPoints : task.current_points;
    const bonusDelta = task.current_points - task.base_points;
    const rewardFlashed = Boolean(rewardFlashUntilMs && nowMs < rewardFlashUntilMs);

    // Line 1 (Time) fill & semantic color
    const timeFillRatio = isCompleted
      ? 1
      : isClosed
      ? 0
      : countdown.isExpired
      ? 1
      : Math.max(0.03, Math.min(1, countdown.remainingRatio));

    const timeLineColor = isCompleted
      ? 'bg-emerald-500'
      : isClosed
      ? 'bg-slate-300'
      : countdown.isExpired || countdown.isUrgent
      ? 'bg-red-500'
      : timeFillRatio <= 0.35
      ? 'bg-amber-500'
      : 'bg-blue-500';

    const timeTextColor = isCompleted
      ? 'text-emerald-700'
      : isClosed
      ? 'text-slate-500'
      : countdown.isExpired || countdown.isUrgent
      ? 'text-red-700 font-semibold'
      : timeFillRatio <= 0.35
      ? 'text-amber-700 font-semibold'
      : 'text-slate-700';

    const timeDisplayLabel = isCompleted
      ? '00:00:00:00'
      : isClosed
      ? '00:00:00:00'
      : countdown.label;

    // Line 2 (Points) fill & semantic color
    const scaleMax = Math.max(maxPoints, task.base_points, displayPoints, 100);
    const pointsFillRatio = Math.max(0.08, Math.min(1, displayPoints / scaleMax));
    const pointsLineColor = isCompleted || bonusDelta > 0 ? 'bg-emerald-600' : 'bg-blue-600';

    return (
      <div className={compact ? 'space-y-2' : 'space-y-2.5'}>
        {/* Thin Line 1: Time (Day:Hr:Min:Sec) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 text-slate-500 font-medium">
              <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>Time</span>
              <span className="text-[11px] text-slate-400 font-normal">D:H:M:S</span>
            </span>
            <span className={`font-mono text-[12px] tabular-nums ${timeTextColor}`} title="Day:Hr:Min:Sec">
              {timeDisplayLabel}
            </span>
          </div>
          <div
            className="h-[5px] w-full rounded-full bg-slate-100 overflow-hidden"
            role="progressbar"
            aria-label={`Time remaining ${timeDisplayLabel}`}
            aria-valuenow={Math.round(timeFillRatio * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`h-full w-full rounded-full origin-left transition-transform duration-300 ${timeLineColor}`}
              style={{ transform: `scaleX(${timeFillRatio})` }}
            />
          </div>
        </div>

        {/* Thin Line 2: Points */}
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 text-slate-500 font-medium">
              <Coins className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              <span>Points</span>
            </span>
            <span
              className={`font-mono text-[12px] font-bold tabular-nums rounded px-1 -mr-1 ${
                rewardFlashed
                  ? 'reward-change-flash text-emerald-700'
                  : isCompleted
                  ? 'text-emerald-700'
                  : 'text-slate-900'
              }`}
            >
              {isCompleted ? `+${displayPoints.toLocaleString()}` : displayPoints.toLocaleString()} pts
              {bonusDelta > 0 && !isCompleted && (
                <span className="ml-1 text-[11px] font-semibold text-emerald-700">
                  (+{bonusDelta.toLocaleString()})
                </span>
              )}
            </span>
          </div>
          <div
            className="h-[5px] w-full rounded-full bg-slate-100 overflow-hidden"
            role="progressbar"
            aria-label={`Task points ${displayPoints}`}
            aria-valuenow={Math.round(pointsFillRatio * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`h-full w-full rounded-full origin-left transition-transform duration-300 ${pointsLineColor}`}
              style={{ transform: `scaleX(${pointsFillRatio})` }}
            />
          </div>
        </div>
      </div>
    );
  }
);

TaskMetricLines.displayName = 'TaskMetricLines';
