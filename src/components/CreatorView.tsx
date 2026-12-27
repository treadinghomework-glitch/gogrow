import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Clock,
  Coins,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { GroupDTO, TaskDTO, TaskType, UserConnectionDTO, UserProfile } from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { HorizontalTaskBox } from './HorizontalTaskBox';

interface CreatorViewProps {
  tasks: TaskDTO[];
  groups: GroupDTO[];
  users: UserProfile[];
  activeUser: UserProfile;
  api: ApiClient;
  onSelectTask: (task: TaskDTO) => void;
  onOpenTaskChat: (task: TaskDTO) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

function toLocalDateAndTime(isoOrNull?: string | null, fallbackOffsetMin = 120) {
  const target =
    isoOrNull && !Number.isNaN(new Date(isoOrNull).getTime())
      ? new Date(isoOrNull)
      : new Date(Date.now() + fallbackOffsetMin * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`,
    time: `${pad(target.getHours())}:${pad(target.getMinutes())}`,
  };
}

function combineLocalDateTime(dateStr: string, timeStr: string): string | null {
  if (!dateStr || !timeStr) return null;
  const parsed = new Date(`${dateStr}T${timeStr}:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export const CreatorView: React.FC<CreatorViewProps> = React.memo(({
  tasks,
  groups,
  users,
  activeUser,
  api,
  onSelectTask,
  onOpenTaskChat,
  onRefresh,
  onToast,
}) => {
  const [addedUsers, setAddedUsers] = useState<UserConnectionDTO['other_user'][]>([]);
  const maxPoints = useMemo(
    () => tasks.reduce((max, t) => Math.max(max, t.current_points, t.base_points), 500),
    [tasks]
  );

  // Create Task Form State
  const [description, setDescription] = useState('');
  const [taskType, setTaskType] = useState<TaskType>('INDIVIDUAL');
  const [createStep, setCreateStep] = useState<'RECIPIENT' | 'DESCRIPTION'>('RECIPIENT');
  const [assigneeId, setAssigneeId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [withTokens, setWithTokens] = useState(false);

  // Create task reward and deadline dialog
  const [submitPopupOpen, setSubmitPopupOpen] = useState(false);
  const [rewardPoints, setRewardPoints] = useState('500');
  const [deadlineDate, setDeadlineDate] = useState('');
  const [deadlineTime, setDeadlineTime] = useState('');
  const [deadlinePreset, setDeadlinePreset] = useState<number | null>(180);

  // Fixed Popup 2: Edit or Republish Task (Pre-Acceptance / Returned / Expired)
  const [editingTask, setEditingTask] = useState<TaskDTO | null>(null);
  const [editMode, setEditMode] = useState<'EDIT' | 'REPUBLISH'>('EDIT');
  const [editDescription, setEditDescription] = useState('');
  const [editTaskType, setEditTaskType] = useState<TaskType>('INDIVIDUAL');
  const [editAssigneeId, setEditAssigneeId] = useState('');
  const [editGroupId, setEditGroupId] = useState('');
  const [editRewardPoints, setEditRewardPoints] = useState('500');
  const [editWithoutTokens, setEditWithoutTokens] = useState(false);
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('');
  const [editDeadlinePreset, setEditDeadlinePreset] = useState<number | null>(null);

  // Fixed Popup 3: Delete Task Confirmation
  const [deletingTask, setDeletingTask] = useState<TaskDTO | null>(null);

  // Creator Management search & filter
  const [creatorSearch, setCreatorSearch] = useState('');
  const [creatorFilter, setCreatorFilter] = useState<'ALL' | 'NEEDS_REVIEW' | 'ACTIVE' | 'COMPLETED'>('ALL');

  const [busy, setBusy] = useState(false);

  const loadAddedUsers = useCallback(async () => {
    try {
      const res = await api.request<{ connections: UserConnectionDTO[] }>('/connections');
      const accepted = res.connections
        .filter((c) => c.status === 'ACCEPTED')
        .map((c) => c.other_user);
      setAddedUsers(accepted);
    } catch {
      // ignore transient
    }
  }, [api]);

  useEffect(() => {
    loadAddedUsers();
  }, [loadAddedUsers, activeUser.id]);

  const handleOpenSubmitPopup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim()) {
      onToast('Enter a task description to continue.', true);
      return;
    }
    if (taskType === 'INDIVIDUAL' && !assigneeId) {
      onToast('Select a registered user or group first.', true);
      return;
    }
    if (taskType === 'GROUP' && !groupId) {
      onToast('Select a group for this task, or create a group in Profile first.', true);
      return;
    }
    const defaults = toLocalDateAndTime(null, 180);
    setRewardPoints('500');
    setDeadlineDate(defaults.date);
    setDeadlineTime(defaults.time);
    setDeadlinePreset(180);
    setSubmitPopupOpen(true);
  };

  const handleConfirmCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const pts = Math.round(Number(rewardPoints));
    if (withTokens && (Number.isNaN(pts) || pts < 10)) {
      onToast('Reward points must be at least 10.', true);
      return;
    }
    const compIso = deadlinePreset ? null : combineLocalDateTime(deadlineDate, deadlineTime);
    if (!deadlinePreset && (!compIso || new Date(compIso).getTime() <= Date.now())) {
      onToast('Please select a future completion date and time.', true);
      return;
    }

    setBusy(true);
    try {
      await api.request('/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title: description.trim().replace(/\s+/g, ' ').slice(0, 80),
          description: description.trim(),
          task_type: taskType,
          visibility: taskType === 'GROUP' ? 'GROUP' : 'PRIVATE',
          assignee_id: taskType === 'INDIVIDUAL' ? assigneeId : null,
          group_id: taskType === 'GROUP' ? groupId : null,
          without_tokens: !withTokens,
          base_points: withTokens ? pts : 0,
          completion_deadline: compIso,
          completion_duration_minutes: deadlinePreset,
          acceptance_deadline: compIso,
        }),
      });
      setDescription('');
      setWithTokens(false);
      setAssigneeId('');
      setGroupId('');
      setCreateStep('RECIPIENT');
      setSubmitPopupOpen(false);
      onToast(withTokens
        ? 'Task created with reward tokens'
        : 'Task created without reward tokens');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create task', true);
    } finally {
      setBusy(false);
    }
  };

  const openEditModal = (
    task: TaskDTO,
    mode: 'EDIT' | 'REPUBLISH' = 'EDIT'
  ) => {
    const existingMs = task.completion_deadline ? new Date(task.completion_deadline).getTime() : 0;
    const isPastOrMissing = !existingMs || existingMs <= Date.now();
    const dt = toLocalDateAndTime(isPastOrMissing ? null : task.completion_deadline, 120);
    setEditMode(mode);
    setEditingTask(task);
    setEditDescription(task.description || '');
    setEditTaskType(task.task_type);
    setEditAssigneeId(task.assignee_id || addedUsers[0]?.id || '');
    setEditGroupId(task.group_id || groups[0]?.id || '');
    setEditRewardPoints(String(task.current_points));
    setEditWithoutTokens(task.current_points === 0);
    setEditDate(dt.date);
    setEditTime(dt.time);
    setEditDeadlinePreset(task.completion_duration_minutes ?? null);
  };

  const handleSaveTaskEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTask) return;
    if (!editDescription.trim()) {
      onToast('Task description is required.', true);
      return;
    }
    if (editTaskType === 'INDIVIDUAL' && !editAssigneeId) {
      onToast('Select a user to assign this task.', true);
      return;
    }
    if (editTaskType === 'GROUP' && !editGroupId) {
      onToast('Select a group for this task.', true);
      return;
    }
    const pts = editWithoutTokens ? 0 : Math.round(Number(editRewardPoints));
    if (!editWithoutTokens && (Number.isNaN(pts) || pts < 10)) {
      onToast('Reward points must be at least 10.', true);
      return;
    }
    const compIso = editDeadlinePreset ? null : combineLocalDateTime(editDate, editTime);
    if (!editDeadlinePreset && (!compIso || new Date(compIso).getTime() <= Date.now())) {
      onToast('Please choose a future completion date and time.', true);
      return;
    }

    setBusy(true);
    try {
      await api.request(`/tasks/${editingTask.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editDescription.trim().replace(/\s+/g, ' ').slice(0, 80),
          description: editDescription.trim(),
          task_type: editTaskType,
          assignee_id: editTaskType === 'INDIVIDUAL' ? editAssigneeId : null,
          group_id: editTaskType === 'GROUP' ? editGroupId : null,
          without_tokens: editWithoutTokens,
          base_points: pts,
          completion_deadline: compIso,
          completion_duration_minutes: editDeadlinePreset,
          republish: editMode === 'REPUBLISH',
        }),
      });
      onToast(
        editMode === 'REPUBLISH'
          ? 'Task republished successfully'
          : 'Task updated successfully'
      );
      setEditingTask(null);
      await onRefresh();
    } catch (err) {
      onToast(
        err instanceof Error
          ? err.message
          : editMode === 'REPUBLISH'
          ? 'Republish failed'
          : 'Unable to update task',
        true
      );
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDeleteTask = async () => {
    if (!deletingTask) return;
    setBusy(true);
    try {
      await api.request(`/tasks/${deletingTask.id}`, { method: 'DELETE' });
      onToast(`Deleted "${deletingTask.title}"`);
      if (editingTask?.id === deletingTask.id) {
        setEditingTask(null);
      }
      setDeletingTask(null);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to delete task', true);
    } finally {
      setBusy(false);
    }
  };

  const orgUsers = users.filter((u) => u.org_id === activeUser.org_id && u.id !== activeUser.id);
  const selectedUserObj = orgUsers.find((u) => u.id === assigneeId);
  const selectedGroupObj = groups.find((g) => g.id === groupId);
  const todayMinDate = toLocalDateAndTime(null, 0).date;

  const filteredCreatorTasks = useMemo(() => {
    const q = creatorSearch.trim().toLowerCase();
    return tasks.filter((t) => {
      if (creatorFilter === 'NEEDS_REVIEW') {
        const hasPendingReq = (t.modify_requests || []).some((mr) => mr.status === 'PENDING');
        const isSubmitted = t.status === 'SUBMITTED';
        if (!hasPendingReq && !isSubmitted) return false;
      } else if (creatorFilter === 'ACTIVE') {
        if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(t.status)) return false;
      } else if (creatorFilter === 'COMPLETED') {
        if (t.status !== 'COMPLETED') return false;
      }
      if (q) {
        const hay = `${t.title} ${t.description || ''} ${t.group_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, creatorSearch, creatorFilter]);

  const applyDeadlinePreset = (offsetMinutes: number) => {
    const dt = toLocalDateAndTime(null, offsetMinutes);
    setDeadlineDate(dt.date);
    setDeadlineTime(dt.time);
    setDeadlinePreset(offsetMinutes);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-[26px] font-display font-bold text-slate-950 tracking-tight">
          Creator Studio
        </h1>
        <p className="mt-0.5 text-sm text-slate-600">
          Choose a registered user or group, describe the task, then set its reward or deadline-only option.
        </p>
      </div>

      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100">
          <h2 className="text-base font-display font-bold text-slate-950">
            {createStep === 'RECIPIENT' ? 'Choose a User or Group' : 'Describe the Task'}
          </h2>
          <span className="text-xs text-slate-500">
            Tasker: <strong className="text-slate-800">{activeUser.name}</strong>{' '}
            <span className="font-mono text-blue-700">@{activeUser.user_code}</span>
          </span>
        </div>

        {createStep === 'RECIPIENT' ? (
          <div className="space-y-5">
            <div>
              <h3 className="text-xs font-semibold text-slate-700 mb-2">Registered Users</h3>
              {orgUsers.length === 0 ? (
                <p className="p-3 rounded-lg border border-amber-200 bg-amber-50/60 text-xs text-amber-800">
                  No other registered users are available in your organization.
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {orgUsers.map((user) => (
                    <button
                      key={user.id}
                      type="button"
                      onClick={() => {
                        setTaskType('INDIVIDUAL');
                        setAssigneeId(user.id);
                        setGroupId('');
                        setWithTokens(false);
                        setCreateStep('DESCRIPTION');
                      }}
                      className="min-h-[56px] rounded-xl border border-slate-200 px-4 py-3 text-left hover:border-blue-400 hover:bg-blue-50/50"
                    >
                      <span className="block text-sm font-semibold text-slate-900">{user.name}</span>
                      <span className="block text-xs text-slate-500">
                        @{user.user_code} · {user.role.toLowerCase()}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-700 mb-2">Groups</h3>
              {groups.length === 0 ? (
                <p className="p-3 rounded-lg border border-amber-200 bg-amber-50/60 text-xs text-amber-800">
                  You are not in any groups yet. Create a group in Profile first.
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {groups.map((group) => (
                    <button
                      key={group.id}
                      type="button"
                      onClick={() => {
                        setTaskType('GROUP');
                        setGroupId(group.id);
                        setAssigneeId('');
                        setWithTokens(false);
                        setCreateStep('DESCRIPTION');
                      }}
                      className="min-h-[56px] rounded-xl border border-slate-200 px-4 py-3 text-left hover:border-blue-400 hover:bg-blue-50/50"
                    >
                      <span className="block text-sm font-semibold text-slate-900">{group.name}</span>
                      <span className="block text-xs text-slate-500">
                        {group.members.length} members · Admin: {group.leader_name || 'Not set'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleOpenSubmitPopup} className="space-y-4">
            <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              Creating for:{' '}
              <strong className="text-slate-900">
                {taskType === 'INDIVIDUAL' ? selectedUserObj?.name : selectedGroupObj?.name}
              </strong>
            </div>
            <div>
              <label htmlFor="new-task-description" className="block text-xs font-semibold text-slate-700 mb-1">
                Task Description
              </label>
              <textarea
                id="new-task-description"
                required
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe what needs to be done..."
                className="w-full min-h-[112px] sm:min-h-[140px] p-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <label className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 cursor-pointer">
              <span>
                <strong className="block text-sm text-slate-900">
                  {withTokens ? 'With tokens' : 'Without tokens'}
                </strong>
                <span className="block text-xs text-slate-600">
                  {withTokens
                    ? 'This task will include reward points.'
                    : 'This task will not include reward points.'}
                </span>
              </span>
              <span className="relative inline-flex shrink-0 items-center">
                <input
                  type="checkbox"
                  role="switch"
                  checked={withTokens}
                  onChange={(e) => setWithTokens(e.target.checked)}
                  className="peer sr-only"
                />
                <span className="h-6 w-11 rounded-full bg-slate-300 transition-colors peer-checked:bg-blue-600 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue-600" />
                <span className="absolute left-1 h-4 w-4 rounded-full bg-white transition-transform peer-checked:translate-x-5" />
              </span>
            </label>
            <div className="flex justify-between pt-1">
              <button
                type="button"
                onClick={() => setCreateStep('RECIPIENT')}
                className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={busy || !description.trim()}
                className="min-h-[44px] px-5 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
              >
                Next
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Creator Tasks Management List (Horizontal Task Boxes) */}
      <div className="space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <h2 className="text-base font-display font-bold text-slate-950">
            All Tasks — Creator Management{' '}
            <span className="font-mono text-sm font-semibold text-slate-400 tabular-nums">
              {filteredCreatorTasks.length}
            </span>
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-200/60 rounded-xl">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'NEEDS_REVIEW', label: 'Needs Review' },
                  { id: 'ACTIVE', label: 'Active' },
                  { id: 'COMPLETED', label: 'Completed' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setCreatorFilter(f.id)}
                  className={`min-h-[34px] px-2.5 py-1 text-xs font-semibold rounded-lg whitespace-nowrap ${
                    creatorFilter === f.id
                      ? 'bg-white text-slate-950 shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 sm:flex-none sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={creatorSearch}
                onChange={(e) => setCreatorSearch(e.target.value)}
                placeholder="Search tasks..."
                className="w-full min-h-[38px] pl-8 pr-8 rounded-xl border border-slate-200/90 bg-white text-xs text-slate-900"
              />
              {creatorSearch && (
                <button
                  type="button"
                  onClick={() => setCreatorSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {filteredCreatorTasks.length === 0 ? (
          <div className="bg-white border border-slate-200/80 rounded-2xl px-6 py-8 text-center text-sm text-slate-500">
            No tasks match your current filter.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredCreatorTasks.map((t) => (
              <HorizontalTaskBox
                key={t.id}
                task={t}
                activeUser={activeUser}
                groups={groups}
                api={api}
                maxPoints={maxPoints}
                onSelectTask={onSelectTask}
                onOpenTaskChat={onOpenTaskChat}
                onEditTask={(taskToEdit) => openEditModal(taskToEdit, 'EDIT')}
                onRepublishTask={(taskToRepublish) => openEditModal(taskToRepublish, 'REPUBLISH')}
                onDeleteTask={(taskToDelete) => setDeletingTask(taskToDelete)}
                onRefresh={onRefresh}
                onToast={onToast}
              />
            ))}
          </div>
        )}
      </div>

      {/* Fixed Popup 1: Rewards, Date & Time Select on Submit */}
      {submitPopupOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4">
          <form
            onSubmit={handleConfirmCreateTask}
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden flex flex-col"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 truncate">
                  {withTokens ? 'Rewards & Completion Deadline' : 'Completion Deadline'}
                </h3>
                <p className="text-xs text-slate-500 truncate">
                  {taskType === 'INDIVIDUAL' && selectedUserObj
                    ? `To ${selectedUserObj.name} (@${selectedUserObj.user_code})`
                    : `Group: ${selectedGroupObj?.name || 'Group Task'}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSubmitPopupOpen(false)}
                aria-label="Close popup"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {withTokens && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-700">
                      Reward Points
                    </label>
                    <div className="flex flex-wrap items-center gap-1">
                      {[100, 250, 500, 1000].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setRewardPoints(String(preset))}
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-mono font-semibold ${
                            Number(rewardPoints) === preset
                              ? 'border-blue-600 bg-blue-50 text-blue-700'
                              : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-white'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="relative">
                    <Coins className="w-4 h-4 text-blue-600 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      required
                      type="number"
                      min={10}
                      value={rewardPoints}
                      onChange={(e) => setRewardPoints(e.target.value)}
                      className="w-full min-h-[44px] pl-9 pr-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">Completion Deadline</span>
                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        { label: '3 Hr.', min: 180 },
                        { label: '6 Hr.', min: 360 },
                        { label: '24 Hr.', min: 1440 },
                        { label: '2 Days', min: 2880 },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => applyDeadlinePreset(p.min)}
                        className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                          deadlinePreset === p.min
                            ? 'border-blue-600 bg-blue-50 text-blue-700'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-white hover:border-blue-400 hover:text-blue-700'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setDeadlinePreset(null)}
                      className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                        deadlinePreset === null
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-white hover:border-blue-400 hover:text-blue-700'
                      }`}
                    >
                      Custom
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  Preset times start when the task is created. A custom date and time is fixed.
                </p>
                {deadlinePreset === null && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">Date</label>
                      <div className="relative">
                        <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          required
                          type="date"
                          min={todayMinDate}
                          value={deadlineDate}
                          onChange={(e) => {
                            setDeadlineDate(e.target.value);
                            setDeadlinePreset(null);
                          }}
                          className="w-full min-h-[44px] pl-9 pr-3 rounded-lg border border-slate-300 text-sm"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">Time</label>
                      <div className="relative">
                        <Clock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          required
                          type="time"
                          value={deadlineTime}
                          onChange={(e) => {
                            setDeadlineTime(e.target.value);
                            setDeadlinePreset(null);
                          }}
                          className="w-full min-h-[44px] pl-9 pr-3 rounded-lg border border-slate-300 text-sm"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setSubmitPopupOpen(false)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[42px] px-4 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                Submit Task
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Fixed Popup 2: Edit or Republish Task (Before Acceptance / Returned / Expired) */}
      {editingTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4">
          <form
            onSubmit={handleSaveTaskEdit}
            className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 truncate">
                  {editMode === 'REPUBLISH'
                    ? 'Republish Returned Task (Full Edit)'
                    : 'Edit Task & Rewards'}
                </h3>
                <p className="text-xs text-slate-500">
                  {editMode === 'REPUBLISH'
                    ? 'Edit any task details, target user/group, reward points, date & time before republishing, or delete the task.'
                    : 'Editable before acceptance — points can be increased or decreased now.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingTask(null)}
                aria-label="Close edit popup"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows={3}
                  required
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="w-full p-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">Assign To</label>
                <div className="inline-flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      { id: 'INDIVIDUAL', label: 'Select User' },
                      { id: 'GROUP', label: 'Select Group' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setEditTaskType(opt.id);
                        if (opt.id === 'INDIVIDUAL' && !editAssigneeId) {
                          setEditAssigneeId(orgUsers[0]?.id || '');
                        }
                      }}
                      className={`min-h-[36px] px-3 py-1 text-xs font-semibold rounded-md transition-colors ${
                        editTaskType === opt.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {editTaskType === 'INDIVIDUAL' && (
                  <select
                    value={editAssigneeId}
                    onChange={(e) => setEditAssigneeId(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    {editingTask.assignee_id &&
                      !orgUsers.some((u) => u.id === editingTask.assignee_id) && (
                        <option value={editingTask.assignee_id}>
                          {editingTask.assignee_name || editingTask.assignee_id} (@
                          {editingTask.assignee_user_code || editingTask.assignee_id})
                        </option>
                      )}
                    {orgUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} (@{u.user_code})
                      </option>
                    ))}
                  </select>
                )}

                {editTaskType === 'GROUP' && (
                  <select
                    value={editGroupId}
                    onChange={(e) => setEditGroupId(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} (Admin: {g.leader_name})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700">Reward Points</label>
                  <div className="flex flex-wrap items-center gap-1">
                    {[100, 250, 500, 1000].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={editWithoutTokens}
                        onClick={() => setEditRewardPoints(String(preset))}
                        className={`px-2.5 py-1 rounded-md border text-xs font-mono font-semibold ${
                          editWithoutTokens
                            ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                            : Number(editRewardPoints) === preset
                            ? 'border-blue-600 bg-blue-50 text-blue-700'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-white'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="block text-[11px] font-medium text-slate-500">Custom points</label>
                <input
                  required
                  type="number"
                  min={editWithoutTokens ? 0 : 10}
                  value={editRewardPoints}
                  disabled={editWithoutTokens}
                  onChange={(e) => setEditRewardPoints(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums"
                />
                <label className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 cursor-pointer">
                  <span>
                    <strong className="block text-xs text-slate-900">Without tokens</strong>
                    <span className="block text-[11px] text-slate-600">Keep this task at 0 reward points.</span>
                  </span>
                  <span className="relative inline-flex shrink-0 items-center">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={editWithoutTokens}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setEditWithoutTokens(checked);
                        setEditRewardPoints(checked ? '0' : '100');
                      }}
                      className="peer sr-only"
                    />
                    <span className="h-6 w-11 rounded-full bg-slate-300 transition-colors peer-checked:bg-blue-600 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue-600" />
                    <span className="absolute left-1 h-4 w-4 rounded-full bg-white transition-transform peer-checked:translate-x-5" />
                  </span>
                </label>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">Completion Deadline</label>
                <p className="text-[11px] text-slate-500">
                  Preset times start after the assignee accepts. A custom date and time is fixed.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: '3 Hr.', minutes: 180 },
                    { label: '6 Hr.', minutes: 360 },
                    { label: '24 Hr.', minutes: 1440 },
                    { label: '2 Days', minutes: 2880 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        const dt = toLocalDateAndTime(null, preset.minutes);
                        setEditDate(dt.date);
                        setEditTime(dt.time);
                        setEditDeadlinePreset(preset.minutes);
                      }}
                      className={`px-2.5 py-1 rounded-md border text-xs font-semibold ${
                        editDeadlinePreset === preset.minutes
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-white'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEditDeadlinePreset(null)}
                    className={`px-2.5 py-1 rounded-md border text-xs font-semibold ${
                      editDeadlinePreset === null
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-white'
                    }`}
                  >
                    Custom
                  </button>
                </div>
              </div>

              {editDeadlinePreset === null && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Date</label>
                    <input
                      required
                      type="date"
                      min={todayMinDate}
                      value={editDate}
                      onChange={(e) => {
                        setEditDate(e.target.value);
                        setEditDeadlinePreset(null);
                      }}
                      className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Time</label>
                    <input
                      required
                      type="time"
                      value={editTime}
                      onChange={(e) => {
                        setEditTime(e.target.value);
                        setEditDeadlinePreset(null);
                      }}
                      className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setDeletingTask(editingTask)}
                className="min-h-[42px] px-3.5 rounded-lg border border-red-200 bg-red-50/70 text-red-700 text-xs font-semibold hover:bg-red-100 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Task
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTask(null)}
                  className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[42px] px-4 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  {editMode === 'REPUBLISH' && <RefreshCw className="w-3.5 h-3.5" />}
                  {editMode === 'REPUBLISH' ? 'Republish Task' : 'Save Task Changes'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Fixed Popup 3: Confirm Delete Task */}
      {deletingTask && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <h3 className="text-base font-bold text-slate-900">Delete Task</h3>
              <button
                type="button"
                onClick={() => setDeletingTask(null)}
                aria-label="Close delete confirmation"
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-2">
              <p className="text-sm text-slate-700">
                Delete <strong>{deletingTask.title}</strong> from the workspace?
              </p>
              <p className="text-xs text-slate-500">
                The creator can delete assigned tasks. Pending reminders and alerts will no longer appear.
              </p>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingTask(null)}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmDeleteTask}
                className="min-h-[40px] px-4 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Task
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

CreatorView.displayName = 'CreatorView';
