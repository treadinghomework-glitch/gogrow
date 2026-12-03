import React, { useMemo, useState } from 'react';
import { Coins, Plus, Search, Trash2, User, X } from 'lucide-react';
import { GroupDTO, TaskDTO, UserProfile } from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { HorizontalTaskBox } from './HorizontalTaskBox';

interface DashboardTasksViewProps {
  tasks: TaskDTO[];
  groups: GroupDTO[];
  activeUser: UserProfile;
  reducedMotion: boolean;
  blinkingEnabled: boolean;
  recentlyRewardedTaskIds: Record<string, number>;
  api: ApiClient;
  onSelectTask: (task: TaskDTO) => void;
  onRepublishTask?: (task: TaskDTO) => void;
  onOpenCreator: () => void;
  onOpenProfile: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

const MY_WORKING_STATUSES = new Set([
  'ACCEPTED',
  'IN_PROGRESS',
  'PAUSED',
  'BLOCKED',
  'REOPENED',
  'SUBMITTED',
]);

const CLOSED_TASK_STATUSES = new Set(['COMPLETED', 'CANCELLED', 'ARCHIVED', 'EXPIRED']);

type StatusQuickFilter = 'ALL' | 'ACTION_NEEDED' | 'PENDING' | 'IN_PROGRESS' | 'PAUSED' | 'SUBMITTED';

export const MarketplaceAndTasksView: React.FC<DashboardTasksViewProps> = React.memo(
  ({
    tasks,
    groups,
    activeUser,
    reducedMotion,
    blinkingEnabled,
    recentlyRewardedTaskIds,
    api,
    onSelectTask,
    onRepublishTask,
    onOpenCreator,
    onOpenProfile,
    onRefresh,
    onToast,
  }) => {
    const [busy, setBusy] = useState(false);
    const [deletingTask, setDeletingTask] = useState<TaskDTO | null>(null);
    const [scopeFilter, setScopeFilter] = useState<'ALL' | 'INDIVIDUAL' | 'GROUP'>('ALL');
    const [statusFilter, setStatusFilter] = useState<StatusQuickFilter>('ALL');
    const [searchQuery, setSearchQuery] = useState('');

    const isTaskActionNeeded = (t: TaskDTO) => {
      const hasPendingReq = (t.modify_requests || []).some((mr) => mr.status === 'PENDING');
      const isIncomingTransfer = t.pending_transfer_to_id === activeUser.id;
      const isCreatorReview = t.status === 'SUBMITTED' && t.creator_id === activeUser.id;
      const isTransferPermReq =
        t.creator_id === activeUser.id && t.transfer_permission_status === 'REQUESTED';
      const isOverdue =
        Boolean(t.completion_deadline) &&
        !['COMPLETED', 'CANCELLED'].includes(t.status) &&
        new Date(t.completion_deadline!).getTime() < Date.now();
      return (
        hasPendingReq ||
        isIncomingTransfer ||
        isCreatorReview ||
        isTransferPermReq ||
        isOverdue ||
        Boolean(t.has_critical_alert)
      );
    };

    // Dashboard displays ONLY active working or pending tasks.
    // Completed, cancelled, archived, expired, or tasks transferred away by the logged-in user live in History.
    const activeDashboardTasks = useMemo(() => {
      return tasks.filter((t) => {
        if (CLOSED_TASK_STATUSES.has(t.status)) return false;

        const transferredAwayByMe = (t.transfer_path || []).some(
          (step) =>
            step.action_type === 'TRANSFER_ACCEPTED' &&
            step.from_user_id === activeUser.id &&
            step.to_user_id !== activeUser.id
        );

        if (
          transferredAwayByMe &&
          t.assignee_id !== activeUser.id &&
          t.pending_transfer_to_id !== activeUser.id
        ) {
          // Keep visible only if logged-in user is the creator and must review a submission
          const creatorNeedsToReview = t.creator_id === activeUser.id && t.status === 'SUBMITTED';
          if (!creatorNeedsToReview) return false;
        }

        return true;
      });
    }, [tasks, activeUser.id]);

    const { individualCount, groupCount, actionNeededCount, totalUpper, totalMine } = useMemo(() => {
      let ind = 0;
      let grp = 0;
      let action = 0;
      let upperCount = 0;
      let mineCount = 0;
      for (const t of activeDashboardTasks) {
        if (t.task_type === 'INDIVIDUAL') ind++;
        if (t.task_type === 'GROUP') grp++;
        if (isTaskActionNeeded(t)) action++;
        if (t.assignee_id === activeUser.id && MY_WORKING_STATUSES.has(t.status)) {
          mineCount++;
        } else {
          upperCount++;
        }
      }
      return {
        individualCount: ind,
        groupCount: grp,
        actionNeededCount: action,
        totalUpper: upperCount,
        totalMine: mineCount,
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeDashboardTasks, activeUser.id]);

    const visibleTasks = useMemo(() => {
      const q = searchQuery.trim().toLowerCase();
      return activeDashboardTasks.filter((t) => {
        if (scopeFilter === 'INDIVIDUAL' && t.task_type !== 'INDIVIDUAL') return false;
        if (scopeFilter === 'GROUP' && t.task_type !== 'GROUP') return false;
        if (statusFilter === 'ACTION_NEEDED' && !isTaskActionNeeded(t)) return false;
        if (
          statusFilter === 'PENDING' &&
          !['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED'].includes(t.status) &&
          t.pending_transfer_to_id !== activeUser.id
        ) {
          return false;
        }
        if (statusFilter === 'IN_PROGRESS' && !['ACCEPTED', 'IN_PROGRESS', 'REOPENED'].includes(t.status)) {
          return false;
        }
        if (statusFilter === 'PAUSED' && !['PAUSED', 'BLOCKED'].includes(t.status)) {
          return false;
        }
        if (statusFilter === 'SUBMITTED' && t.status !== 'SUBMITTED') return false;
        if (q) {
          const hay = `${t.title} ${t.description || ''} ${t.group_name || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeDashboardTasks, scopeFilter, statusFilter, searchQuery, activeUser.id]);

    // Split Dashboard into 2 clear zones separated by a single horizontal dividing line:
    // Top: Active/Pending Group & Individual tasks
    // Bottom: My Working Tasks (Accepted / Allotted directly to logged-in profile for live status updates)
    const { groupAndIndividualTasks, myWorkingTasks } = useMemo(() => {
      const upper: TaskDTO[] = [];
      const mine: TaskDTO[] = [];
      for (const t of visibleTasks) {
        if (t.assignee_id === activeUser.id && MY_WORKING_STATUSES.has(t.status)) {
          mine.push(t);
        } else {
          upper.push(t);
        }
      }
      return { groupAndIndividualTasks: upper, myWorkingTasks: mine };
    }, [visibleTasks, activeUser.id]);

    const maxPoints = useMemo(
      () => activeDashboardTasks.reduce((max, t) => Math.max(max, t.current_points, t.base_points), 500),
      [activeDashboardTasks]
    );

    const hasActiveFilters =
      scopeFilter !== 'ALL' || statusFilter !== 'ALL' || searchQuery.trim().length > 0;

    const clearFilters = () => {
      setScopeFilter('ALL');
      setStatusFilter('ALL');
      setSearchQuery('');
    };

    const handleDeleteTask = async () => {
      if (!deletingTask) return;
      setBusy(true);
      try {
        await api.request(`/tasks/${deletingTask.id}`, { method: 'DELETE' });
        onToast(`Deleted "${deletingTask.title}"`);
        setDeletingTask(null);
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to delete task', true);
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="space-y-6">
        {/* Clean Workspace Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-[26px] font-display font-bold text-slate-950 tracking-tight">
              Dashboard
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              Active working and pending tasks only — completed, cancelled, and transferred tasks are archived in History.
            </p>
          </div>
          <div className="flex items-center gap-2.5 self-start sm:self-auto shrink-0">
            <button
              type="button"
              onClick={onOpenProfile}
              className="min-h-[42px] px-3.5 py-2 rounded-lg border border-slate-200/90 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 hover:border-slate-300 shadow-[0_1px_2px_rgba(15,23,42,0.03)] inline-flex items-center gap-2 whitespace-nowrap"
            >
              <span className="w-6 h-6 rounded-md bg-slate-900 text-white text-[11px] font-bold inline-flex items-center justify-center shrink-0">
                {activeUser.avatar_initials}
              </span>
              <span className="truncate max-w-[120px]">{activeUser.name}</span>
              <span className="font-mono text-[11px] text-blue-700 hidden sm:inline">
                @{activeUser.user_code}
              </span>
            </button>
          </div>
        </div>

        {/* Single-Surface Hairline-Divided Summary Strip */}
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-100 overflow-hidden">
          <div className="px-5 py-4">
            <div className="text-xs font-medium text-slate-500">Group &amp; Individual Queue</div>
            <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-slate-950">
              {totalUpper}
            </div>
          </div>

          <div className="px-5 py-4">
            <div className="text-xs font-medium text-slate-500">My Working Tasks</div>
            <div className="mt-1 text-2xl font-display font-bold font-mono tabular-nums text-blue-700">
              {totalMine}
            </div>
          </div>

          <button
            type="button"
            onClick={() =>
              setStatusFilter((prev) => (prev === 'ACTION_NEEDED' ? 'ALL' : 'ACTION_NEEDED'))
            }
            className={`px-5 py-4 text-left transition-colors ${
              statusFilter === 'ACTION_NEEDED'
                ? 'bg-amber-50/70'
                : 'hover:bg-slate-50/70'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
              <span>Needs Attention</span>
              {actionNeededCount > 0 && (
                <span className="text-[11px] font-semibold text-amber-700">
                  {statusFilter === 'ACTION_NEEDED' ? 'Filtering' : 'Click to filter'}
                </span>
              )}
            </div>
            <div
              className={`mt-1 text-2xl font-display font-bold font-mono tabular-nums ${
                actionNeededCount > 0 ? 'text-amber-700' : 'text-slate-950'
              }`}
            >
              {actionNeededCount}
            </div>
          </button>

          <button
            type="button"
            onClick={onOpenProfile}
            className="px-5 py-4 text-left hover:bg-slate-50/70 transition-colors"
          >
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
              <span>Points Balance</span>
              <span className="text-[11px] font-semibold text-blue-600">Rewards →</span>
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-2xl font-display font-bold font-mono tabular-nums text-slate-950">
              <Coins className="w-5 h-5 text-blue-600 shrink-0" />
              <span>{activeUser.points_balance.toLocaleString()}</span>
            </div>
          </button>
        </div>

        {/* Clean Search & Filter Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Scope Segmented Control */}
            <div className="inline-flex items-center gap-1 p-1 bg-slate-200/60 rounded-xl">
              {(
                [
                  { id: 'ALL', label: `All (${activeDashboardTasks.length})` },
                  { id: 'INDIVIDUAL', label: `Individual (${individualCount})` },
                  { id: 'GROUP', label: `Group (${groupCount})` },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setScopeFilter(opt.id)}
                  className={`min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    scopeFilter === opt.id
                      ? 'bg-white text-slate-950 shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Quick Status Filter */}
            <select
              aria-label="Filter tasks by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusQuickFilter)}
              className="min-h-[42px] px-3 rounded-xl border border-slate-200/90 bg-white text-xs font-semibold text-slate-700 hover:border-slate-300 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
            >
              <option value="ALL">All Active &amp; Pending</option>
              <option value="ACTION_NEEDED">Needs Attention ({actionNeededCount})</option>
              <option value="PENDING">Pending / Open</option>
              <option value="IN_PROGRESS">Active / In Progress</option>
              <option value="PAUSED">Paused / Blocked</option>
              <option value="SUBMITTED">Submitted for Review</option>
            </select>
          </div>

          {/* Search Input */}
          <div className="relative w-full lg:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tasks or groups..."
              className="w-full min-h-[42px] pl-10 pr-9 rounded-xl border border-slate-200/90 bg-white text-sm text-slate-900 placeholder:text-slate-400 shadow-[0_1px_2px_rgba(15,23,42,0.03)] focus:border-blue-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear task search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Registered Groups Metadata Line */}
        {groups.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              Your groups:{' '}
              <span className="font-medium text-slate-700">
                {groups.map((g) => g.name).join(' · ')}
              </span>
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="text-xs font-semibold text-blue-600 hover:text-blue-700"
              >
                Reset filters
              </button>
            )}
          </div>
        )}

        {/* UPPER SECTION: Tasks Given to Groups & Individuals */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-display font-bold text-slate-900">
              Group &amp; Individual Tasks{' '}
              <span className="font-mono font-semibold text-slate-400 tabular-nums">
                {groupAndIndividualTasks.length}
              </span>
            </h2>
            <span className="text-xs text-slate-500">
              Tasks assigned to your groups, sent to others, or open to accept
            </span>
          </div>

          {groupAndIndividualTasks.length === 0 ? (
            <div className="bg-white border border-slate-200/80 rounded-2xl px-6 py-8 text-center space-y-2.5">
              <p className="text-sm font-medium text-slate-700">
                {hasActiveFilters
                  ? 'No group or individual tasks match your current filters.'
                  : 'No group or individual tasks waiting above.'}
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                {hasActiveFilters ? (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Clear Filters
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenCreator}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Create Task
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {groupAndIndividualTasks.map((t) => (
                <HorizontalTaskBox
                  key={t.id}
                  task={t}
                  activeUser={activeUser}
                  groups={groups}
                  api={api}
                  maxPoints={maxPoints}
                  rewardFlashUntilMs={recentlyRewardedTaskIds[t.id]}
                  reducedMotion={reducedMotion}
                  blinkingEnabled={blinkingEnabled}
                  onSelectTask={onSelectTask}
                  onRepublishTask={onRepublishTask || onSelectTask}
                  onDeleteTask={(taskToDelete) => setDeletingTask(taskToDelete)}
                  onRefresh={onRefresh}
                  onToast={onToast}
                />
              ))}
            </div>
          )}
        </section>

        {/* SINGLE DIVIDING LINE separating Group & Individual Tasks from Logged-In Profile's Accepted / Allotted Tasks */}
        <hr className="border-0 border-t border-slate-300/90 my-6" />

        {/* LOWER SECTION: My Working Tasks (Accepted / Allotted to Logged-In Profile) */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-display font-bold text-slate-900">
              My Working Tasks — Accepted / Allotted{' '}
              <span className="font-normal text-slate-500">({activeUser.name})</span>{' '}
              <span className="font-mono font-semibold text-blue-600 tabular-nums">
                {myWorkingTasks.length}
              </span>
            </h2>
            <span className="text-xs text-slate-500">
              Update status, complete steps, add notes, or chat directly on each task
            </span>
          </div>

          {myWorkingTasks.length === 0 ? (
            <div className="bg-white border border-slate-200/80 rounded-2xl px-6 py-8 text-center space-y-2">
              <User className="w-6 h-6 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-700">
                {hasActiveFilters
                  ? 'No working tasks match your current filters.'
                  : 'No accepted or allotted tasks in your working queue yet.'}
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Accept a task above or receive a direct fixed assignment to start tracking progress here.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {myWorkingTasks.map((t) => (
                <HorizontalTaskBox
                  key={t.id}
                  task={t}
                  activeUser={activeUser}
                  groups={groups}
                  api={api}
                  maxPoints={maxPoints}
                  rewardFlashUntilMs={recentlyRewardedTaskIds[t.id]}
                  reducedMotion={reducedMotion}
                  blinkingEnabled={blinkingEnabled}
                  onSelectTask={onSelectTask}
                  onRepublishTask={onRepublishTask || onSelectTask}
                  onDeleteTask={(taskToDelete) => setDeletingTask(taskToDelete)}
                  onRefresh={onRefresh}
                  onToast={onToast}
                />
              ))}
            </div>
          )}
        </section>

        {/* Delete Task Confirmation Popup */}
        {deletingTask && (
          <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-display font-bold text-slate-900">Delete Task</h3>
                  <p className="text-xs text-slate-500">
                    This permanently removes the task and its alerts.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDeletingTask(null)}
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
                  aria-label="Close delete confirmation"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200/80 text-sm text-red-900">
                  Are you sure you want to delete{' '}
                  <strong className="font-semibold">"{deletingTask.title}"</strong>?
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDeletingTask(null)}
                    className="min-h-[42px] px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleDeleteTask}
                    className="min-h-[42px] px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Trash2 className="w-4 h-4" />
                    Confirm Delete
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
);

MarketplaceAndTasksView.displayName = 'MarketplaceAndTasksView';
