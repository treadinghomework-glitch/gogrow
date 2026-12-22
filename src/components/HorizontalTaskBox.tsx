import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  Clock,
  FileText,
  Lock,
  MessageSquare,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  COMPLETABLE_TASK_STATUSES,
  GroupDTO,
  TaskDTO,
  TaskNoteDTO,
  UserConnectionDTO,
  UserLookupResultDTO,
  UserProfile,
} from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { getTaskDeadlineDisplay, taskHasRunningDeadline } from '../utils/formatTaskDeadline';
import { TaskMetricLines } from './TaskMetricLines';
import { useSecondClock } from '../utils/useSecondClock';

interface HorizontalTaskBoxProps {
  task: TaskDTO;
  dashboardSection?: 'assigned' | 'mine';
  activeUser: UserProfile;
  groups: GroupDTO[];
  api: ApiClient;
  maxPoints: number;
  creditedPoints?: number;
  rewardFlashUntilMs?: number;
  reducedMotion?: boolean;
  blinkingEnabled?: boolean;
  onSelectTask: (task: TaskDTO) => void;
  onEditTask?: (task: TaskDTO) => void;
  onRepublishTask?: (task: TaskDTO) => void;
  onDeleteTask?: (task: TaskDTO) => void;
  onOpenTaskChat: (task: TaskDTO) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

const PRE_ACCEPTANCE_STATUSES = ['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'];

function getLocalDateTimeInputs(deadline: string | null) {
  const parsed = deadline ? new Date(deadline) : new Date(Date.now() + 120 * 60_000);
  const date = Number.isNaN(parsed.getTime()) ? new Date(Date.now() + 120 * 60_000) : parsed;
  const pad = (value: number) => String(value).padStart(2, '0');
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

const STATUS_LABELS: Record<string, string> = {
  ACCEPTED: 'Accepted',
  IN_PROGRESS: 'In Progress',
  PAUSED: 'Paused',
  BLOCKED: 'Blocked',
  SUBMITTED: 'Awaiting Review',
  REOPENED: 'Reopened',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};

export const TaskDeadline: React.FC<{ task: TaskDTO }> = React.memo(({ task }) => {
  const nowMs = useSecondClock(taskHasRunningDeadline(task));
  const deadlineDisplay = getTaskDeadlineDisplay(task, nowMs);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5 font-mono text-[11px] tabular-nums text-slate-500">
      <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
      <span>{deadlineDisplay.label}</span>
      {deadlineDisplay.remaining && (
        <>
          <Clock className="w-3 h-3 text-slate-400 shrink-0" />
          <span className={deadlineDisplay.remaining.startsWith('Overdue') ? 'font-bold text-red-600' : 'font-bold text-blue-700'}>
            {deadlineDisplay.remaining}
          </span>
        </>
      )}
    </span>
  );
});
TaskDeadline.displayName = 'TaskDeadline';

export const HorizontalTaskBox: React.FC<HorizontalTaskBoxProps> = React.memo(
  ({
    task,
    dashboardSection,
    activeUser,
    groups,
    api,
    maxPoints,
    creditedPoints,
    rewardFlashUntilMs,
    reducedMotion = false,
    blinkingEnabled = false,
    onSelectTask,
    onEditTask,
    onRepublishTask,
    onDeleteTask,
    onOpenTaskChat,
    onRefresh,
    onToast,
  }) => {
    const [busy, setBusy] = useState(false);
    const [openPanel, setOpenPanel] = useState<
      'none' | 'note' | 'transfer' | 'adjust' | 'confirm-complete' | 'reward-recipient'
    >('none');

    const [noteBody, setNoteBody] = useState('');
    const [notes, setNotes] = useState<TaskNoteDTO[]>([]);
    const [loadingNotes, setLoadingNotes] = useState(false);
    const [notesError, setNotesError] = useState('');
    const [notesVersion, setNotesVersion] = useState(0);

    const [transferUsers, setTransferUsers] = useState<UserConnectionDTO['other_user'][]>([]);
    const [loadingTransferUsers, setLoadingTransferUsers] = useState(false);
    const [transferSearch, setTransferSearch] = useState('');
    const [transferSearchResults, setTransferSearchResults] = useState<UserLookupResultDTO[]>([]);
    const [searchingTransferUsers, setSearchingTransferUsers] = useState(false);
    const [selectedSearchUser, setSelectedSearchUser] = useState<UserLookupResultDTO | null>(null);
    const [transferTarget, setTransferTarget] = useState('');
    const [transferNote, setTransferNote] = useState('');
    const [rewardInput, setRewardInput] = useState('');
    const [rewardReason, setRewardReason] = useState('');
    const [deadlineDate, setDeadlineDate] = useState('');
    const [deadlineTime, setDeadlineTime] = useState('');
    const [rewardAmounts, setRewardAmounts] = useState<Record<string, string>>({});
    const [rewardMembers, setRewardMembers] = useState<Array<{ id: string; name: string }>>([]);
    const [loadingRewardMembers, setLoadingRewardMembers] = useState(false);

    const isIncomingTransfer = task.pending_transfer_to_id === activeUser.id;
    const isCurrentHolder = task.assignee_id === activeUser.id;
    const isCreator = task.creator_id === activeUser.id;
    const isGroupLifecycle = task.task_type === 'GROUP';
    const groupName = task.group_name || groups.find((group) => group.id === task.group_id)?.name || task.group_id;
    const dashboardName = isGroupLifecycle
      ? groupName || 'Unassigned group'
      : dashboardSection === 'assigned'
        ? task.assignee_name || task.assignee_id || 'Unassigned'
        : task.creator_name || task.creator_id;
    const isPreAcceptance = PRE_ACCEPTANCE_STATUSES.includes(task.status);
    const isGroupMember = Boolean(
      task.group_id && groups.some((g) => g.id === task.group_id)
    );
    const canOpenTransferControls =
      !task.pending_transfer_to_id &&
      ((isCreator && !['SUBMITTED', 'COMPLETED', 'CANCELLED', 'ARCHIVED', 'RETURNED', 'EXPIRED', 'DRAFT'].includes(task.status)) ||
        (isCurrentHolder && !isGroupLifecycle &&
          !isCreator &&
          ['PUBLISHED', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'REOPENED'].includes(task.status)));

    const pendingModifyRequest = (task.modify_requests || []).find(
      (mr) => mr.status === 'PENDING' && mr.request_type !== 'PAUSE'
    );
    const canCancelTask =
      !task.pending_transfer_to_id &&
      task.status === 'IN_PROGRESS' &&
      isCreator;

    const shouldBlink =
      !reducedMotion && blinkingEnabled && (task.has_unread_alert || isIncomingTransfer);
    const isDeadlineSoon =
      Boolean(task.completion_deadline) &&
      !['COMPLETED', 'CANCELLED'].includes(task.status) &&
      new Date(task.completion_deadline!).getTime() - Date.now() < 1800_000;
    const isCritical = Boolean(task.has_critical_alert || isDeadlineSoon);

    const handleStatusChange = async (nextStatus: string, e?: React.MouseEvent) => {
      if (e) e.stopPropagation();
      if (!nextStatus || nextStatus === task.status) return;
      setBusy(true);
      try {
        await api.request(`/tasks/${task.id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        });
        onToast(`Status updated to ${STATUS_LABELS[nextStatus] || nextStatus}`);
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to update task status', true);
      } finally {
        setBusy(false);
      }
    };

    const handleUpdateReward = async (e: React.FormEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const newPoints = Math.round(Number(rewardInput));
      if (!Number.isFinite(newPoints) || newPoints < 10) {
        onToast('Reward points must be at least 10.', true);
        return;
      }

      setBusy(true);
      try {
        await api.request(`/tasks/${task.id}/reward`, {
          method: 'PATCH',
          body: JSON.stringify({
            newPoints,
            reason: rewardReason.trim() || 'Creator reward adjustment',
          }),
        });
        setOpenPanel('none');
        onToast('Reward points updated');
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to update reward points', true);
      } finally {
        setBusy(false);
      }
    };

    const handleUpdateDeadline = async (e: React.FormEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const deadline = new Date(`${deadlineDate}T${deadlineTime}:00`);
      if (
        !deadlineDate ||
        !deadlineTime ||
        Number.isNaN(deadline.getTime()) ||
        deadline.getTime() <= Date.now()
      ) {
        onToast('Choose a future completion date and time.', true);
        return;
      }

      setBusy(true);
      try {
        await api.request(`/tasks/${task.id}/deadline`, {
          method: 'PATCH',
          body: JSON.stringify({ completion_deadline: deadline.toISOString() }),
        });
        setOpenPanel('none');
        onToast('Task deadline updated');
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to update task deadline', true);
      } finally {
        setBusy(false);
      }
    };

    const handleSubmissionReview = async (
      decision: 'ACCEPT' | 'REVOKE' | 'DECLINE',
      e: React.MouseEvent
    ) => {
      e.stopPropagation();
      setBusy(true);
      try {
        await api.request(`/tasks/${task.id}/submission-review`, {
          method: 'POST',
          body: JSON.stringify({
            decision,
            ...(decision === 'ACCEPT' && task.task_type === 'GROUP' && task.current_points > 0
              ? { rewards: Object.entries(rewardAmounts).filter(([, value]) => value.trim() !== '')
                .map(([userId, value]) => ({ userId, points: Number(value) })) }
              : {}),
          }),
        });
        setOpenPanel('none');
        onToast(
          decision === 'ACCEPT'
            ? `Completion accepted — "${task.title}" completed`
            : decision === 'REVOKE'
            ? `Completion request revoked — "${task.title}" returned to the holder`
            : `Completion declined — "${task.title}" returned to the holder`
        );
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to review completion', true);
      } finally {
        setBusy(false);
      }
    };

    useEffect(() => {
      if (openPanel !== 'reward-recipient') return;
      let active = true;
      setLoadingRewardMembers(true);
      setRewardAmounts({});
      setRewardMembers([]);
      api.request<{ members: Array<{ id: string; name: string }> }>(`/tasks/${task.id}/reward-members`)
        .then((result) => { if (active) setRewardMembers(result.members); })
        .catch((error: unknown) => {
          if (active) onToast(error instanceof Error ? error.message : 'Unable to load group members', true);
        })
        .finally(() => { if (active) setLoadingRewardMembers(false); });
      return () => { active = false; };
    }, [api, onToast, openPanel, task.id]);

    const handleCompleteWorkflowStep = async (e: React.MouseEvent, stepId: string) => {
      e.stopPropagation();
      setBusy(true);
      try {
        await api.request(`/steps/${stepId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'COMPLETED' }),
        });
        onToast('Workflow step marked completed');
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to complete step', true);
      } finally {
        setBusy(false);
      }
    };

