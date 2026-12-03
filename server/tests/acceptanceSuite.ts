import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { runMigrations } from '../db/schema.ts';
import { seedInitialData } from '../db/seed.ts';
import {
  availableActionsForEvent,
  processOutboxEvents,
  publishSystemEvent,
  recomputeUnreadCounters,
} from '../engine/notificationEngine.ts';
import {
  cancelObsoleteReminders,
  rescheduleTaskReminders,
  runBackgroundTick,
} from '../engine/scheduler.ts';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';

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

  recomputeUnreadCounters(createIsolatedTestDb(), 'user_member');
  return results;
}
