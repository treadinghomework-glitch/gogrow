import React, { useEffect, useState } from 'react';
import {
  AlertOctagon,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  Coins,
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
  ActivityFeedItemDTO,
  GroupDTO,
  TaskChatParticipantDTO,
  TaskCommentDTO,
  TaskDTO,
  TaskNoteDTO,
  TaskType,
  UserConnectionDTO,
  UserProfile,
} from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { computeLiveDecayingPoints, formatCountdown } from '../utils/soundAndHaptics';
import { useSecondClock } from '../utils/useSecondClock';
import { TaskMetricLines } from './TaskMetricLines';

interface TaskDetailSheetProps {
  task: TaskDTO | null;
  initialMode?: 'view' | 'edit' | 'republish';
  activeUser: UserProfile;
  allUsers: UserProfile[];
  groups: GroupDTO[];
  api: ApiClient;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

const PRE_ACCEPTANCE_STATUSES = ['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'];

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

export const TaskDetailSheet: React.FC<TaskDetailSheetProps> = React.memo(({
  task,
  initialMode = 'view',
  activeUser,
  allUsers,
  groups,
  api,
  onClose,
  onRefresh,
  onToast,
}) => {
  const nowMs = useSecondClock();
  const [tab, setTab] = useState<'overview' | 'notes' | 'comments'>('overview');
  const [notes, setNotes] = useState<TaskNoteDTO[]>([]);
  const [comments, setComments] = useState<TaskCommentDTO[]>([]);
  const [history, setHistory] = useState<ActivityFeedItemDTO[]>([]);
  const [addedUsers, setAddedUsers] = useState<UserConnectionDTO['other_user'][]>([]);

  // Pre-acceptance task edit / republish / delete state
  const [editingTask, setEditingTask] = useState(false);
  const [republishMode, setRepublishMode] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTaskType, setEditTaskType] = useState<TaskType>('INDIVIDUAL');
  const [editAssigneeId, setEditAssigneeId] = useState('');
  const [editGroupId, setEditGroupId] = useState('');
  const [editPoints, setEditPoints] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('');

  // Reward form
  const [rewardInput, setRewardInput] = useState<string>('');
  const [rewardReason, setRewardReason] = useState<string>('Priority incentive boost');

  // Simple Note form
  const [noteBody, setNoteBody] = useState('');

  // Per-Task Direct Chat form (Writer <-> Task Creator)
  const [commentText, setCommentText] = useState('');
  const [chatParticipants, setChatParticipants] = useState<TaskChatParticipantDTO[]>([]);
  const [selectedChatParticipantId, setSelectedChatParticipantId] = useState('');
  // Transfer form
  const [transferTargetId, setTransferTargetId] = useState('');
  const [transferNote, setTransferNote] = useState('');

  // Accepted / Allotted User Modify Request form state
  const [showModReqForm, setShowModReqForm] = useState(false);
  const [modReqTitle, setModReqTitle] = useState('');
  const [modReqDescription, setModReqDescription] = useState('');
  const [modReqPoints, setModReqPoints] = useState('');
  const [modReqDate, setModReqDate] = useState('');
  const [modReqTime, setModReqTime] = useState('');
  const [modReqAssigneeId, setModReqAssigneeId] = useState('');
  const [modReqReason, setModReqReason] = useState('');

  // Pause Request form state (Task Holder -> Creator)
  const [showPauseReqForm, setShowPauseReqForm] = useState(false);
  const [pauseReqReason, setPauseReqReason] = useState('');

  // Creator Modify/Pause Request Review (Full Editable Override + Status + Decline) state
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewDescription, setReviewDescription] = useState('');
  const [reviewPoints, setReviewPoints] = useState('');
  const [reviewDate, setReviewDate] = useState('');
  const [reviewTime, setReviewTime] = useState('');
  const [reviewAssigneeId, setReviewAssigneeId] = useState('');
  const [reviewStatus, setReviewStatus] = useState('');
  const [reviewNote, setReviewNote] = useState('');

  // Creator Post-Submission Review (Accept / Revoke / Decline) state
  const [submissionReviewNote, setSubmissionReviewNote] = useState('');

  const [busy, setBusy] = useState(false);

  const loadSubResources = async (taskId: string) => {
    try {
      const [nRes, cRes, hRes, connRes] = await Promise.all([
        api.request<{ notes: TaskNoteDTO[] }>(`/notes?taskId=${encodeURIComponent(taskId)}`),
        api.request<{
          comments: TaskCommentDTO[];
          participants?: TaskChatParticipantDTO[];
        }>(`/tasks/${encodeURIComponent(taskId)}/comments`),
        api.request<{ feed: ActivityFeedItemDTO[] }>(`/activity-feed?taskId=${encodeURIComponent(taskId)}`),
        api.request<{ connections: UserConnectionDTO[] }>('/connections'),
      ]);
      setNotes(nRes.notes);
      setComments(cRes.comments);
      const parts = cRes.participants || [];
      setChatParticipants(parts);
      setSelectedChatParticipantId((prev) =>
        prev && parts.some((p) => p.id === prev) ? prev : parts[0]?.id || ''
      );
      setHistory(hRes.feed);
      setAddedUsers(
        connRes.connections.filter((c) => c.status === 'ACCEPTED').map((c) => c.other_user)
      );
    } catch {
      // ignore transient
    }
  };