    useEffect(() => {
      if (openPanel !== 'note') return;
      let active = true;
      setLoadingNotes(true);
      setNotesError('');
      const load = async () => {
        try {
          const result = await api.request<{ notes: TaskNoteDTO[] }>(
            `/notes?taskId=${encodeURIComponent(task.id)}`
          );
          if (!active) return;
          setNotes(result.notes);
          const unread = result.notes.filter((note) => !note.is_read);
          if (unread.length) {
            await api.request(`/tasks/${encodeURIComponent(task.id)}/notes/read`, {
              method: 'POST',
              body: JSON.stringify({ noteIds: unread.map((note) => note.id) }),
            });
            if (active) await onRefresh();
          }
        } catch (error) {
          if (active) setNotesError(error instanceof Error ? error.message : 'Unable to load task notes.');
        } finally {
          if (active) setLoadingNotes(false);
        }
      };
      void load();
      return () => { active = false; };
    }, [api, task.id, openPanel, notesVersion, onRefresh]);

    useEffect(() => {
      if (openPanel !== 'note') return;
      const handler = (event: Event) => {
        const detail = (event as CustomEvent<{ taskId?: string }>).detail;
        if (detail?.taskId === task.id) setNotesVersion((version) => version + 1);
      };
      window.addEventListener('pulsegrid:task_note', handler);
      return () => window.removeEventListener('pulsegrid:task_note', handler);
    }, [openPanel, task.id]);

