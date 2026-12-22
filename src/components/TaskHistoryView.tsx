import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  History,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import {
  ActivityFeedItemDTO,
  GroupDTO,
  PointsLedgerDTO,
  TaskDTO,
  TaskTransferStepDTO,
  UserProfile,
} from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { formatTaskDeadline } from '../utils/formatTaskDeadline';
import { HorizontalTaskBox } from './HorizontalTaskBox';

interface TaskHistoryViewProps {
  tasks: TaskDTO[];
  groups: GroupDTO[];
  activeUser: UserProfile;
  ledger: PointsLedgerDTO[];
  totalBalance: number;
  api: ApiClient;
  onSelectTask: (task: TaskDTO) => void;
  onOpenTaskChat: (task: TaskDTO) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

type HistoryCategory = 'COMPLETED' | 'CANCELLED' | 'TRANSFERRED' | 'TRANSFER_ACTIVITY';
type HistoryFilter = 'ALL' | HistoryCategory;

interface HistoryRecord {
  task: TaskDTO;
  category: HistoryCategory;
  isCompleted: boolean;
  isCancelled: boolean;
  isTransferred: boolean;
  transferStep: TaskTransferStepDTO | null;
  sortTimeMs: number;
}

const CANCELLED_STATUSES = new Set(['CANCELLED', 'ARCHIVED', 'EXPIRED']);

const EVENT_LABELS: Record<string, string> = {
  TASK_CREATED: 'Task Created',
  TASK_PUBLISHED: 'Task Published',
  TASK_ASSIGNED: 'Task Assigned',
  TASK_REASSIGNED: 'Task Reassigned',
  TASK_ACCEPTED: 'Task Accepted',
  TASK_DECLINED: 'Task Declined',
  TASK_STARTED: 'Work Started',
  TASK_UPDATED: 'Task Updated',
  TASK_TIMING_PAUSED: 'Timing & Points Paused',
  TASK_TIMING_RESUMED: 'Timing & Points Resumed',
  TASK_PAUSED: 'Task Paused',
  TASK_RESUMED: 'Work Resumed',
  TASK_BLOCKED: 'Task Blocked',
  TASK_SUBMITTED: 'Completion Requested',
  TASK_COMPLETED: 'Completed & Settled',
  TASK_REOPENED: 'Reopened / Revoked',
  TASK_CANCELLED: 'Task Cancelled',
  TASK_EXPIRED: 'Task Expired',
  TASK_RETURNED: 'Returned to Creator',
  TASK_REPUBLISHED: 'Task Republished',
  TASK_ARCHIVED: 'Task Archived',
  TASK_TRANSFERRED: 'Transfer Requested',
  TASK_TRANSFER_ACCEPTED: 'Transferred to User',
  TASK_TRANSFER_NOTICE: 'Transfer Status Updated',
  POINTS_CREDITED: 'Points Credited',
  POINTS_INCREASED: 'Points Increased',
  POINTS_DECREASED: 'Points Adjusted',
  DEADLINE_CHANGED: 'Deadline Updated',
  NOTE_CREATED: 'Note Added',
  COMMENT_ADDED: 'Message Sent',
  APPROVAL_REQUESTED: 'Approval Requested',
  APPROVAL_GRANTED: 'Approval Granted',
  APPROVAL_REJECTED: 'Approval Declined',
  STEP_COMPLETED: 'Step Completed',
};

const TRANSFER_ACTION_LABELS: Record<TaskTransferStepDTO['action_type'], string> = {
  CREATED: 'Task Created',
  ACCEPTED: 'Task Accepted',
  TRANSFER_REQUESTED: 'Transfer Requested',
  TRANSFER_ACCEPTED: 'Transferred to User',
  TRANSFER_DECLINED: 'Transfer Declined',
  TRANSFER_CANCELLED: 'Transfer Cancelled',
  COMPLETED: 'Task Completed',
};

const STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  PUBLISHED: 'Open',
  ASSIGNED: 'Assigned',
  ACCEPTED: 'Accepted',
  IN_PROGRESS: 'In Progress',
  PAUSED: 'Paused',
  BLOCKED: 'Blocked',
  SUBMITTED: 'Awaiting Review',
  REOPENED: 'Reopened',
  COMPLETED: 'Completed',
  RETURNED: 'Returned',
  EXPIRED: 'Expired',
  CANCELLED: 'Cancelled',
  ARCHIVED: 'Archived',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatDueDelta(deadlineIso: string | null | undefined, referenceIso: string): {
  label: string;
  tone: string;
} {
  if (!deadlineIso) {
    return { label: 'No due date set', tone: 'text-slate-500' };
  }
  const deadlineMs = new Date(deadlineIso).getTime();
  const refMs = new Date(referenceIso).getTime();
  if (Number.isNaN(deadlineMs) || Number.isNaN(refMs)) {
    return { label: formatDateTime(deadlineIso), tone: 'text-slate-600' };
  }
  const diffMs = deadlineMs - refMs;
  const absMins = Math.round(Math.abs(diffMs) / 60000);
  const days = Math.floor(absMins / 1440);
  const hours = Math.floor((absMins % 1440) / 60);
  const mins = absMins % 60;
  const span =
    days > 0
      ? `${days}d ${hours}h`
      : hours > 0
      ? `${hours}h ${mins}m`
      : `${Math.max(1, mins)}m`;

  if (diffMs >= 0) {
    return { label: `${span} before due`, tone: 'text-emerald-700' };
  }
  return { label: `${span} past due`, tone: 'text-rose-700' };
}

interface TimelineEntry {
  id: string;
  label: string;
  summary: string;
  actor: string | null;
  createdAt: string;
  tone: 'emerald' | 'rose' | 'blue' | 'amber' | 'slate';
}

function hasNearbyTransfer(times: number[], time: number): boolean {
  if (!Number.isFinite(time)) return false;
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (times[middle] <= time - 2500) low = middle + 1;
    else high = middle;
  }
  return low < times.length && times[low] < time + 2500;
}

