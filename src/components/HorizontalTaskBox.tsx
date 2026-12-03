import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  FileText,
  Lock,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  GroupDTO,
  TaskChatParticipantDTO,
  TaskCommentDTO,
  TaskDTO,
  UserProfile,
} from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { TaskMetricLines } from './TaskMetricLines';

interface HorizontalTaskBoxProps {
  task: TaskDTO;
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
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

const PRE_ACCEPTANCE_STATUSES = ['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'];

const STATUS_LABELS: Record<string, string> = {
  ACCEPTED: 'Accepted',
  IN_PROGRESS: 'In Progress',
  PAUSED: 'Paused',
  BLOCKED: 'Blocked',
  SUBMITTED: 'Submitted',
  REOPENED: 'Reopened',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};

function formatDateTimeLabel(iso?: string | null): string {
  if (!iso) return 'No deadline';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'No deadline';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export const HorizontalTaskBox: React.FC<HorizontalTaskBoxProps> = React.memo(
  ({
    task,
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
    onRefresh,
    onToast,
  }) => {
    const [busy, setBusy] = useState(false);
    const [openPanel, setOpenPanel] = useState<'none' | 'note' | 'message' | 'pause'>('none');

    // Inline Note composer state (simple note box + Save only)
    const [noteBody, setNoteBody] = useState('');

    // Inline Pause Request reason state
    const [pauseReason, setPauseReason] = useState('');

    // Inline Per-Task Direct Chat (Writer <-> Task Creator) state
    const [messages, setMessages] = useState<TaskCommentDTO[]>([]);
    const [chatParticipants, setChatParticipants] = useState<TaskChatParticipantDTO[]>([]);
    const [selectedParticipantId, setSelectedParticipantId] = useState<string>('');
    const [loadingMessages, setLoadingMessages] = useState(false);
    const [messageText, setMessageText] = useState('');

    const isIncomingTransfer = task.pending_transfer_to_id === activeUser.id;
    const isCurrentHolder = task.assignee_id === activeUser.id;
    const isCreator = task.creator_id === activeUser.id;
    const isGroupTask = task.task_type === 'GROUP' && Boolean(task.group_id);
    const taskGroupName =
      task.group_name ||
      groups.find((g) => g.id === task.group_id)?.name ||
      'Group';
    const isPreAcceptance = PRE_ACCEPTANCE_STATUSES.includes(task.status);
    const isGroupMember = Boolean(
      task.group_id && groups.some((g) => g.id === task.group_id)
    );
    const isVerifierOrApprover =
      isCreator ||
      task.verifier_id === activeUser.id ||
      task.approver_id === activeUser.id;

    const canAcceptTask =
      !task.pending_transfer_to_id &&
      ['PUBLISHED', 'ASSIGNED'].includes(task.status) &&
      ((task.task_type === 'GROUP' && (isGroupMember || isCreator)) ||
        (task.task_type === 'INDIVIDUAL' && (!task.assignee_id || task.assignee_id === activeUser.id)));

    const isActiveLifecycle = [
      'ACCEPTED',
      'IN_PROGRESS',
      'PAUSED',
      'BLOCKED',
      'REOPENED',
      'SUBMITTED',
    ].includes(task.status);

    const pendingModifyOrPause = (task.modify_requests || []).find((mr) => mr.status === 'PENDING');
    const isPendingPauseRequest = pendingModifyOrPause?.request_type === 'PAUSE';

    let statusOptions: string[] = [];
    if (isActiveLifecycle && !task.pending_transfer_to_id) {
      if (task.status === 'SUBMITTED') {
        // Submitted tasks use dedicated Accept / Revoke / Decline review actions
        statusOptions = [];
      } else if (isCurrentHolder && !isCreator) {
        // Non-creator task holders must use Request Pause instead of direct PAUSED
        statusOptions = ['ACCEPTED', 'IN_PROGRESS', 'BLOCKED', 'SUBMITTED'];
        if (isVerifierOrApprover) {
          statusOptions.push('COMPLETED');
        }
      } else if (isCurrentHolder && isCreator) {
        statusOptions = ['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'SUBMITTED', 'COMPLETED'];
      } else if (isVerifierOrApprover) {
        statusOptions = [
          'ACCEPTED',
          'IN_PROGRESS',
          'PAUSED',
          'BLOCKED',
          'REOPENED',
          'COMPLETED',
          'CANCELLED',
        ];
      }
      if (statusOptions.length > 0 && !statusOptions.includes(task.status)) {
        statusOptions = [task.status, ...statusOptions];
      }
    }

    const shouldBlink =
      !reducedMotion && blinkingEnabled && (task.has_unread_alert || isIncomingTransfer);
    const isDeadlineSoon =
      Boolean(task.completion_deadline) &&
      !['COMPLETED', 'CANCELLED'].includes(task.status) &&
      new Date(task.completion_deadline!).getTime() - Date.now() < 1800_000;
    const isCritical = Boolean(task.has_critical_alert || isDeadlineSoon);

    const handleAccept = async (e: React.MouseEvent) => {
      e.stopPropagation();
      setBusy(true);
      try {
        await api.request(`/tasks/${task.id}/accept`, { method: 'POST' });
        onToast(
          isIncomingTransfer
            ? `Accepted transferred task "${task.title}"`
            : `Accepted "${task.title}"`
        );
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to accept task', true);
      } finally {
        setBusy(false);
      }
    };

    const handleDeclineTransfer = async (e: React.MouseEvent) => {
      e.stopPropagation();
      setBusy(true);
      try {
        await api.request(`/tasks/${task.id}/transfer/decline`, { method: 'POST' });
        onToast(`Declined transfer of "${task.title}"`);
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to decline transfer', true);
      } finally {
        setBusy(false);
      }
    };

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

    const handleSendPauseRequest = async (e: React.FormEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!pauseReason.trim()) {
        onToast('Please enter a reason note for requesting to pause this task.', true);
        return;
      }
      setBusy(true);
      try {
        await api.request(`/tasks/${task.id}/modify-requests`, {
          method: 'POST',
          body: JSON.stringify({
            request_type: 'PAUSE',
            reason: pauseReason.trim(),
          }),
        });
        setPauseReason('');
        setOpenPanel('none');
        onToast('Pause request sent to task creator with your reason note');
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to send pause request', true);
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
          body: JSON.stringify({ decision }),
        });
        onToast(
          decision === 'ACCEPT'
            ? `Submission accepted — "${task.title}" completed`
            : decision === 'REVOKE'
            ? `Submission revoked — "${task.title}" returned to user before submission stage`
            : `Submission declined — "${task.title}" returned to user before submission stage`
        );
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to review submission', true);
      } finally {
        setBusy(false);
      }
    };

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

    const loadTaskMessages = async () => {
      setLoadingMessages(true);
      try {
        const res = await api.request<{
          comments: TaskCommentDTO[];
          participants?: TaskChatParticipantDTO[];
        }>(`/tasks/${encodeURIComponent(task.id)}/comments`);
        setMessages(res.comments || []);
        const parts = res.participants || [];
        setChatParticipants(parts);
        setSelectedParticipantId((prev) => {
          if (prev && parts.some((p) => p.id === prev)) return prev;
          return parts[0]?.id || (isCreator ? task.assignee_id || '' : task.creator_id);
        });
      } catch {
        // ignore transient
      } finally {
        setLoadingMessages(false);
      }
    };

    // Real-time task message listener so creator & writer see messages live in this task's chat
    useEffect(() => {
      if (openPanel !== 'message') return;
      const handler = (ev: Event) => {
        const detail = (ev as CustomEvent<{ taskId?: string; comment?: TaskCommentDTO }>).detail;
        if (!detail || detail.taskId !== task.id) return;
        const incoming = detail.comment;
        if (incoming && incoming.id) {
          setMessages((prev) => (prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]));
        }
        void loadTaskMessages();
      };
      window.addEventListener('pulsegrid:task_message', handler);
      return () => window.removeEventListener('pulsegrid:task_message', handler);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openPanel, task.id]);

