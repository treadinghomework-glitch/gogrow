import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Clock,
  Search,
  X,
} from 'lucide-react';
import {
  NotificationActionType,
  NotificationCategory,
  NotificationItemDTO,
  PriorityLevel,
  UserProfile,
} from '../shared/types';
import { ApiClient } from '../utils/apiClient';
import { PriorityBadge } from './PriorityBadge';

interface NotificationCenterViewProps {
  notifications: NotificationItemDTO[];
  users: UserProfile[];
  activeUser: UserProfile;
  reducedMotion: boolean;
  blinkingEnabled: boolean;
  api: ApiClient;
  onOpenTask: (taskId: string, mode?: 'view' | 'edit' | 'republish') => void;
  onOpenProfile: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
  onClose?: () => void;
}

const CATEGORIES: Array<{ id: NotificationCategory; label: string }> = [
  { id: 'ALL', label: 'All Activity' },
  { id: 'UNREAD', label: 'Unread' },
  { id: 'ASSIGNED_TASKS', label: 'Assigned Tasks' },
  { id: 'GROUP_TASKS', label: 'Group Tasks' },
  { id: 'DEADLINE_ALERTS', label: 'Deadlines' },
  { id: 'POINTS_AND_REWARDS', label: 'Rewards' },
  { id: 'NOTES_AND_COMMENTS', label: 'Notes' },
  { id: 'APPROVALS', label: 'Approvals' },
];

const ACTION_LABELS: Record<NotificationActionType, string> = {
  ACCEPT_TASK: 'Accept Task',
  DECLINE_TASK: 'Decline',
  ACCEPT_USER_REQUEST: 'Accept Add User',
  REJECT_USER_REQUEST: 'Decline Request',
  OPEN_TASK: 'Open Task',
  VIEW_TASK_DETAILS: 'Details',
  VIEW_REWARD_HISTORY: 'View Task',
  REPLY_TO_NOTE: 'Reply to Note',
  REPLY_TO_COMMENT: 'Reply',
  REVIEW_SUBMISSION: 'Review',
  APPROVE_TASK: 'Approve',
  REJECT_TASK: 'Reject',
  SNOOZE_REMINDER: 'Snooze 15m',
  ACKNOWLEDGE_ALERT: 'Acknowledge',
  REPUBLISH_TASK: 'Republish',
  REASSIGN_TASK: 'Reassign',
  OPEN_GROUP: 'Open Group',
  VIEW_POINTS_WALLET: 'View Task',
  DISMISS_NOTIFICATION: 'Dismiss',
};