export function buildTaskTimeline(task: TaskDTO): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const rawFeed: ActivityFeedItemDTO[] = task.activity_log || [];
  const transferTimes: Record<'TRANSFER_REQUESTED' | 'TRANSFER_ACCEPTED', number[]> = {
    TRANSFER_REQUESTED: [],
    TRANSFER_ACCEPTED: [],
  };
  if (rawFeed.some((item) => item.event_type === 'TASK_TRANSFERRED' || item.event_type === 'TASK_TRANSFER_ACCEPTED')) {
    for (const step of task.transfer_path || []) {
      if (step.action_type === 'TRANSFER_REQUESTED' || step.action_type === 'TRANSFER_ACCEPTED') {
        const time = new Date(step.created_at).getTime();
        if (Number.isFinite(time)) transferTimes[step.action_type].push(time);
      }
    }
    transferTimes.TRANSFER_REQUESTED.sort((a, b) => a - b);
    transferTimes.TRANSFER_ACCEPTED.sort((a, b) => a - b);
  }

  for (const item of rawFeed) {
    const ev = item.event_type || 'TASK_UPDATED';
    if (ev === 'TASK_TRANSFER_NOTICE') continue;
    if (
      (ev === 'TASK_TRANSFERRED' || ev === 'TASK_TRANSFER_ACCEPTED') &&
      hasNearbyTransfer(
        transferTimes[ev === 'TASK_TRANSFERRED' ? 'TRANSFER_REQUESTED' : 'TRANSFER_ACCEPTED'],
        new Date(item.created_at).getTime()
      )
    ) continue;
    const tone: TimelineEntry['tone'] =
      ev.includes('COMPLETED') || ev.includes('CREDITED') || ev.includes('GRANTED')
        ? 'emerald'
        : ev.includes('CANCELLED') || ev.includes('EXPIRED') || ev.includes('DECLINED') || ev.includes('REJECTED')
        ? 'rose'
        : ev.includes('TRANSFER')
        ? 'blue'
        : ev.includes('PAUSED') || ev.includes('REOPENED') || ev.includes('RETURNED') || ev.includes('DEADLINE')
        ? 'amber'
        : 'slate';

    entries.push({
      id: `feed_${item.id}`,
      label: EVENT_LABELS[ev] || ev.replace(/_/g, ' '),
      summary: item.summary,
      actor: item.actor_name
        ? `${item.actor_name}${item.actor_user_code ? ` (@${item.actor_user_code})` : ''}`
        : null,
      createdAt: item.created_at,
      tone,
    });
  }

  // Ensure transfer path milestones (with explicit from -> to and transfer notes) are always present
  for (const tp of task.transfer_path || []) {
    if (tp.action_type === 'CREATED' && entries.some((e) => e.label === 'Task Created')) continue;
    const fromLabel = tp.from_user_name
      ? `${tp.from_user_name} (@${tp.from_user_code || tp.from_user_id})`
      : tp.from_user_id
      ? `@${tp.from_user_id}`
      : null;
    const toLabel = tp.to_user_name
      ? `${tp.to_user_name} (@${tp.to_user_code || tp.to_user_id})`
      : tp.to_user_id
      ? `@${tp.to_user_id}`
      : null;

    const alreadyInFeed =
      (tp.action_type === 'ACCEPTED' || tp.action_type === 'COMPLETED') &&
      entries.some(
        (e) =>
          ((tp.action_type === 'ACCEPTED' && e.label === 'Task Accepted') ||
            (tp.action_type === 'COMPLETED' && e.label === 'Completed & Settled')) &&
          Math.abs(new Date(e.createdAt).getTime() - new Date(tp.created_at).getTime()) < 2500
      );
    if (alreadyInFeed) continue;

    let summary = '';
    if (tp.action_type === 'TRANSFER_ACCEPTED' || tp.action_type === 'TRANSFER_REQUESTED') {
      summary = `${fromLabel || 'Holder'} → ${toLabel || 'Recipient'}${tp.note ? ` — "${tp.note}"` : ''}`;
    } else if (tp.action_type === 'TRANSFER_DECLINED' || tp.action_type === 'TRANSFER_CANCELLED') {
      summary = `${fromLabel || 'Holder'} ↔ ${toLabel || 'Recipient'}${tp.note ? ` — "${tp.note}"` : ''}`;
    } else if (tp.action_type === 'ACCEPTED') {
      summary = `${toLabel || 'User'} accepted the task${tp.note ? ` — "${tp.note}"` : ''}`;
    } else if (tp.action_type === 'COMPLETED') {
      summary = tp.note?.startsWith('Completed by ')
        ? `${tp.note}${toLabel ? ` (${toLabel})` : ''}`
        : `Completed by ${toLabel || fromLabel || 'Assignee'}${tp.note ? ` — "${tp.note}"` : ''}`;
    } else {
      summary = `Created by ${fromLabel || task.creator_name || 'Creator'}${tp.note ? ` — "${tp.note}"` : ''}`;
    }

    const tone: TimelineEntry['tone'] =
      tp.action_type === 'COMPLETED'
        ? 'emerald'
        : tp.action_type === 'TRANSFER_DECLINED' || tp.action_type === 'TRANSFER_CANCELLED'
        ? 'rose'
        : tp.action_type === 'TRANSFER_ACCEPTED' || tp.action_type === 'TRANSFER_REQUESTED'
        ? 'blue'
        : 'slate';

    entries.push({
      id: `path_${tp.id}`,
      label: TRANSFER_ACTION_LABELS[tp.action_type] || tp.action_type,
      summary,
      actor: tp.action_type === 'TRANSFER_ACCEPTED' ? toLabel : fromLabel || toLabel,
      createdAt: tp.created_at,
      tone,
    });
  }

  // Fallback baseline creation event if feed was empty for legacy/seeded task
  if (entries.length === 0) {
    entries.push({
      id: `created_${task.id}`,
      label: 'Task Created',
      summary: `Created by ${task.creator_name || task.creator_id} for ${task.base_points.toLocaleString()} pts`,
      actor: task.creator_name
        ? `${task.creator_name}${task.creator_user_code ? ` (@${task.creator_user_code})` : ''}`
        : null,
      createdAt: task.created_at,
      tone: 'slate',
    });
    if (task.status === 'COMPLETED' || CANCELLED_STATUSES.has(task.status)) {
      entries.push({
        id: `status_${task.id}`,
        label: task.status === 'COMPLETED' ? 'Completed & Settled' : `Task ${STATUS_LABELS[task.status] || task.status}`,
        summary:
          task.status === 'COMPLETED'
            ? `Task completed (${task.current_points.toLocaleString()} pts)`
            : `Task closed with status ${STATUS_LABELS[task.status] || task.status}`,
        actor: task.assignee_name || task.creator_name || null,
        createdAt: task.updated_at,
        tone: task.status === 'COMPLETED' ? 'emerald' : 'rose',
      });
    }
  }

  return entries.sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
}

