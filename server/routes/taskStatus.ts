import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { BUILTIN_EVENTS, COMPLETABLE_TASK_STATUSES } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { cancelObsoleteReminders, rescheduleTaskReminders } from '../engine/scheduler.ts';
import { withAuth, respond, badRequest, notFound, forbidden, conflict } from './requestHandlers.ts';

export function registerTaskStatusRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, getCompletionDeadlineOnAcceptance, canViewTask, broadcastGroupTaskSync } = context;

  router.patch('/tasks/:id/status', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { status, reason, assignee_id, completion_minutes } = req.body as {
      status: string;
      reason?: string;
      assignee_id?: string | null;
      completion_minutes?: number;
    };

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          task_type: string;
          visibility: string;
          status: string;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          pending_transfer_from_id: string | null;
          pending_transfer_to_id: string | null;
          verifier_id: string | null;
          approver_id: string | null;
          current_points: number;
          completion_deadline: string | null;
          completion_duration_minutes: number | null;
          created_at: string;
        }
      | undefined;

    if (!task || !canViewTask(db, user, task)) {
      return notFound(res, 'Task not found or unauthorized');
    }

    const requestedStatus = String(status || '').trim().toUpperCase();
    if (requestedStatus === 'PAUSED') {
      return res.status(410).json({ error: 'Pausing tasks is no longer supported.' });
    }

    if (['BLOCKED', 'REOPENED'].includes(requestedStatus)) {
      return badRequest(res, 'Blocked and reopened task statuses are no longer supported.');
    }

    if (status !== requestedStatus || !['SUBMITTED', 'CANCELLED'].includes(requestedStatus)) {
      return badRequest(res, 'Use Task Complete and creator review to complete a task.');
    }
    if (['COMPLETED', 'CANCELLED', 'ARCHIVED', 'EXPIRED'].includes(task.status)) {
      return conflict(res, `Cannot change a task that is ${task.status}.`);
    }
    if (assignee_id !== undefined || completion_minutes !== undefined) {
      return badRequest(res, 'Use task transfer or deadline controls to change the assignee or time.');
    }
    if (requestedStatus === 'SUBMITTED') {
      const isGroupMember = task.task_type === 'GROUP' && task.group_id &&
        db.prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?').get(task.group_id, user.id);
      if (user.id === task.creator_id || (task.task_type === 'GROUP' ? !isGroupMember : user.id !== task.assignee_id)) {
        return forbidden(res, 'Only the task holder or a group member can request completion.');
      }
      if (task.pending_transfer_to_id) {
        return conflict(res, 'Cannot request completion while a transfer is pending.');
      }
      if (!COMPLETABLE_TASK_STATUSES.has(task.status)) {
        return conflict(res, 'Only active tasks can be submitted for completion.');
      }
    }
    if (requestedStatus === 'CANCELLED' && user.id !== task.creator_id) {
      return forbidden(res, 'Only the task creator can cancel a task.');
    }

    if (task.task_type === 'GROUP') {
      if (status === 'CANCELLED') {
        const isGroupMember = task.group_id && db
          .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
          .get(task.group_id, user.id);
        if (user.id !== task.creator_id && user.id !== task.assignee_id && !isGroupMember) {
          return forbidden(res, 'Only the task creator, current holder, or a group member can complete or cancel this task.');
        }
        if (status === 'CANCELLED' && user.id !== task.creator_id && !['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'REOPENED', 'SUBMITTED'].includes(task.status)) {
          return conflict(res, 'The group task must be accepted before a member can cancel it.');
        }
      }
    }

    if (task.task_type === 'GROUP' && status === 'CANCELLED' && task.pending_transfer_to_id) {
      return res.status(409).json({
        error: 'Cannot submit, complete, or cancel while a task transfer is pending acceptance.',
      });
    }

    const now = new Date().toISOString();

    db.transaction(() => {
      if (status === 'SUBMITTED') {
        const completionDeadline = task.completion_deadline ||
          getCompletionDeadlineOnAcceptance(task, task.created_at);
        db.prepare(
          `UPDATE tasks SET status = 'SUBMITTED', pre_submit_status = ?, submitted_at = ?, completed_by_id = ?, completion_deadline = ?,
           last_submission_decision = NULL, last_submission_note = NULL, updated_at = ? WHERE id = ?`
        ).run(task.status, now, user.id, completionDeadline, now, task.id);
        if (task.status !== 'IN_PROGRESS') rescheduleTaskReminders(db, task.id);
      } else {
        db.prepare(
          `UPDATE tasks SET status = ?, submitted_at = NULL, updated_at = ? WHERE id = ?`
        ).run(status, now, task.id);
      }

      if (status === 'CANCELLED') {
        cancelObsoleteReminders(db, task.id);
        db.prepare(`UPDATE notification_escalations SET status = 'RESOLVED' WHERE task_id = ? AND status = 'ACTIVE'`).run(
          task.id
        );
      }

      const eventMap: Record<string, string> = {
        IN_PROGRESS: BUILTIN_EVENTS.TASK_STARTED,
        SUBMITTED: BUILTIN_EVENTS.TASK_SUBMITTED,
        CANCELLED: BUILTIN_EVENTS.TASK_CANCELLED,
      };
      const evtType = eventMap[status] || BUILTIN_EVENTS.TASK_UPDATED;

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: evtType,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          points: task.current_points,
          reason: reason || '',
        },
      });

      if (status === 'SUBMITTED') {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.APPROVAL_REQUESTED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: `${task.title} (Completion Requested)`,
            points: task.current_points,
            targetUserId: task.creator_id,
          },
        });
      }
    })();

    processOutboxEvents(db, broadcaster);
    broadcastGroupTaskSync(task.id, `TASK_STATUS_${status}`);
    if (broadcaster) {
      const targets = [user.id, task.creator_id, task.assignee_id].filter((x): x is string => Boolean(x));
      broadcaster(targets, 'workspace:sync', { reason: `TASK_STATUS_${status}` });
    }
    respond(res, { ok: true, status });
  });
}

