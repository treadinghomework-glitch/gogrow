import React from 'react';
import { Coins } from 'lucide-react';
import { TaskDTO } from '../shared/types';
import { useSecondClock } from '../utils/useSecondClock';
import { computeLiveDecayingPoints, hasLivePointDecay } from '../shared/taskRewards';

interface TaskMetricLinesProps {
  task: TaskDTO;
  maxPoints?: number;
  creditedPoints?: number;
  rewardFlashUntilMs?: number;
  compact?: boolean;
}

export const TaskMetricLines: React.FC<TaskMetricLinesProps> = React.memo(
  ({ task, maxPoints = 1000, creditedPoints, rewardFlashUntilMs, compact = false }) => {
    const rewardFlashed = Boolean(rewardFlashUntilMs && Date.now() < rewardFlashUntilMs);
    const needsClock = (creditedPoints === undefined && hasLivePointDecay(task)) || rewardFlashed;
    const nowMs = useSecondClock(needsClock);
    const displayPoints =
      creditedPoints !== undefined ? creditedPoints : computeLiveDecayingPoints(task, Math.max(nowMs, Date.now()));
    const scaleMax = Math.max(maxPoints, task.base_points, displayPoints, 100);
    const progress = displayPoints > 0
      ? Math.max(0.04, Math.min(1, displayPoints / scaleMax))
      : 0;

    return (
      <div
        className={`flex items-center gap-1.5 ${compact ? 'justify-center' : ''}`}
        title={`Task points: ${displayPoints.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}
        role="progressbar"
        aria-label={`Task points ${displayPoints}`}
        aria-valuenow={Math.round(progress * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <Coins className="h-3.5 w-3.5 shrink-0 text-violet-600" />
        <span className="text-[10px] font-semibold text-slate-500">Points</span>
        <span className={`relative h-1.5 w-8 shrink-0 rounded-full bg-violet-100 ${compact ? 'sm:w-12' : 'sm:w-10'}`}>
          <span
            className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-violet-600 transition-[left] duration-700 ease-out"
            style={{ left: `${progress * 100}%` }}
          />
        </span>
        <span className={`whitespace-nowrap text-[10px] font-mono font-bold tabular-nums text-slate-700 ${rewardFlashed ? 'reward-change-flash text-emerald-700' : ''}`}>
          {displayPoints.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} pts
        </span>
      </div>
    );
  }
);

TaskMetricLines.displayName = 'TaskMetricLines';
