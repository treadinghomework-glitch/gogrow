import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Coins,
  Plus,
  Search,
  Send,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { GroupDTO, TaskDTO, UserLookupResultDTO, UserProfile } from '../shared/types';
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
  onOpenTaskChat: (task: TaskDTO) => void;
  onRepublishTask?: (task: TaskDTO) => void;
  onOpenCreator: () => void;
  onOpenProfile: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

const MY_WORKING_STATUSES = new Set([
  'ASSIGNED',
  'ACCEPTED',
  'IN_PROGRESS',
  'PAUSED',
  'BLOCKED',
  'REOPENED',
  'SUBMITTED',
]);

const CLOSED_TASK_STATUSES = new Set(['COMPLETED', 'CANCELLED', 'ARCHIVED', 'EXPIRED']);

type StatusQuickFilter = 'ALL' | 'ACTION_NEEDED' | 'PENDING' | 'IN_PROGRESS' | 'SUBMITTED';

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
    onOpenTaskChat,
    onRepublishTask,
    onOpenCreator,
    onOpenProfile,
    onRefresh,
    onToast,
  }) => {
    const [busy, setBusy] = useState(false);
    const [dashboardDetailsOpen, setDashboardDetailsOpen] = useState(false);
    const [deletingTask, setDeletingTask] = useState<TaskDTO | null>(null);
    const [scopeFilter, setScopeFilter] = useState<'ALL' | 'INDIVIDUAL' | 'GROUP'>('ALL');
    const [statusFilter, setStatusFilter] = useState<StatusQuickFilter>('ALL');
    const [searchQuery, setSearchQuery] = useState('');
    const [userSuggestions, setUserSuggestions] = useState<UserLookupResultDTO[]>([]);
    const [searchingUsers, setSearchingUsers] = useState(false);
    const [busyConnectionUserId, setBusyConnectionUserId] = useState<string | null>(null);

    useEffect(() => {
      const query = searchQuery.trim();
      if (query.length < 2) {
        setUserSuggestions([]);
        setSearchingUsers(false);
        return;
      }

      let cancelled = false;
      const timer = setTimeout(async () => {
        setSearchingUsers(true);
        try {
          const result = await api.request<{ users: UserLookupResultDTO[] }>(
            `/users/lookup?q=${encodeURIComponent(query)}`
          );
          if (!cancelled) setUserSuggestions(result.users);
        } catch (err) {
          if (!cancelled) {
            setUserSuggestions([]);
            onToast(err instanceof Error ? err.message : 'Unable to search users', true);
          }
        } finally {
          if (!cancelled) setSearchingUsers(false);
        }
      }, 220);

      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [searchQuery, api, onToast]);

    const isTaskActionNeeded = (t: TaskDTO) => {
      const hasPendingReq = (t.modify_requests || []).some((mr) => mr.status === 'PENDING');
      const isIncomingTransfer = t.pending_transfer_to_id === activeUser.id;
      const isCreatorReview = t.status === 'SUBMITTED' && t.creator_id === activeUser.id;
      const isOverdue =
        Boolean(t.completion_deadline) &&
        !['SUBMITTED', 'COMPLETED', 'CANCELLED'].includes(t.status) &&
        new Date(t.completion_deadline!).getTime() < Date.now();
      return (
        hasPendingReq ||
        isIncomingTransfer ||
        isCreatorReview ||
        isOverdue ||
        Boolean(t.has_critical_alert)
      );
    };

    const groupIds = useMemo(() => new Set(groups.map((group) => group.id)), [groups]);
    const isMyWorkingTask = (task: TaskDTO) =>
      MY_WORKING_STATUSES.has(task.status) &&
      (task.assignee_id === activeUser.id ||
        (task.task_type === 'GROUP' &&
          task.creator_id !== activeUser.id &&
          task.group_id !== null && groupIds.has(task.group_id)));

    // Dashboard displays ONLY active working or pending tasks.
    // Closed tasks and transferred-away tasks without an ongoing group role live in History.
    const activeDashboardTasks = useMemo(() => {
      return tasks.filter((t) => {
        if (CLOSED_TASK_STATUSES.has(t.status)) return false;
        if (t.creator_id === activeUser.id) return true;
        if (t.task_type === 'GROUP' && t.group_id !== null && groupIds.has(t.group_id)) return true;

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
          return false;
        }

        return true;
      });
    }, [tasks, groupIds, activeUser.id]);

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
        if (isMyWorkingTask(t)) {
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
    }, [activeDashboardTasks, activeUser.id, groupIds]);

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
        if (statusFilter === 'SUBMITTED' && t.status !== 'SUBMITTED') return false;
        if (q) {
          const hay = [
            t.id,
            t.title,
            t.description,
            t.group_name,
            t.creator_name,
            t.creator_user_code,
            t.assignee_name,
            t.assignee_user_code,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeDashboardTasks, scopeFilter, statusFilter, searchQuery, activeUser.id]);

    // Split Dashboard into 2 clear zones separated by a single horizontal dividing line:
    // Top: Tasks assigned by the user and other open or pending tasks.
    // Bottom: Tasks assigned to the logged-in profile, including pending acceptance.
    const { groupAndIndividualTasks, myWorkingTasks } = useMemo(() => {
      const upper: TaskDTO[] = [];
      const mine: TaskDTO[] = [];
      for (const t of visibleTasks) {
        if (isMyWorkingTask(t)) {
          mine.push(t);
        } else {
          upper.push(t);
        }
      }
      return { groupAndIndividualTasks: upper, myWorkingTasks: mine };
    }, [visibleTasks, activeUser.id, groupIds]);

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
      setUserSuggestions([]);
    };

    const handleConnectionAction = async (
      user: UserLookupResultDTO,
      action: 'request' | 'accept' | 'reject'
    ) => {
      setBusyConnectionUserId(user.id);
      try {
        if (action === 'request') {
          await api.request('/connections/request', {
            method: 'POST',
            body: JSON.stringify({ targetUserId: user.user_code }),
          });
          onToast(`Add User request sent to @${user.user_code}`);
        } else if (user.connection_id) {
          await api.request(`/connections/${user.connection_id}/respond`, {
            method: 'POST',
            body: JSON.stringify({ action: action === 'accept' ? 'ACCEPT' : 'REJECT' }),
          });
          onToast(action === 'accept' ? `${user.name} added to your connections` : 'Request rejected');
        }
        const result = await api.request<{ users: UserLookupResultDTO[] }>(
          `/users/lookup?q=${encodeURIComponent(searchQuery.trim())}`
        );
        setUserSuggestions(result.users);
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to update connection request', true);
      } finally {
        setBusyConnectionUserId(null);
      }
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
      <div className="space-y-4">
        <div className="dashboard-summary overflow-hidden rounded-2xl border border-slate-200/80">
          <h1 className="text-xl sm:text-2xl font-display font-bold text-slate-950 tracking-tight">
            <button
              type="button"
              onClick={() => setDashboardDetailsOpen((open) => !open)}
              aria-expanded={dashboardDetailsOpen}
              aria-controls="dashboard-details"
              className="flex w-full min-h-[48px] items-center justify-between gap-3 px-4 py-3 text-left hover:bg-white/50 sm:px-5"
            >
              <span>Dashboard</span>
              <ChevronDown
                className={`h-5 w-5 shrink-0 transition-transform ${dashboardDetailsOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
          </h1>
          <div id="dashboard-details" hidden={!dashboardDetailsOpen}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-y border-slate-200/80 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <p className="text-sm leading-snug text-slate-600">
                  Active working and pending tasks only — closed tasks and past transfers are available in History.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenProfile}
                className="self-start sm:self-auto shrink-0 min-h-[42px] px-3.5 py-2 rounded-lg border border-slate-200/90 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 hover:border-slate-300 shadow-[0_1px_2px_rgba(15,23,42,0.03)] inline-flex items-center gap-2 whitespace-nowrap"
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

            <div className="grid grid-cols-2 lg:grid-cols-4">
              <div className="border-b border-r border-slate-200/80 px-4 py-3 lg:border-b-0 sm:px-5">
                <div className="text-xs font-medium text-slate-500">Assigned by me</div>
                <div className="mt-0.5 text-xl font-display font-bold font-mono tabular-nums text-slate-950">
                  {totalUpper}
                </div>
              </div>

              <div className="border-b border-slate-200/80 px-4 py-3 lg:border-b-0 lg:border-r sm:px-5">
                <div className="text-xs font-medium text-slate-500">My Tasks</div>
                <div className="mt-0.5 text-xl font-display font-bold font-mono tabular-nums text-emerald-700">
                  {totalMine}
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  setStatusFilter((prev) => (prev === 'ACTION_NEEDED' ? 'ALL' : 'ACTION_NEEDED'))
                }
                aria-pressed={statusFilter === 'ACTION_NEEDED'}
                className={`border-r border-slate-200/80 px-4 py-3 text-left transition-colors sm:px-5 ${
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
                  className={`mt-0.5 text-xl font-display font-bold font-mono tabular-nums ${
                    actionNeededCount > 0 ? 'text-amber-700' : 'text-slate-950'
                  }`}
                >
                  {actionNeededCount}
                </div>
              </button>

              <button
                type="button"
                onClick={onOpenProfile}
                className="px-4 py-3 text-left hover:bg-slate-50/70 transition-colors sm:px-5"
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
                  <span>Points Balance</span>
                  <span className="text-[11px] font-semibold text-blue-600">Rewards →</span>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-xl font-display font-bold font-mono tabular-nums text-slate-950">
                  <Coins className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>{activeUser.points_balance.toLocaleString()}</span>
                </div>
              </button>
            </div>
          </div>
        </div>

        {/* Clean Search & Filter Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {/* Scope Segmented Control */}
            <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/60 rounded-xl">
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
              <option value="SUBMITTED">Awaiting Review</option>
            </select>
          </div>

          {/* Search Input */}
          <div className="relative w-full lg:min-w-[220px] lg:max-w-sm lg:flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tasks, groups, or people by ID..."
              aria-label="Search tasks, groups, or people by ID"
              aria-expanded={searchQuery.trim().length >= 2}
              aria-controls="dashboard-search-suggestions"
              autoComplete="off"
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
            {searchQuery.trim().length >= 2 && (
              <div
                id="dashboard-search-suggestions"
                className="absolute left-0 right-0 top-full z-30 mt-2 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-[0_12px_30px_rgba(15,23,42,0.16)]"
              >
                <div className="border-b border-slate-100 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  People in your workspace
                </div>
                {searchingUsers ? (
                  <p className="px-3.5 py-3 text-xs text-slate-500">Searching people...</p>
                ) : userSuggestions.length === 0 ? (
                  <p className="px-3.5 py-3 text-xs text-slate-500">
                    No matching people. Task and group results are filtered below.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {userSuggestions.map((person) => (
                      <div
                        key={person.id}
                        className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[11px] font-bold text-slate-700">
                            {person.avatar_initials}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-slate-900">
                              {person.name}
                            </div>
                            <div className="truncate text-[11px] text-slate-500">
                              <span className="font-mono text-blue-700">@{person.user_code}</span>
                            </div>
                          </div>
                        </div>
                        {person.connection_status === 'ACCEPTED' ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Connected
                          </span>
                        ) : person.connection_status === 'PENDING_OUTGOING' ? (
                          <span className="shrink-0 text-xs font-semibold text-amber-700">
                            Request pending
                          </span>
                        ) : person.connection_status === 'PENDING_INCOMING' ? (
                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              disabled={busyConnectionUserId === person.id}
                              onClick={() => void handleConnectionAction(person, 'accept')}
                              className="min-h-[34px] rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              Accept Request
                            </button>
                            <button
                              type="button"
                              disabled={busyConnectionUserId === person.id}
                              onClick={() => void handleConnectionAction(person, 'reject')}
                              className="min-h-[34px] rounded-lg border border-slate-300 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Reject
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busyConnectionUserId === person.id}
                            onClick={() => void handleConnectionAction(person, 'request')}
                            className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-2.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            <Send className="h-3.5 w-3.5" />
                            {busyConnectionUserId === person.id ? 'Sending...' : 'Send Add Request'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Registered Groups Metadata Line */}
        {groups.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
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
        <section className="space-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="text-sm font-display font-bold text-slate-900">
              Assigned by me{' '}
              <span className="font-mono font-semibold text-slate-400 tabular-nums">
                {groupAndIndividualTasks.length}
              </span>
            </h2>
            <span className="text-xs text-slate-500">
              Tasks assigned to your groups or sent to others
            </span>
          </div>

          {groupAndIndividualTasks.length === 0 ? (
            <div className="bg-white border border-slate-200/80 rounded-xl px-4 py-5 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700">
                {hasActiveFilters
                  ? 'No assigned tasks match your current filters.'
                  : 'No assigned tasks waiting above.'}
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
            <div className="space-y-2">
              {groupAndIndividualTasks.map((t) => (
                <div key={t.id} className="dashboard-task-item">
                  <HorizontalTaskBox
                    task={t}
                    dashboardSection="assigned"
                    activeUser={activeUser}
                    groups={groups}
                    api={api}
                    maxPoints={maxPoints}
                    rewardFlashUntilMs={recentlyRewardedTaskIds[t.id]}
                    reducedMotion={reducedMotion}
                    blinkingEnabled={blinkingEnabled}
                    onSelectTask={onSelectTask}
                    onOpenTaskChat={onOpenTaskChat}
                    onRepublishTask={onRepublishTask || onSelectTask}
                    onDeleteTask={(taskToDelete) => setDeletingTask(taskToDelete)}
                    onRefresh={onRefresh}
                    onToast={onToast}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Single dividing line between tasks awaiting action and tasks assigned to the logged-in user. */}
        <hr className="border-0 border-t border-slate-300/90" />

        {/* Lower section: Tasks assigned to the logged-in profile, whether accepted yet or not. */}
        <section className="space-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="text-sm font-display font-bold text-slate-900">
              My Tasks{' '}
              <span className="font-normal text-slate-500">({activeUser.name})</span>{' '}
              <span className="font-mono font-semibold text-blue-600 tabular-nums">
                {myWorkingTasks.length}
              </span>
            </h2>
            <span className="text-xs text-slate-500">
              Update status, complete steps, add notes, or open direct chat
            </span>
          </div>

          {myWorkingTasks.length === 0 ? (
            <div className="bg-white border border-slate-200/80 rounded-xl px-4 py-5 text-center space-y-2">
              <User className="w-6 h-6 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-700">
                {hasActiveFilters
                  ? 'No tasks match your current filters.'
                  : 'No tasks assigned to you yet.'}
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Tasks assigned to you will appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {myWorkingTasks.map((t) => (
                <div key={t.id} className="dashboard-task-item">
                  <HorizontalTaskBox
                    task={t}
                    dashboardSection="mine"
                    activeUser={activeUser}
                    groups={groups}
                    api={api}
                    maxPoints={maxPoints}
                    rewardFlashUntilMs={recentlyRewardedTaskIds[t.id]}
                    reducedMotion={reducedMotion}
                    blinkingEnabled={blinkingEnabled}
                    onSelectTask={onSelectTask}
                    onOpenTaskChat={onOpenTaskChat}
                    onRepublishTask={onRepublishTask || onSelectTask}
                    onDeleteTask={(taskToDelete) => setDeletingTask(taskToDelete)}
                    onRefresh={onRefresh}
                    onToast={onToast}
                  />
                </div>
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