  useEffect(() => {
    if (!task) return;
    const isTaskCreator = task.creator_id === activeUser.id;
    const canEditNow = isTaskCreator && PRE_ACCEPTANCE_STATUSES.includes(task.status);
    const shouldOpenRepublish =
      initialMode === 'republish' && isTaskCreator && ['RETURNED', 'EXPIRED'].includes(task.status);
    const shouldOpenEdit = initialMode === 'edit' && canEditNow;

    setTab('overview');
    setConfirmDelete(false);
    setRepublishMode(shouldOpenRepublish);
    setEditingTask(shouldOpenRepublish || shouldOpenEdit);
    setRewardInput(String(task.current_points));
    setEditTitle(task.title);
    setEditDescription(task.description || '');
    setEditTaskType(task.task_type);
    setEditAssigneeId(task.assignee_id || '');
    setEditGroupId(task.group_id || groups[0]?.id || '');
    setEditPoints(String(task.current_points));
    const existingMs = task.completion_deadline ? new Date(task.completion_deadline).getTime() : 0;
    const isPastOrMissing = !existingMs || existingMs <= Date.now();
    const dt = toLocalDateAndTime(isPastOrMissing ? null : task.completion_deadline, 120);
    setEditDate(dt.date);
    setEditTime(dt.time);
    const transferableUsers = allUsers.filter(
      (u) => u.org_id === activeUser.org_id && u.id !== activeUser.id
    );
    setTransferTargetId(transferableUsers[0]?.id || '');
    setTransferNote('');

    // Initialize Modify Request form defaults from current task
    setShowModReqForm(false);
    setModReqTitle(task.title);
    setModReqDescription(task.description || '');
    setModReqPoints(String(task.current_points));
    setModReqDate(dt.date);
    setModReqTime(dt.time);
    setModReqAssigneeId(task.assignee_id || '');
    setModReqReason('');

    // Initialize Pause & Submission Review states
    setShowPauseReqForm(false);
    setPauseReqReason('');
    setSubmissionReviewNote('');

    // Initialize Creator Review form from pending modify/pause request (if any)
    const pendingReq = (task.modify_requests || []).find((mr) => mr.status === 'PENDING');
    if (pendingReq) {
      setReviewTitle(pendingReq.proposed_title ?? task.title);
      setReviewDescription(pendingReq.proposed_description ?? (task.description || ''));
      setReviewPoints(String(pendingReq.proposed_points ?? task.current_points));
      const revDeadline = pendingReq.proposed_completion_deadline || task.completion_deadline;
      const revMs = revDeadline ? new Date(revDeadline).getTime() : 0;
      const revDt = toLocalDateAndTime(!revMs || revMs <= Date.now() ? null : revDeadline, 120);
      setReviewDate(revDt.date);
      setReviewTime(revDt.time);
      setReviewAssigneeId(pendingReq.proposed_assignee_id ?? (task.assignee_id || ''));
      setReviewStatus(
        pendingReq.proposed_status || (pendingReq.request_type === 'PAUSE' ? 'PAUSED' : task.status)
      );
      setReviewNote('');
    } else {
      setReviewTitle(task.title);
      setReviewDescription(task.description || '');
      setReviewPoints(String(task.current_points));
      setReviewDate(dt.date);
      setReviewTime(dt.time);
      setReviewAssigneeId(task.assignee_id || '');
      setReviewStatus(task.status);
      setReviewNote('');
    }

    loadSubResources(task.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id, task?.updated_at, initialMode]);

  useEffect(() => {
    if (!task) return;
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ taskId?: string; comment?: TaskCommentDTO }>).detail;
      if (!detail || detail.taskId !== task.id) return;
      void loadSubResources(task.id);
    };
    window.addEventListener('pulsegrid:task_message', handler);
    return () => window.removeEventListener('pulsegrid:task_message', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id]);

  if (!task) return null;

  const livePts = computeLiveDecayingPoints(task, nowMs);
  const countdown = formatCountdown(task.completion_deadline, nowMs, task.created_at);
  const accCountdown = formatCountdown(task.acceptance_deadline, nowMs, task.created_at);
  const isCreator = task.creator_id === activeUser.id;
  const isCurrentHolder = task.assignee_id === activeUser.id;
  const isPendingTransferee = task.pending_transfer_to_id === activeUser.id;
  const isPendingTransferSender = task.pending_transfer_from_id === activeUser.id && Boolean(task.pending_transfer_to_id);
  const isPreAcceptance = PRE_ACCEPTANCE_STATUSES.includes(task.status);
  const isAcceptedActive =
    !isPreAcceptance && !['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status);
  const isVerifierOrApprover =
    task.creator_id === activeUser.id ||
    task.verifier_id === activeUser.id ||
    task.approver_id === activeUser.id;
  const transferableUsers = allUsers.filter(
    (u) => u.org_id === activeUser.org_id && u.id !== activeUser.id
  );
  const orgUsers = allUsers.filter((u) => u.org_id === activeUser.org_id);
  const modifyRequests = task.modify_requests || [];
  const pendingModifyRequest = modifyRequests.find((mr) => mr.status === 'PENDING') || null;
  const canRequestModify =
    isCurrentHolder &&
    ['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'REOPENED'].includes(task.status);

  const handleAccept = async () => {
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/accept`, { method: 'POST' });
      onToast(
        isPendingTransferee
          ? `Accepted transferred task "${task.title}"`
          : `Accepted "${task.title}"`
      );
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to accept task', true);
    } finally {
      setBusy(false);
    }
  };

  const handleTransferTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTargetId) {
      onToast('Select a user to transfer this task to.', true);
      return;
    }
    setBusy(true);
    try {
      const res = await api.request<{ target_name: string }>(`/tasks/${task.id}/transfer`, {
        method: 'POST',
        body: JSON.stringify({ targetUserId: transferTargetId, note: transferNote }),
      });
      setTransferNote('');
      onToast(`Transfer sent to ${res.target_name} (awaiting acceptance)`);
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to transfer task', true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeclineTransfer = async () => {
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/transfer/decline`, { method: 'POST' });
      onToast(`Declined transfer of "${task.title}"`);
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to decline transfer', true);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelTransfer = async () => {
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/transfer/cancel`, { method: 'POST' });
      onToast('Cancelled pending task transfer');
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to cancel transfer', true);
    } finally {
      setBusy(false);
    }
  };

  const handleRequestTransferPermission = async () => {
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/transfer-permission/request`, { method: 'POST' });
      onToast('Transfer permission requested from task creator');
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to request transfer permission', true);
    } finally {
      setBusy(false);
    }
  };

  const handleRespondTransferPermission = async (decision: 'APPROVE' | 'DENY') => {
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/transfer-permission/respond`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      onToast(
        decision === 'APPROVE'
          ? 'Approved transfer permission for the allotted user'
          : 'Transfer permission denied — task remains fixed to allotted user'
      );
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to update transfer permission', true);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitModifyRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = modReqTitle.trim();
    if (!trimmedTitle) {
      onToast('Task title cannot be empty.', true);
      return;
    }
    const parsedPts = Math.round(Number(modReqPoints));
    if (Number.isNaN(parsedPts) || parsedPts < 10) {
      onToast('Proposed points must be at least 10.', true);
      return;
    }
    const combinedDeadline = combineLocalDateTime(modReqDate, modReqTime);
    const existingDt = toLocalDateAndTime(task.completion_deadline, 120);
    const deadlineEdited = modReqDate !== existingDt.date || modReqTime !== existingDt.time;
    if (deadlineEdited && (!combinedDeadline || new Date(combinedDeadline).getTime() <= Date.now())) {
      onToast('Proposed time limit must be a future date and time.', true);
      return;
    }

    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/modify-requests`, {
        method: 'POST',
        body: JSON.stringify({
          proposed_title: trimmedTitle !== task.title ? trimmedTitle : null,
          proposed_description:
            modReqDescription.trim() !== (task.description || '').trim()
              ? modReqDescription.trim()
              : null,
          proposed_points: parsedPts !== task.current_points ? parsedPts : null,
          proposed_completion_deadline: deadlineEdited ? combinedDeadline : null,
          proposed_assignee_id:
            modReqAssigneeId && modReqAssigneeId !== task.assignee_id ? modReqAssigneeId : null,
          reason: modReqReason.trim(),
        }),
      });
      setShowModReqForm(false);
      setModReqReason('');
      onToast('Modification request sent to task creator');
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to send modification request', true);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitPauseRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pauseReqReason.trim()) {
      onToast('Please enter a reason note explaining why you want to pause this task.', true);
      return;
    }
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/modify-requests`, {
        method: 'POST',
        body: JSON.stringify({
          request_type: 'PAUSE',
          reason: pauseReqReason.trim(),
        }),
      });
      setShowPauseReqForm(false);
      setPauseReqReason('');
      onToast('Pause request sent to task creator with your reason note');
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to send pause request', true);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmissionReview = async (decision: 'ACCEPT' | 'REVOKE' | 'DECLINE') => {
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/submission-review`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          note: submissionReviewNote.trim(),
        }),
      });
      setSubmissionReviewNote('');
      onToast(
        decision === 'ACCEPT'
          ? `Submission accepted — credited ${livePts} pts`
          : decision === 'REVOKE'
          ? 'Submission revoked — task returned to user before submission stage'
          : 'Submission declined — task returned to user before submission stage'
      );
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to review submission', true);
    } finally {
      setBusy(false);
    }
  };

  const handleRespondModifyRequest = async (decision: 'APPROVE' | 'DECLINE') => {
    if (!pendingModifyRequest) return;
    if (decision === 'APPROVE') {
      if (!reviewTitle.trim()) {
        onToast('Task title is required.', true);
        return;
      }
      const parsedPts = Math.round(Number(reviewPoints));
      if (Number.isNaN(parsedPts) || parsedPts < 10) {
        onToast('Reward points must be at least 10.', true);
        return;
      }
    }

    const combinedDeadline = combineLocalDateTime(reviewDate, reviewTime);
    const existingDt = toLocalDateAndTime(task.completion_deadline, 120);
    const deadlineChanged = reviewDate !== existingDt.date || reviewTime !== existingDt.time;
    if (
      decision === 'APPROVE' &&
      deadlineChanged &&
      (!combinedDeadline || new Date(combinedDeadline).getTime() <= Date.now())
    ) {
      onToast('New time limit must be in the future.', true);
      return;
    }

    setBusy(true);
    try {
      await api.request(
        `/tasks/${task.id}/modify-requests/${pendingModifyRequest.id}/respond`,
        {
          method: 'POST',
          body: JSON.stringify(
            decision === 'DECLINE'
              ? {
                  decision: 'DECLINE',
                  response_note: reviewNote.trim(),
                }
              : {
                  decision: 'APPROVE',
                  title: reviewTitle.trim(),
                  description: reviewDescription.trim(),
                  points: Math.round(Number(reviewPoints)),
                  completion_deadline: deadlineChanged ? combinedDeadline : undefined,
                  assignee_id: reviewAssigneeId || undefined,
                  status: reviewStatus || undefined,
                  response_note: reviewNote.trim(),
                }
          ),
        }
      );
      setReviewNote('');
      const isPauseReq = pendingModifyRequest.request_type === 'PAUSE';
      onToast(
        decision === 'APPROVE'
          ? isPauseReq
            ? `Pause request processed (status: ${reviewStatus || 'PAUSED'})`
            : 'Modification request approved and task updated'
          : isPauseReq
          ? 'Pause request declined'
          : 'Modification request declined'
      );
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to process request', true);
    } finally {
      setBusy(false);
    }
  };

  const handleStatusChange = async (nextStatus: string, completionMinutes?: number) => {
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus, completion_minutes: completionMinutes }),
      });
      onToast(`Task status updated to ${nextStatus}`);
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Status update failed', true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTaskEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTitle.trim()) {
      onToast('Task title is required.', true);
      return;
    }
    const pts = Math.round(Number(editPoints));
    if (Number.isNaN(pts) || pts < 10) {
      onToast('Reward points must be at least 10.', true);
      return;
    }
    const compIso = combineLocalDateTime(editDate, editTime);
    if (!compIso || new Date(compIso).getTime() <= Date.now()) {
      onToast('Please select a future completion date and time.', true);
      return;
    }
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          description: editDescription.trim(),
          task_type: editTaskType,
          assignee_id: editTaskType === 'INDIVIDUAL' ? editAssigneeId : null,
          group_id: editTaskType === 'GROUP' ? editGroupId : null,
          base_points: pts,
          completion_deadline: compIso,
          republish: republishMode,
        }),
      });
      setEditingTask(false);
      setRepublishMode(false);
      onToast(republishMode ? `Republished "${editTitle.trim()}"` : 'Task updated successfully');
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update task', true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTask = async () => {
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}`, { method: 'DELETE' });
      onToast(`Deleted "${task.title}"`);
      onClose();
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete task', true);
    } finally {
      setBusy(false);
    }
  };

  const handleRewardUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Math.round(Number(rewardInput));
    if (Number.isNaN(num) || num < 10) {
      onToast('Reward points must be at least 10.', true);
      return;
    }
    if (isAcceptedActive && num <= task.current_points) {
      onToast(
        `After acceptance, reward points can only be increased (must be higher than ${task.current_points} pts).`,
        true
      );
      return;
    }
    setBusy(true);
    try {
      const res = await api.request<{ delta: number }>(`/tasks/${task.id}/reward`, {
        method: 'PATCH',
        body: JSON.stringify({ newPoints: num, reason: rewardReason }),
      });
      onToast(`Reward updated (${res.delta >= 0 ? '+' : ''}${res.delta} pts) and synced live`);
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update reward', true);
    } finally {
      setBusy(false);
    }
  };

  const handleExtendDeadline = async (extraMinutes: number) => {
    setBusy(true);
    try {
      const base = task.completion_deadline ? new Date(task.completion_deadline).getTime() : Date.now();
      const nextIso = new Date(Math.max(Date.now(), base) + extraMinutes * 60_000).toISOString();
      await api.request(`/tasks/${task.id}/deadline`, {
        method: 'PATCH',
        body: JSON.stringify({ completion_deadline: nextIso }),
      });
      onToast('Deadline rescheduled and obsolete reminders cancelled');
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Deadline update failed', true);
    } finally {
      setBusy(false);
    }
  };

  const handleStepAction = async (stepId: string, status: 'IN_PROGRESS' | 'BLOCKED' | 'COMPLETED') => {
    setBusy(true);
    try {
      await api.request(`/steps/${stepId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      onToast(`Step updated to ${status}`);
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update step', true);
    } finally {
      setBusy(false);
    }
  };

  const handleSubtaskToggle = async (subId: string, current: string) => {
    try {
      await api.request(`/subtasks/${subId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: current === 'COMPLETED' ? 'PENDING' : 'COMPLETED' }),
      });
      await onRefresh();
    } catch {
      // ignore
    }
  };

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteBody.trim()) return;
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
      onToast('Note saved');
      await onRefresh();
      await loadSubResources(task.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save note', true);
    } finally {
      setBusy(false);
    }
  };

  const handleAckNote = async (noteId: string) => {
    await api.request(`/notes/${noteId}/ack`, { method: 'POST' });
    onToast('Instruction note acknowledged');
    await loadSubResources(task.id);
    await onRefresh();
  };

  const handleReadNote = async (noteId: string) => {
    await api.request(`/notes/${noteId}/read`, { method: 'POST' });
    await loadSubResources(task.id);
    await onRefresh();
  };

  const isGroupTask = task.task_type === 'GROUP' && Boolean(task.group_id);
  const taskGroupName =
    task.group_name ||
    groups.find((g) => g.id === task.group_id)?.name ||
    'Group';

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentText.trim()) return;
    setBusy(true);
    try {
      await api.request(`/tasks/${task.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({
          body: commentText.trim(),
          recipient_id: isGroupTask
            ? null
            : isCreator
            ? selectedChatParticipantId || null
            : task.creator_id,
        }),
      });
      setCommentText('');
      await loadSubResources(task.id);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send message', true);
    } finally {
      setBusy(false);
    }
  };

  const unreadNoteCount = notes.filter((n) => !n.is_read).length;

  const taskTypeLabel = task.task_type === 'GROUP' ? 'Group' : 'Individual';

  const statusTextMap: Record<string, string> = {
    OPEN: 'Open',
    ACCEPTED: 'Accepted',
    IN_PROGRESS: 'In Progress',
    PAUSED: 'Paused',
    BLOCKED: 'Blocked',
    SUBMITTED: 'Submitted',
    REOPENED: 'Reopened',
    COMPLETED: 'Completed',
    RETURNED: 'Returned',
    EXPIRED: 'Expired',
    CANCELLED: 'Cancelled',
  };

  const statusToneMap: Record<string, string> = {
    COMPLETED: 'text-emerald-700',
    SUBMITTED: 'text-blue-700',
    IN_PROGRESS: 'text-blue-700',
    PAUSED: 'text-amber-700',
    BLOCKED: 'text-red-700',
    EXPIRED: 'text-red-700',
    RETURNED: 'text-amber-700',
    REOPENED: 'text-amber-700',
  };

  const readableStatus = statusTextMap[task.status] || task.status.replace(/_/g, ' ');
  const readableStatusTone = statusToneMap[task.status] || 'text-slate-600';

  return (
    <div className="fixed inset-0 z-50 flex items-end md:items-stretch md:justify-end bg-slate-900/35 backdrop-blur-[2px]">
      <div className="w-full md:max-w-2xl bg-white rounded-t-3xl md:rounded-none md:border-l border-slate-200/90 max-h-[92vh] md:max-h-screen flex flex-col shadow-2xl">
        {/* Mobile drag handle */}
        <div className="md:hidden pt-3 pb-1">
          <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto" />
        </div>

        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200/80 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
              <span className="font-semibold text-slate-700">{taskTypeLabel}</span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span>{task.category}</span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className={`font-semibold ${readableStatusTone}`}>{readableStatus}</span>
              {task.visibility === 'PRIVATE' && (
                <>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                    <Lock className="w-3 h-3" /> Private
                  </span>
                </>
              )}
            </div>
            <h2 className="mt-1 text-lg font-bold tracking-tight text-slate-900 leading-snug">{task.title}</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close task details"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Key Metric Strip + Two Thin Indicator Lines (Time & Points) */}
        <div className="px-6 py-3.5 bg-slate-50/70 border-b border-slate-200/80 space-y-2.5">
          <TaskMetricLines task={task} maxPoints={Math.max(task.current_points, task.base_points, 1000)} compact />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-0.5">
            <span>
              {task.group_name ? (
                <>
                  Group: <strong className="text-slate-900">{task.group_name}</strong>
                </>
              ) : (
                <span className="text-slate-500">Individual Task</span>
              )}
            </span>
            <span className="font-mono tabular-nums text-slate-500">
              {livePts.toLocaleString()} pts · {countdown.label}
            </span>
          </div>
        </div>

        {/* Tabs (Activity merged into Workflow & Actions) */}
        <div className="px-6 pt-2 border-b border-slate-200/80 flex items-center gap-1 overflow-x-auto bg-white">
          {(
            [
              { id: 'overview', label: 'Workflow & Actions' },
              { id: 'notes', label: `Notes (${notes.length})${unreadNoteCount > 0 ? ` · ${unreadNoteCount} new` : ''}` },
              { id: 'comments', label: `Task Chat (${comments.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`relative min-h-[42px] px-3.5 py-2 text-xs font-semibold whitespace-nowrap transition-colors ${
                tab === t.id
                  ? 'text-blue-700'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              {t.label}
              {tab === t.id && (
                <span className="absolute bottom-0 left-2.5 right-2.5 h-0.5 rounded-full bg-blue-600" />
              )}
            </button>
          ))}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto pg-scroll p-6 space-y-6">
          {tab === 'overview' && (
            <>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Scope & Instructions</h3>
                <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">{task.description}</p>
                <div className="mt-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5 text-xs text-slate-600">
                  <div>
                    First Creator: <strong className="text-slate-900">{task.creator_name}</strong>{' '}
                    <span className="font-mono text-blue-700">
                      @{task.creator_user_code || task.creator_id}
                    </span>
                    {task.creator_mobile_id ? ` · ${task.creator_mobile_id}` : ''}
                    {task.creator_email ? ` · ${task.creator_email}` : ''}
                  </div>
                  <div>
                    Current Holder:{' '}
                    {task.assignee_name ? (
                      <>
                        <strong className="text-slate-900">{task.assignee_name}</strong>{' '}
                        <span className="font-mono text-blue-700">
                          @{task.assignee_user_code || task.assignee_id}
                        </span>
                        {task.assignee_mobile_id ? ` · ${task.assignee_mobile_id}` : ''}
                        {task.task_type === 'GROUP' && task.group_name ? ` (Accepted on ${task.group_name})` : ''}
                      </>
                    ) : task.status === 'RETURNED' ? (
                      <strong className="text-slate-800">Returned to Creator</strong>
                    ) : (
                      <strong className="text-slate-800">Unclaimed</strong>
                    )}
                  </div>
                  {task.is_fixed_assignment && (
                    <div className="text-blue-800 font-medium">
                      Assignment: Fixed to allotted user (Auto-Accepted · Transfer locked without creator permission)
                    </div>
                  )}
                  <div>
                    Path:{' '}
                    <span className="font-mono text-slate-800">
                      @{task.creator_user_code || task.creator_id}
                      {(task.transfer_path || [])
                        .filter((s) => s.action_type === 'ACCEPTED' || s.action_type === 'TRANSFER_ACCEPTED')
                        .map((s) => ` → @${s.to_user_code || s.to_user_id}`)
                        .join('')}
                      {task.pending_transfer_to_user_code
                        ? ` → (Pending @${task.pending_transfer_to_user_code})`
                        : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-slate-500">
                    <span>
                      Acceptance window: <strong className="font-mono text-slate-800">{accCountdown.label}</strong>
                    </span>
                    {task.group_name && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          Group: <strong className="text-slate-800">{task.group_name}</strong>
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>
                      Reward Deal: <strong className="text-slate-800">{task.creator_name}</strong> ↔{' '}
                      <strong className="text-slate-800">
                        {task.assignee_name
                          ? `${task.assignee_name} (@${task.assignee_user_code || task.assignee_id})`
                          : 'Completing User'}
                      </strong>{' '}
                      ({task.status === 'COMPLETED' ? 'Settled' : 'Final Completer receives payout'})
                    </span>
                  </div>
                </div>
              </div>

              {/* Action Bar */}
              <div className="pt-4 border-t border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900 mb-3">Task Lifecycle Controls</h3>
                {task.pending_transfer_to_id && (
                  <div className="mb-3 p-3 rounded-lg border border-amber-200 bg-amber-50/70 text-xs text-amber-900">
                    Pending transfer from{' '}
                    <strong>{task.pending_transfer_from_name || task.pending_transfer_from_id}</strong>{' '}
                    (@{task.pending_transfer_from_user_code || task.pending_transfer_from_id}) to{' '}
                    <strong>{task.pending_transfer_to_name || task.pending_transfer_to_id}</strong>{' '}
                    (@{task.pending_transfer_to_user_code || task.pending_transfer_to_id})
                    {task.pending_transfer_note ? ` — "${task.pending_transfer_note}"` : ''}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {isPendingTransferee && (
                    <>
                      <button
                        disabled={busy}
                        onClick={handleAccept}
                        className="min-h-[44px] px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        Accept Transferred Task ({livePts} pts)
                      </button>
                      <button
                        disabled={busy}
                        onClick={handleDeclineTransfer}
                        className="min-h-[44px] px-4 py-2 rounded-lg border border-red-200 text-red-700 text-sm font-semibold hover:bg-red-50 whitespace-nowrap"
                      >
                        Decline Transfer
                      </button>
                    </>
                  )}
                  {isPendingTransferSender && (
                    <button
                      disabled={busy}
                      onClick={handleCancelTransfer}
                      className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50 whitespace-nowrap"
                    >
                      Cancel Pending Transfer
                    </button>
                  )}
                  {!task.pending_transfer_to_id &&
                    ['PUBLISHED', 'ASSIGNED'].includes(task.status) &&
                    (task.task_type === 'GROUP' || !task.assignee_id || task.assignee_id === activeUser.id) && (
                      <button
                        disabled={busy}
                        onClick={handleAccept}
                        className="min-h-[44px] px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        Accept Task ({livePts} pts)
                      </button>
                    )}
                  {task.status === 'ACCEPTED' && isCurrentHolder && !task.pending_transfer_to_id && (
                    <button
                      disabled={busy}
                      onClick={() => handleStatusChange('IN_PROGRESS')}
                      className="min-h-[44px] px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <Play className="w-4 h-4" />
                      Start Work
                    </button>
                  )}
                  {['ACCEPTED', 'IN_PROGRESS', 'BLOCKED', 'REOPENED'].includes(task.status) &&
                    isCurrentHolder &&
                    !task.pending_transfer_to_id && (
                      <>
                        {task.status === 'IN_PROGRESS' && (
                          <>
                            <button
                              disabled={busy}
                              onClick={() => handleStatusChange('SUBMITTED')}
                              className="min-h-[44px] px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 inline-flex items-center gap-2 whitespace-nowrap"
                            >
                              <Send className="w-4 h-4" />
                              Submit for Review
                            </button>
                            {isCreator ? (
                              <button
                                disabled={busy}
                                onClick={() => handleStatusChange('PAUSED')}
                                className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <Pause className="w-4 h-4" />
                                Pause
                              </button>
                            ) : (
                              !pendingModifyRequest && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setShowPauseReqForm((v) => !v);
                                    setShowModReqForm(false);
                                  }}
                                  className="min-h-[44px] px-4 py-2 rounded-lg border border-amber-300 bg-amber-50/50 text-amber-800 text-sm font-semibold hover:bg-amber-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                                >
                                  <Pause className="w-4 h-4" />
                                  {showPauseReqForm ? 'Cancel Pause Request' : 'Request Pause'}
                                </button>
                              )
                            )}
                            <button
                              disabled={busy}
                              onClick={() => handleStatusChange('BLOCKED')}
                              className="min-h-[44px] px-4 py-2 rounded-lg border border-red-300 text-red-700 text-sm font-medium hover:bg-red-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <AlertOctagon className="w-4 h-4" />
                              Mark Blocked
                            </button>
                          </>
                        )}
                        {task.status !== 'IN_PROGRESS' && !isCreator && !pendingModifyRequest && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setShowPauseReqForm((v) => !v);
                              setShowModReqForm(false);
                            }}
                            className="min-h-[44px] px-4 py-2 rounded-lg border border-amber-300 bg-amber-50/50 text-amber-800 text-sm font-semibold hover:bg-amber-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <Pause className="w-4 h-4" />
                            {showPauseReqForm ? 'Cancel Pause Request' : 'Request Pause'}
                          </button>
                        )}
                        {task.status === 'REOPENED' && (
                          <button
                            disabled={busy}
                            onClick={() => handleStatusChange('SUBMITTED')}
                            className="min-h-[44px] px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 inline-flex items-center gap-2 whitespace-nowrap"
                          >
                            <Send className="w-4 h-4" />
                            Resubmit for Review
                          </button>
                        )}
                      </>
                    )}
                  {task.status === 'PAUSED' && (isCurrentHolder || isCreator) && !task.pending_transfer_to_id && (
                    <button
                      disabled={busy}
                      onClick={() => handleStatusChange('IN_PROGRESS')}
                      className="min-h-[44px] px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 whitespace-nowrap"
                    >
                      Resume Work
                    </button>
                  )}
                  {['RETURNED', 'EXPIRED'].includes(task.status) && isCreator && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const existingMs = task.completion_deadline
                          ? new Date(task.completion_deadline).getTime()
                          : 0;
                        const dt = toLocalDateAndTime(
                          !existingMs || existingMs <= Date.now() ? null : task.completion_deadline,
                          120
                        );
                        setEditDate(dt.date);
                        setEditTime(dt.time);
                        setRepublishMode(true);
                        setEditingTask(true);
                        setConfirmDelete(false);
                      }}
                      className="min-h-[44px] px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      <RefreshCw className="w-4 h-4" />
                      Republish Task
                    </button>
                  )}
                  {isCreator && isPreAcceptance && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (editingTask) {
                            setEditingTask(false);
                            setRepublishMode(false);
                          } else {
                            setRepublishMode(false);
                            setEditingTask(true);
                          }
                        }}
                        className="min-h-[44px] px-3.5 py-2 rounded-lg border border-slate-300 text-slate-800 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>{editingTask && !republishMode ? 'Close Edit' : 'Edit Task'}</span>
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => handleExtendDeadline(60)}
                        className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-300 text-slate-700 text-xs font-medium hover:bg-slate-50 whitespace-nowrap"
                      >
                        +60m Deadline
                      </button>
                    </>
                  )}
                  {canRequestModify && !pendingModifyRequest && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setShowModReqForm((v) => !v)}
                      className="min-h-[44px] px-3.5 py-2 rounded-lg border border-blue-200 bg-blue-50/60 text-blue-800 text-xs font-semibold hover:bg-blue-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>{showModReqForm ? 'Close Modify Request' : 'Request Modification'}</span>
                    </button>
                  )}
                  {isCreator && (isPreAcceptance || task.status === 'CANCELLED') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDelete((v) => !v)}
                      className="min-h-[44px] px-3.5 py-2 rounded-lg border border-red-200 bg-red-50/60 text-red-700 text-xs font-semibold hover:bg-red-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Task
                    </button>
                  )}
                </div>

                {confirmDelete && isCreator && (isPreAcceptance || task.status === 'CANCELLED') && (
                  <div className="mt-3 p-3.5 rounded-xl border border-red-200 bg-red-50/70 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs font-medium text-red-900">
                      Delete <strong>{task.title}</strong> permanently?
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleDeleteTask}
                        className="min-h-[36px] px-3 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
                      >
                        Confirm Delete
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Creator Pre-Acceptance / Republish Full Editable Form */}
              {isCreator && isPreAcceptance && editingTask && (
                <form
                  onSubmit={handleSaveTaskEdit}
                  className="pt-4 border-t border-slate-200 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        {republishMode
                          ? 'Republish Returned Task (Edit All Details)'
                          : 'Edit Task & Schedule (Before Acceptance)'}
                      </h3>
                      {republishMode && (
                        <p className="text-xs text-slate-500 mt-0.5">
                          Update any fields, target user/group, reward points, date, and time before republishing.
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTask(false);
                        setRepublishMode(false);
                      }}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Task Title
                    </label>
                    <input
                      required
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Description
                    </label>
                    <textarea
                      rows={2}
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
                          className={`min-h-[34px] px-3 py-1 text-xs font-semibold rounded-md transition-colors ${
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
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
                      >
                        {task.assignee_id &&
                          !addedUsers.some((u) => u.id === task.assignee_id) && (
                            <option value={task.assignee_id}>
                              {task.assignee_name || task.assignee_id} (@
                              {task.assignee_user_code || task.assignee_id})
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
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
                      >
                        {groups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} (Admin: {g.leader_name})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Reward Pts
                      </label>
                      <input
                        required
                        type="number"
                        min={10}
                        value={editPoints}
                        onChange={(e) => setEditPoints(e.target.value)}
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Date</label>
                      <input
                        required
                        type="date"
                        value={editDate}
                        onChange={(e) => setEditDate(e.target.value)}
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Time</label>
                      <input
                        required
                        type="time"
                        value={editTime}
                        onChange={(e) => setEditTime(e.target.value)}
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={busy}
                      className="min-h-[42px] px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {republishMode && <RefreshCw className="w-3.5 h-3.5" />}
                      {republishMode ? 'Confirm & Republish Task' : 'Save Task Changes'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDelete(true)}
                      className="min-h-[42px] px-3.5 py-2 rounded-lg border border-red-200 bg-red-50/60 text-red-700 text-xs font-semibold hover:bg-red-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Task
                    </button>
                  </div>
                </form>
              )}

              {/* Returned / Declined Submission Banner (Task is Back Before Submission Stage) */}
              {!['SUBMITTED', 'COMPLETED'].includes(task.status) &&
                (task.last_submission_decision === 'REVOKED' ||
                  task.last_submission_decision === 'DECLINED') && (
                  <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/60 space-y-1 text-xs">
                    <div className="font-semibold text-amber-900">
                      {task.last_submission_decision === 'REVOKED'
                        ? 'Submission Revoked by Creator — Task Returned Before Submission Stage'
                        : 'Submission Declined by Creator — Task Returned Before Submission Stage'}
                    </div>
                    {task.last_submission_note && (
                      <div className="text-slate-700">Note: {task.last_submission_note}</div>
                    )}
                  </div>
                )}

              {/* Post-Submission Review Panel (Creator Accepts, Revokes to User, or Declines Back to Pre-Submission Stage) */}
              {task.status === 'SUBMITTED' && isVerifierOrApprover && !task.pending_transfer_to_id && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Submitted Task — Creator Review
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Accept to finalize and award {livePts.toLocaleString()} pts, or Revoke / Decline to send the task back to the user before the submission stage.
                      </p>
                    </div>
                    <span className="text-xs font-mono font-semibold text-blue-700">
                      AWAITING CREATOR
                    </span>
                  </div>

                  <div className="p-3.5 rounded-xl border border-blue-200 bg-blue-50/40 space-y-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Review Note / Reason (Optional)
                      </label>
                      <input
                        type="text"
                        value={submissionReviewNote}
                        onChange={(e) => setSubmissionReviewNote(e.target.value)}
                        placeholder="Add acceptance note, revoke reason, or feedback for the task holder..."
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSubmissionReview('ACCEPT')}
                        className="min-h-[42px] px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        Accept &amp; Credit {livePts.toLocaleString()} pts
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSubmissionReview('REVOKE')}
                        className="min-h-[42px] px-4 py-2 rounded-lg border border-amber-300 bg-white text-amber-900 text-xs font-semibold hover:bg-amber-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Revoke (Return to User)
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSubmissionReview('DECLINE')}
                        className="min-h-[42px] px-4 py-2 rounded-lg border border-red-200 bg-white text-red-700 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <X className="w-3.5 h-3.5" />
                        Decline Request
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Task Holder: Send Pause Request with Notes Reason */}
              {isCurrentHolder &&
                !isCreator &&
                showPauseReqForm &&
                !pendingModifyRequest &&
                ['ACCEPTED', 'IN_PROGRESS', 'BLOCKED', 'REOPENED'].includes(task.status) && (
                  <form
                    onSubmit={handleSubmitPauseRequest}
                    className="pt-4 border-t border-slate-200 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">
                          Send Pause Request to Creator
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Provide your pause reason note. The creator can pause the task, edit time or points, shift to another user, or decline.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowPauseReqForm(false)}
                        className="text-xs font-medium text-slate-500 hover:text-slate-800 whitespace-nowrap"
                      >
                        Cancel
                      </button>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Pause Reason / Notes *
                      </label>
                      <textarea
                        rows={2}
                        required
                        value={pauseReqReason}
                        onChange={(e) => setPauseReqReason(e.target.value)}
                        placeholder="Explain why you need to pause this task..."
                        className="w-full p-3 rounded-lg border border-amber-300 bg-white text-sm"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy || !pauseReqReason.trim()}
                      className="min-h-[42px] px-4 py-2 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      Send Pause Request to Creator
                    </button>
                  </form>
                )}

              {/* Accepted / Allotted User: Send Modification Request Form */}
              {canRequestModify && showModReqForm && !pendingModifyRequest && (
                <form
                  onSubmit={handleSubmitModifyRequest}
                  className="pt-4 border-t border-slate-200 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Request Task Modification from Creator
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Propose changes to title, description, points, time limit, or assigned user. Creator can apply any edits or decline.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowModReqForm(false)}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800 whitespace-nowrap"
                    >
                      Cancel
                    </button>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Proposed Title
                    </label>
                    <input
                      type="text"
                      required
                      value={modReqTitle}
                      onChange={(e) => setModReqTitle(e.target.value)}
                      className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Proposed Description
                    </label>
                    <textarea
                      rows={2}
                      value={modReqDescription}
                      onChange={(e) => setModReqDescription(e.target.value)}
                      className="w-full p-3 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Proposed Points
                      </label>
                      <input
                        type="number"
                        min={10}
                        required
                        value={modReqPoints}
                        onChange={(e) => setModReqPoints(e.target.value)}
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Time Limit Date
                      </label>
                      <input
                        type="date"
                        value={modReqDate}
                        onChange={(e) => setModReqDate(e.target.value)}
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Time Limit Clock
                      </label>
                      <input
                        type="time"
                        value={modReqTime}
                        onChange={(e) => setModReqTime(e.target.value)}
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Change Assigned User
                      </label>
                      <select
                        value={modReqAssigneeId}
                        onChange={(e) => setModReqAssigneeId(e.target.value)}
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm bg-white"
                      >
                        {orgUsers.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} (@{u.user_code}){u.id === task.assignee_id ? ' — Current' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Reason for Creator
                      </label>
                      <input
                        type="text"
                        value={modReqReason}
                        onChange={(e) => setModReqReason(e.target.value)}
                        placeholder="Explain why these changes are needed..."
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={busy}
                      className="min-h-[42px] px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send Modify Request to Creator
                    </button>
                  </div>
                </form>
              )}

              {/* Pending Pause or Modification Request (Creator Full Control: Pause / Status / Time / Points / Shift User / Decline) */}
              {pendingModifyRequest && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {pendingModifyRequest.request_type === 'PAUSE'
                        ? isCreator
                          ? 'Incoming Pause Request — Pause, Edit Time/Points, Shift User, or Decline'
                          : 'Pending Pause Request'
                        : isCreator
                        ? 'Incoming Modify Request — Edit Anything, Pause, Shift User, or Decline'
                        : 'Pending Modification Request'}
                    </h3>
                    <span className="text-xs font-mono font-semibold text-amber-800">
                      {pendingModifyRequest.request_type === 'PAUSE'
                        ? 'PAUSE REQUEST PENDING'
                        : 'PENDING REVIEW'}
                    </span>
                  </div>

                  <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/50 space-y-1.5 text-xs text-slate-700">
                    <div>
                      Requested by:{' '}
                      <strong className="text-slate-900">
                        {pendingModifyRequest.requester_name || pendingModifyRequest.requester_id}
                      </strong>{' '}
                      <span className="font-mono text-blue-700">
                        @{pendingModifyRequest.requester_user_code || pendingModifyRequest.requester_id}
                      </span>
                    </div>
                    {pendingModifyRequest.reason && (
                      <div>
                        Reason Note: <strong className="text-slate-900">{pendingModifyRequest.reason}</strong>
                      </div>
                    )}
                    <div className="pt-1 space-y-0.5 text-slate-700">
                      {pendingModifyRequest.request_type === 'PAUSE' && (
                        <div>
                          Requested Action: <strong className="text-amber-900">Pause Task</strong>
                        </div>
                      )}
                      {pendingModifyRequest.proposed_title && (
                        <div>
                          Proposed Title: <strong className="text-slate-900">{pendingModifyRequest.proposed_title}</strong>
                        </div>
                      )}
                      {pendingModifyRequest.proposed_description !== null && (
                        <div>
                          Proposed Description:{' '}
                          <strong className="text-slate-900">{pendingModifyRequest.proposed_description}</strong>
                        </div>
                      )}
                      {pendingModifyRequest.proposed_points !== null && (
                        <div>
                          Proposed Points:{' '}
                          <strong className="font-mono tabular-nums text-slate-900">
                            {pendingModifyRequest.proposed_points.toLocaleString()} pts
                          </strong>
                        </div>
                      )}
                      {pendingModifyRequest.proposed_completion_deadline && (
                        <div>
                          Proposed Time Limit:{' '}
                          <strong className="font-mono tabular-nums text-slate-900">
                            {new Date(pendingModifyRequest.proposed_completion_deadline).toLocaleString()}
                          </strong>
                        </div>
                      )}
                      {pendingModifyRequest.proposed_assignee_id && (
                        <div>
                          Proposed User:{' '}
                          <strong className="text-slate-900">
                            {pendingModifyRequest.proposed_assignee_name || pendingModifyRequest.proposed_assignee_id}
                          </strong>{' '}
                          <span className="font-mono text-blue-700">
                            @{pendingModifyRequest.proposed_assignee_user_code || pendingModifyRequest.proposed_assignee_id}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {isCreator && (
                    <div className="space-y-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
                      <p className="text-xs text-slate-600">
                        You have full control: pause or update task status, edit time limit, points, title, description, or shift this task to another user — or decline the request.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Task Status / Action
                          </label>
                          <select
                            value={reviewStatus}
                            onChange={(e) => setReviewStatus(e.target.value)}
                            className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-medium"
                          >
                            <option value="PAUSED">Paused</option>
                            <option value="IN_PROGRESS">In Progress (Keep Active)</option>
                            <option value="ACCEPTED">Accepted</option>
                            <option value="BLOCKED">Blocked</option>
                            <option value="REOPENED">Reopened</option>
                            <option value="CANCELLED">Cancelled</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Shift / Assigned User
                          </label>
                          <select
                            value={reviewAssigneeId}
                            onChange={(e) => setReviewAssigneeId(e.target.value)}
                            className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                          >
                            {orgUsers.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.name} (@{u.user_code})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Title
                        </label>
                        <input
                          type="text"
                          value={reviewTitle}
                          onChange={(e) => setReviewTitle(e.target.value)}
                          className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Description
                        </label>
                        <textarea
                          rows={2}
                          value={reviewDescription}
                          onChange={(e) => setReviewDescription(e.target.value)}
                          className="w-full p-2.5 rounded-lg border border-slate-300 bg-white text-sm"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Reward Points
                          </label>
                          <input
                            type="number"
                            min={10}
                            value={reviewPoints}
                            onChange={(e) => setReviewPoints(e.target.value)}
                            className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-mono tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Time Limit Date
                          </label>
                          <input
                            type="date"
                            value={reviewDate}
                            onChange={(e) => setReviewDate(e.target.value)}
                            className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Time Limit Clock
                          </label>
                          <input
                            type="time"
                            value={reviewTime}
                            onChange={(e) => setReviewTime(e.target.value)}
                            className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Creator Response Note (Optional)
                        </label>
                        <input
                          type="text"
                          value={reviewNote}
                          onChange={(e) => setReviewNote(e.target.value)}
                          placeholder="Note sent to task holder..."
                          className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRespondModifyRequest('APPROVE')}
                          className="min-h-[42px] px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {reviewStatus === 'PAUSED'
                            ? 'Pause Task & Apply Changes'
                            : 'Apply Changes & Approve Request'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRespondModifyRequest('DECLINE')}
                          className="min-h-[42px] px-4 py-2 rounded-lg border border-red-200 bg-red-50/60 text-red-700 text-xs font-semibold hover:bg-red-100 disabled:opacity-50 whitespace-nowrap"
                        >
                          Decline Request
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Past Modification Request Decisions */}
              {modifyRequests.some((mr) => mr.status !== 'PENDING') && (
                <div className="pt-4 border-t border-slate-200 space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">Modification Request History</h3>
                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 bg-slate-50/40">
                    {modifyRequests
                      .filter((mr) => mr.status !== 'PENDING')
                      .slice(0, 5)
                      .map((mr) => (
                        <div key={mr.id} className="p-3 text-xs space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">
                              {mr.requester_name || mr.requester_id} (@{mr.requester_user_code || mr.requester_id})
                            </span>
                            <span
                              className={`font-mono font-semibold ${
                                mr.status === 'APPROVED' ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {mr.status}
                            </span>
                          </div>
                          {mr.reason && <div className="text-slate-600">Request: {mr.reason}</div>}
                          {mr.creator_response_note && (
                            <div className="text-slate-700">
                              Creator note: <strong>{mr.creator_response_note}</strong>
                            </div>
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {/* Creator Transfer Permission Control for Fixed Tasks */}
              {isCreator &&
                task.is_fixed_assignment &&
                ['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'REOPENED'].includes(task.status) && (
                  <div className="pt-4 border-t border-slate-200 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                        <Lock className="w-4 h-4 text-blue-600" />
                        <span>Fixed Task Transfer Permission (Creator Control)</span>
                      </h3>
                      <span className="text-xs font-mono font-semibold text-slate-600">
                        {task.transfer_permission_status === 'APPROVED'
                          ? 'APPROVED'
                          : task.transfer_permission_status === 'REQUESTED'
                          ? 'REQUESTED'
                          : task.transfer_permission_status === 'DENIED'
                          ? 'DENIED'
                          : 'LOCKED'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {task.transfer_permission_status === 'REQUESTED'
                        ? 'The allotted user requested permission to transfer this fixed task to another user.'
                        : task.transfer_permission_status === 'APPROVED'
                        ? 'You approved transfer permission. The allotted user can now transfer this task once.'
                        : 'This fixed task is locked to the allotted user. They cannot send it to anyone else unless you approve permission.'}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {task.transfer_permission_status !== 'APPROVED' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRespondTransferPermission('APPROVE')}
                          className="min-h-[40px] px-3.5 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Approve Transfer Permission
                        </button>
                      )}
                      {task.transfer_permission_status !== 'DENIED' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRespondTransferPermission('DENY')}
                          className="min-h-[40px] px-3.5 py-2 rounded-lg border border-red-200 bg-red-50/50 text-red-700 text-xs font-semibold hover:bg-red-100 disabled:opacity-50 whitespace-nowrap"
                        >
                          {task.transfer_permission_status === 'APPROVED'
                            ? 'Revoke & Lock Transfer'
                            : 'Deny Transfer'}
                        </button>
                      )}
                    </div>
                  </div>
                )}

              {/* Transfer Task to Another User (Current Accepted Holder Only) */}
              {isCurrentHolder &&
                !task.pending_transfer_to_id &&
                ['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'REOPENED'].includes(task.status) &&
                (task.is_fixed_assignment && task.transfer_permission_status !== 'APPROVED' ? (
                  <div className="pt-4 border-t border-slate-200 space-y-2.5">
                    <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                      <Lock className="w-4 h-4 text-slate-600" />
                      <span>Transfer Locked (Fixed Task)</span>
                    </h3>
                    <p className="text-xs text-slate-600">
                      This task is fixed exclusively to you by the creator (@{task.creator_user_code || task.creator_id}). You cannot send or transfer it to another user without creator permission.
                    </p>
                    {task.transfer_permission_status === 'REQUESTED' ? (
                      <div className="p-3 rounded-lg border border-amber-200 bg-amber-50/70 text-xs font-medium text-amber-900">
                        Transfer permission requested — waiting for creator (@{task.creator_user_code || task.creator_id}) to approve.
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleRequestTransferPermission}
                          className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                          Request Transfer Permission from Creator
                        </button>
                        {task.transfer_permission_status === 'DENIED' && (
                          <span className="text-xs font-medium text-red-700">
                            Last request was denied by creator.
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleTransferTask} className="pt-4 border-t border-slate-200 space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                        <ArrowRightLeft className="w-4 h-4 text-blue-600" />
                        <span>Transfer Task to Another User</span>
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {task.is_fixed_assignment
                          ? 'Creator approved transfer permission for this fixed task. Once accepted by the next user, the full handoff path remains visible to the first creator.'
                          : `Once accepted by the next user, the full handoff path stays visible to the first creator (@${task.creator_user_code || task.creator_id}), and reward settles with the final user who completes the task.`}
                      </p>
                    </div>
                    {transferableUsers.length === 0 ? (
                      <p className="text-xs text-amber-700">No other users available in this organization.</p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <select
                          value={transferTargetId}
                          onChange={(e) => setTransferTargetId(e.target.value)}
                          className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                        >
                          {transferableUsers.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name} (@{u.user_code})
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={transferNote}
                          onChange={(e) => setTransferNote(e.target.value)}
                          placeholder="Handoff note (optional)"
                          className="min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm sm:col-span-2"
                        />
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={busy || transferableUsers.length === 0 || !transferTargetId}
                      className="min-h-[42px] px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      Send Transfer Request
                    </button>
                  </form>
                ))}

              {/* Full Task Path & Reward Settlement Trail (First Creator Full Visibility) */}
              {(task.transfer_path?.length || 0) > 0 && (
                <div className="pt-4 border-t border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {isCreator
                        ? 'Full Task Handoff Path (First Creator View)'
                        : 'Task Ownership & Transfer Path'}
                    </h3>
                    <span className="text-xs font-mono text-slate-500">
                      {task.transfer_path?.length} step{(task.transfer_path?.length || 0) === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 bg-slate-50/50">
                    {task.transfer_path?.map((step) => (
                      <div key={step.id} className="p-3 flex items-start justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-900">
                            <span className="font-mono text-blue-700">#{step.step_index}</span>
                            <span>{step.action_type.replace(/_/g, ' ')}</span>
                          </div>
                          <div className="mt-0.5 text-slate-700">
                            {step.from_user_name ? (
                              <>
                                <span>{step.from_user_name}</span>{' '}
                                <span className="font-mono text-slate-500">
                                  @{step.from_user_code || step.from_user_id}
                                </span>
                              </>
                            ) : (
                              'System'
                            )}
                            {step.to_user_name && (
                              <>
                                {' → '}
                                <strong>{step.to_user_name}</strong>{' '}
                                <span className="font-mono text-blue-700">
                                  @{step.to_user_code || step.to_user_id}
                                </span>
                              </>
                            )}
                          </div>
                          {step.note && <p className="mt-0.5 text-slate-500">{step.note}</p>}
                        </div>
                        <span className="font-mono text-slate-500 tabular-nums shrink-0">
                          {new Date(step.created_at).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Creator Live Reward Control */}
              {isCreator && !['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status) && (
                <form onSubmit={handleRewardUpdate} className="pt-4 border-t border-slate-200 space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      {isAcceptedActive ? 'Increase Reward Points' : 'Adjust Reward Points'}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {isAcceptedActive
                        ? `Task accepted — task details are locked and reward points can only increase (above ${task.current_points} pts).`
                        : 'Before acceptance, reward points can be increased or decreased.'}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="number"
                      min={isAcceptedActive ? task.current_points + 1 : 10}
                      value={rewardInput}
                      onChange={(e) => setRewardInput(e.target.value)}
                      className="min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                      placeholder={
                        isAcceptedActive ? `Min ${task.current_points + 1}` : 'New points'
                      }
                    />
                    <input
                      type="text"
                      value={rewardReason}
                      onChange={(e) => setRewardReason(e.target.value)}
                      className="min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm sm:col-span-2 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      placeholder="Reason for reward change"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={
                      busy || (isAcceptedActive && Number(rewardInput) <= task.current_points)
                    }
                    className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    {isAcceptedActive
                      ? 'Increase Reward & Broadcast Live'
                      : 'Update Reward & Broadcast Live'}
                  </button>
                </form>
              )}

              {/* Workflow Steps & Subtasks */}
              {(task.steps?.length || 0) > 0 && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <h3 className="text-sm font-semibold text-slate-900">Workflow Steps</h3>
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl">
                    {task.steps?.map((s) => (
                      <div key={s.id} className="p-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-900">
                            {s.step_order}. {s.title}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {s.assignee_name || 'Unassigned'} · <span className="font-mono">{s.status}</span>
                          </div>
                        </div>
                        {s.status !== 'COMPLETED' && (
                          <button
                            disabled={busy}
                            onClick={() => handleStepAction(s.id, 'COMPLETED')}
                            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                          >
                            Complete Step
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(task.subtasks?.length || 0) > 0 && (
                <div className="pt-4 border-t border-slate-200 space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">Subtasks</h3>
                  <div className="space-y-1.5">
                    {task.subtasks?.map((sub) => (
                      <label
                        key={sub.id}
                        className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 flex items-center gap-3 cursor-pointer hover:bg-slate-50"
                      >
                        <input
                          type="checkbox"
                          checked={sub.status === 'COMPLETED'}
                          onChange={() => handleSubtaskToggle(sub.id, sub.status)}
                          className="w-4 h-4 rounded border-slate-300 text-blue-600"
                        />
                        <span
                          className={`text-sm ${
                            sub.status === 'COMPLETED' ? 'line-through text-slate-400' : 'text-slate-800'
                          }`}
                        >
                          {sub.title}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {/* Merged Activity Feed inside Workflow & Actions */}
              <div className="pt-4 border-t border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">Activity</h3>
                  <span className="text-xs font-mono text-slate-500">
                    {history.length} event{history.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl bg-white">
                  {history.length === 0 ? (
                    <p className="p-4 text-sm text-slate-500">No immutable activity records yet.</p>
                  ) : (
                    history.map((h) => (
                      <div key={h.id} className="p-3.5 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-xs font-mono text-slate-500">
                            {h.event_type} · {h.priority}
                          </div>
                          <div className="text-sm font-medium text-slate-900 mt-0.5">{h.summary}</div>
                        </div>
                        <div className="text-xs font-mono text-slate-500 shrink-0 tabular-nums">
                          {new Date(h.created_at).toLocaleTimeString()}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}

          {tab === 'notes' && (
            <div className="space-y-5">
              <form onSubmit={handleCreateNote} className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
                <textarea
                  rows={2}
                  required
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  placeholder="Write a note for this task..."
                  className="w-full p-3 rounded-lg border border-slate-300 bg-white text-sm"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={busy || !noteBody.trim()}
                    className="min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
                  >
                    Save
                  </button>
                </div>
              </form>

              <div className="space-y-3">
                {notes.length === 0 ? (
                  <p className="text-sm text-slate-500">No notes attached to this task yet.</p>
                ) : (
                  notes.map((n) => (
                    <div
                      key={n.id}
                      className={`p-4 rounded-xl border ${
                        !n.is_read ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                        <div className="flex items-center gap-2">
                          <FileText className="w-3.5 h-3.5 text-slate-600" />
                          <span className="font-semibold text-slate-700">{n.author_name}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        {!n.is_read && (
                          <span className="text-xs font-semibold text-blue-700">Unread</span>
                        )}
                      </div>
                      <p className="mt-1.5 text-sm text-slate-800">{n.body}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {!n.is_read && (
                          <button
                            onClick={() => handleReadNote(n.id)}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Mark Read
                          </button>
                        )}
                        {n.requires_ack && !n.is_acknowledged && (
                          <button
                            onClick={() => handleAckNote(n.id)}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
                          >
                            Acknowledge
                          </button>
                        )}
                        {n.is_acknowledged && (
                          <span className="text-xs font-medium text-emerald-700 inline-flex items-center gap-1 py-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Acknowledged
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'comments' && (
            <div className="space-y-4">
              <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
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
                    <span>Direct chat replying to:</span>
                    <select
                      value={selectedChatParticipantId}
                      onChange={(e) => setSelectedChatParticipantId(e.target.value)}
                      className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800"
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
                <span className="text-slate-500">
                  {isGroupTask ? 'Group chat' : 'Direct to creator'}
                </span>
              </div>

              <div className="space-y-2 border border-slate-200 rounded-xl p-3.5 bg-slate-50/40 max-h-80 overflow-y-auto">
                {(() => {
                  const filtered = isGroupTask
                    ? comments
                    : isCreator && selectedChatParticipantId
                    ? comments.filter(
                        (c) =>
                          c.author_id === selectedChatParticipantId ||
                          c.recipient_id === selectedChatParticipantId ||
                          !c.recipient_id
                      )
                    : comments;
                  if (filtered.length === 0) {
                    return (
                      <p className="text-sm text-slate-500 py-2">
                        {isGroupTask
                          ? `No messages in ${taskGroupName} group chat yet. Send a message to the group below.`
                          : isCreator
                          ? 'No task messages yet. Write a direct task-related message below.'
                          : `No messages yet. Send a direct message to ${task.creator_name || 'the task creator'} below.`}
                      </p>
                    );
                  }
                  return filtered.map((c) => {
                    const isMine = c.author_id === activeUser.id;
                    const isAuthorCreator = c.author_id === task.creator_id;
                    return (
                      <div key={c.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[85%] px-3.5 py-2.5 rounded-xl border text-sm ${
                            isMine
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white text-slate-800 border-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-3 text-xs mb-1">
                            <span className={isMine ? 'font-semibold text-blue-100' : 'font-semibold text-slate-900'}>
                              {isMine ? 'You' : c.author_name}
                              {!isMine && isGroupTask && c.author_user_code && (
                                <span className="font-mono font-normal text-blue-700 ml-1">
                                  @{c.author_user_code}
                                </span>
                              )}
                              {!isMine && isGroupTask && isAuthorCreator && (
                                <span className="font-normal text-slate-500 ml-1">(Creator)</span>
                              )}
                            </span>
                            <span className={`font-mono tabular-nums ${isMine ? 'text-blue-100' : 'text-slate-400'}`}>
                              {new Date(c.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <p className="break-words">{c.body}</p>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>

              <form onSubmit={handlePostComment} className="flex gap-2">
                <input
                  type="text"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder={
                    isGroupTask
                      ? `Message ${taskGroupName} group chat about this task...`
                      : isCreator
                      ? 'Send a direct task-related message...'
                      : `Direct message to ${task.creator_name || 'creator'}...`
                  }
                  className="flex-1 min-w-0 min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                />
                <button
                  type="submit"
                  disabled={busy || !commentText.trim()}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  Send
                </button>
              </form>
            </div>
          )}

        </div>
      </div>
    </div>
  );
});

TaskDetailSheet.displayName = 'TaskDetailSheet';
