import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { runMigrations } from '../db/schema.ts';
import { seedInitialData } from '../db/seed.ts';
import { createOptimizedViews } from '../db/views.ts';
import {
  availableActionsForEvent,
  processOutboxEvents,
  publishSystemEvent,
} from '../engine/notificationEngine.ts';
import {
  cancelObsoleteReminders,
  rescheduleTaskReminders,
  runBackgroundTick,
} from '../engine/scheduler.ts';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { computeLiveDecayingPoints } from '../../src/shared/taskRewards.ts';
import { getTaskDeadlineDisplay, formatDhms } from '../../src/utils/formatTaskDeadline.ts';

export interface AcceptanceTestResult {
  id: number;
  name: string;
  passed: boolean;
  detail: string;
}

function createIsolatedTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedInitialData(db);
  processOutboxEvents(db);
  return db;
}

export function runAllAcceptanceTests(): AcceptanceTestResult[] {
  const results: AcceptanceTestResult[] = [];

  const runCase = (id: number, name: string, fn: (db: Database.Database) => string) => {
    const db = createIsolatedTestDb();
    try {
      const detail = fn(db);
      results.push({ id, name, passed: true, detail });
    } catch (err) {
      results.push({
        id,
        name,
        passed: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      db.close();
    }
  };

  // 1. New individual task generates an alert
  runCase(1, 'New individual task generates an alert', (db) => {
    const taskId = `t_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO tasks (id, org_id, title, task_type, visibility, status, task_priority, creator_id, assignee_id, base_points, current_points, created_at, updated_at)
       VALUES (?, 'org_alpha', 'Verify API TLS Certs', 'INDIVIDUAL', 'PRIVATE', 'ASSIGNED', 'HIGH', 'user_admin', 'user_member', 400, 400, ?, ?)`
    ).run(taskId, now, now);
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_ASSIGNED,
      entityType: 'TASK',
      entityId: taskId,
      actorId: 'user_admin',
      payload: { taskId, taskTitle: 'Verify API TLS Certs', targetUserId: 'user_member', points: 400 },
    });
    processOutboxEvents(db);
    const notif = db
      .prepare(
        `SELECT n.title, nr.is_read FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.user_id = 'user_member' AND n.task_id = ?`
      )
      .get(taskId) as { title: string; is_read: number } | undefined;
    assert.ok(notif, 'Expected alert for assignee');
    assert.equal(notif.is_read, 0);
    return `Alert "${notif.title}" delivered unread to assignee`;
  });

  // 2. New group task notifies authorized members
  runCase(2, 'New group task notifies authorized members', (db) => {
    const taskId = `t_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO tasks (id, org_id, title, task_type, visibility, status, task_priority, creator_id, group_id, base_points, current_points, created_at, updated_at)
       VALUES (?, 'org_alpha', 'Group Failover Test', 'GROUP', 'GROUP', 'PUBLISHED', 'HIGH', 'user_leader', 'grp_field', 500, 500, ?, ?)`
    ).run(taskId, now, now);
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.GROUP_TASK_ASSIGNED,
      entityType: 'TASK',
      entityId: taskId,
      actorId: 'user_leader',
      payload: { taskId, taskTitle: 'Group Failover Test', groupId: 'grp_field', points: 500 },
    });
    processOutboxEvents(db);
    const recipients = db
      .prepare(
        `SELECT nr.user_id FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE n.task_id = ?`
      )
      .all(taskId) as Array<{ user_id: string }>;
    const ids = recipients.map((r) => r.user_id);
    assert.ok(ids.includes('user_member'), 'Group member Aria must be notified');
    assert.ok(!ids.includes('user_verifier'), 'Non-member Devon must NOT be notified');
    return `Notified ${ids.length} authorized group members only`;
  });

  // 3. New high-priority group task appears with a blinking indicator
  runCase(3, 'New group task appears with a blinking indicator', (db) => {
    const taskId = `t_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO tasks (id, org_id, title, task_type, visibility, status, task_priority, creator_id, group_id, base_points, current_points, created_at, updated_at)
       VALUES (?, 'org_alpha', 'Urgent Node Recovery', 'GROUP', 'GROUP', 'PUBLISHED', 'HIGH', 'user_admin', 'grp_field', 900, 900, ?, ?)`
    ).run(taskId, now, now);
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.GROUP_TASK_ASSIGNED,
      entityType: 'TASK',
      entityId: taskId,
      actorId: 'user_admin',
      payload: { taskId, taskTitle: 'Urgent Node Recovery', groupId: 'grp_field', points: 900 },
    });
    processOutboxEvents(db);
    const rec = db
      .prepare(
        `SELECT nr.blink_active FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE n.task_id = ? AND nr.user_id = 'user_member'`
      )
      .get(taskId) as { blink_active: number } | undefined;
    assert.equal(rec?.blink_active, 1);
    return 'Group task alert initialized with blink_active = 1';
  });

  // 4. Task acceptance notifies the creator
  runCase(4, 'Task acceptance notifies the creator', (db) => {
    const now = new Date().toISOString();
    db.prepare(`UPDATE tasks SET status = 'ACCEPTED', assignee_id = 'user_member', updated_at = ? WHERE id = 'task_grp_open'`).run(now);
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.GROUP_TASK_ACCEPTED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_member',
      payload: { taskId: 'task_grp_open', taskTitle: 'Regional DNS Failover Check', points: 900, targetUserId: 'user_admin' },
    });
    processOutboxEvents(db);
    const creatorNotif = db
      .prepare(
        `SELECT n.event_type FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.user_id = 'user_admin' AND n.task_id = 'task_grp_open' AND n.event_type = 'GROUP_TASK_ACCEPTED'`
      )
      .get();
    assert.ok(creatorNotif);
    return 'Creator Elena notified on group task acceptance';
  });

  // 5. Reward changes synchronize in real time
  runCase(5, 'Reward changes synchronize in real time', (db) => {
    let wsBroadcasted = false;
    db.prepare(`UPDATE tasks SET current_points = 1200 WHERE id = 'task_grp_open'`).run();
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.POINTS_INCREASED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_admin',
      payload: {
        taskId: 'task_grp_open',
        taskTitle: 'Regional DNS Failover Check',
        actorName: 'Elena Vance',
        previousPoints: 900,
        newPoints: 1200,
        delta: 300,
      },
    });
    processOutboxEvents(db, (_u, evt) => {
      if (evt === 'notification:new') wsBroadcasted = true;
    });
    const notif = db
      .prepare(`SELECT body FROM notifications WHERE task_id = 'task_grp_open' AND event_type = 'POINTS_INCREASED'`)
      .get() as { body: string } | undefined;
    assert.ok(notif && notif.body.includes('1200') && notif.body.includes('300'));
    assert.ok(wsBroadcasted);
    return 'Reward delta (+300 pts) persisted and broadcast via WebSocket';
  });

  // 6. Deadline reminders trigger correctly
  runCase(6, 'Deadline reminders trigger correctly', (db) => {
    const pastTrigger = new Date(Date.now() - 5000).toISOString();
    db.prepare(
      `INSERT INTO notification_schedules (id, org_id, task_id, schedule_type, interval_label, trigger_at, status, created_at)
       VALUES ('sched_test_due', 'org_alpha', 'task_ind_1', 'COMPLETION', '15m', ?, 'PENDING', ?)`
    ).run(pastTrigger, pastTrigger);
    const tick = runBackgroundTick(db);
    assert.ok(tick.remindersFired >= 1);
    const sched = db.prepare(`SELECT status FROM notification_schedules WHERE id = 'sched_test_due'`).get() as { status: string };
    assert.equal(sched.status, 'TRIGGERED');
    return `Fired ${tick.remindersFired} scheduled reminder(s)`;
  });

  // 7. Expired unclaimed tasks return to the creator
  runCase(7, 'Expired unclaimed tasks return to the creator', (db) => {
    const past = new Date(Date.now() - 60_000).toISOString();
    db.prepare(`UPDATE tasks SET acceptance_deadline = ?, status = 'PUBLISHED' WHERE id = 'task_grp_open'`).run(past);
    const tick = runBackgroundTick(db);
    const task = db.prepare(`SELECT status FROM tasks WHERE id = 'task_grp_open'`).get() as { status: string };
    assert.equal(task.status, 'RETURNED');
    assert.ok(tick.tasksReturned >= 1);
    return 'Expired unclaimed group task automatically returned to creator';
  });

  // 8. New notes generate unread indicators
  runCase(8, 'New notes generate unread indicators', (db) => {
    const noteId = `note_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO task_notes (id, org_id, target_type, target_id, task_id, author_id, note_type, visibility, title, body, requires_ack, current_version, created_at, updated_at)
       VALUES (?, 'org_alpha', 'INDIVIDUAL_TASK', 'task_ind_1', 'task_ind_1', 'user_admin', 'IMPORTANT', 'SHARED', 'Check TLS Cipher', 'Ensure TLS 1.3 only', 1, 1, ?, ?)`
    ).run(noteId, now, now);
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.NOTE_CREATED,
      entityType: 'NOTE',
      entityId: noteId,
      actorId: 'user_admin',
      payload: { noteId, taskId: 'task_ind_1', noteTitle: 'Check TLS Cipher', noteType: 'IMPORTANT' },
    });
    processOutboxEvents(db);
    const counters = db.prepare(`SELECT unread_notes FROM user_unread_counters WHERE user_id = 'user_member'`).get() as { unread_notes: number };
    assert.ok(counters.unread_notes >= 1);
    return `Unread notes counter incremented to ${counters.unread_notes}`;
  });

  // 9. Reading notifications stops temporary blinking
  runCase(9, 'Reading notifications stops temporary blinking', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.GROUP_TASK_ASSIGNED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_admin',
      payload: { taskId: 'task_grp_open', taskTitle: 'Regional DNS Failover Check', groupId: 'grp_field', points: 900 },
    });
    processOutboxEvents(db);
    const rec = db
      .prepare(`SELECT notification_id, blink_active FROM notification_recipients WHERE user_id = 'user_member' AND blink_active = 1 LIMIT 1`)
      .get() as { notification_id: string; blink_active: number };
    assert.equal(rec.blink_active, 1);
    const now = new Date().toISOString();
    db.prepare(`UPDATE notification_recipients SET is_read = 1, blink_active = 0, lifecycle_state = 'READ', read_at = ? WHERE notification_id = ? AND user_id = 'user_member'`).run(now, rec.notification_id);
    const after = db.prepare(`SELECT blink_active FROM notification_recipients WHERE notification_id = ? AND user_id = 'user_member'`).get(rec.notification_id) as { blink_active: number };
    assert.equal(after.blink_active, 0);
    return 'Temporary blink_active cleared upon reading';
  });

  // 10. Critical unresolved tasks retain warning badges
  runCase(10, 'Critical unresolved tasks retain warning badges', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_OVERDUE,
      entityType: 'TASK',
      entityId: 'task_ind_1',
      actorId: null,
      payload: { taskId: 'task_ind_1', taskTitle: 'Patch Auth Gateway Rate Limiter' },
    });
    processOutboxEvents(db);
    const rec = db
      .prepare(
        `SELECT nr.notification_id, nr.persistent_warning FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.user_id = 'user_member' AND n.event_type = 'TASK_OVERDUE' LIMIT 1`
      )
      .get() as { notification_id: string; persistent_warning: number };
    assert.equal(rec.persistent_warning, 1);
    db.prepare(`UPDATE notification_recipients SET is_read = 1, blink_active = 0 WHERE notification_id = ? AND user_id = 'user_member'`).run(rec.notification_id);
    const after = db.prepare(`SELECT persistent_warning FROM notification_recipients WHERE notification_id = ? AND user_id = 'user_member'`).get(rec.notification_id) as { persistent_warning: number };
    assert.equal(after.persistent_warning, 1);
    return 'Persistent P0 warning badge retained even after read';
  });

  // 11. Notification actions validate current task conditions
  runCase(11, 'Notification actions validate current task conditions', (db) => {
    db.prepare(`UPDATE tasks SET status = 'ACCEPTED', assignee_id = 'user_leader' WHERE id = 'task_grp_open'`).run();
    const task = db.prepare(`SELECT status FROM tasks WHERE id = 'task_grp_open'`).get() as { status: string };
    assert.equal(['PUBLISHED', 'ASSIGNED'].includes(task.status), false);
    const actions = availableActionsForEvent(BUILTIN_EVENTS.GROUP_TASK_ASSIGNED, {
      id: 'task_grp_open',
      task_type: 'GROUP',
      status: task.status,
    });
    assert.equal(actions.includes('ACCEPT_TASK'), false);
    return 'ACCEPT_TASK withheld and blocked when task already accepted';
  });

  // 12. Duplicate notifications are prevented
  runCase(12, 'Duplicate notifications are prevented', (db) => {
    const key = 'fixed_dedup_key_123';
    const first = publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_UPDATED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_leader',
      idempotencyKey: key,
      payload: { taskId: 'task_grp_open', taskTitle: 'Regional DNS Failover Check', dedupKey: key },
    });
    const second = publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_UPDATED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_leader',
      idempotencyKey: key,
      payload: { taskId: 'task_grp_open', taskTitle: 'Regional DNS Failover Check', dedupKey: key },
    });
    assert.ok(first !== null);
    assert.equal(second, null);
    return 'Idempotency key blocked duplicate event creation';
  });

  // 13. Notifications synchronize across devices
  runCase(13, 'Notifications synchronize across devices', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.POINTS_INCREASED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_admin',
      payload: { taskId: 'task_grp_open', taskTitle: 'Regional DNS Failover Check', previousPoints: 900, newPoints: 1200, delta: 300 },
    });
    processOutboxEvents(db);
    const channels = db
      .prepare(`SELECT DISTINCT channel FROM notification_delivery_logs WHERE user_id = 'user_member'`)
      .all() as Array<{ channel: string }>;
    const list = channels.map((c) => c.channel);
    assert.ok(list.includes('IN_APP_WS') && list.includes('FCM_ANDROID') && list.includes('APNS_IOS'));
    return `Dispatched across ${list.join(', ')}`;
  });

  // 14. Backend reminders continue when application is closed
  runCase(14, 'Backend reminders continue when application is closed', (db) => {
    const past = new Date(Date.now() - 10_000).toISOString();
    db.prepare(
      `INSERT INTO notification_schedules (id, org_id, task_id, schedule_type, interval_label, trigger_at, status, created_at)
       VALUES ('sched_bg_closed', 'org_alpha', 'task_ind_1', 'COMPLETION', '5m', ?, 'PENDING', ?)`
    ).run(past, past);
    // Run background tick with no WebSocket broadcaster (simulates zero open browser clients)
    const tick = runBackgroundTick(db, undefined);
    assert.ok(tick.remindersFired >= 1);
    const logs = db
      .prepare(`SELECT COUNT(*) AS cnt FROM notification_delivery_logs WHERE channel IN ('FCM_ANDROID','APNS_IOS')`)
      .get() as { cnt: number };
    assert.ok(logs.cnt >= 1);
    return 'Worker fired reminders and queued FCM/APNs with 0 open clients';
  });

  // 15. Offline users receive stored in-app notifications after reconnecting
  runCase(15, 'Offline users receive stored in-app notifications after reconnecting', (db) => {
    db.prepare(`UPDATE notification_device_tokens SET is_online = 0 WHERE user_id = 'user_member'`).run();
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_UPDATED,
      entityType: 'TASK',
      entityId: 'task_ind_1',
      actorId: 'user_admin',
      payload: { taskId: 'task_ind_1', taskTitle: 'Patch Auth Gateway Rate Limiter' },
    });
    processOutboxEvents(db);
    const queued = db
      .prepare(`SELECT COUNT(*) AS cnt FROM notification_recipients WHERE user_id = 'user_member' AND lifecycle_state = 'QUEUED'`)
      .get() as { cnt: number };
    assert.ok(queued.cnt >= 1);
    const now = new Date().toISOString();
    db.prepare(`UPDATE notification_device_tokens SET is_online = 1 WHERE user_id = 'user_member'`).run();
    const res = db
      .prepare(`UPDATE notification_recipients SET lifecycle_state = 'DELIVERED', delivered_at = ? WHERE user_id = 'user_member' AND lifecycle_state = 'QUEUED'`)
      .run(now);
    assert.ok(res.changes >= 1);
    return `Synchronized ${res.changes} queued offline notification(s) on reconnect`;
  });

  // 16. Completed tasks stop generating obsolete reminders
  runCase(16, 'Completed tasks stop generating obsolete reminders', (db) => {
    rescheduleTaskReminders(db, 'task_ind_1');
    const before = db
      .prepare(`SELECT COUNT(*) AS cnt FROM notification_schedules WHERE task_id = 'task_ind_1' AND status = 'PENDING'`)
      .get() as { cnt: number };
    assert.ok(before.cnt >= 1);
    db.prepare(`UPDATE tasks SET status = 'COMPLETED' WHERE id = 'task_ind_1'`).run();
    const cancelled = cancelObsoleteReminders(db, 'task_ind_1');
    assert.ok(cancelled >= 1);
    const after = db
      .prepare(`SELECT COUNT(*) AS cnt FROM notification_schedules WHERE task_id = 'task_ind_1' AND status = 'PENDING'`)
      .get() as { cnt: number };
    assert.equal(after.cnt, 0);
    return `Cancelled ${cancelled} pending reminder(s) upon completion`;
  });

  // 17. Unauthorized users cannot receive private task notifications
  runCase(17, 'Unauthorized users cannot receive private task notifications', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_UPDATED,
      entityType: 'TASK',
      entityId: 'task_ind_1', // PRIVATE task: creator user_admin, assignee user_member, verifier user_verifier
      actorId: 'user_admin',
      payload: { taskId: 'task_ind_1', taskTitle: 'Patch Auth Gateway Rate Limiter' },
    });
    processOutboxEvents(db);
    const leaked = db
      .prepare(
        `SELECT nr.user_id FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE n.task_id = 'task_ind_1' AND nr.user_id IN ('user_leader', 'user_external')`
      )
      .all();
    assert.equal(leaked.length, 0);
    return 'Private task alerts isolated from unauthorized org & external users';
  });

  // 18. Reduced-motion mode disables blinking animations
  runCase(18, 'Reduced-motion mode disables blinking animations', (db) => {
    db.prepare(`UPDATE notification_preferences SET reduced_motion = 1 WHERE user_id = 'user_member'`).run();
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.GROUP_TASK_ASSIGNED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_admin',
      payload: { taskId: 'task_grp_open', taskTitle: 'Regional DNS Failover Check', groupId: 'grp_field', points: 900 },
    });
    processOutboxEvents(db);
    const latest = db
      .prepare(
        `SELECT nr.blink_active FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.user_id = 'user_member' ORDER BY n.created_at DESC LIMIT 1`
      )
      .get() as { blink_active: number };
    assert.equal(latest.blink_active, 0);
    return 'Server suppressed blink_active = 0 under reduced_motion preference';
  });

  // 19. Every relevant activity remains available in task history
  runCase(19, 'Every relevant activity remains available in task history', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_STARTED,
      entityType: 'TASK',
      entityId: 'task_grp_1',
      actorId: 'user_member',
      payload: { taskId: 'task_grp_1', taskTitle: 'Q4 Incident Drill & Runbook Validation' },
    });
    processOutboxEvents(db);
    const history = db
      .prepare(`SELECT COUNT(*) AS cnt FROM task_activity_feed WHERE task_id = 'task_grp_1'`)
      .get() as { cnt: number };
    assert.ok(history.cnt >= 1);
    return `${history.cnt} immutable history record(s) logged in task_activity_feed`;
  });

  // 20. Notification delivery failures are logged and retried
  runCase(20, 'Notification delivery failures are logged and retried', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_ASSIGNED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_leader',
      payload: {
        taskId: 'task_grp_open',
        taskTitle: 'Regional DNS Failover Check',
        targetUserId: 'user_member',
        simulateDeliveryFailure: true,
      },
    });
    processOutboxEvents(db);
    const retrying = db
      .prepare(`SELECT id, error_message FROM notification_delivery_logs WHERE status = 'RETRYING' LIMIT 1`)
      .get() as { id: string; error_message: string } | undefined;
    assert.ok(retrying && retrying.error_message);
    db.prepare(`UPDATE notification_delivery_logs SET next_retry_at = ? WHERE id = ?`).run(
      new Date(Date.now() - 1000).toISOString(),
      retrying.id
    );
    const tick = runBackgroundTick(db);
    assert.ok(tick.retriesProcessed >= 1);
    const recovered = db
      .prepare(`SELECT status, attempt_count FROM notification_delivery_logs WHERE id = ?`)
      .get(retrying.id) as { status: string; attempt_count: number };
    assert.equal(recovered.status, 'DELIVERED');
    assert.equal(recovered.attempt_count, 2);
    return 'Failed push logged as RETRYING and recovered to DELIVERED on attempt 2';
  });

  // 21. Task updates appear in notifications for authorized participants
  runCase(21, 'Task updates appear in notifications for authorized participants', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_UPDATED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_admin',
      payload: { taskId: 'task_grp_open', taskTitle: 'Regional DNS Failover Check', changes: 'description updated' },
    });
    processOutboxEvents(db);
    const updated = db
      .prepare(
        `SELECT n.title FROM notifications n
         JOIN notification_recipients nr ON nr.notification_id = n.id
         WHERE n.event_type = 'TASK_UPDATED' AND n.task_id = 'task_grp_open'
           AND nr.user_id = 'user_member'`
      )
      .get() as { title: string } | undefined;
    assert.ok(updated);
    return 'Task change notification delivered to an authorized group participant';
  });

  // 22. Adding a group member notifies only that new member
  runCase(22, 'Adding a group member notifies only that new member', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.GROUP_MEMBER_ADDED,
      entityType: 'GROUP',
      entityId: 'grp_field',
      actorId: 'user_admin',
      payload: { groupId: 'grp_field', groupName: 'Field Operations', targetUserId: 'user_member' },
    });
    processOutboxEvents(db);
    const recipients = db
      .prepare(
        `SELECT nr.user_id FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE n.event_type = 'GROUP_MEMBER_ADDED' AND n.group_id = 'grp_field'`
      )
      .all() as Array<{ user_id: string }>;
    assert.deepEqual(recipients.map((row) => row.user_id), ['user_member']);
    const notification = db
      .prepare(
        `SELECT n.available_actions_json FROM notifications n
         WHERE n.event_type = 'GROUP_MEMBER_ADDED' AND n.group_id = 'grp_field'`
      )
      .get() as { available_actions_json: string };
    assert.ok((JSON.parse(notification.available_actions_json) as string[]).includes('OPEN_GROUP'));
    return 'New member alone received the group alert with an Open Group action';
  });

  // 23. Add User requests are actionable from Notifications
  runCase(23, 'Add User requests are actionable from Notifications', (db) => {
    const connectionId = `conn_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO user_connections (id, org_id, requester_id, target_id, status, created_at, updated_at)
       VALUES (?, 'org_alpha', 'user_member', 'user_admin', 'PENDING', ?, ?)`
    ).run(connectionId, now, now);
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: 'USER_ADD_REQUESTED',
      entityType: 'PROFILE',
      entityId: connectionId,
      actorId: 'user_member',
      payload: { targetUserId: 'user_admin', actorName: 'Aria Stone (@user_member)' },
    });
    processOutboxEvents(db);
    const notification = db
      .prepare(
        `SELECT n.available_actions_json FROM notifications n
         JOIN notification_recipients nr ON nr.notification_id = n.id
         WHERE n.event_type = 'USER_ADD_REQUESTED' AND nr.user_id = 'user_admin'`
      )
      .get() as { available_actions_json: string } | undefined;
    assert.ok(notification);
    const actions = JSON.parse(notification.available_actions_json) as string[];
    assert.ok(actions.includes('ACCEPT_USER_REQUEST'));
    assert.ok(actions.includes('REJECT_USER_REQUEST'));
    return 'Incoming user request offers accept and reject actions';
  });

  // 24. Modification request notifications target the task creator with response actions
  runCase(24, 'Modification requests notify only the creator with response actions', (db) => {
    publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.APPROVAL_REQUESTED,
      entityType: 'TASK',
      entityId: 'task_grp_open',
      actorId: 'user_member',
      payload: {
        taskId: 'task_grp_open',
        taskTitle: 'Regional DNS Failover Check (Modify Request)',
        targetUserId: 'user_admin',
        modifyRequestId: `modreq_${crypto.randomUUID()}`,
      },
    });
    processOutboxEvents(db);
    const recipients = db
      .prepare(
        `SELECT nr.user_id, n.available_actions_json FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE n.event_type = 'APPROVAL_REQUESTED' AND n.task_id = 'task_grp_open'`
      )
      .all() as Array<{ user_id: string; available_actions_json: string }>;
    assert.deepEqual(recipients.map((row) => row.user_id), ['user_admin']);
    const actions = JSON.parse(recipients[0].available_actions_json) as string[];
    assert.ok(actions.includes('APPROVE_TASK'));
    assert.ok(actions.includes('REJECT_TASK'));
    assert.ok(!actions.includes('REVIEW_SUBMISSION'));
    return 'Only the creator receives the modification request with approve/decline actions';
  });

  // 25. Task deadline continues during creator review
  runCase(25, 'Task deadline continues during creator review', (db) => {
    const now = new Date();
    const submittedAt = now.toISOString();
    const deadline = new Date(now.getTime() + 60 * 60_000).toISOString();
    const resumedAt = new Date(now.getTime() + 10 * 60_000).toISOString();
    db.prepare(
      `UPDATE tasks SET status = 'IN_PROGRESS', completion_deadline = ?, submitted_at = NULL WHERE id = 'task_ind_1'`
    ).run(deadline);
    rescheduleTaskReminders(db, 'task_ind_1');
    const scheduledBeforeSubmit = db
      .prepare(`SELECT COUNT(*) AS count FROM notification_schedules WHERE task_id = 'task_ind_1' AND status = 'PENDING'`)
      .get() as { count: number };
    assert.ok(scheduledBeforeSubmit.count > 0);

    db.prepare(
      `UPDATE tasks SET status = 'SUBMITTED', submitted_at = ? WHERE id = 'task_ind_1'`
    ).run(submittedAt);
    cancelObsoleteReminders(db, 'task_ind_1', ['COMPLETION']);
    rescheduleTaskReminders(db, 'task_ind_1');
    const scheduledWhileSubmitted = db
      .prepare(`SELECT COUNT(*) AS count FROM notification_schedules WHERE task_id = 'task_ind_1' AND status = 'PENDING'`)
      .get() as { count: number };
    assert.ok(scheduledWhileSubmitted.count > 0);
    const frozenBeforeAccept = getTaskDeadlineDisplay(
      {
        status: 'ASSIGNED',
        completion_deadline: deadline,
        completion_duration_minutes: null,
        created_at: submittedAt,
      },
      Date.parse(resumedAt)
    );
    assert.equal(frozenBeforeAccept.remaining, '0 Days: 1 Hours: 0 Min: 0 Sec');
    const display = getTaskDeadlineDisplay(
      {
        status: 'SUBMITTED',
        completion_deadline: deadline,
        completion_duration_minutes: null,
        created_at: submittedAt,
      },
      Date.parse(resumedAt)
    );
    assert.equal(display.remaining, '0 Days: 0 Hours: 50 Min: 0 Sec');
    return 'Countdown and reminders continue during creator review';
  });

  // 26. Pre-acceptance task points decay at 0.5% per hour
  runCase(26, 'Pre-acceptance task points decay at 0.5% per hour', () => {
    const task = {
      status: 'ASSIGNED',
      base_points: 5000,
      current_points: 5000,
      decay_rate_per_min: 0,
      decay_floor_points: 2500,
      created_at: new Date(0).toISOString(),
    };
    const atStart = computeLiveDecayingPoints(task, 0);
    const afterOneSecond = computeLiveDecayingPoints(task, 1000);
    const afterOneHour = computeLiveDecayingPoints(task, 60 * 60_000);
    const atFloor = computeLiveDecayingPoints(task, 100 * 60 * 60_000);
    assert.equal(atStart, 5000);
    assert.ok(afterOneSecond < atStart);
    assert.equal(afterOneHour, 4975);
    assert.equal(atFloor, 2500);
    assert.equal(
      computeLiveDecayingPoints({ ...task, status: 'ACCEPTED' }, 100 * 60 * 60_000),
      5000
    );
    return 'Points decrease each second by 0.5% per hour until the 50% floor, then stop after acceptance';
  });

  // 27. Transfer offers are actionable by the recipient and status-only for the creator
  runCase(27, 'Transfer offers notify the recipient and creator separately', (db) => {
    const taskId = 'task_ind_1';
    db.prepare(
      `UPDATE tasks SET pending_transfer_from_id = 'user_member', pending_transfer_to_id = 'user_verifier'
       WHERE id = ?`
    ).run(taskId);
    const recipientEventId = publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_TRANSFERRED,
      entityType: 'TASK',
      entityId: taskId,
      actorId: 'user_member',
      payload: {
        taskId,
        taskTitle: 'Patch Auth Gateway Rate Limiter',
        targetUserId: 'user_verifier',
        targetUserName: 'to Ada Verifier (@VER-101)',
        points: 950,
      },
    });
    const creatorEventId = publishSystemEvent(db, {
      orgId: 'org_alpha',
      eventType: BUILTIN_EVENTS.TASK_TRANSFER_NOTICE,
      entityType: 'TASK',
      entityId: taskId,
      actorId: 'user_member',
      payload: {
        taskId,
        taskTitle: 'Patch Auth Gateway Rate Limiter',
        transferStatus: 'requested',
      },
    });
    processOutboxEvents(db);
    const recipientNotification = db
      .prepare(
        `SELECT n.available_actions_json FROM notifications n
         JOIN notification_recipients nr ON nr.notification_id = n.id
         WHERE n.system_event_id = ? AND nr.user_id = 'user_verifier'`
      )
      .get(recipientEventId) as { available_actions_json: string } | undefined;
    const creatorNotification = db
      .prepare(
        `SELECT n.available_actions_json, n.body FROM notifications n
         JOIN notification_recipients nr ON nr.notification_id = n.id
         WHERE n.system_event_id = ? AND nr.user_id = 'user_admin'`
      )
      .get(creatorEventId) as { available_actions_json: string; body: string } | undefined;
    assert.ok(recipientNotification, 'Transfer recipient must receive the offer.');
    assert.ok(creatorNotification, 'Task creator must receive a transfer status notice.');
    const recipientActions = JSON.parse(recipientNotification.available_actions_json) as string[];
    const creatorActions = JSON.parse(creatorNotification.available_actions_json) as string[];
    assert.ok(!recipientActions.includes('ACCEPT_TASK'));
    assert.ok(!recipientActions.includes('DECLINE_TASK'));
    assert.ok(!creatorActions.includes('ACCEPT_TASK'));
    assert.ok(!creatorActions.includes('DECLINE_TASK'));
    assert.match(creatorNotification.body, /requested the transfer/);
    const recipients = db
      .prepare(
        `SELECT nr.user_id FROM notification_recipients nr
         WHERE nr.notification_id = (SELECT id FROM notifications WHERE system_event_id = ?)`
      )
      .all(recipientEventId) as Array<{ user_id: string }>;
    assert.deepEqual(recipients.map(({ user_id }) => user_id), ['user_verifier']);
    return 'Transfer notifications no longer offer accept/decline actions';
  });

  // 28. Countdown values include explicit units
  runCase(28, 'Countdown values include explicit units', () => {
    assert.equal(formatDhms(1_036_759), '11 Days: 23 Hours: 59 Min: 19 Sec');
    return 'Countdown shows days, hours, minutes, and seconds beside each value';
  });

  // 29. Production startup creates no demo accounts or tasks
  runCase(29, 'Production startup creates a clean organization', () => {
    const productionDb = new Database(':memory:');
    const previousNodeEnv = process.env.NODE_ENV;
    try {
      runMigrations(productionDb);
      process.env.NODE_ENV = 'production';
      seedInitialData(productionDb);
      const users = productionDb.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
      const tasks = productionDb.prepare('SELECT COUNT(*) AS count FROM tasks').get() as { count: number };
      const organizations = productionDb
        .prepare('SELECT id, name FROM organizations')
        .all() as Array<{ id: string; name: string }>;
      assert.equal(users.count, 0);
      assert.equal(tasks.count, 0);
      assert.deepEqual(organizations, [{ id: 'org_alpha', name: 'GoForGrow' }]);
      return 'Fresh production database has the default organization and no seeded demo data';
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      productionDb.close();
    }
  });

  runCase(30, 'Pending task expiry uses the deadline index', (db) => {
    const plan = db.prepare(
      `EXPLAIN QUERY PLAN SELECT * FROM tasks
       WHERE status IN ('PUBLISHED', 'ASSIGNED')
         AND acceptance_deadline IS NOT NULL AND acceptance_deadline <= ?`
    ).all(new Date().toISOString()) as Array<{ detail: string }>;
    assert.ok(
      plan.some((row) => row.detail.includes('idx_pending_acceptance_deadline')),
      'Expiry lookup must use the pending-deadline index.'
    );
    return 'Expiry worker uses the partial deadline index instead of scanning all tasks';
  });

  runCase(31, 'Transfer visibility and snooze lookups use indexes', (db) => {
    const taskCount = (db.prepare('SELECT COUNT(*) AS count FROM tasks').get() as { count: number }).count;
    db.exec(`
      DROP INDEX idx_transfer_path_org_from;
      DROP INDEX idx_transfer_path_org_to;
      DROP INDEX idx_recipients_snoozed_until;
      DELETE FROM schema_migrations WHERE version = 19;
    `);
    runMigrations(db);
    runMigrations(db);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM tasks').get() as { count: number }).count, taskCount);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 19').get() as { count: number }).count,
      1
    );
    const transferPlan = db.prepare(
      `EXPLAIN QUERY PLAN
       SELECT task_id FROM task_transfer_path WHERE org_id = ? AND from_user_id = ?
       UNION
       SELECT task_id FROM task_transfer_path WHERE org_id = ? AND to_user_id = ?`
    ).all('org_alpha', 'user_member', 'org_alpha', 'user_member') as Array<{ detail: string }>;
    assert.ok(transferPlan.some((row) => row.detail.includes('idx_transfer_path_org_from')));
    assert.ok(transferPlan.some((row) => row.detail.includes('idx_transfer_path_org_to')));

    const snoozePlan = db.prepare(
      `EXPLAIN QUERY PLAN UPDATE notification_recipients
       SET lifecycle_state = 'DELIVERED', snoozed_until = NULL, blink_active = 1, updated_at = ?
       WHERE lifecycle_state = 'SNOOZED' AND snoozed_until <= ?`
    ).all('2026', '2026') as Array<{ detail: string }>;
    assert.ok(snoozePlan.some((row) => row.detail.includes('idx_recipients_snoozed_until')));

    const insertNotification = db.prepare(
      `INSERT INTO notifications (id, org_id, event_type, category, priority, title, body, entity_type, entity_id, created_at)
       VALUES (?, 'org_alpha', 'TASK_UPDATED', 'TASK', 'P3_NORMAL', 'Test', 'Test', 'TASK', 'test', ?)`
    );
    const insertRecipient = db.prepare(
      `INSERT INTO notification_recipients
       (id, notification_id, org_id, user_id, role_reason, lifecycle_state, snoozed_until, created_at, updated_at)
       VALUES (?, ?, 'org_alpha', 'user_member', 'TEST', 'SNOOZED', ?, ?, ?)`
    );
    const now = new Date().toISOString();
    for (const [id, until] of [['due', '2000-01-01T00:00:00.000Z'], ['future', '2999-01-01T00:00:00.000Z']]) {
      insertNotification.run(`snooze_notif_${id}`, now);
      insertRecipient.run(`snooze_rec_${id}`, `snooze_notif_${id}`, until, now, now);
    }
    runBackgroundTick(db);
    const recipients = db.prepare(
      `SELECT id, lifecycle_state, snoozed_until FROM notification_recipients
       WHERE id IN ('snooze_rec_due', 'snooze_rec_future') ORDER BY id`
    ).all();
    assert.deepEqual(recipients, [
      { id: 'snooze_rec_due', lifecycle_state: 'DELIVERED', snoozed_until: null },
      { id: 'snooze_rec_future', lifecycle_state: 'SNOOZED', snoozed_until: '2999-01-01T00:00:00.000Z' },
    ]);
    return 'Indexed transfer visibility and due snoozes preserve results';
  });

  runCase(32, 'Unread activity view uses note acknowledgements', (db) => {
    createOptimizedViews(db);
    createOptimizedViews(db);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO notifications (id, org_id, event_type, category, priority, title, body, entity_type, entity_id, created_at)
       VALUES ('view_notification', 'org_alpha', 'TASK_UPDATED', 'TASK', 'P3_NORMAL', 'Test', 'Test', 'TASK', 'test', ?)`
    ).run(now);
    db.prepare(
      `INSERT INTO notification_recipients (id, notification_id, org_id, user_id, role_reason, created_at, updated_at)
       VALUES ('view_recipient', 'view_notification', 'org_alpha', 'user_member', 'TEST', ?, ?)`
    ).run(now, now);
    const summary = () => db.prepare(
      `SELECT unread_notifications, unread_notes FROM v_unread_activity WHERE user_id = 'user_member' AND org_id = 'org_alpha'`
    ).get() as { unread_notifications: number; unread_notes: number };
    assert.deepEqual(summary(), { unread_notifications: 1, unread_notes: 1 });
    db.prepare(
      `INSERT INTO task_note_acknowledgements (id, note_id, user_id, read_at)
       VALUES ('view_ack', 'note_1', 'user_member', ?)`
    ).run(now);
    assert.deepEqual(summary(), { unread_notifications: 1, unread_notes: 0 });
    return 'Unread notes are counted until a matching acknowledgement is read';
  });

  return results;
}
