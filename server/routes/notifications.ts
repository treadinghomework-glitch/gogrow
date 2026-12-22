import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { BUILTIN_EVENTS, NotificationActionType } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent, recomputeUnreadCounters } from '../engine/notificationEngine.ts';
import { rescheduleTaskReminders } from '../engine/scheduler.ts';
import { handleNotificationStateChange, handleBulkNotificationStateChange } from './notificationHandlers.ts';
import { withAuth } from './requestHandlers.ts';

export function registerNotificationsRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, loadNotificationsForUser } = context;

  router.get('/notifications', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const filters = req.query as Record<string, string | undefined>;
    res.json(loadNotificationsForUser(user, filters));
  });

  router.post('/notifications/:notificationId/read', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const deviceId = (req.body?.deviceId as string) || 'web-session';
    handleNotificationStateChange(db, user.id, req.params.notificationId, 
      { is_read: 1, lifecycle_state: 'READ' }, 
      { type: 'read', deviceId });
    if (broadcaster) broadcaster([user.id], 'counters:sync', { notificationId: req.params.notificationId, action: 'READ' });
    res.json({ ok: true });
  });

  router.post('/notifications/read-all', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    handleBulkNotificationStateChange(db, user.id, user.org_id, { is_read: 1, lifecycle_state: 'READ' });
    if (broadcaster) broadcaster([user.id], 'counters:sync', { action: 'READ_ALL' });
    res.json({ ok: true });
  });

  router.post('/notifications/:notificationId/acknowledge', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    handleNotificationStateChange(db, user.id, req.params.notificationId,
      { is_read: 1, is_acknowledged: 1, lifecycle_state: 'ACKNOWLEDGED' },
      { type: 'ack', deviceId: 'web-session', note: req.body?.note });
    if (broadcaster) broadcaster([user.id], 'counters:sync', { action: 'ACKNOWLEDGE' });
    res.json({ ok: true });
  });

  router.post('/notifications/:notificationId/snooze', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const minutes = Math.max(1, Number(req.body?.minutes ?? 15));
    const until = new Date(Date.now() + minutes * 60_000).toISOString();
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `UPDATE notification_recipients SET lifecycle_state = 'SNOOZED', snoozed_until = ?, blink_active = 0, updated_at = ?
         WHERE notification_id = ? AND user_id = ?`
      ).run(until, now, req.params.notificationId, user.id);
      db.prepare(
        `INSERT INTO notification_snoozes (id, notification_id, user_id, snoozed_until, created_at) VALUES (?, ?, ?, ?, ?)`
      ).run(`snz_${crypto.randomUUID()}`, req.params.notificationId, user.id, until, now);
    })();

    res.json({ ok: true, snoozed_until: until });
  });

  router.post('/notifications/:notificationId/archive', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    handleNotificationStateChange(db, user.id, req.params.notificationId,
      { is_archived: 1, is_read: 1, lifecycle_state: 'ARCHIVED' });
    if (broadcaster) broadcaster([user.id], 'counters:sync', { action: 'ARCHIVE' });
    res.json({ ok: true });
  });

  router.post('/notifications/:notificationId/action', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { actionType, idempotencyKey, payload } = req.body as {
      actionType: NotificationActionType;
      idempotencyKey?: string;
      payload?: Record<string, unknown>;
    };
    if (['ACCEPT_TASK', 'DECLINE_TASK'].includes(actionType)) {
      return res.status(410).json({ error: 'Task acceptance is no longer supported.' });
    }

    const idemKey = idempotencyKey || `act_${req.params.notificationId}_${user.id}_${actionType}`;
    const prior = db
      .prepare('SELECT * FROM notification_actions WHERE idempotency_key = ?')
      .get(idemKey) as { result_status: string; result_message: string } | undefined;
    if (prior) {
      return res.status(409).json({
        error: 'Duplicate action prevented',
        priorResult: prior,
      });
    }

    const rec = db
      .prepare(
        `SELECT nr.*, n.task_id, n.group_id, n.event_type, n.entity_id
         FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.notification_id = ? AND nr.user_id = ? AND nr.org_id = ?`
      )
      .get(req.params.notificationId, user.id, user.org_id) as
      | {
          id: string;
          task_id: string | null;
          group_id: string | null;
          event_type: string;
          entity_id: string;
        }
      | undefined;

    if (!rec) {
      return res.status(404).json({ error: 'Notification not found for user' });
    }

    const now = new Date().toISOString();
    let resultMessage = 'Action completed';

    try {
      db.transaction(() => {
        const task = rec.task_id
          ? (db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(rec.task_id, user.org_id) as
              | {
                  id: string;
                  org_id: string;
                  title: string;
                  task_type: string;
                  status: string;
                  creator_id: string;
                  assignee_id: string | null;
                  group_id: string | null;
                  pending_transfer_from_id: string | null;
                  pending_transfer_to_id: string | null;
                  pending_transfer_note: string | null;
                  submitted_at: string | null;
                  verifier_id: string | null;
                  approver_id: string | null;
                  base_points: number;
                  current_points: number;
                  decay_rate_per_min: number;
                  decay_floor_points: number;
                  created_at: string;
                  points_decay_started_at: string | null;
                  acceptance_deadline: string | null;
                  completion_deadline: string | null;
                  completion_duration_minutes: number | null;
                }
              | undefined)
          : undefined;

        switch (actionType) {
          case 'ACCEPT_USER_REQUEST':
          case 'REJECT_USER_REQUEST': {
            if (rec.event_type !== 'USER_ADD_REQUESTED') {
              throw new Error('This notification is not an Add User request');
            }
            const connection = db
              .prepare('SELECT id, requester_id, target_id, status FROM user_connections WHERE id = ? AND org_id = ?')
              .get(rec.entity_id, user.org_id) as
              | { id: string; requester_id: string; target_id: string; status: string }
              | undefined;
            if (!connection) throw new Error('Add User request no longer exists');
            if (connection.target_id !== user.id) {
              throw new Error('Only the recipient can accept or reject this request');
            }
            if (connection.status !== 'PENDING') {
              throw new Error(`Request is already ${connection.status}`);
            }

            const accepted = actionType === 'ACCEPT_USER_REQUEST';
            const nextStatus = accepted ? 'ACCEPTED' : 'REJECTED';
            db.prepare('UPDATE user_connections SET status = ?, updated_at = ? WHERE id = ?').run(
              nextStatus,
              now,
              connection.id
            );
            const requester = db
              .prepare('SELECT name, user_code FROM users WHERE id = ? AND org_id = ?')
              .get(connection.requester_id, user.org_id) as { name: string; user_code: string } | undefined;
            publishSystemEvent(db, {
              orgId: user.org_id,
              eventType: accepted ? 'USER_ADD_ACCEPTED' : 'USER_ADD_REJECTED',
              entityType: 'PROFILE',
              entityId: connection.id,
              actorId: user.id,
              payload: {
                actorName: `${user.name} (@${user.user_code})`,
                targetUserId: connection.requester_id,
                requesterName: requester?.name || 'User',
              },
            });
            resultMessage = accepted
              ? `You are now connected with ${requester?.name || 'this user'}`
              : `Add User request from ${requester?.name || 'this user'} declined`;
            break;
          }
          case 'APPROVE_TASK':
          case 'REJECT_TASK':
            throw new Error('Review this completion request from the task or the updated notification controls.');
          case 'REPUBLISH_TASK': {
            if (!task) throw new Error('Related task not found');
            const newAcc = new Date(Date.now() + 60 * 60_000).toISOString();
            const newComp = new Date(Date.now() + 180 * 60_000).toISOString();
            db.prepare(
              `UPDATE tasks SET status = 'PUBLISHED', assignee_id = NULL, acceptance_deadline = ?, completion_deadline = ?, updated_at = ? WHERE id = ?`
            ).run(newAcc, newComp, now, task.id);
            rescheduleTaskReminders(db, task.id);
            publishSystemEvent(db, {
              orgId: task.org_id,
              eventType: BUILTIN_EVENTS.TASK_REPUBLISHED,
              entityType: 'TASK',
              entityId: task.id,
              actorId: user.id,
              payload: { taskId: task.id, taskTitle: task.title, points: task.current_points },
            });
            resultMessage = `Republished "${task.title}"`;
            break;
          }
          case 'REASSIGN_TASK': {
            if (!task) throw new Error('Related task not found');
            const nextAssignee = typeof payload?.assigneeId === 'string' ? payload.assigneeId : null;
            if (!nextAssignee) throw new Error('Target assigneeId required');
            if (nextAssignee === task.creator_id) {
              throw new Error('The task creator cannot be its holder. Select another user.');
            }
            db.prepare(`UPDATE tasks SET status = 'ASSIGNED', assignee_id = ?, updated_at = ? WHERE id = ?`).run(
              nextAssignee,
              now,
              task.id
            );
            publishSystemEvent(db, {
              orgId: task.org_id,
              eventType: BUILTIN_EVENTS.TASK_REASSIGNED,
              entityType: 'TASK',
              entityId: task.id,
              actorId: user.id,
              payload: { taskId: task.id, taskTitle: task.title, targetUserId: nextAssignee },
            });
            resultMessage = `Reassigned "${task.title}"`;
            break;
          }
          case 'SNOOZE_REMINDER': {
            const until = new Date(Date.now() + 15 * 60_000).toISOString();
            db.prepare(
              `UPDATE notification_recipients SET lifecycle_state = 'SNOOZED', snoozed_until = ?, blink_active = 0, updated_at = ?
               WHERE notification_id = ? AND user_id = ?`
            ).run(until, now, req.params.notificationId, user.id);
            resultMessage = 'Snoozed for 15 minutes';
            break;
          }
          case 'ACKNOWLEDGE_ALERT': {
            db.prepare(
              `UPDATE notification_recipients SET is_read = 1, is_acknowledged = 1, blink_active = 0,
               read_at = COALESCE(read_at, ?), acknowledged_at = ?, lifecycle_state = 'ACKNOWLEDGED', updated_at = ?
               WHERE notification_id = ? AND user_id = ?`
            ).run(now, now, now, req.params.notificationId, user.id);
            resultMessage = 'Alert acknowledged';
            break;
          }
          case 'DISMISS_NOTIFICATION': {
            db.prepare(
              `UPDATE notification_recipients SET is_dismissed = 1, is_read = 1, blink_active = 0, lifecycle_state = 'ARCHIVED', updated_at = ?
               WHERE notification_id = ? AND user_id = ?`
            ).run(now, req.params.notificationId, user.id);
            resultMessage = 'Notification dismissed';
            break;
          }
          case 'REPLY_TO_NOTE':
          case 'REPLY_TO_COMMENT': {
            const replyText = String(payload?.text || 'Acknowledged and reviewing now.');
            if (task) {
              db.prepare(
                `INSERT INTO task_comments (id, task_id, org_id, author_id, body, mentions_json, created_at)
                 VALUES (?, ?, ?, ?, ?, '[]', ?)`
              ).run(`cmt_${crypto.randomUUID()}`, task.id, task.org_id, user.id, replyText, now);
              publishSystemEvent(db, {
                orgId: task.org_id,
                eventType: BUILTIN_EVENTS.COMMENT_REPLIED,
                entityType: 'TASK',
                entityId: task.id,
                actorId: user.id,
                payload: { taskId: task.id, taskTitle: task.title, preview: replyText.slice(0, 90) },
              });
            }
            resultMessage = 'Reply posted';
            break;
          }
          default:
            // Navigation actions (OPEN_TASK, VIEW_TASK_DETAILS, VIEW_REWARD_HISTORY, REVIEW_SUBMISSION, OPEN_GROUP, VIEW_POINTS_WALLET)
            resultMessage = `Executed ${actionType}`;
        }

        if (actionType !== 'SNOOZE_REMINDER' && actionType !== 'DISMISS_NOTIFICATION') {
          db.prepare(
            `UPDATE notification_recipients
             SET is_read = 1, is_acknowledged = 1, blink_active = 0,
                 read_at = COALESCE(read_at, ?), acknowledged_at = COALESCE(acknowledged_at, ?),
                 actioned_at = ?, lifecycle_state = 'ACTIONED', updated_at = ?
             WHERE notification_id = ? AND user_id = ?`
          ).run(now, now, now, now, req.params.notificationId, user.id);
        }

        db.prepare(
          `INSERT INTO notification_actions (id, notification_id, user_id, action_type, idempotency_key, payload_json, result_status, result_message, executed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'SUCCESS', ?, ?)`
        ).run(
          `nact_${crypto.randomUUID()}`,
          req.params.notificationId,
          user.id,
          actionType,
          idemKey,
          JSON.stringify(payload || {}),
          resultMessage,
          now
        );

        recomputeUnreadCounters(db, user.id);
      })();

      processOutboxEvents(db, broadcaster);
      if (broadcaster) broadcaster([user.id], 'counters:sync', { action: actionType });
      res.json({ ok: true, message: resultMessage });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Action validation failed';
      res.status(409).json({ error: msg });
    }
  });
}

