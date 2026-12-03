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
  activeUser,
  api,
  onSelectTask,
  onRefresh,
  onToast,
}) => {
  const [addedUsers, setAddedUsers] = useState<UserConnectionDTO['other_user'][]>([]);
  const maxPoints = useMemo(
    () => tasks.reduce((max, t) => Math.max(max, t.current_points, t.base_points), 500),
    [tasks]
  );

  // Minimal Create Task Form State
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [taskType, setTaskType] = useState<TaskType>('INDIVIDUAL');
  const [assigneeId, setAssigneeId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [isFixedAssignment, setIsFixedAssignment] = useState(false);

  // Fixed Popup 1: Reward Points + Date + Time on Submit
  const [submitPopupOpen, setSubmitPopupOpen] = useState(false);
  const [rewardPoints, setRewardPoints] = useState('500');
  const [deadlineDate, setDeadlineDate] = useState('');
  const [deadlineTime, setDeadlineTime] = useState('');

  // Fixed Popup 2: Edit or Republish Task (Pre-Acceptance / Returned / Expired)
  const [editingTask, setEditingTask] = useState<TaskDTO | null>(null);
  const [editMode, setEditMode] = useState<'EDIT' | 'REPUBLISH'>('EDIT');
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTaskType, setEditTaskType] = useState<TaskType>('INDIVIDUAL');
  const [editAssigneeId, setEditAssigneeId] = useState('');
  const [editGroupId, setEditGroupId] = useState('');
  const [editRewardPoints, setEditRewardPoints] = useState('500');
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('');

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

  // Keep selected defaults synchronized with available Added Users & Groups
  useEffect(() => {
    if (addedUsers.length > 0 && !addedUsers.some((u) => u.id === assigneeId)) {
      setAssigneeId(addedUsers[0].id);
    } else if (addedUsers.length === 0) {
      setAssigneeId('');
    }
  }, [addedUsers, assigneeId]);

  useEffect(() => {
    if (groups.length > 0 && !groups.some((g) => g.id === groupId)) {
      setGroupId(groups[0].id);
    } else if (groups.length === 0) {
      setGroupId('');
    }
  }, [groups, groupId]);

  const handleOpenSubmitPopup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      onToast('Task title is required.', true);
      return;
    }
    if (taskType === 'INDIVIDUAL' && !assigneeId) {
      onToast('Select an Added User to assign this task, or choose Group.', true);
      return;
    }
    if (taskType === 'GROUP' && !groupId) {
      onToast('Select a group for this task, or create a group in Profile first.', true);
      return;
    }
    const defaults = toLocalDateAndTime(null, 120);
    setRewardPoints('500');
    setDeadlineDate(defaults.date);
    setDeadlineTime(defaults.time);
    setSubmitPopupOpen(true);
  };

  const handleConfirmCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const pts = Math.round(Number(rewardPoints));
    if (Number.isNaN(pts) || pts < 10) {
      onToast('Reward points must be at least 10.', true);
      return;
    }
    const compIso = combineLocalDateTime(deadlineDate, deadlineTime);
    if (!compIso || new Date(compIso).getTime() <= Date.now()) {
      onToast('Please select a future completion date and time.', true);
      return;
    }

    setBusy(true);
    try {
      await api.request('/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          task_type: taskType,
          visibility: taskType === 'GROUP' ? 'GROUP' : 'PRIVATE',
          assignee_id: taskType === 'INDIVIDUAL' ? assigneeId : null,
          group_id: taskType === 'GROUP' ? groupId : null,
          is_fixed_assignment: taskType === 'INDIVIDUAL' ? isFixedAssignment : false,
          base_points: pts,
          completion_deadline: compIso,
          acceptance_deadline: compIso,
        }),
      });
      setTitle('');
      setDescription('');
      setIsFixedAssignment(false);
      setSubmitPopupOpen(false);
      onToast(
        taskType === 'INDIVIDUAL' && isFixedAssignment
          ? 'Fixed task created and automatically accepted for selected user'
          : 'Task created and notifications dispatched'
      );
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
    setEditTitle(task.title);
    setEditDescription(task.description || '');
    setEditTaskType(task.task_type);
    setEditAssigneeId(task.assignee_id || addedUsers[0]?.id || '');
    setEditGroupId(task.group_id || groups[0]?.id || '');
    setEditRewardPoints(String(task.current_points));
    setEditDate(dt.date);
    setEditTime(dt.time);
  };

  const handleSaveTaskEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTask) return;
    if (!editTitle.trim()) {
      onToast('Task title is required.', true);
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
    const pts = Math.round(Number(editRewardPoints));
    if (Number.isNaN(pts) || pts < 10) {
      onToast('Reward points must be at least 10.', true);
      return;
    }
    const compIso = combineLocalDateTime(editDate, editTime);
    if (!compIso || new Date(compIso).getTime() <= Date.now()) {
      onToast('Please choose a future completion date and time.', true);
      return;
    }

    setBusy(true);
    try {
      await api.request(`/tasks/${editingTask.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          description: editDescription.trim(),
          task_type: editTaskType,
          assignee_id: editTaskType === 'INDIVIDUAL' ? editAssigneeId : null,
          group_id: editTaskType === 'GROUP' ? editGroupId : null,
          base_points: pts,
          completion_deadline: compIso,
          republish: editMode === 'REPUBLISH',
        }),
      });
      onToast(
        editMode === 'REPUBLISH'
          ? `Republished "${editTitle.trim()}"`
          : `Updated "${editTitle.trim()}"`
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

  const selectedUserObj = addedUsers.find((u) => u.id === assigneeId);
  const selectedGroupObj = groups.find((g) => g.id === groupId);
  const todayMinDate = toLocalDateAndTime(null, 0).date;

  const filteredCreatorTasks = useMemo(() => {
    const q = creatorSearch.trim().toLowerCase();
    return tasks.filter((t) => {
      if (creatorFilter === 'NEEDS_REVIEW') {
        const hasPendingReq = (t.modify_requests || []).some((mr) => mr.status === 'PENDING');
        const isSubmitted = t.status === 'SUBMITTED';
        const isTransferPerm = t.transfer_permission_status === 'REQUESTED';
        if (!hasPendingReq && !isSubmitted && !isTransferPerm) return false;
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
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-[26px] font-display font-bold text-slate-950 tracking-tight">
          Creator Studio
        </h1>
        <p className="mt-0.5 text-sm text-slate-600">
          Create a task in two steps: fill in the brief and assignee, then set reward points and deadline.
        </p>
      </div>

      {/* Simple Create New Task Form: Title, Description, User / Group Option Only */}
      <form
        onSubmit={handleOpenSubmitPopup}
        className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100">
          <h2 className="text-base font-display font-bold text-slate-950">Create New Task</h2>
          <span className="text-xs text-slate-500">
            Tasker: <strong className="text-slate-800">{activeUser.name}</strong>{' '}
            <span className="font-mono text-blue-700">@{activeUser.user_code}</span>
          </span>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Task Title</label>
          <input
            required
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Enter task title"
            className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what needs to be done..."
            className="w-full p-3 rounded-lg border border-slate-300 text-sm"
          />
        </div>

        <div className="space-y-3">
          <label className="block text-xs font-semibold text-slate-700">
            Assign Task To (User or Group)
          </label>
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
                onClick={() => setTaskType(opt.id)}
                className={`min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  taskType === opt.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {taskType === 'INDIVIDUAL' && (
            <div>
              {addedUsers.length === 0 ? (
                <div className="p-3 rounded-lg border border-amber-200 bg-amber-50/60 text-xs text-amber-800">
                  No Added Users yet. Search and accept a user in Profile to assign individual tasks, or choose Select Group.
                </div>
              ) : (
                <div className="space-y-2.5">
                  <select
                    value={assigneeId}
                    onChange={(e) => setAssigneeId(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    {addedUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} (@{u.user_code})
                      </option>
                    ))}
                  </select>
                  <label className="flex items-start gap-2.5 p-3 rounded-lg border border-slate-200 bg-slate-50/70 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isFixedAssignment}
                      onChange={(e) => setIsFixedAssignment(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 shrink-0"
                    />
                    <span className="text-xs text-slate-700 leading-relaxed">
                      <strong className="text-slate-900">Fix task to selected user</strong> — automatically accepted for this user (no acceptance needed) and cannot be sent to another user without your permission.
                    </span>
                  </label>
                </div>
              )}
            </div>
          )}

          {taskType === 'GROUP' && (
            <div>
              {groups.length === 0 ? (
                <div className="p-3 rounded-lg border border-amber-200 bg-amber-50/60 text-xs text-amber-800">
                  You are not in any groups yet. Create a group in Profile first.
                </div>
              ) : (
                <select
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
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
          )}
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="submit"
            disabled={busy || !title.trim()}
            className="min-h-[44px] px-5 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Submit Task
          </button>
        </div>
      </form>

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
                  Rewards, Date &amp; Time
                </h3>
                <p className="text-xs text-slate-500 truncate">
                  {title.trim()} ·{' '}
                  {taskType === 'INDIVIDUAL' && selectedUserObj
                    ? `To ${selectedUserObj.name} (@${selectedUserObj.user_code})${
                        isFixedAssignment ? ' · Fixed (Auto-Accepted)' : ''
                      }`
                    : selectedGroupObj
                    ? `Group: ${selectedGroupObj.name}`
                    : 'Group Task'}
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
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700">
                    Reward Points
                  </label>
                  <div className="flex items-center gap-1">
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

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">Completion Deadline</span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { label: '+2h', min: 120 },
                        { label: '+24h', min: 1440 },
                        { label: '+3d', min: 4320 },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => applyDeadlinePreset(p.min)}
                        className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-mono font-semibold text-slate-600 hover:bg-white hover:border-blue-400 hover:text-blue-700"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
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
                        onChange={(e) => setDeadlineDate(e.target.value)}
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
                        onChange={(e) => setDeadlineTime(e.target.value)}
                        className="w-full min-h-[44px] pl-9 pr-3 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                  </div>
                </div>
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
                <label className="block text-xs font-semibold text-slate-700 mb-1">Task Title</label>
                <input
                  required
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows={3}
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
                      onClick={() => setEditTaskType(opt.id)}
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
                      !addedUsers.some((u) => u.id === editingTask.assignee_id) && (
                        <option value={editingTask.assignee_id}>
                          {editingTask.assignee_name || editingTask.assignee_id} (@
                          {editingTask.assignee_user_code || editingTask.assignee_id})
                        </option>
                      )}
                    {addedUsers.map((u) => (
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

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Reward Points (increase or decrease before acceptance)
                </label>
                <input
                  required
                  type="number"
                  min={10}
                  value={editRewardPoints}
                  onChange={(e) => setEditRewardPoints(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Date</label>
                  <input
                    required
                    type="date"
                    min={todayMinDate}
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Time</label>
                  <input
                    required
                    type="time"
                    value={editTime}
                    onChange={(e) => setEditTime(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>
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
                Permanently delete <strong>{deletingTask.title}</strong>?
              </p>
              <p className="text-xs text-slate-500">
                This removes the task and any pending reminders or alerts for it.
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
