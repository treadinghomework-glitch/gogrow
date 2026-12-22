import Database from 'better-sqlite3';
import crypto from 'crypto';
import {
  BUILTIN_EVENTS,
  NotificationActionType,
  PriorityLevel,
} from '../../src/shared/types.ts';
import { getEventDefinition, interpolateTemplate } from './eventRegistry.ts';
import { computeDeterministicPriority, isPersistentWarningPriority } from './priorityEngine.ts';
import { resolveAuthorizedRecipients } from './router.ts';
import { enqueueWebPush } from './webPush.ts';

export type RealtimeBroadcaster = (
  userIds: string[],
  eventName: string,
  payload: Record<string, unknown>
) => void;

export interface PublishEventInput {
  orgId: string;
  eventType: string;
  category?: string;
  entityType: string;
  entityId: string;
  actorId: string | null;
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
}

export function publishSystemEvent(
  db: Database.Database,
  input: PublishEventInput
): string | null {
  const now = new Date().toISOString();
  const def = getEventDefinition(db, input.eventType);
  const category = input.category || def?.category || 'SYSTEM_ALERTS';
  const idempotencyKey =
    input.idempotencyKey ||
    `idem_${input.eventType}_${input.entityId}_${Math.floor(Date.now() / 1000)}_${crypto.randomBytes(3).toString('hex')}`;

  const existing = db
    .prepare('SELECT id FROM system_events WHERE idempotency_key = ?')
    .get(idempotencyKey) as { id: string } | undefined;
  if (existing) {
    return null; // Idempotent duplicate prevented
  }

  const eventId = `sysevt_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO system_events (id, org_id, event_type, category, entity_type, entity_id, actor_id, payload_json, idempotency_key, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`
  ).run(
    eventId,
    input.orgId,
    input.eventType,
    category,
    input.entityType,
    input.entityId,
    input.actorId,
    JSON.stringify(input.payload ?? {}),
    idempotencyKey,
    now
  );

  return eventId;
}

export function availableActionsForEvent(
  eventType: string,
  task?: { id: string; task_type: string; status: string } | null,
  payload?: Record<string, unknown>
): NotificationActionType[] {
  const actions = new Set<NotificationActionType>();
  if (task) {
    actions.add('OPEN_TASK');
    actions.add('VIEW_TASK_DETAILS');
  }

  switch (eventType) {
    case BUILTIN_EVENTS.TASK_PUBLISHED:
    case BUILTIN_EVENTS.TASK_ASSIGNED:
    case BUILTIN_EVENTS.GROUP_TASK_ASSIGNED:
    case BUILTIN_EVENTS.AI_TASK_RECOMMENDED:
      if (eventType === BUILTIN_EVENTS.GROUP_TASK_ASSIGNED) {
        actions.add('OPEN_GROUP');
      }
      break;
    case BUILTIN_EVENTS.TASK_TRANSFERRED:
      break;
    case BUILTIN_EVENTS.TASK_SUBMITTED:
    case BUILTIN_EVENTS.APPROVAL_REQUESTED:
    case BUILTIN_EVENTS.VERIFICATION_REQUESTED:
    case BUILTIN_EVENTS.REWARD_VERIFICATION_PENDING:
    case BUILTIN_EVENTS.AI_APPROVAL_REQUIRED:
      if (typeof payload?.modifyRequestId === 'string') {
        actions.add('APPROVE_TASK');
        actions.add('REJECT_TASK');
      } else {
        actions.add('REVIEW_SUBMISSION');
        actions.add('APPROVE_TASK');
        actions.add('REJECT_TASK');
      }
      break;
    case BUILTIN_EVENTS.TASK_RETURNED:
    case BUILTIN_EVENTS.TASK_EXPIRED:
      actions.add('REPUBLISH_TASK');
      actions.add('REASSIGN_TASK');
      break;
    case BUILTIN_EVENTS.TASK_DECLINED:
      actions.add('REASSIGN_TASK');
      actions.add('REPUBLISH_TASK');
      break;
    case BUILTIN_EVENTS.POINTS_INCREASED:
    case BUILTIN_EVENTS.POINTS_DECREASED:
    case BUILTIN_EVENTS.POINTS_CREDITED:
    case BUILTIN_EVENTS.BONUS_ADDED:
    case BUILTIN_EVENTS.PENALTY_APPLIED:
      actions.add('VIEW_REWARD_HISTORY');
      actions.add('VIEW_POINTS_WALLET');
      break;
    case BUILTIN_EVENTS.NOTE_CREATED:
    case BUILTIN_EVENTS.NOTE_UPDATED:
    case BUILTIN_EVENTS.NOTE_ASSIGNED:
    case BUILTIN_EVENTS.NOTE_MENTIONED:
      actions.add('REPLY_TO_NOTE');
      actions.add('ACKNOWLEDGE_ALERT');
      break;
    case BUILTIN_EVENTS.COMMENT_ADDED:
    case BUILTIN_EVENTS.COMMENT_REPLIED:
      actions.add('REPLY_TO_COMMENT');
      break;
    case BUILTIN_EVENTS.GROUP_ANNOUNCEMENT:
    case BUILTIN_EVENTS.GROUP_CREATED:
    case BUILTIN_EVENTS.GROUP_MEMBER_ADDED:
    case BUILTIN_EVENTS.GROUP_ROLE_CHANGED:
      actions.add('OPEN_GROUP');
      break;
    case 'USER_ADD_REQUESTED':
      actions.add('ACCEPT_USER_REQUEST');
      actions.add('REJECT_USER_REQUEST');
      break;
    case BUILTIN_EVENTS.ACCEPTANCE_DEADLINE_APPROACHING:
    case BUILTIN_EVENTS.COMPLETION_DEADLINE_APPROACHING:
    case BUILTIN_EVENTS.REMINDER_TRIGGERED:
      actions.add('SNOOZE_REMINDER');
      actions.add('ACKNOWLEDGE_ALERT');
      break;
    default:
      actions.add('ACKNOWLEDGE_ALERT');
  }

  actions.add('DISMISS_NOTIFICATION');
  return Array.from(actions);
}

