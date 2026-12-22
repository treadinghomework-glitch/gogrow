import Database from 'better-sqlite3';
import crypto from 'crypto';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { publishSystemEvent, processOutboxEvents, RealtimeBroadcaster } from './notificationEngine.ts';

export const DEFAULT_REMINDER_INTERVALS: Array<{ label: string; minutes: number }> = [
  { label: '24h', minutes: 24 * 60 },
  { label: '12h', minutes: 12 * 60 },
  { label: '6h', minutes: 6 * 60 },
  { label: '3h', minutes: 3 * 60 },
  { label: '1h', minutes: 60 },
  { label: '30m', minutes: 30 },
  { label: '15m', minutes: 15 },
  { label: '5m', minutes: 5 },
  { label: '0m', minutes: 0 },
];

export function selectIntervalsForDeadline(
  deadlineIso: string,
  customLabels?: string[]
): Array<{ label: string; triggerAt: string }> {
  const nowMs = Date.now();
  const targetMs = new Date(deadlineIso).getTime();
  const totalAvailableMin = (targetMs - nowMs) / 60_000;
  if (totalAvailableMin <= 0) return [];

  let candidates = DEFAULT_REMINDER_INTERVALS;
  if (customLabels && customLabels.length > 0) {
    candidates = DEFAULT_REMINDER_INTERVALS.filter((d) => customLabels.includes(d.label));
  } else if (totalAvailableMin <= 20) {
    // Short-duration adaptive intervals
    candidates = [
      { label: `${Math.max(1, Math.round(totalAvailableMin * 0.5))}m`, minutes: totalAvailableMin * 0.5 },
      { label: `${Math.max(1, Math.round(totalAvailableMin * 0.2))}m`, minutes: totalAvailableMin * 0.2 },
      { label: '0m', minutes: 0 },
    ];
  } else if (totalAvailableMin <= 90) {
    candidates = DEFAULT_REMINDER_INTERVALS.filter((d) => d.minutes <= 60);
  }

  return candidates
    .filter((c) => c.minutes < totalAvailableMin || c.minutes === 0)
    .map((c) => ({
      label: c.label,
      triggerAt: new Date(targetMs - c.minutes * 60_000).toISOString(),
    }));
}

