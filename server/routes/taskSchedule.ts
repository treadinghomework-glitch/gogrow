import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { rescheduleTaskReminders } from '../engine/scheduler.ts';
import { withAuth, respond, badRequest, notFound, forbidden } from './requestHandlers.ts';

export function registerTaskScheduleRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster } = context;

  router.patch('/tasks/:id/deadline', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { completion_deadline, acceptance_deadline } = req.body as {
      completion_deadline?: string;
      acceptance_deadline?: string;
    };
    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | { id: string; org_id: string; title: string; creator_id: string; status: string }
      | undefined;
    if (!task) return notFound(res, 'Task not found');
    if (task.creator_id !== user.id) {
      return forbidden(res, 'Only the task creator can update the deadline.');
    }
    if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status)) {
      return res.status(409).json({
        error: `Cannot modify the deadline when the task is ${task.status}.`,
      });
    }

    for (const [label, value] of [
      ['Completion', completion_deadline],
      ['Acceptance', acceptance_deadline],
    ] as const) {
      if (value !== undefined && value !== null && value !== '') {
        const parsedMs = new Date(value).getTime();
        if (Number.isNaN(parsedMs)) {
          return badRequest(res, `Invalid ${label.toLowerCase()} deadline.`);
        }
        if (parsedMs <= Date.now()) {
          return badRequest(res, `${label} deadline must be in the future.`);
        }
      }
    }

    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE tasks SET
           completion_deadline = COALESCE(?, completion_deadline),
           completion_duration_minutes = CASE WHEN ? IS NOT NULL THEN NULL ELSE completion_duration_minutes END,
           acceptance_deadline = COALESCE(?, acceptance_deadline),
           updated_at = ?
         WHERE id = ?`
      ).run(completion_deadline || null, completion_deadline || null, acceptance_deadline || null, now, task.id);

      rescheduleTaskReminders(db, task.id);

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.DEADLINE_CHANGED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: { taskId: task.id, taskTitle: task.title },
      });
    })();

    processOutboxEvents(db, broadcaster);
    respond(res, { ok: true });
  });

  router.patch('/steps/:id', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { status } = req.body as { status: 'IN_PROGRESS' | 'BLOCKED' | 'COMPLETED' };

    const step = db
      .prepare(
        `SELECT ts.*, t.org_id, t.title AS task_title
         FROM task_steps ts JOIN tasks t ON t.id = ts.task_id
         WHERE ts.id = ? AND t.org_id = ?`
      )
      .get(req.params.id, user.org_id) as
      | { id: string; task_id: string; title: string; org_id: string; task_title: string }
      | undefined;
    if (!step) return notFound(res, 'Step not found');

    db.transaction(() => {
      db.prepare('UPDATE task_steps SET status = ? WHERE id = ?').run(status, step.id);

      const evt =
        status === 'COMPLETED'
          ? BUILTIN_EVENTS.STEP_COMPLETED
          : status === 'BLOCKED'
          ? BUILTIN_EVENTS.STEP_BLOCKED
          : BUILTIN_EVENTS.STEP_STARTED;

      publishSystemEvent(db, {
        orgId: step.org_id,
        eventType: evt,
        entityType: 'STEP',
        entityId: step.id,
        actorId: user.id,
        payload: { taskId: step.task_id, taskTitle: step.task_title, stepTitle: step.title },
      });

      if (status === 'COMPLETED') {
        const dependentSteps = db
          .prepare(`SELECT * FROM task_steps WHERE depends_on_step_id = ? AND status = 'PENDING'`)
          .all(step.id) as Array<{ id: string; title: string; assignee_id: string | null }>;
        for (const dep of dependentSteps) {
          db.prepare(`UPDATE task_steps SET status = 'ACTIVE' WHERE id = ?`).run(dep.id);
          publishSystemEvent(db, {
            orgId: step.org_id,
            eventType: BUILTIN_EVENTS.NEXT_STEP_ACTIVATED,
            entityType: 'STEP',
            entityId: dep.id,
            actorId: user.id,
            payload: {
              taskId: step.task_id,
              taskTitle: step.task_title,
              stepTitle: dep.title,
              targetUserId: dep.assignee_id,
            },
          });
        }
      }
    })();

    processOutboxEvents(db, broadcaster);
    respond(res, { ok: true });
  });

  router.patch('/subtasks/:id', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { status } = req.body as { status: 'PENDING' | 'COMPLETED' };
    const sub = db
      .prepare(
        `SELECT s.*, t.org_id, t.title AS task_title
         FROM task_subtasks s JOIN tasks t ON t.id = s.task_id
         WHERE s.id = ? AND t.org_id = ?`
      )
      .get(req.params.id, user.org_id) as
      | { id: string; task_id: string; title: string; org_id: string; task_title: string }
      | undefined;
    if (!sub) return notFound(res, 'Subtask not found');

    db.prepare('UPDATE task_subtasks SET status = ? WHERE id = ?').run(status, sub.id);
    if (status === 'COMPLETED') {
      publishSystemEvent(db, {
        orgId: sub.org_id,
        eventType: BUILTIN_EVENTS.SUBTASK_COMPLETED,
        entityType: 'SUBTASK',
        entityId: sub.id,
        actorId: user.id,
        payload: { taskId: sub.task_id, taskTitle: sub.task_title, subtaskTitle: sub.title },
      });
      processOutboxEvents(db, broadcaster);
    }
    respond(res, { ok: true });
  });
}