    const togglePanel = (
      e: React.MouseEvent,
      panel: 'note' | 'confirm-complete' | 'reward-recipient'
    ) => {
      e.stopPropagation();
      if (openPanel === panel) {
        setOpenPanel('none');
      } else {
        setOpenPanel(panel);
      }
    };

    const toggleTransferPanel = async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (openPanel === 'transfer') {
        setOpenPanel('none');
        return;
      }
      setOpenPanel('transfer');
      setLoadingTransferUsers(true);
      try {
        const result = await api.request<{ connections: UserConnectionDTO[] }>('/connections');
        const acceptedUsers = result.connections
          .filter((connection) => connection.status === 'ACCEPTED')
          .map((connection) => connection.other_user);
        setTransferUsers(acceptedUsers);
        const availableTargets = [
          ...acceptedUsers.map((user) => `user:${user.id}`),
          ...groups.map((group) => `group:${group.id}`),
        ];
        setTransferTarget((current) =>
          availableTargets.includes(current)
            ? current
            : availableTargets[0] || ''
        );
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to load accepted users', true);
      } finally {
        setLoadingTransferUsers(false);
      }
    };

    useEffect(() => {
      const query = transferSearch.trim();
      if (openPanel !== 'transfer' || query.length < 2) {
        setTransferSearchResults([]);
        setSearchingTransferUsers(false);
        return;
      }
      let cancelled = false;
      setSearchingTransferUsers(true);
      const timer = setTimeout(async () => {
        try {
          const result = await api.request<{ users: UserLookupResultDTO[] }>(
            `/users/lookup?q=${encodeURIComponent(query)}`
          );
          if (!cancelled) setTransferSearchResults(result.users);
        } catch (err) {
          if (!cancelled) {
            setTransferSearchResults([]);
            onToast(err instanceof Error ? err.message : 'Unable to search users', true);
          }
        } finally {
          if (!cancelled) setSearchingTransferUsers(false);
        }
      }, 250);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [api, onToast, openPanel, transferSearch]);

    const handleInlineTransfer = async (e: React.FormEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!transferTarget) {
        onToast('Choose a user or group to transfer this task to.', true);
        return;
      }
      if (!transferNote.trim()) {
        onToast('Add a remark before transferring this task.', true);
        return;
      }
      setBusy(true);
      try {
        const [targetType, targetId] = transferTarget.split(':', 2);
        const target = targetType === 'user'
          ? transferUsers.find((user) => user.id === targetId) || selectedSearchUser
          : groups.find((group) => group.id === targetId);
        await api.request(`/tasks/${task.id}/transfer`, {
          method: 'POST',
          body: JSON.stringify({
            ...(targetType === 'group' ? { targetGroupId: targetId } : { targetUserId: targetId }),
            note: transferNote,
          }),
        });
        setOpenPanel('none');
        setTransferNote('');
        setTransferSearch('');
        setSelectedSearchUser(null);
        onToast(`Task transferred to ${target?.name || 'the selected recipient'}`);
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to transfer task', true);
      } finally {
        setBusy(false);
      }
    };

    const handleSaveNote = async (e: React.FormEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!noteBody.trim()) {
        onToast('Enter note text before saving.', true);
        return;
      }
      setBusy(true);
      try {
        await api.request('/notes', {
          method: 'POST',
          body: JSON.stringify({
            target_type: task.task_type === 'GROUP' ? 'GROUP_TASK' : 'INDIVIDUAL_TASK',
            target_id: task.id,
            task_id: task.id,
            note_type: 'GENERAL',
            visibility: 'SHARED',
            title: '',
            body: noteBody.trim(),
            requires_ack: false,
          }),
        });
        setNoteBody('');
        setNotesVersion((version) => version + 1);
        onToast(`Note saved on "${task.title}"`);
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to save note', true);
      } finally {
        setBusy(false);
      }
    };

    const statusDisplay = STATUS_LABELS[task.status] || task.status.replace(/_/g, ' ');
    const statusTextColor =
      task.status === 'COMPLETED'
        ? 'text-emerald-700 font-semibold'
        : task.status === 'SUBMITTED'
        ? 'text-blue-700 font-semibold'
        : task.status === 'PAUSED'
        ? 'text-amber-700 font-semibold'
        : task.status === 'BLOCKED' || task.status === 'EXPIRED'
        ? 'text-red-700 font-semibold'
        : task.status === 'IN_PROGRESS'
        ? 'text-blue-700 font-medium'
        : 'text-slate-600 font-medium';

    return (
      <div
        onClick={() => onSelectTask(task)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectTask(task);
          }
        }}
        className={`w-full rounded-2xl border bg-white cursor-pointer overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:shadow-[0_4px_14px_rgba(15,23,42,0.06)] hover:border-slate-300/90 ${
          shouldBlink && isCritical
            ? 'alert-blink-critical border-red-300'
            : shouldBlink
            ? 'alert-blink-normal border-blue-300'
            : 'border-slate-200/85'
        }`}
      >
        {/* Horizontal Task Row */}
        <div className="px-5 py-4 flex flex-col lg:flex-row lg:items-center gap-4 lg:gap-5">
          {/* Left Zone: Title, Description, Date/Time & Workflow Step Buttons */}
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
              <span className="font-semibold text-slate-700">
                {dashboardSection ? dashboardName : task.creator_name || task.creator_id}
              </span>
              {!dashboardSection && task.group_id && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-slate-700 truncate max-w-[180px]">
                    {groupName}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className={statusTextColor}>{statusDisplay}</span>
              {task.is_fixed_assignment && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-blue-700">Fixed assignment</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <TaskDeadline task={task} />
              <span aria-hidden="true">·</span>
              <TaskMetricLines
                task={task}
                maxPoints={maxPoints}
                creditedPoints={creditedPoints}
                rewardFlashUntilMs={rewardFlashUntilMs}
              />
              {task.visibility === 'PRIVATE' && (
                <>
                  <span aria-hidden="true">·</span>
                  <Lock className="w-3 h-3 text-slate-400 shrink-0" aria-label="Private task" />
                </>
              )}
              {isCritical && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-red-600">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    Action Required
                  </span>
                </>
              )}
            </div>

            {(task.description || task.title) && (
              <p className="mt-1 rounded-lg border-l-4 border-blue-500 bg-blue-50/70 px-3 py-2 text-[13px] font-semibold text-slate-800 line-clamp-2 leading-relaxed">
                {task.description || task.title}
              </p>
            )}

            {isIncomingTransfer && (
              <div className="pt-0.5 text-xs font-medium text-amber-800">
                Incoming transfer awaiting your acceptance
              </div>
            )}

            {pendingModifyRequest && (
              <div
                className="pt-0.5 text-xs font-medium text-blue-700"
              >
                {isCreator
                  ? 'Modify request pending — open task to review and apply changes or decline'
                  : 'Modify request sent — waiting for creator review'}
              </div>
            )}

            {!['SUBMITTED', 'COMPLETED'].includes(task.status) &&
              (task.last_submission_decision === 'REVOKED' ||
                task.last_submission_decision === 'DECLINED') && (
                <div className="pt-0.5 text-xs font-medium text-amber-800">
                  {task.last_submission_decision === 'REVOKED'
                    ? 'Completion request revoked — returned to you'
                    : 'Completion declined — returned to you'}
                  {task.last_submission_note ? ` ("${task.last_submission_note}")` : ''}
                </div>
              )}

            {/* Inline Workflow Step Buttons (when task has workflow steps) */}
            {(task.steps?.length || 0) > 0 && (
              <div
                className="pt-1.5 flex flex-wrap items-center gap-1.5"
                onClick={(e) => e.stopPropagation()}
              >
                {task.steps!.map((s) => {
                  const done = s.status === 'COMPLETED';
                  return (
                    <button
                      key={s.id}
                      type="button"
                      disabled={busy || done}
                      onClick={(e) => handleCompleteWorkflowStep(e, s.id)}
                      className={`min-h-[30px] px-2.5 py-1 rounded-lg border text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap ${
                        done
                          ? 'border-emerald-200/80 bg-emerald-50/70 text-emerald-700 cursor-default'
                          : 'border-slate-200 bg-slate-50/60 text-slate-700 hover:bg-white hover:border-blue-400 hover:text-blue-700'
                      }`}
                      title={done ? `Step ${s.step_order} completed` : `Complete Step ${s.step_order}: ${s.title}`}
                    >
                      {done && <Check className="w-3 h-3 shrink-0" />}
                      <span className="truncate max-w-[160px]">
                        Step {s.step_order}: {s.title}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Zone: Compact live metrics beside task actions */}
          <div
            className="w-full lg:w-auto lg:max-w-[560px] shrink-0 lg:border-l lg:border-slate-100 lg:pl-4 flex flex-wrap items-center gap-1.5 lg:justify-end"
            onClick={(e) => e.stopPropagation()}
          >
            {!task.pending_transfer_to_id &&
              (isGroupLifecycle ? isGroupMember : isCurrentHolder) &&
              !isCreator &&
              COMPLETABLE_TASK_STATUSES.has(task.status) && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => togglePanel(e, 'confirm-complete')}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  Task Complete
                </button>
              </>
            )}

            {!task.pending_transfer_to_id &&
              task.status === 'SUBMITTED' &&
              isCreator && !isCurrentHolder && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => {
                      if (task.task_type === 'GROUP' && task.current_points > 0) togglePanel(e, 'reward-recipient');
                      else void handleSubmissionReview('ACCEPT', e);
                    }}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Accept
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => handleSubmissionReview('REVOKE', e)}
                    title="Revoke completion request and return task to holder"
                    className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-amber-300 bg-white text-amber-800 text-xs font-semibold hover:bg-amber-50 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Revoke
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => handleSubmissionReview('DECLINE', e)}
                    title="Decline completion and return task to holder"
                    className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-white text-red-700 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    Decline
                  </button>
                </>
              )}

            {canOpenTransferControls && (
              <button
                type="button"
                onClick={toggleTransferPanel}
                className={`min-h-[38px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap ${
                  openPanel === 'transfer'
                    ? 'border-blue-600 bg-blue-100 text-blue-800'
                    : 'border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100'
                }`}
                title="Transfer this task"
              >
                <Users className="w-3.5 h-3.5" />
                {openPanel === 'transfer' ? 'Close Transfer' : 'Transfer'}
              </button>
            )}

            {/* Quick Status Actions */}
            {canCancelTask && (
              <button
                type="button"
                aria-label={`Change ${task.title} status to Cancelled`}
                disabled={busy}
                onClick={(e) => handleStatusChange('CANCELLED', e)}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                Cancelled
              </button>
            )}

            {isCreator && !['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status) && (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  if (openPanel === 'adjust') {
                    setOpenPanel('none');
                    return;
                  }
                  const dateTime = getLocalDateTimeInputs(task.completion_deadline);
                  setRewardInput(String(task.current_points));
                  setRewardReason('');
                  setDeadlineDate(dateTime.date);
                  setDeadlineTime(dateTime.time);
                  setOpenPanel('adjust');
                }}
                aria-expanded={openPanel === 'adjust'}
                className={`min-h-[38px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap ${
                  openPanel === 'adjust'
                    ? 'border-blue-600 bg-blue-50 text-blue-700'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Pencil className="w-3.5 h-3.5" />
                Points / Time
              </button>
            )}

            {/* Creator Actions (Edit / Republish / Delete) */}
            {isCreator && isPreAcceptance && onEditTask && (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  onEditTask(task);
                }}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
            )}

            {isCreator && ['RETURNED', 'EXPIRED'].includes(task.status) && onRepublishTask && (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  onRepublishTask(task);
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Republish
              </button>
            )}

            {isCreator && onDeleteTask && (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteTask(task);
                }}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50/50 text-red-700 text-xs font-semibold hover:bg-red-100 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            )}

            {/* Add Note Button */}
            <button
              type="button"
              onClick={(e) => togglePanel(e, 'note')}
              aria-expanded={openPanel === 'note'}
              className={`min-h-[38px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                openPanel === 'note'
                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>
                Notes
                {(task.unread_note_count ?? 0) > 0 ? ` (${task.unread_note_count})` : ''}
              </span>
            </button>

            {task.task_type === 'INDIVIDUAL' && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenTaskChat(task);
                }}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Message</span>
              </button>
            )}
          </div>
        </div>

        {openPanel === 'confirm-complete' && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50" onClick={(e) => e.stopPropagation()}>
            <p className="text-sm font-semibold">Are you sure you have completed this task?</p>
            <p className="text-xs text-slate-600 mt-1">The task creator will review your request.</p>
            <div className="flex gap-2 mt-3">
              <button type="button" disabled={busy} onClick={(e) => { setOpenPanel('none'); void handleStatusChange('SUBMITTED', e); }} className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white">Confirm</button>
              <button type="button" onClick={() => setOpenPanel('none')} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">Cancel</button>
            </div>
          </div>
        )}
        {openPanel === 'reward-recipient' && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50" onClick={(e) => e.stopPropagation()}>
            <p className="text-sm font-semibold">Choose members and enter points for each</p>
            <p className="mt-1 text-xs text-slate-600">Leave a field empty to exclude that member.</p>
            {rewardMembers.map((member) => (
              <label key={member.id} className="mt-2 flex items-center justify-between gap-3 text-sm">
                <span>{member.name}</span>
                <input type="number" min="1" max="1000000" step="1" aria-label={`Points for ${member.name}`}
                  value={rewardAmounts[member.id] || ''}
                  onChange={(e) => setRewardAmounts((current) => ({ ...current, [member.id]: e.target.value }))}
                  className="w-28 rounded-lg border border-slate-300 p-2" />
              </label>
            ))}
            {!loadingRewardMembers && rewardMembers.length === 0 && <p className="mt-1 text-xs text-red-700">No eligible group member is available.</p>}
            <div className="flex gap-2 mt-3">
              <button type="button" disabled={busy || !Object.values(rewardAmounts).some((value) => value.trim())} onClick={(e) => void handleSubmissionReview('ACCEPT', e)} className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Approve completion</button>
              <button type="button" onClick={() => setOpenPanel('none')} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">Cancel</button>
            </div>
          </div>
        )}

        {openPanel === 'transfer' && (
          <div
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="px-4 py-3 border-t border-blue-200 bg-blue-50/50 space-y-2"
          >
            <form onSubmit={handleInlineTransfer} className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-slate-700" htmlFor={`transfer-search-${task.id}`}>
                Find any user by name or user ID
              </label>
              <input
                id={`transfer-search-${task.id}`}
                value={transferSearch}
                onChange={(e) => setTransferSearch(e.target.value)}
                placeholder="Search users (at least 2 characters)"
                className="min-h-[38px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
              />
              {searchingTransferUsers && <p className="text-xs text-slate-600">Searching users...</p>}
              {!searchingTransferUsers && transferSearch.trim().length >= 2 && transferSearchResults.length === 0 && (
                <p className="text-xs text-slate-600">No matching users found.</p>
              )}
              {transferSearchResults.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {transferSearchResults.map((user) => (
                    <button
                      key={user.id}
                      type="button"
                      aria-pressed={transferTarget === `user:${user.id}`}
                      onClick={() => {
                        setSelectedSearchUser(user);
                        setTransferTarget(`user:${user.id}`);
                      }}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-medium ${
                        transferTarget === `user:${user.id}`
                          ? 'border-blue-600 bg-blue-100 text-blue-900'
                          : 'border-slate-300 bg-white text-slate-700 hover:border-blue-400'
                      }`}
                    >
                      {user.name} (@{user.user_code})
                    </button>
                  ))}
                </div>
              )}
              {selectedSearchUser && transferTarget === `user:${selectedSearchUser.id}` && (
                <p className="text-xs text-blue-800">
                  Selected: {selectedSearchUser.name} (@{selectedSearchUser.user_code})
                </p>
              )}
              {loadingTransferUsers ? (
                  <p className="text-xs text-slate-600 py-2">Loading accepted users…</p>
                ) : transferUsers.length === 0 && groups.length === 0 && !transferTarget ? (
                  <p className="text-xs text-slate-600 py-2">
                    Search for a user to transfer this task to.
                  </p>
                ) : (
                  <>
                    {transferUsers.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-slate-700">Accepted users</div>
                        <div className="flex flex-wrap gap-1.5">
                          {transferUsers.map((user) => {
                            const value = `user:${user.id}`;
                            const selected = transferTarget === value;
                            return (
                              <button
                                key={user.id}
                                type="button"
                                aria-pressed={selected}
                                onClick={() => setTransferTarget(value)}
                                className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-medium ${
                                  selected
                                    ? 'border-blue-600 bg-blue-100 text-blue-900'
                                    : 'border-slate-300 bg-white text-slate-700 hover:border-blue-400'
                                }`}
                              >
                                {user.name} (@{user.user_code})
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {groups.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-slate-700">Groups</div>
                        <div className="flex flex-wrap gap-1.5">
                          {groups.map((group) => {
                            const value = `group:${group.id}`;
                            const selected = transferTarget === value;
                            return (
                              <button
                                key={group.id}
                                type="button"
                                aria-pressed={selected}
                                onClick={() => setTransferTarget(value)}
                                className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-medium ${
                                  selected
                                    ? 'border-blue-600 bg-blue-100 text-blue-900'
                                    : 'border-slate-300 bg-white text-slate-700 hover:border-blue-400'
                                }`}
                              >
                                {group.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <textarea
                      required
                      minLength={1}
                      maxLength={1000}
                      value={transferNote}
                      onChange={(e) => setTransferNote(e.target.value)}
                      placeholder="Required: add a remark for the recipient"
                      aria-label="Required transfer remark"
                      className="min-h-[72px] min-w-0 flex-1 px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                    />
                    <button
                      type="submit"
                      disabled={busy || !transferTarget || !transferNote.trim()}
                      className="min-h-[40px] px-4 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send Transfer
                    </button>
                  </>
                )}
            </form>
          </div>
        )}

        {openPanel === 'adjust' && (
          <div
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="space-y-3 border-t border-slate-200 bg-slate-50/70 px-4 py-3"
          >
            <form onSubmit={handleUpdateReward} className="flex flex-col gap-2 sm:flex-row">
              <label className="sr-only" htmlFor={`task-points-${task.id}`}>
                Reward points
              </label>
              <input
                id={`task-points-${task.id}`}
                type="number"
                min={10}
                step={1}
                required
                value={rewardInput}
                onChange={(e) => setRewardInput(e.target.value)}
                className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm"
              />
              <input
                type="text"
                maxLength={500}
                value={rewardReason}
                onChange={(e) => setRewardReason(e.target.value)}
                aria-label="Reason for reward adjustment"
                placeholder="Reason (optional)"
                className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm"
              />
              <button
                type="submit"
                disabled={busy || Number(rewardInput) < 10 || Number(rewardInput) === task.current_points}
                className="min-h-[40px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Update points
              </button>
            </form>
            <form onSubmit={handleUpdateDeadline} className="flex flex-col gap-2 sm:flex-row">
              <label className="sr-only" htmlFor={`task-deadline-date-${task.id}`}>
                Completion date
              </label>
              <input
                id={`task-deadline-date-${task.id}`}
                type="date"
                required
                min={getLocalDateTimeInputs(new Date().toISOString()).date}
                value={deadlineDate}
                onChange={(e) => setDeadlineDate(e.target.value)}
                className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm"
              />
              <label className="sr-only" htmlFor={`task-deadline-time-${task.id}`}>
                Completion time
              </label>
              <input
                id={`task-deadline-time-${task.id}`}
                type="time"
                required
                value={deadlineTime}
                onChange={(e) => setDeadlineTime(e.target.value)}
                className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm"
              />
              <button
                type="submit"
                disabled={busy || !deadlineDate || !deadlineTime}
                className="min-h-[40px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Update deadline
              </button>
            </form>
          </div>
        )}

        {openPanel === 'note' && (
          <div
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 space-y-3"
          >
            <h3 className="text-xs font-semibold text-slate-900">Task notes</h3>
            {notesError && (
              <div role="alert" className="flex items-center gap-2 text-xs text-red-700">
                <span>{notesError}</span>
                <button type="button" onClick={() => setNotesVersion((version) => version + 1)} className="font-semibold underline">
                  Retry
                </button>
              </div>
            )}
            {loadingNotes ? (
              <p className="text-xs text-slate-600">Loading notes...</p>
            ) : notes.length === 0 && !notesError ? (
              <p className="text-xs text-slate-600">No notes yet.</p>
            ) : (
              <div className="max-h-52 space-y-2 overflow-y-auto">
                {notes.map((note) => (
                  <div key={note.id} className="rounded-lg border border-slate-200 bg-white p-2.5">
                    <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-600">
                      <strong className="text-slate-900">{note.author_name || 'User'}</strong>
                      <time dateTime={note.created_at}>{new Date(note.created_at).toLocaleString()}</time>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">{note.body}</p>
                  </div>
                ))}
              </div>
            )}
            <form onSubmit={handleSaveNote} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                required
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                placeholder="Write a note for this task..."
                className="flex-1 min-w-0 min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
              />
              <button
                type="submit"
                disabled={busy || !noteBody.trim()}
                className="min-h-[40px] px-4 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                Save
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }
);

HorizontalTaskBox.displayName = 'HorizontalTaskBox';