export const NotificationCenterView: React.FC<NotificationCenterViewProps> = React.memo(({
  notifications,
  users,
  activeUser,
  reducedMotion,
  blinkingEnabled,
  api,
  onOpenTask,
  onOpenProfile,
  onRefresh,
  onToast,
  onClose,
}) => {
  const [category, setCategory] = useState<NotificationCategory>('ALL');
  const [priority, setPriority] = useState<'ALL' | PriorityLevel>('ALL');
  const [search, setSearch] = useState('');
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [declineOpenId, setDeclineOpenId] = useState<string | null>(null);
  const [declineDraft, setDeclineDraft] = useState('');
  const [reassignTarget, setReassignTarget] = useState<string>('user_member');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pushConfig, setPushConfig] = useState<{ publicKey: string | null; subscribed: boolean } | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const pushSupported = typeof window !== 'undefined' && window.isSecureContext &&
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  useEffect(() => {
    let active = true;
    api.request<{ publicKey: string | null; subscribed: boolean }>('/push/config')
      .then((config) => { if (active) setPushConfig(config); })
      .catch((error: unknown) => {
        if (active) onToast(error instanceof Error ? error.message : 'Unable to load push settings', true);
      });
    return () => { active = false; };
  }, [api, onToast]);

  const enablePush = async () => {
    if (!pushConfig?.publicKey || !pushSupported) return;
    setPushBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Notification permission was not granted. Check your browser settings.');
      const registration = await navigator.serviceWorker.ready;
      if (!registration.active) throw new Error('The app service worker is not active. Reload and try again.');
      const workerReady = await new Promise<boolean>((resolve) => {
        const channel = new MessageChannel();
        const timeout = setTimeout(() => { channel.port1.close(); resolve(false); }, 3000);
        channel.port1.onmessage = (event) => {
          clearTimeout(timeout);
          channel.port1.close();
          resolve(event.data === 'GOFORGROW_PUSH_READY');
        };
        registration.active?.postMessage('GOFORGROW_PUSH_CHECK', [channel.port2]);
      });
      if (!workerReady) throw new Error('Update the app, then enable push notifications again.');
      let subscription = await registration.pushManager.getSubscription();
      const key = Uint8Array.from(atob(pushConfig.publicKey.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
      if (subscription && subscription.options.applicationServerKey) {
        const existingKey = new Uint8Array(subscription.options.applicationServerKey);
        if (existingKey.length !== key.length || existingKey.some((byte, index) => byte !== key[index])) {
          await subscription.unsubscribe();
          subscription = null;
        }
      }
      subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await api.request('/push/subscriptions', {
        method: 'POST',
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      setPushConfig({ ...pushConfig, subscribed: true });
      onToast('Push notifications enabled on this device.');
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Unable to enable push notifications.', true);
    } finally {
      setPushBusy(false);
    }
  };

  const disablePush = async () => {
    setPushBusy(true);
    try {
      await api.request('/push/subscriptions', { method: 'DELETE' });
      setPushConfig((current) => current && { ...current, subscribed: false });
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription && !(await subscription.unsubscribe())) throw new Error('Server notifications stopped, but the browser subscription could not be removed.');
      onToast('Push notifications disabled on this device.');
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Unable to disable push notifications.', true);
    } finally {
      setPushBusy(false);
    }
  };

  const filtered = useMemo(() => {
    return notifications.filter((n) => {
      if (category === 'UNREAD' && n.is_read) return false;
      if (category !== 'ALL' && category !== 'UNREAD' && n.category !== category) return false;
      if (priority !== 'ALL' && n.priority !== priority) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        if (!n.title.toLowerCase().includes(q) && !n.body.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [notifications, category, priority, search]);

  const handleMarkRead = async (notifId: string) => {
    await api.request(`/notifications/${notifId}/read`, { method: 'POST', body: JSON.stringify({}) });
    await onRefresh();
  };

  const handleMarkAllRead = async () => {
    await api.request('/notifications/read-all', { method: 'POST' });
    onToast('All notifications marked as read');
    await onRefresh();
  };

  const handleAcknowledge = async (notifId: string) => {
    await api.request(`/notifications/${notifId}/acknowledge`, { method: 'POST', body: JSON.stringify({}) });
    onToast('Alert acknowledged');
    await onRefresh();
  };

  const handleSnooze = async (notifId: string, minutes = 15) => {
    await api.request(`/notifications/${notifId}/snooze`, {
      method: 'POST',
      body: JSON.stringify({ minutes }),
    });
    onToast(`Snoozed for ${minutes} minutes`);
    await onRefresh();
  };

  const handleArchive = async (notifId: string) => {
    await api.request(`/notifications/${notifId}/archive`, { method: 'POST' });
    await onRefresh();
  };

  const executeAction = async (
    notif: NotificationItemDTO,
    actionType: NotificationActionType,
    extraPayload?: Record<string, unknown>
  ) => {
    if (
      (actionType === 'APPROVE_TASK' || actionType === 'REJECT_TASK') &&
      typeof notif.action_payload.modifyRequestId === 'string' &&
      notif.task_id
    ) {
      setBusyId(notif.notification_id);
      try {
        const decision = actionType === 'APPROVE_TASK' ? 'APPROVE' : 'DECLINE';
        await api.request(
          `/tasks/${notif.task_id}/modify-requests/${encodeURIComponent(notif.action_payload.modifyRequestId)}/respond`,
          {
            method: 'POST',
            body: JSON.stringify({ decision }),
          }
        );
        await api.request(`/notifications/${notif.notification_id}/read`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        onToast(decision === 'APPROVE' ? 'Task modification approved' : 'Task modification declined');
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to respond to modification request', true);
      } finally {
        setBusyId(null);
      }
      return;
    }

    if ((actionType === 'APPROVE_TASK' || actionType === 'REJECT_TASK') && notif.task_id) {
      if (actionType === 'APPROVE_TASK' && notif.group_id) {
        onToast('Open the task on the Dashboard to choose group rewards.');
        onClose?.();
        return;
      }
      setBusyId(notif.notification_id);
      try {
        const decision = actionType === 'APPROVE_TASK' ? 'ACCEPT' : 'DECLINE';
        await api.request(`/tasks/${notif.task_id}/submission-review`, {
          method: 'POST',
          body: JSON.stringify({ decision }),
        });
        await api.request(`/notifications/${notif.notification_id}/read`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        onToast(decision === 'ACCEPT' ? 'Task completed and points credited' : 'Task returned to the holder');
        await onRefresh();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Unable to review task completion', true);
      } finally {
        setBusyId(null);
      }
      return;
    }

    if (actionType === 'REPUBLISH_TASK' && notif.task_id) {
      await handleMarkRead(notif.notification_id);
      onOpenTask(notif.task_id, 'republish');
      onClose?.();
      return;
    }
    if (
      actionType === 'OPEN_TASK' ||
      actionType === 'VIEW_TASK_DETAILS' ||
      actionType === 'REVIEW_SUBMISSION' ||
      actionType === 'VIEW_POINTS_WALLET' ||
      actionType === 'VIEW_REWARD_HISTORY' ||
      actionType === 'OPEN_GROUP'
    ) {
      await handleMarkRead(notif.notification_id);
      if (notif.task_id) {
        onOpenTask(notif.task_id);
        onClose?.();
      } else if (actionType === 'OPEN_GROUP' && notif.group_id) {
        onOpenProfile();
        onClose?.();
      }
      return;
    }
    if ((actionType === 'REPLY_TO_NOTE' || actionType === 'REPLY_TO_COMMENT') && !extraPayload?.text) {
      setReplyOpenId(notif.notification_id);
      return;
    }

    setBusyId(notif.notification_id);
    try {
      const res = await api.request<{ ok: boolean; message: string }>(
        `/notifications/${notif.notification_id}/action`,
        {
          method: 'POST',
          body: JSON.stringify({
            actionType,
            idempotencyKey: `${notif.notification_id}_${activeUser.id}_${actionType}_${Date.now()}`,
            payload: extraPayload || { assigneeId: reassignTarget },
          }),
        }
      );
      setReplyOpenId(null);
      setReplyDraft('');
      setDeclineOpenId(null);
      setDeclineDraft('');
      onToast(res.message);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Action rejected by backend validation', true);
    } finally {
      setBusyId(null);
    }
  };

  const unreadCount = useMemo(() => notifications.filter((n) => !n.is_read).length, [notifications]);

  return (
    <div
      className={
        onClose
          ? 'h-full flex flex-col bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden'
          : 'space-y-5'
      }
    >
      <div
        className={
          onClose
            ? 'px-4 py-3 border-b border-slate-200 bg-white flex items-center justify-between gap-3 shrink-0'
            : 'flex flex-col sm:flex-row sm:items-center justify-between gap-3'
        }
      >
        <div className="min-w-0">
          {onClose ? (
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-600 shrink-0" />
              <h2 className="text-base font-bold text-slate-900 truncate">
                Alerts{unreadCount > 0 ? ` (${unreadCount})` : ''}
              </h2>
            </div>
          ) : (
            <>
              <h1 className="text-2xl font-bold text-slate-900">Notifications</h1>
              <p className="text-sm text-slate-600">
                Real-time task alerts, transfer updates, deadline reminders, and inline actions.
              </p>
            </>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleMarkAllRead}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <CheckCheck className="w-3.5 h-3.5 text-blue-600" />
            Mark All Read
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Alerts Box"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className={onClose ? 'flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50/50' : 'space-y-5'}>
        <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="font-semibold">Device push notifications</p>
              <p className="mt-1">
                {!pushSupported ? 'Use HTTPS and a supported browser. On iPhone, add the app to your Home Screen first.'
                  : !pushConfig ? 'Loading push settings...'
                  : !pushConfig.publicKey ? 'Push notifications are not configured on the server.'
                  : pushConfig.subscribed ? 'Enabled for this signed-in device. Lock-screen alerts contain no task details.'
                  : 'Receive private alerts when the app is closed.'}
              </p>
            </div>
            {pushSupported && pushConfig?.publicKey && (
              <button type="button" disabled={pushBusy} onClick={pushConfig.subscribed ? disablePush : enablePush}
                className="shrink-0 rounded-lg border border-slate-300 px-3 py-2 font-semibold disabled:opacity-50">
                {pushBusy ? 'Please wait...' : pushConfig.subscribed ? 'Disable' : 'Enable'}
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              onClick={() => setCategory(c.id)}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                category === c.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 bg-white p-3 rounded-xl border border-slate-200">
          <div className="sm:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search alerts..."
              className="w-full min-h-[40px] pl-9 pr-3 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as 'ALL' | PriorityLevel)}
            className="min-h-[40px] px-3 rounded-lg border border-slate-200 text-sm bg-white"
          >
            <option value="ALL">All Priorities</option>
            <option value="P0_CRITICAL">P0 Critical</option>
            <option value="P1_URGENT">P1 Urgent</option>
            <option value="P2_HIGH">P2 High</option>
            <option value="P3_NORMAL">P3 Normal</option>
            <option value="P4_INFORMATION">P4 Info</option>
          </select>
        </div>

        <div className="space-y-3">
        {filtered.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
            <BellOff className="w-8 h-8 text-slate-400 mx-auto" />
            <h3 className="mt-3 text-base font-semibold text-slate-900">No matching notifications</h3>
            <p className="mt-1 text-sm text-slate-500">
              Try clearing your filters or publish a task from Creator Studio.
            </p>
          </div>
        ) : (
          filtered.map((n) => {
            const shouldBlink =
              !reducedMotion && blinkingEnabled && n.blink_active && !n.is_read;
            const isCriticalBlink = shouldBlink && (n.priority === 'P0_CRITICAL' || n.priority === 'P1_URGENT');

            return (
              <div
                key={n.recipient_id}
                className={`p-4 rounded-xl border transition-colors ${
                  isCriticalBlink
                    ? 'alert-blink-critical bg-red-50/40 border-red-300'
                    : shouldBlink
                    ? 'alert-blink-normal bg-blue-50/30 border-blue-300'
                    : n.persistent_warning && !n.is_acknowledged
                    ? 'bg-orange-50/30 border-orange-200'
                    : !n.is_read
                    ? 'bg-white border-slate-300'
                    : 'bg-white border-slate-200 opacity-90'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <PriorityBadge priority={n.priority} />
                      <span aria-hidden="true">·</span>
                      <span>{n.category.replace(/_/g, ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-700">{n.lifecycle_state}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>

                    <h3 className={`mt-1.5 text-base ${!n.is_read ? 'font-bold text-slate-900' : 'font-semibold text-slate-800'}`}>
                      {n.title}
                    </h3>
                    <p className="mt-1 text-sm text-slate-600">{n.body}</p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {!n.is_read && (
                      <button
                        onClick={() => handleMarkRead(n.notification_id)}
                        title="Mark as read"
                        className="min-h-[40px] min-w-[40px] px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5 text-blue-600" />
                        <span>Read</span>
                      </button>
                    )}
                    {!n.is_acknowledged && (
                      <button
                        onClick={() => handleAcknowledge(n.notification_id)}
                        title="Acknowledge alert"
                        className="min-h-[40px] px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Ack
                      </button>
                    )}
                    <button
                      onClick={() => handleSnooze(n.notification_id, 15)}
                      title="Snooze 15m"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
                    >
                      <Clock className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleArchive(n.notification_id)}
                      title="Archive"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
                    >
                      <Archive className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
                  {n.available_actions.map((act) => {
                    const isPrimary =
                      act === 'ACCEPT_TASK' ||
                      act === 'ACCEPT_USER_REQUEST' ||
                      act === 'APPROVE_TASK' ||
                      act === 'REPUBLISH_TASK';
                    const isDanger =
                      act === 'REJECT_TASK' ||
                      act === 'REJECT_USER_REQUEST' ||
                      act === 'DECLINE_TASK';

                    if (act === 'REASSIGN_TASK') {
                      return (
                        <div key={act} className="inline-flex items-center gap-1">
                          <select
                            value={reassignTarget}
                            onChange={(e) => setReassignTarget(e.target.value)}
                            className="min-h-[40px] px-2 rounded-lg border border-slate-200 text-xs bg-white"
                          >
                            {users
                              .filter((u) => u.org_id === activeUser.org_id)
                              .map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.name}
                                </option>
                              ))}
                          </select>
                          <button
                            disabled={busyId === n.notification_id}
                            onClick={() => executeAction(n, act, { assigneeId: reassignTarget })}
                            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                          >
                            Reassign
                          </button>
                        </div>
                      );
                    }

                    if (act === 'DECLINE_TASK') {
                      return (
                        <button
                          key={act}
                          disabled={busyId === n.notification_id}
                          onClick={() => {
                            setDeclineOpenId((current) =>
                              current === n.notification_id ? null : n.notification_id
                            );
                            setDeclineDraft('');
                          }}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg border border-red-200 text-xs font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap"
                        >
                          {ACTION_LABELS[act]}
                        </button>
                      );
                    }

                    return (
                      <button
                        key={act}
                        disabled={busyId === n.notification_id}
                        onClick={() => executeAction(n, act)}
                        className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                          isPrimary
                            ? 'bg-blue-600 text-white hover:bg-blue-700'
                            : isDanger
                            ? 'border border-red-200 text-red-700 hover:bg-red-50'
                            : 'border border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {ACTION_LABELS[act] || act}
                      </button>
                    );
                  })}
                </div>

                {declineOpenId === n.notification_id && (
                  <div className="mt-3 flex flex-col sm:flex-row gap-2">
                    <textarea
                      required
                      minLength={1}
                      maxLength={1000}
                      value={declineDraft}
                      onChange={(e) => setDeclineDraft(e.target.value)}
                      placeholder="Required: explain why you are declining this task..."
                      aria-label="Required reason for declining task"
                      className="flex-1 min-h-[44px] px-3 py-2 rounded-lg border border-red-200 text-sm"
                    />
                    <button
                      disabled={busyId === n.notification_id || !declineDraft.trim()}
                      onClick={() =>
                        void executeAction(n, 'DECLINE_TASK', { reason: declineDraft.trim() })
                      }
                      className="min-h-[44px] px-4 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      Confirm Decline
                    </button>
                  </div>
                )}

                {replyOpenId === n.notification_id && (
                  <div className="mt-3 flex gap-2">
                    <input
                      type="text"
                      value={replyDraft}
                      onChange={(e) => setReplyDraft(e.target.value)}
                      placeholder="Write your reply..."
                      className="flex-1 min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm"
                    />
                    <button
                      onClick={() => executeAction(n, 'REPLY_TO_COMMENT', { text: replyDraft })}
                      className="min-h-[44px] px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold"
                    >
                      Send Reply
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
        </div>
      </div>
    </div>
  );
});

NotificationCenterView.displayName = 'NotificationCenterView';