export function recomputeUnreadCounters(db: Database.Database, userId: string): void {
  const row = db
    .prepare(
      `SELECT
        u.org_id,
        COUNT(CASE WHEN nr.is_read = 0 AND nr.is_archived = 0 AND nr.is_dismissed = 0 THEN 1 END) AS total_unread,
        COUNT(CASE WHEN nr.is_read = 0 AND nr.is_archived = 0 AND n.priority = 'P0_CRITICAL' THEN 1 END) AS critical_unread,
        COUNT(CASE WHEN nr.is_read = 0 AND nr.is_archived = 0 AND n.priority = 'P1_URGENT' THEN 1 END) AS urgent_unread,
        COUNT(CASE WHEN nr.is_read = 0 AND nr.is_archived = 0 AND n.category = 'NOTES_AND_COMMENTS' THEN 1 END) AS unread_notes
       FROM users u
       LEFT JOIN notification_recipients nr ON nr.user_id = u.id
       LEFT JOIN notifications n ON n.id = nr.notification_id
       WHERE u.id = ?
       GROUP BY u.id`
    )
    .get(userId) as
    | {
        org_id: string;
        total_unread: number;
        critical_unread: number;
        urgent_unread: number;
        unread_notes: number;
      }
    | undefined;

  if (!row) return;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_unread_counters (user_id, org_id, total_unread, critical_unread, urgent_unread, unread_notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       total_unread = excluded.total_unread,
       critical_unread = excluded.critical_unread,
       urgent_unread = excluded.urgent_unread,
       unread_notes = excluded.unread_notes,
       updated_at = excluded.updated_at`
  ).run(
    userId,
    row.org_id,
    row.total_unread || 0,
    row.critical_unread || 0,
    row.urgent_unread || 0,
    row.unread_notes || 0,
    now
  );
}

export function processOutboxEvents(
  db: Database.Database,
  broadcaster?: RealtimeBroadcaster
): number {
  const pending = db
    .prepare(
      `SELECT * FROM system_events WHERE status = 'PENDING' ORDER BY created_at ASC LIMIT 50`
    )
    .all() as Array<{
    id: string;
    org_id: string;
    event_type: string;
    category: string;
    entity_type: string;
    entity_id: string;
    actor_id: string | null;
    payload_json: string;
    created_at: string;
  }>;

  if (pending.length === 0) return 0;

  let processedCount = 0;
  const affectedUsers = new Set<string>();
  const wsPayloads: Array<{ userIds: string[]; event: string; data: Record<string, unknown> }> = [];

  const tx = db.transaction(() => {
    for (const evt of pending) {
      try {
        const payload = JSON.parse(evt.payload_json || '{}') as Record<string, unknown>;
        const def = getEventDefinition(db, evt.event_type);

        const taskId =
          typeof payload.taskId === 'string'
            ? payload.taskId
            : evt.entity_type === 'TASK'
            ? evt.entity_id
            : null;

        const task = taskId
          ? (db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(taskId, evt.org_id) as
              | {
                  id: string;
                  org_id: string;
                  title: string;
                  task_type: string;
                  visibility: string;
                  status: string;
                  task_priority: string;
                  creator_id: string;
                  assignee_id: string | null;
                  group_id: string | null;
                  verifier_id: string | null;
                  approver_id: string | null;
                  current_points: number;
                  acceptance_deadline: string | null;
                  completion_deadline: string | null;
                  requires_approval: number;
                  requires_verification: number;
                  creator_priority_override: string | null;
                }
              | undefined)
          : undefined;

        const noteId =
          typeof payload.noteId === 'string'
            ? payload.noteId
            : evt.entity_type === 'NOTE'
            ? evt.entity_id
            : null;
        const note = noteId
          ? (db.prepare('SELECT * FROM task_notes WHERE id = ? AND org_id = ?').get(noteId, evt.org_id) as
              | {
                  visibility: string;
                  author_id: string;
                  assigned_to_id: string | null;
                  mentions_json: string;
                  target_type: string;
                  target_id: string;
                }
              | undefined)
          : undefined;

        const groupId =
          typeof payload.groupId === 'string'
            ? payload.groupId
            : task?.group_id || (evt.entity_type === 'GROUP' ? evt.entity_id : null);

        const actor = evt.actor_id
          ? (db.prepare('SELECT name FROM users WHERE id = ?').get(evt.actor_id) as { name: string } | undefined)
          : undefined;
        const group = groupId
          ? (db.prepare('SELECT name FROM groups WHERE id = ?').get(groupId) as { name: string } | undefined)
          : undefined;

        const templateVars: Record<string, unknown> = {
          taskTitle: task?.title ?? payload.taskTitle ?? 'Task',
          actorName: actor?.name ?? payload.actorName ?? 'System',
          groupName: group?.name ?? payload.groupName ?? 'Group',
          points: task?.current_points ?? payload.points ?? 0,
          ...payload,
        };

        const title = interpolateTemplate(
          def?.title_template || `${evt.event_type}: {{taskTitle}}`,
          templateVars
        );
        let body = interpolateTemplate(
          def?.body_template || 'Activity recorded in workspace.',
          templateVars
        );
        const defaultPriority: PriorityLevel = def?.default_priority || 'P3_NORMAL';
        const basePriority = computeDeterministicPriority(db, {
          orgId: evt.org_id,
          eventType: evt.event_type,
          defaultPriority,
          task: task ?? null,
        });

        // Always record activity feed entry (isolated by visibility)
        const feedVisibility =
          note?.visibility === 'PRIVATE'
            ? 'PRIVATE'
            : task?.visibility || 'ORG_MARKETPLACE';
        db.prepare(
          `INSERT INTO task_activity_feed (id, org_id, task_id, group_id, actor_id, event_type, priority, summary, details_json, visibility, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          `act_${crypto.randomUUID()}`,
          evt.org_id,
          task?.id ?? null,
          groupId,
          evt.actor_id,
          evt.event_type,
          basePriority,
          title,
          JSON.stringify({ body, ...payload }),
          feedVisibility,
          evt.created_at
        );

        // Deduplication check: prevent identical unchanged alerts within 15s window
        const dedupWindowSec = typeof payload.dedupKey === 'string' ? payload.dedupKey : null;
        if (dedupWindowSec) {
          const dup = db
            .prepare(
              `SELECT id FROM notifications WHERE dedup_key = ? AND datetime(created_at) >= datetime('now', '-15 seconds')`
            )
            .get(dedupWindowSec);
          if (dup) {
            db.prepare(`UPDATE system_events SET status = 'PROCESSED', processed_at = ? WHERE id = ?`).run(
              new Date().toISOString(),
              evt.id
            );
            processedCount++;
            continue;
          }
        }

        const recipients = resolveAuthorizedRecipients(db, {
          orgId: evt.org_id,
          eventType: evt.event_type,
          category: evt.category,
          actorId: evt.actor_id,
          task: task ?? null,
          groupId,
          note: note ?? null,
          payload,
          isMandatory: def?.is_mandatory ?? false,
        });

        const notifId = `notif_${crypto.randomUUID()}`;
        const actions = availableActionsForEvent(evt.event_type, task ?? null, payload);
        const now = new Date().toISOString();
        const expiresAt =
          task?.completion_deadline || new Date(Date.now() + 7 * 24 * 3600_000).toISOString();

        db.prepare(
          `INSERT INTO notifications (
             id, org_id, system_event_id, event_type, category, priority, title, body,
             entity_type, entity_id, task_id, group_id, creator_id, action_payload_json,
             available_actions_json, group_key, dedup_key, expires_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          notifId,
          evt.org_id,
          evt.id,
          evt.event_type,
          evt.category,
          basePriority,
          title,
          body,
          evt.entity_type,
          evt.entity_id,
          task?.id ?? null,
          groupId,
          task?.creator_id ?? evt.actor_id,
          JSON.stringify(payload),
          JSON.stringify(actions),
          `${evt.event_type}:${task?.id ?? evt.entity_id}`,
          dedupWindowSec,
          expiresAt,
          now
        );

        const notifiedUserIds: string[] = [];

        for (const rec of recipients) {
          // Rate-limit low-priority P4 chatter to max 8 per minute per user
          if (basePriority === 'P4_INFORMATION') {
            const recentCount = db
              .prepare(
                `SELECT COUNT(*) AS cnt FROM notification_recipients
                 WHERE user_id = ? AND datetime(created_at) >= datetime('now', '-60 seconds')`
              )
              .get(rec.user_id) as { cnt: number };
            if (recentCount.cnt >= 8) continue;
          }

          const recipientPriority = computeDeterministicPriority(db, {
            orgId: evt.org_id,
            eventType: evt.event_type,
            defaultPriority: basePriority,
            task: task ?? null,
            recipientRoleReason: rec.role_reason,
          });

          const pref = db
            .prepare('SELECT blinking_enabled, reduced_motion FROM notification_preferences WHERE user_id = ?')
            .get(rec.user_id) as { blinking_enabled: number; reduced_motion: number } | undefined;
          const allowBlink = pref ? pref.blinking_enabled === 1 && pref.reduced_motion === 0 : true;
          const shouldBlink =
            allowBlink &&
            (['P0_CRITICAL', 'P1_URGENT', 'P2_HIGH'].includes(recipientPriority) ||
              evt.event_type === BUILTIN_EVENTS.POINTS_INCREASED);
          const persistentWarning = isPersistentWarningPriority(recipientPriority);

          const recId = `rec_${crypto.randomUUID()}`;
          // Check if user has any online WebSocket/Web token
          const tokens = db
            .prepare('SELECT * FROM notification_device_tokens WHERE user_id = ? AND is_active = 1')
            .all(rec.user_id) as Array<{
            id: string;
            platform: string;
            token: string;
            is_online: number;
          }>;

          const anyOnline = tokens.some((t) => t.is_online === 1);
          const initialState = anyOnline ? 'DELIVERED' : 'QUEUED';

          db.prepare(
            `INSERT INTO notification_recipients (
               id, notification_id, org_id, user_id, role_reason, lifecycle_state,
               is_read, is_acknowledged, is_archived, is_dismissed, blink_active, persistent_warning,
               delivered_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, ?, ?)`
          ).run(
            recId,
            notifId,
            evt.org_id,
            rec.user_id,
            rec.role_reason,
            initialState,
            shouldBlink ? 1 : 0,
            persistentWarning ? 1 : 0,
            anyOnline ? now : null,
            now,
            now
          );

          enqueueWebPush(db, rec.user_id, notifId, now);

          // Log multi-channel delivery attempts (IN_APP_WS, FCM_ANDROID, APNS_IOS)
          for (const tok of tokens) {
            const channel =
              tok.platform === 'ANDROID_FCM'
                ? 'FCM_ANDROID'
                : tok.platform === 'IOS_APNS'
                ? 'APNS_IOS'
                : 'IN_APP_WS';

            const simulateFailure = Boolean(payload.simulateDeliveryFailure && channel !== 'IN_APP_WS');
            const deliveryStatus = simulateFailure
              ? 'RETRYING'
              : tok.is_online
              ? 'DELIVERED'
              : 'QUEUED';

            const providerPayload =
              channel === 'FCM_ANDROID'
                ? {
                    message: {
                      token: tok.token,
                      notification: { title, body },
                      android: { priority: recipientPriority <= 'P1_URGENT' ? 'high' : 'normal' },
                      data: { notificationId: notifId, taskId: task?.id ?? '', eventType: evt.event_type },
                    },
                  }
                : channel === 'APNS_IOS'
                ? {
                    aps: {
                      alert: { title, body },
                      sound: recipientPriority <= 'P1_URGENT' ? 'critical.caf' : 'default',
                      badge: 1,
                      'interruption-level': recipientPriority === 'P0_CRITICAL' ? 'time-sensitive' : 'active',
                    },
                    token: tok.token,
                  }
                : { wsChannel: `user:${rec.user_id}`, notificationId: notifId };

            db.prepare(
              `INSERT INTO notification_delivery_logs (
                 id, notification_id, recipient_id, user_id, org_id, channel, device_token_id,
                 status, attempt_count, max_attempts, next_retry_at, error_message, provider_payload_json, confirmed_at, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 3, ?, ?, ?, ?, ?)`
            ).run(
              `dlv_${crypto.randomUUID()}`,
              notifId,
              recId,
              rec.user_id,
              evt.org_id,
              channel,
              tok.id,
              deliveryStatus,
              simulateFailure ? new Date(Date.now() + 3000).toISOString() : null,
              simulateFailure ? 'Simulated push gateway timeout (503)' : null,
              JSON.stringify(providerPayload),
              tok.is_online && !simulateFailure ? now : null,
              now
            );
          }

          recomputeUnreadCounters(db, rec.user_id);
          affectedUsers.add(rec.user_id);
          notifiedUserIds.push(rec.user_id);
        }

        if (notifiedUserIds.length > 0) {
          wsPayloads.push({
            userIds: notifiedUserIds,
            event: 'notification:new',
            data: {
              notificationId: notifId,
              eventType: evt.event_type,
              category: evt.category,
              priority: basePriority,
              title,
              body,
              taskId: task?.id ?? null,
            },
          });
        }

        db.prepare(`UPDATE system_events SET status = 'PROCESSED', processed_at = ? WHERE id = ?`).run(
          now,
          evt.id
        );
        processedCount++;
      } catch (err) {
        db.prepare(`UPDATE system_events SET status = 'FAILED', processed_at = ? WHERE id = ?`).run(
          new Date().toISOString(),
          evt.id
        );
        console.error('Outbox processing error:', err);
      }
    }
  });

  tx();

  if (broadcaster && affectedUsers.size > 0) {
    for (const p of wsPayloads) {
      broadcaster(p.userIds, p.event, p.data);
    }
    broadcaster(Array.from(affectedUsers), 'counters:sync', { ts: new Date().toISOString() });
  }

  return processedCount;
}