const DOT_TONES: Record<TimelineEntry['tone'], string> = {
  emerald: 'bg-emerald-500',
  rose: 'bg-rose-500',
  blue: 'bg-blue-600',
  amber: 'bg-amber-500',
  slate: 'bg-slate-400',
};

export const TaskHistoryView: React.FC<TaskHistoryViewProps> = React.memo(
  ({
    tasks,
    groups,
    activeUser,
    ledger,
    totalBalance,
    api,
    onSelectTask,
    onOpenTaskChat,
    onRefresh,
    onToast,
  }) => {
    const [searchQuery, setSearchQuery] = useState('');
    const [outcomeFilter, setOutcomeFilter] = useState<HistoryFilter>('ALL');
    const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
    const [historyTasks, setHistoryTasks] = useState<TaskDTO[]>([]);
    const [historyLoading, setHistoryLoading] = useState(true);
    const [historyError, setHistoryError] = useState<string | null>(null);
    const [retryVersion, setRetryVersion] = useState(0);

    useEffect(() => {
      let active = true;
      setHistoryLoading(true);
      setHistoryError(null);
      api.request<{ tasks: TaskDTO[] }>('/tasks')
        .then((result) => {
          if (active) setHistoryTasks(result.tasks);
        })
        .catch((err: unknown) => {
          if (active) setHistoryError(err instanceof Error ? err.message : 'Failed to load task history');
        })
        .finally(() => {
          if (active) setHistoryLoading(false);
        });
      return () => { active = false; };
    }, [api, tasks, retryVersion]);

    const toggleExpanded = (taskId: string) => {
      setExpandedIds((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
    };

    const historyRecords = useMemo<HistoryRecord[]>(() => {
      const records: HistoryRecord[] = [];
      for (const t of historyTasks) {
        const isCompleted = t.status === 'COMPLETED';
        const isCancelled = CANCELLED_STATUSES.has(t.status);

        const allTransferSteps = (t.transfer_path || []).filter((step) =>
          step.action_type.startsWith('TRANSFER_')
        );
        const transferSteps = allTransferSteps.filter(
          (step) => step.action_type === 'TRANSFER_ACCEPTED'
        );
        const latestTransferActivity = allTransferSteps[allTransferSteps.length - 1] || null;
        const myTransferOut = [...transferSteps]
          .reverse()
          .find(
            (step) =>
              step.from_user_id === activeUser.id && step.to_user_id !== activeUser.id
          ) || null;
        const anyTransfer =
          t.creator_id === activeUser.id && transferSteps.length > 0
            ? transferSteps[transferSteps.length - 1]
            : null;
        const transferStep = myTransferOut || anyTransfer;
        const isTransferred = Boolean(transferStep);
        const hasCreatorTransferActivity =
          t.creator_id === activeUser.id && Boolean(latestTransferActivity);

        if (!isCompleted && !isCancelled && !isTransferred && !hasCreatorTransferActivity) continue;

        const category: HistoryCategory = isCompleted
          ? 'COMPLETED'
          : isCancelled
          ? 'CANCELLED'
          : isTransferred
          ? 'TRANSFERRED'
          : 'TRANSFER_ACTIVITY';
        const historyTransferStep =
          category === 'TRANSFER_ACTIVITY' ? latestTransferActivity : transferStep;

        const lastActivityMs = (t.activity_log || []).reduce(
          (max, item) => Math.max(max, new Date(item.created_at).getTime() || 0),
          0
        );
        const transferMs = historyTransferStep
          ? new Date(historyTransferStep.created_at).getTime() || 0
          : 0;
        const updatedMs = new Date(t.updated_at).getTime() || 0;

        records.push({
          task: t,
          category,
          isCompleted,
          isCancelled,
          isTransferred,
          transferStep: historyTransferStep,
          sortTimeMs: Math.max(updatedMs, lastActivityMs, transferMs),
        });
      }

      return records.sort((a, b) => b.sortTimeMs - a.sortTimeMs);
    }, [historyTasks, activeUser.id]);

    const {
      completedCount,
      cancelledCount,
      transferredCount,
      totalEarnedFromTasks,
      creditedByTaskId,
      maxPoints,
    } = useMemo(() => {
      const creditMap = new Map<string, number>();
      let earned = 0;
      for (const l of ledger) {
        if (l.delta > 0) {
          earned += l.delta;
          if (l.task_id && !creditMap.has(l.task_id)) {
            creditMap.set(l.task_id, l.delta);
          }
        }
      }
      let completed = 0;
      let cancelled = 0;
      let transferred = 0;
      let maxPts = 500;
      for (const rec of historyRecords) {
        if (rec.isCompleted) completed++;
        if (rec.isCancelled) cancelled++;
        if (rec.isTransferred) transferred++;
        const pts = creditMap.get(rec.task.id) ?? rec.task.current_points;
        if (pts > maxPts) maxPts = pts;
        if (rec.task.base_points > maxPts) maxPts = rec.task.base_points;
      }
      return {
        completedCount: completed,
        cancelledCount: cancelled,
        transferredCount: transferred,
        totalEarnedFromTasks: earned,
        creditedByTaskId: creditMap,
        maxPoints: maxPts,
      };
    }, [historyRecords, ledger]);

    const filteredRecords = useMemo(() => {
      const q = searchQuery.trim().toLowerCase();
      return historyRecords.filter((rec) => {
        if (outcomeFilter === 'COMPLETED' && !rec.isCompleted) return false;
        if (outcomeFilter === 'CANCELLED' && !rec.isCancelled) return false;
        if (outcomeFilter === 'TRANSFERRED' && !rec.isTransferred) return false;
        if (outcomeFilter === 'TRANSFER_ACTIVITY' && !rec.transferStep) return false;
        if (q) {
          const t = rec.task;
          const transferNames = (t.transfer_path || [])
            .map((p) => `${p.from_user_name || ''} ${p.to_user_name || ''} ${p.note || ''}`)
            .join(' ');
          const activityText = (t.activity_log || []).map((a) => a.summary).join(' ');
          const hay =
            `${t.title} ${t.description} ${t.group_name || ''} ${t.creator_name || ''} ${t.assignee_name || ''} ${transferNames} ${activityText}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }, [historyRecords, searchQuery, outcomeFilter]);

    const hasActiveFilter = Boolean(searchQuery.trim()) || outcomeFilter !== 'ALL';

    if (historyLoading) {
      return <p role="status" className="text-sm text-slate-600">Loading task history...</p>;
    }

    if (historyError) {
      return (
        <div role="alert" className="space-y-2 text-sm text-rose-700">
          <p>Unable to load task history: {historyError}</p>
          <button type="button" onClick={() => setRetryVersion((version) => version + 1)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-slate-700">
            Retry
          </button>
        </div>
      );
    }

    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Task History</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Completed, cancelled, and transfer activity with due date tracking and full activity logs.
          </p>
        </div>

        {/* Single-Surface Summary Metric Strip */}
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200/80">
            <button
              type="button"
              onClick={() =>
                setOutcomeFilter((prev) => (prev === 'COMPLETED' ? 'ALL' : 'COMPLETED'))
              }
              className={`px-5 py-4 text-left transition-colors ${
                outcomeFilter === 'COMPLETED' ? 'bg-emerald-50/50' : 'hover:bg-slate-50/70'
              }`}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Completed
              </div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
                {completedCount}
              </div>
              <div className="mt-0.5 text-xs text-slate-500">Finished &amp; settled tasks</div>
            </button>

            <button
              type="button"
              onClick={() =>
                setOutcomeFilter((prev) => (prev === 'CANCELLED' ? 'ALL' : 'CANCELLED'))
              }
              className={`px-5 py-4 text-left transition-colors ${
                outcomeFilter === 'CANCELLED' ? 'bg-rose-50/50' : 'hover:bg-slate-50/70'
              }`}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Cancelled
              </div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-rose-700">
                {cancelledCount}
              </div>
              <div className="mt-0.5 text-xs text-slate-500">Cancelled or expired records</div>
            </button>

            <button
              type="button"
              onClick={() =>
                setOutcomeFilter((prev) => (prev === 'TRANSFERRED' ? 'ALL' : 'TRANSFERRED'))
              }
              className={`px-5 py-4 text-left transition-colors ${
                outcomeFilter === 'TRANSFERRED' ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'
              }`}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Transferred
              </div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-blue-700">
                {transferredCount}
              </div>
              <div className="mt-0.5 text-xs text-slate-500">Handed off to another user</div>
            </button>

            <div className="px-5 py-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Earned Points
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900">
                <Coins className="w-5 h-5 text-blue-600 shrink-0" />
                <span>{Math.max(totalBalance, totalEarnedFromTasks).toLocaleString()}</span>
              </div>
              <div className="mt-0.5 text-xs text-slate-500">Total credited balance</div>
            </div>
          </div>
        </div>

        {/* Search & Outcome Filter Toolbar */}
        {historyRecords.length > 0 && (
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search history by task, user, transfer note, or activity..."
                className="w-full min-h-[40px] pl-10 pr-9 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex items-center p-1 rounded-xl bg-slate-200/60 border border-slate-200/80 self-start lg:self-auto overflow-x-auto max-w-full">
              {(
                [
                  { id: 'ALL', label: `All (${historyRecords.length})` },
                  { id: 'COMPLETED', label: `Completed (${completedCount})` },
                  { id: 'CANCELLED', label: `Cancelled (${cancelledCount})` },
                  { id: 'TRANSFERRED', label: `Transferred (${transferredCount})` },
                  { id: 'TRANSFER_ACTIVITY', label: 'Transfer Activity' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setOutcomeFilter(opt.id)}
                  className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                    outcomeFilter === opt.id
                      ? 'bg-white text-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* History Records */}
        {historyRecords.length === 0 ? (
          <div className="bg-white border border-slate-200/80 rounded-2xl p-10 text-center shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <History className="w-8 h-8 text-slate-400 mx-auto" />
            <h3 className="mt-3 text-base font-semibold text-slate-900">
              No completed, cancelled, or transfer activity yet
            </h3>
            <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
              Active tasks stay on your Dashboard. Completed, cancelled, and creator-visible transfer activity appear here with their full timeline.
            </p>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="bg-white border border-slate-200/80 rounded-2xl p-8 text-center shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <p className="text-sm font-medium text-slate-700">
              No history records match your current filter.
            </p>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setOutcomeFilter('ALL');
                }}
                className="mt-3 min-h-[36px] px-3.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-blue-600 hover:bg-blue-50"
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {filteredRecords.map((rec) => {
              const t = rec.task;
              const timeline = buildTaskTimeline(t);
              const isExpanded = Boolean(expandedIds[t.id]);
              const credited = creditedByTaskId.get(t.id);
              const refTimestamp =
                rec.category === 'TRANSFERRED' && rec.transferStep
                  ? rec.transferStep.created_at
                  : t.updated_at;
              const dueDelta = formatDueDelta(t.completion_deadline, refTimestamp);

              let transferTarget: string | null = null;
              if (rec.transferStep) {
                if (rec.transferStep.to_user_name || rec.transferStep.to_user_id) {
                  transferTarget = `${rec.transferStep.to_user_name || rec.transferStep.to_user_id}${
                    rec.transferStep.to_user_code ? ` (@${rec.transferStep.to_user_code})` : ''
                  }`;
                } else {
                  const groupName = rec.transferStep.note?.match(/^Transferred to group "([^"]+)"/)?.[1];
                  transferTarget = groupName ? `group ${groupName}` : null;
                }
              }

              return (
                <div
                  key={t.id}
                  className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden"
                >
                  {/* Outcome & Due Summary Strip */}
                  <div className="px-4 sm:px-5 py-3 bg-slate-50/80 border-b border-slate-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                      {rec.category === 'COMPLETED' && (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Completed</span>
                        </span>
                      )}
                      {rec.category === 'CANCELLED' && (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700">
                          <XCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>{STATUS_LABELS[t.status] || 'Cancelled'}</span>
                        </span>
                      )}
                      {rec.category === 'TRANSFERRED' && (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700">
                          <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
                          <span>Transferred to {transferTarget || 'another user'}</span>
                        </span>
                      )}
                      {rec.category === 'TRANSFER_ACTIVITY' && rec.transferStep && (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700">
                          <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
                          <span>{TRANSFER_ACTION_LABELS[rec.transferStep.action_type]}</span>
                        </span>
                      )}

                      {rec.isTransferred && rec.category !== 'TRANSFERRED' && transferTarget && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-blue-700 font-medium">
                            Transferred → {transferTarget}
                          </span>
                        </>
                      )}

                      {rec.category === 'TRANSFERRED' && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-slate-600">
                            Current status:{' '}
                            <strong className="text-slate-800">
                              {STATUS_LABELS[t.status] || t.status}
                            </strong>
                          </span>
                        </>
                      )}

                      {rec.category === 'COMPLETED' && (t.completed_by_name || t.assignee_name) && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-slate-600">
                            By{' '}
                            <strong className="text-slate-800">
                              {t.completed_by_name || t.assignee_name}
                            </strong>
                          </span>
                        </>
                      )}

                      {typeof credited === 'number' && credited > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                            +{credited.toLocaleString()} pts earned
                          </span>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0">
                      <span className="inline-flex items-center gap-1 text-slate-600">
                        <CalendarClock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>Due:</span>
                        <strong className="font-mono font-medium text-slate-800 tabular-nums">
                          {formatTaskDeadline(t.completion_deadline)}
                        </strong>
                      </span>
                      <span className={`font-medium ${dueDelta.tone}`}>({dueDelta.label})</span>
                    </div>
                  </div>

                  {/* Full Horizontal Task Box */}
                  <div className="[&>article]:border-0 [&>article]:rounded-none [&>article]:shadow-none">
                    <HorizontalTaskBox
                      task={t}
                      activeUser={activeUser}
                      groups={groups}
                      api={api}
                      maxPoints={maxPoints}
                      creditedPoints={credited}
                      onSelectTask={onSelectTask}
                      onOpenTaskChat={onOpenTaskChat}
                      onRefresh={onRefresh}
                      onToast={onToast}
                    />
                  </div>

                  {/* Activity & Due Detail Footer + Expandable Chronological Log */}
                  <div className="border-t border-slate-100 bg-slate-50/50">
                    <button
                      type="button"
                      onClick={() => toggleExpanded(t.id)}
                      className="w-full px-4 sm:px-5 py-2.5 flex items-center justify-between gap-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100/70 transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">
                          Activity &amp; Due Details ({timeline.length}{' '}
                          {timeline.length === 1 ? 'event' : 'events'})
                        </span>
                        {rec.transferStep?.note && (
                          <span className="hidden md:inline font-normal text-slate-500 truncate">
                            · Transfer note: &ldquo;{rec.transferStep.note}&rdquo;
                          </span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1 text-blue-600 shrink-0 whitespace-nowrap">
                        <span>{isExpanded ? 'Hide Activity' : 'View Activity'}</span>
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </span>
                    </button>

                    {isExpanded && (
                      <div className="px-4 sm:px-5 pb-4 pt-2 border-t border-slate-200/70 space-y-4 bg-white">
                        {/* Due & Ownership Metadata Grid */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 text-xs">
                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                              Created
                            </div>
                            <div className="mt-0.5 font-mono text-slate-800 tabular-nums">
                              {formatDateTime(t.created_at)}
                            </div>
                            <div className="text-slate-500 truncate">
                              By {t.creator_name || t.creator_id}
                            </div>
                          </div>

                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                              Completion Due
                            </div>
                            <div className="mt-0.5 font-mono text-slate-800 tabular-nums">
                              {formatTaskDeadline(t.completion_deadline)}
                            </div>
                            <div className={`font-medium ${dueDelta.tone}`}>{dueDelta.label}</div>
                          </div>

                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                              {rec.category === 'TRANSFERRED' || rec.category === 'TRANSFER_ACTIVITY'
                                ? 'Transferred On'
                                : rec.category === 'COMPLETED'
                                ? 'Completed On'
                                : 'Closed On'}
                            </div>
                            <div className="mt-0.5 font-mono text-slate-800 tabular-nums">
                              {formatDateTime(refTimestamp)}
                            </div>
                            <div className="text-slate-500 truncate">
                              {rec.category === 'TRANSFERRED' && transferTarget
                                ? `To ${transferTarget}`
                                : rec.category === 'TRANSFER_ACTIVITY' && transferTarget
                                ? `Target: ${transferTarget}`
                                : t.assignee_name
                                ? `Holder: ${t.assignee_name}`
                                : 'Unassigned'}
                            </div>
                          </div>

                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                              Points Detail
                            </div>
                            <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                              {(credited ?? t.current_points).toLocaleString()} pts
                            </div>
                            <div className="text-slate-500">
                              Base {t.base_points.toLocaleString()} pts
                            </div>
                          </div>
                        </div>

                        {/* Transfer Chain Summary if any transfer happened */}
                        {(t.transfer_path || []).length > 0 && (
                          <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-semibold text-slate-700">Ownership Path:</span>
                            <span className="font-mono text-slate-800">
                              @{t.creator_user_code || t.creator_id}
                              {(t.transfer_path || [])
                                .filter(
                                  (s) =>
                                    s.action_type === 'ACCEPTED' ||
                                    s.action_type === 'TRANSFER_ACCEPTED'
                                )
                                .map((s) => ` → @${s.to_user_code || s.to_user_id}`)
                                .join('')}
                            </span>
                          </div>
                        )}

                        {/* Chronological Activity Timeline */}
                        <div className="space-y-2.5">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                            Chronological Activity Log
                          </div>
                          <ol className="relative border-l border-slate-200 ml-2 pl-4 space-y-3">
                            {timeline.map((ev) => (
                              <li key={ev.id} className="relative text-xs">
                                <span
                                  className={`absolute -left-[21px] top-1.5 w-2 h-2 rounded-full ring-2 ring-white ${DOT_TONES[ev.tone]}`}
                                />
                                <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                    <span className="font-semibold text-slate-900">{ev.label}</span>
                                    {ev.actor && (
                                      <span className="text-slate-500">· {ev.actor}</span>
                                    )}
                                  </div>
                                  <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                                    {formatDateTime(ev.createdAt)}
                                  </span>
                                </div>
                                {ev.summary && (
                                  <p className="mt-0.5 text-slate-600 leading-relaxed">
                                    {ev.summary}
                                  </p>
                                )}
                              </li>
                            ))}
                          </ol>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);

TaskHistoryView.displayName = 'TaskHistoryView';