    const visibleTaskMessages = useMemo(() => {
      if (isGroupTask) return messages;
      if (!isCreator) return messages;
      if (!selectedParticipantId) return messages;
      return messages.filter(
        (m) =>
          m.author_id === selectedParticipantId ||
          m.recipient_id === selectedParticipantId ||
          !m.recipient_id
      );
    }, [messages, isGroupTask, isCreator, selectedParticipantId]);

    const togglePanel = (e: React.MouseEvent, panel: 'note' | 'message' | 'pause') => {
      e.stopPropagation();
      if (openPanel === panel) {
        setOpenPanel('none');
      } else {
        setOpenPanel(panel);
        if (panel === 'message') {
          void loadTaskMessages();
        }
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
        setOpenPanel('none');
        onToast(`Note saved on "${task.title}"`);
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to save note', true);
      } finally {
        setBusy(false);
      }
    };

    const handleSendMessage = async (e: React.FormEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!messageText.trim()) return;
      setBusy(true);
      try {
        await api.request(`/tasks/${encodeURIComponent(task.id)}/comments`, {
          method: 'POST',
          body: JSON.stringify({
            body: messageText.trim(),
            recipient_id: isGroupTask
              ? null
              : isCreator
              ? selectedParticipantId || null
              : task.creator_id,
          }),
        });
        setMessageText('');
        await loadTaskMessages();
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to send message', true);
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
                {task.task_type === 'GROUP' ? 'Group' : 'Individual'}
              </span>
              {task.group_name && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-slate-700 truncate max-w-[180px]">
                    {task.group_name}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className={statusTextColor}>{statusDisplay}</span>
              {task.is_fixed_assignment && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-blue-700">Fixed · Auto-Accepted</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-slate-500">
                <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                {formatDateTimeLabel(task.completion_deadline)}
              </span>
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

            <h3 className="text-[15px] font-display font-bold text-slate-950 leading-snug truncate">
              {task.title}
            </h3>
            {task.description && (
              <p className="text-[13px] text-slate-600 line-clamp-2 leading-relaxed">
                {task.description}
              </p>
            )}

            {isIncomingTransfer && (
              <div className="pt-0.5 text-xs font-medium text-amber-800">
                Incoming transfer awaiting your acceptance
              </div>
            )}

            {isCreator &&
              task.is_fixed_assignment &&
              task.transfer_permission_status === 'REQUESTED' && (
                <div className="pt-0.5 text-xs font-medium text-amber-800">
                  Transfer permission requested by allotted user — open task to approve or deny
                </div>
              )}

            {pendingModifyOrPause && (
              <div
                className={`pt-0.5 text-xs font-medium ${
                  isPendingPauseRequest ? 'text-amber-800' : 'text-blue-700'
                }`}
              >
                {isPendingPauseRequest
                  ? isCreator
                    ? `Pause request: "${pendingModifyOrPause.reason}" — open task to pause, adjust time/points, shift user, or decline`
                    : `Pause request sent ("${pendingModifyOrPause.reason}") — waiting for creator decision`
                  : isCreator
                  ? 'Modify request pending — open task to review and apply changes or decline'
                  : 'Modify request sent — waiting for creator review'}
              </div>
            )}

            {!['SUBMITTED', 'COMPLETED'].includes(task.status) &&
              (task.last_submission_decision === 'REVOKED' ||
                task.last_submission_decision === 'DECLINED') && (
                <div className="pt-0.5 text-xs font-medium text-amber-800">
                  {task.last_submission_decision === 'REVOKED'
                    ? 'Submission revoked — returned to you before submission stage'
                    : 'Submission declined — returned to you before submission stage'}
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

          {/* Middle Zone: Two Thin Indicator Lines (Live Time D:H:M:S & Points) */}
          <div className="w-full lg:w-60 xl:w-68 shrink-0 lg:border-l lg:border-slate-100 lg:pl-5">
            <TaskMetricLines
              task={task}
              maxPoints={maxPoints}
              creditedPoints={creditedPoints}
              rewardFlashUntilMs={rewardFlashUntilMs}
              compact
            />
          </div>

          {/* Right Zone: All Step / Status Controls, Add Note & Message */}
          <div
            className="w-full lg:w-auto lg:max-w-[340px] shrink-0 lg:border-l lg:border-slate-100 lg:pl-4 flex flex-wrap items-center gap-1.5 lg:justify-end"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Transfer Accept / Decline */}
            {isIncomingTransfer && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleAccept}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Accept Transfer
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDeclineTransfer}
                  className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                >
                  Decline
                </button>
              </>
            )}

            {/* Open / Assigned Task Accept */}
            {canAcceptTask && (
              <button
                type="button"
                disabled={busy}
                onClick={handleAccept}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Accept
              </button>
            )}

            {/* Direct Lifecycle Step Buttons */}
            {!task.pending_transfer_to_id && isCurrentHolder && task.status === 'ACCEPTED' && (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => handleStatusChange('IN_PROGRESS', e)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                Start
              </button>
            )}

            {!task.pending_transfer_to_id && isCurrentHolder && task.status === 'IN_PROGRESS' && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => handleStatusChange('SUBMITTED', e)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  Submit
                </button>
                {isCreator ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => handleStatusChange('PAUSED', e)}
                    className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Pause
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || Boolean(pendingModifyOrPause)}
                    onClick={(e) => togglePanel(e, 'pause')}
                    className={`min-h-[38px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap transition-colors ${
                      openPanel === 'pause'
                        ? 'border-amber-600 bg-amber-50 text-amber-800'
                        : 'border-amber-300 bg-white text-amber-800 hover:bg-amber-50'
                    }`}
                  >
                    <Pause className="w-3.5 h-3.5" />
                    {isPendingPauseRequest ? 'Pause Requested' : 'Request Pause'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => handleStatusChange('BLOCKED', e)}
                  className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-white text-red-700 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <AlertOctagon className="w-3.5 h-3.5" />
                  Block
                </button>
              </>
            )}

            {!task.pending_transfer_to_id &&
              isCurrentHolder &&
              !isCreator &&
              ['ACCEPTED', 'BLOCKED', 'REOPENED'].includes(task.status) &&
              !pendingModifyOrPause && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => togglePanel(e, 'pause')}
                  className={`min-h-[38px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap transition-colors ${
                    openPanel === 'pause'
                      ? 'border-amber-600 bg-amber-50 text-amber-800'
                      : 'border-amber-300 bg-white text-amber-800 hover:bg-amber-50'
                  }`}
                >
                  <Pause className="w-3.5 h-3.5" />
                  Request Pause
                </button>
              )}

            {!task.pending_transfer_to_id &&
              isCurrentHolder &&
              (task.status === 'PAUSED' || task.status === 'BLOCKED') && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => handleStatusChange('IN_PROGRESS', e)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  Resume
                </button>
              )}

            {!task.pending_transfer_to_id && isCurrentHolder && task.status === 'REOPENED' && (
              <button
                type="button"
                disabled={busy}
                onClick={(e) => handleStatusChange('SUBMITTED', e)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                Resubmit
              </button>
            )}

            {!task.pending_transfer_to_id &&
              task.status === 'SUBMITTED' &&
              isVerifierOrApprover && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => handleSubmissionReview('ACCEPT', e)}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Accept
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => handleSubmissionReview('REVOKE', e)}
                    title="Revoke submission and return task to user before submission stage"
                    className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-amber-300 bg-white text-amber-800 text-xs font-semibold hover:bg-amber-50 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Revoke
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => handleSubmissionReview('DECLINE', e)}
                    title="Decline submission and send task back to user before submission stage"
                    className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-white text-red-700 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    Decline
                  </button>
                </>
              )}

            {/* Quick Status Selector */}
            {statusOptions.length > 0 && (
              <select
                aria-label={`Change status for ${task.title}`}
                disabled={busy}
                value={task.status}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => void handleStatusChange(e.target.value)}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-50"
              >
                {statusOptions.map((st) => (
                  <option key={st} value={st}>
                    {STATUS_LABELS[st] || st}
                  </option>
                ))}
              </select>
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

            {isCreator && (isPreAcceptance || task.status === 'CANCELLED') && onDeleteTask && (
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
              className={`min-h-[38px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                openPanel === 'note'
                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>
                Add Note
                {(task.unread_note_count ?? 0) > 0 ? ` (${task.unread_note_count})` : ''}
              </span>
            </button>

            {/* Message Button */}
            <button
              type="button"
              onClick={(e) => togglePanel(e, 'message')}
              className={`min-h-[38px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                openPanel === 'message'
                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Message</span>
            </button>
          </div>
        </div>

        {/* Inline Expandable Panel: Pause Request with Reason Note */}
        {openPanel === 'pause' && (
          <form
            onSubmit={handleSendPauseRequest}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="px-4 py-3 border-t border-amber-200 bg-amber-50/50 space-y-2"
          >
            <div className="text-xs font-semibold text-amber-900">
              Request Pause from Creator — Enter reason note (creator can pause, edit time/points, shift user, or decline)
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                required
                value={pauseReason}
                onChange={(e) => setPauseReason(e.target.value)}
                placeholder="Write reason note for pausing this task..."
                className="flex-1 min-w-0 min-h-[40px] px-3 rounded-lg border border-amber-300 bg-white text-sm"
              />
              <button
                type="submit"
                disabled={busy || !pauseReason.trim()}
                className="min-h-[40px] px-4 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Pause className="w-3.5 h-3.5" />
                Send Pause Request
              </button>
            </div>
          </form>
        )}

        {/* Inline Expandable Panel: Simple Note Box + Save Only */}
        {openPanel === 'note' && (
          <form
            onSubmit={handleSaveNote}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="px-4 py-3 border-t border-slate-200 bg-slate-50/70"
          >
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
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
            </div>
          </form>
        )}

        {/* Inline Expandable Panel: Group Task Chat (GROUP) or Direct Creator Chat (INDIVIDUAL) */}
        {openPanel === 'message' && (
          <div
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              {isGroupTask ? (
                <span className="inline-flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  Group chat:{' '}
                  <strong className="text-slate-900">{taskGroupName}</strong>
                  {chatParticipants.length > 0 && (
                    <span className="text-[11px] font-mono text-slate-500">
                      ({chatParticipants.length + 1} members)
                    </span>
                  )}
                </span>
              ) : !isCreator ? (
                <span>
                  Direct task chat with Creator:{' '}
                  <strong className="text-slate-900">{task.creator_name || 'Creator'}</strong>{' '}
                  <span className="font-mono text-blue-700">
                    @{task.creator_user_code || task.creator_id}
                  </span>
                </span>
              ) : chatParticipants.length > 1 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span>Direct task chat with:</span>
                  <select
                    value={selectedParticipantId}
                    onChange={(e) => setSelectedParticipantId(e.target.value)}
                    aria-label="Select task chat participant"
                    className="min-h-[32px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800"
                  >
                    {chatParticipants.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (@{p.user_code})
                      </option>
                    ))}
                  </select>
                </div>
              ) : chatParticipants.length === 1 ? (
                <span>
                  Direct task chat with:{' '}
                  <strong className="text-slate-900">{chatParticipants[0].name}</strong>{' '}
                  <span className="font-mono text-blue-700">@{chatParticipants[0].user_code}</span>
                </span>
              ) : (
                <span>Individual task chat — messages go directly between holder and creator</span>
              )}
              <span className="text-[11px] text-slate-500">
                {isGroupTask ? 'Group chat' : 'Direct to creator'}
              </span>
            </div>

            <div className="max-h-44 overflow-y-auto space-y-1.5">
              {loadingMessages ? (
                <p className="text-xs text-slate-500">
                  {isGroupTask ? 'Loading group chat...' : 'Loading task chat...'}
                </p>
              ) : visibleTaskMessages.length === 0 ? (
                <p className="text-xs text-slate-500">
                  {isGroupTask
                    ? `No messages in ${taskGroupName} group chat yet. Send a message to the group below.`
                    : isCreator
                    ? 'No messages on this task yet. Send a direct message related to this task below.'
                    : `No messages yet. Send a direct message to ${task.creator_name || 'the creator'} about this task.`}
                </p>
              ) : (
                visibleTaskMessages.map((m) => {
                  const isMine = m.author_id === activeUser.id;
                  const isAuthorCreator = m.author_id === task.creator_id;
                  return (
                    <div
                      key={m.id}
                      className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[85%] px-3 py-2 rounded-lg border text-xs ${
                          isMine
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white text-slate-800 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3 text-[11px] mb-0.5">
                          <span className={isMine ? 'font-semibold text-blue-100' : 'font-semibold text-slate-900'}>
                            {isMine ? 'You' : m.author_name}
                            {!isMine && isGroupTask && m.author_user_code && (
                              <span className="font-mono font-normal text-blue-700 ml-1">
                                @{m.author_user_code}
                              </span>
                            )}
                            {!isMine && isGroupTask && isAuthorCreator && (
                              <span className="font-normal text-slate-500 ml-1">(Creator)</span>
                            )}
                          </span>
                          <span className={`font-mono tabular-nums ${isMine ? 'text-blue-100' : 'text-slate-400'}`}>
                            {new Date(m.created_at).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: false,
                            })}
                          </span>
                        </div>
                        <p className="break-words leading-relaxed">{m.body}</p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <form
              onSubmit={handleSendMessage}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
            >
              <input
                type="text"
                required
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder={
                  isGroupTask
                    ? `Message ${taskGroupName} group chat about this task...`
                    : isCreator
                    ? 'Send a direct task message...'
                    : `Direct message to ${task.creator_name || 'creator'} about this task...`
                }
                className="flex-1 min-w-0 min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
              />
              <button
                type="submit"
                disabled={busy || !messageText.trim()}
                className="min-h-[40px] px-4 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                Send
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }
);

HorizontalTaskBox.displayName = 'HorizontalTaskBox';