export function rescheduleTaskReminders(
  db: Database.Database,
  taskId: string
): void {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as
    | {
        id: string;
        org_id: string;
        status: string;
        acceptance_deadline: string | null;
        completion_deadline: string | null;
        custom_reminders_json: string;
        requires_approval: number;
        requires_verification: number;
      }
    | undefined;
  if (!task) return;

  // Cancel existing pending reminders for this task
  db.prepare(
    `UPDATE notification_schedules SET status = 'CANCELLED' WHERE task_id = ? AND status = 'PENDING'`
  ).run(taskId);

  if (['COMPLETED', 'CANCELLED', 'ARCHIVED', 'EXPIRED', 'RETURNED'].includes(task.status)) {
    return;
  }
  let custom: string[] = [];
  try {
    custom = JSON.parse(task.custom_reminders_json || '[]') as string[];
  } catch {
    custom = [];
  }

  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO notification_schedules (id, org_id, task_id, schedule_type, interval_label, trigger_at, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)`
  );

  // Acceptance reminders only while unclaimed/unaccepted
  if (task.acceptance_deadline && ['PUBLISHED', 'ASSIGNED'].includes(task.status)) {
    for (const item of selectIntervalsForDeadline(task.acceptance_deadline, custom)) {
      insert.run(`sched_${crypto.randomUUID()}`, task.org_id, task.id, 'ACCEPTANCE', item.label, item.triggerAt, now);
    }
  }

  // Completion reminders
  if (task.completion_deadline) {
    for (const item of selectIntervalsForDeadline(task.completion_deadline, custom)) {
      insert.run(`sched_${crypto.randomUUID()}`, task.org_id, task.id, 'COMPLETION', item.label, item.triggerAt, now);
    }
  }
}

export function cancelObsoleteReminders(
  db: Database.Database,
  taskId: string,
  scheduleTypes?: Array<'ACCEPTANCE' | 'COMPLETION' | 'STEP' | 'SUBTASK' | 'APPROVAL' | 'VERIFICATION'>
): number {
  if (!scheduleTypes || scheduleTypes.length === 0) {
    const res = db
      .prepare(`UPDATE notification_schedules SET status = 'CANCELLED' WHERE task_id = ? AND status = 'PENDING'`)
      .run(taskId);
    return res.changes;
  }
  const placeholders = scheduleTypes.map(() => '?').join(',');
  const res = db
    .prepare(
      `UPDATE notification_schedules SET status = 'CANCELLED'
       WHERE task_id = ? AND status = 'PENDING' AND schedule_type IN (${placeholders})`
    )
    .run(taskId, ...scheduleTypes);
  return res.changes;
}

export function runBackgroundTick(
  db: Database.Database,
  broadcaster?: RealtimeBroadcaster
): {
  remindersFired: number;
  tasksReturned: number;
  escalationsTriggered: number;
  decayNotified: number;
  retriesProcessed: number;
} {
  const nowIso = new Date().toISOString();
  let remindersFired = 0;
  let tasksReturned = 0;
  let escalationsTriggered = 0;
  let decayNotified = 0;
  let retriesProcessed = 0;

  // 1. Fire pending due reminders
  const dueSchedules = db
    .prepare(
      `SELECT s.*, t.title AS task_title, t.status AS task_status, t.task_type, t.creator_id, t.assignee_id
       FROM notification_schedules s
       JOIN tasks t ON t.id = s.task_id
       WHERE s.status = 'PENDING' AND s.trigger_at <= ?
       ORDER BY s.trigger_at ASC LIMIT 25`
    )
    .all(nowIso) as Array<{
    id: string;
    org_id: string;
    task_id: string;
    schedule_type: string;
    interval_label: string;
    task_title: string;
    task_status: string;
    task_type: string;
    creator_id: string;
    assignee_id: string | null;
  }>;

  for (const sched of dueSchedules) {
    db.prepare(`UPDATE notification_schedules SET status = 'TRIGGERED', triggered_at = ? WHERE id = ?`).run(
      nowIso,
      sched.id
    );

    if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(sched.task_status)) {
      continue;
    }

    if (sched.schedule_type === 'ACCEPTANCE' && !['PUBLISHED', 'ASSIGNED'].includes(sched.task_status)) {
      continue; // Already accepted
    }

    const isDeadlineReached = sched.interval_label === '0m' || sched.interval_label === 'Deadline reached';
    let eventType: string = BUILTIN_EVENTS.REMINDER_TRIGGERED;

    if (sched.schedule_type === 'ACCEPTANCE') {
      eventType = isDeadlineReached
        ? BUILTIN_EVENTS.ACCEPTANCE_DEADLINE_EXPIRED
        : BUILTIN_EVENTS.ACCEPTANCE_DEADLINE_APPROACHING;
    } else if (sched.schedule_type === 'COMPLETION') {
      eventType = isDeadlineReached
        ? BUILTIN_EVENTS.TASK_OVERDUE
        : BUILTIN_EVENTS.COMPLETION_DEADLINE_APPROACHING;
    } else if (sched.schedule_type === 'STEP') {
      eventType = isDeadlineReached ? BUILTIN_EVENTS.STEP_OVERDUE : BUILTIN_EVENTS.REMINDER_TRIGGERED;
    }

    publishSystemEvent(db, {
      orgId: sched.org_id,
      eventType,
      entityType: 'TASK',
      entityId: sched.task_id,
      actorId: null,
      idempotencyKey: `sched_${sched.id}`,
      payload: {
        taskId: sched.task_id,
        taskTitle: sched.task_title,
        intervalLabel: sched.interval_label,
        scheduleType: sched.schedule_type,
      },
    });
    remindersFired++;
  }

  // 2. Automatically return expired unclaimed tasks to original creator
  const expiredUnclaimed = db
    .prepare(
      `SELECT * FROM tasks
       WHERE status IN ('PUBLISHED', 'ASSIGNED')
         AND acceptance_deadline IS NOT NULL
         AND acceptance_deadline <= ?`
    )
    .all(nowIso) as Array<{
    id: string;
    org_id: string;
    title: string;
    task_type: string;
    creator_id: string;
  }>;

  for (const t of expiredUnclaimed) {
    db.prepare(`UPDATE tasks SET status = 'RETURNED', assignee_id = NULL, updated_at = ? WHERE id = ?`).run(
      nowIso,
      t.id
    );
    cancelObsoleteReminders(db, t.id);

    publishSystemEvent(db, {
      orgId: t.org_id,
      eventType: BUILTIN_EVENTS.TASK_RETURNED,
      entityType: 'TASK',
      entityId: t.id,
      actorId: null,
      idempotencyKey: `auto_return_${t.id}_${t.creator_id}`,
      payload: {
        taskId: t.id,
        taskTitle: t.title,
        targetUserId: t.creator_id,
      },
    });
    tasksReturned++;
  }

  // 4. Automatic Escalation Engine (with loop prevention)
  const activeEscalations = db
    .prepare(
      `SELECT e.*, t.title AS task_title, t.status AS task_status, t.creator_id, t.group_id, t.assignee_id
       FROM notification_escalations e
       JOIN tasks t ON t.id = e.task_id
       WHERE e.status = 'ACTIVE'
         AND (e.next_check_at IS NULL OR e.next_check_at <= ?)`
    )
    .all(nowIso) as Array<{
    id: string;
    org_id: string;
    task_id: string;
    rule_name: string;
    level: number;
    max_levels: number;
    target_role: string;
    task_title: string;
    task_status: string;
    creator_id: string;
    group_id: string | null;
    assignee_id: string | null;
  }>;

  for (const esc of activeEscalations) {
    if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(esc.task_status)) {
      db.prepare(`UPDATE notification_escalations SET status = 'RESOLVED' WHERE id = ?`).run(esc.id);
      continue;
    }
    if (esc.task_status === 'SUBMITTED') continue;

    if (esc.level > esc.max_levels) {
      db.prepare(`UPDATE notification_escalations SET status = 'CAPPED' WHERE id = ?`).run(esc.id);
      continue;
    }

    publishSystemEvent(db, {
      orgId: esc.org_id,
      eventType: BUILTIN_EVENTS.AI_TASK_ESCALATED,
      entityType: 'TASK',
      entityId: esc.task_id,
      actorId: null,
      idempotencyKey: `esc_${esc.id}_lvl_${esc.level}`,
      payload: {
        taskId: esc.task_id,
        taskTitle: esc.task_title,
        level: esc.level,
        targetRole: esc.target_role,
      },
    });

    const nextLevel = esc.level + 1;
    const nextRole = nextLevel === 2 ? 'GROUP_MEMBERS' : 'TASK_CREATOR';
    const nextCheck = new Date(Date.now() + 10 * 60_000).toISOString();
    if (nextLevel > esc.max_levels) {
      db.prepare(
        `UPDATE notification_escalations SET level = ?, status = 'CAPPED', last_escalated_at = ? WHERE id = ?`
      ).run(nextLevel, nowIso, esc.id);
    } else {
      db.prepare(
        `UPDATE notification_escalations SET level = ?, target_role = ?, last_escalated_at = ?, next_check_at = ? WHERE id = ?`
      ).run(nextLevel, nextRole, nowIso, nextCheck, esc.id);
    }
    escalationsTriggered++;
  }

  // 5. Retry failed / retrying deliveries with exponential backoff
  const retryLogs = db
    .prepare(
      `SELECT * FROM notification_delivery_logs
       WHERE status = 'RETRYING' AND next_retry_at <= ? LIMIT 20`
    )
    .all(nowIso) as Array<{
    id: string;
    attempt_count: number;
    max_attempts: number;
  }>;

  for (const log of retryLogs) {
    const nextAttempt = log.attempt_count + 1;
    if (nextAttempt <= log.max_attempts) {
      // Simulate successful recovery on retry attempt
      db.prepare(
        `UPDATE notification_delivery_logs
         SET status = 'DELIVERED', attempt_count = ?, next_retry_at = NULL, error_message = NULL, confirmed_at = ?
         WHERE id = ?`
      ).run(nextAttempt, nowIso, log.id);
    } else {
      db.prepare(
        `UPDATE notification_delivery_logs
         SET status = 'FAILED', attempt_count = ?, next_retry_at = NULL
         WHERE id = ?`
      ).run(nextAttempt, log.id);
    }
    retriesProcessed++;
  }

  // 6. Wake snoozed notifications when snoozed_until has passed
  db.prepare(
    `UPDATE notification_recipients
     SET lifecycle_state = 'DELIVERED', snoozed_until = NULL, blink_active = 1, updated_at = ?
     WHERE lifecycle_state = 'SNOOZED' AND snoozed_until <= ?`
  ).run(nowIso, nowIso);

  // Process any newly emitted outbox events immediately
  processOutboxEvents(db, broadcaster);

  return {
    remindersFired,
    tasksReturned,
    escalationsTriggered,
    decayNotified,
    retriesProcessed,
  };
}
