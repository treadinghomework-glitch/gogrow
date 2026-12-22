import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { withAuth, respond, badRequest, notFound, forbidden, conflict } from './requestHandlers.ts';

export function registerTaskRewardRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster } = context;

  router.patch('/tasks/:id/reward', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { newPoints, reason } = req.body as { newPoints: number; reason?: string };

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          creator_id: string;
          current_points: number;
          status: string;
          completion_deadline: string | null;
        }
      | undefined;
    if (!task) return notFound(res, 'Task not found');
    if (task.creator_id !== user.id) {
      return forbidden(res, 'Only the task creator can modify reward points.');
    }
    if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status)) {
      return conflict(res, `Cannot modify reward points when task is ${task.status}.`);
    }

    const parsedPts = Math.round(Number(newPoints));
    if (Number.isNaN(parsedPts) || parsedPts < 10) {
      return badRequest(res, 'Reward points must be at least 10.');
    }

    const prevPts = task.current_points;
    const isAccepted = !['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'].includes(task.status);
    const updatedPts = parsedPts;
    const delta = updatedPts - prevPts;
    if (delta === 0) return respond(res, { ok: true, previousPoints: prevPts, currentPoints: updatedPts, delta: 0 });

    const now = new Date().toISOString();
    db.transaction(() => {
      if (isAccepted) {
        db.prepare(
          `UPDATE tasks SET current_points = ?, last_decay_notified_points = ?, updated_at = ? WHERE id = ?`
        ).run(updatedPts, updatedPts, now, task.id);
      } else {
        db.prepare(
          `UPDATE tasks SET base_points = ?, current_points = ?, last_decay_notified_points = ?,
           points_decay_started_at = ?, updated_at = ? WHERE id = ?`
        ).run(updatedPts, updatedPts, updatedPts, now, now, task.id);
      }

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: delta > 0 ? BUILTIN_EVENTS.POINTS_INCREASED : BUILTIN_EVENTS.POINTS_DECREASED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          actorName: user.name,
          previousPoints: prevPts,
          newPoints: updatedPts,
          delta: delta > 0 ? delta : Math.abs(delta),
          signedDelta: delta,
          reason: reason || 'Creator reward adjustment',
          status: task.status,
          completionDeadline: task.completion_deadline,
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    if (broadcaster) {
      const orgUsers = db.prepare('SELECT id FROM users WHERE org_id = ?').all(task.org_id) as Array<{ id: string }>;
      broadcaster(orgUsers.map((u) => u.id), 'task:reward_updated', {
        taskId: task.id,
        previousPoints: prevPts,
        newPoints: updatedPts,
        delta,
      });
    }
    respond(res, { ok: true, previousPoints: prevPts, currentPoints: updatedPts, delta });
  });
}

