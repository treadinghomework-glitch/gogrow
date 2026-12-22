import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { rescheduleTaskReminders } from '../engine/scheduler.ts';
import { withAuth, badRequest, notFound, conflict } from './requestHandlers.ts';

export function registerTaskTransferRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, appendTransferPathStep, broadcastGroupTaskSync } = context;

  router.post('/tasks/:id/transfer', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const { targetUserId, targetGroupId, note } = req.body as {
      targetUserId?: string;
      targetGroupId?: string;
      note?: string;
    };
    const cleanTarget = String(targetUserId || '').trim().replace(/^@+/, '');
    const cleanTargetGroupId = String(targetGroupId || '').trim();
    if (Boolean(cleanTarget) === Boolean(cleanTargetGroupId)) {
      return badRequest(res, 'Choose exactly one user or group to receive this task.');
    }

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          status: string;
          creator_id: string;
          assignee_id: string | null;
          task_type: string;
          group_id: string | null;
          visibility: string;
          acceptance_deadline: string | null;
          completion_deadline: string | null;
          submitted_at: string | null;
          pending_transfer_to_id: string | null;
          current_points: number;
          base_points: number;
          is_fixed_assignment?: number;
        }
      | undefined;

    if (!task) return notFound(res, 'Task not found');
    const previousMembers = task.group_id
      ? (db.prepare('SELECT user_id FROM group_members WHERE group_id = ?').all(task.group_id) as Array<{ user_id: string }>).map((member) => member.user_id)
      : [];
    const isCreator = task.creator_id === user.id;
    const isCurrentHolder = task.assignee_id === user.id;
    if (!isCreator && (task.task_type === 'GROUP' || !isCurrentHolder)) {
      return res.status(403).json({
        error: 'Only the task creator or current holder can transfer this task.',
      });
    }
    if (task.pending_transfer_to_id) {
      return conflict(res, 'This task already has a pending transfer.');
    }
    if (['COMPLETED', 'CANCELLED', 'ARCHIVED', 'RETURNED', 'EXPIRED', 'DRAFT'].includes(task.status)) {
      return res.status(409).json({
        error: `Task cannot be transferred while in status ${task.status}.`,
      });
    }
    if (task.status === 'SUBMITTED') {
      return conflict(res, 'Review the completion request before transferring this task.');
    }
    const cleanNote = String(note || '').trim().slice(0, 1000);
    if (!cleanNote) {
      return badRequest(res, 'Add a remark before transferring this task.');
    }
    if (cleanTargetGroupId) {
      const targetGroup = db
        .prepare('SELECT id, name FROM groups WHERE id = ? AND org_id = ?')
        .get(cleanTargetGroupId, user.org_id) as { id: string; name: string } | undefined;
      if (!targetGroup) {
        return notFound(res, 'Selected group was not found in your organization.');
      }

      const now = new Date().toISOString();
      db.transaction(() => {
        db.prepare(
          `UPDATE tasks
           SET task_type = 'GROUP', visibility = 'GROUP', group_id = ?, status = 'IN_PROGRESS',
               assignee_id = NULL, is_fixed_assignment = 0,
               base_points = current_points, last_decay_notified_points = ROUND(current_points),
               points_decay_started_at = ?, acceptance_deadline = NULL, completion_deadline = ?,
               pre_submit_status = NULL, submitted_at = NULL, last_submission_decision = NULL,
               last_submission_note = NULL, pending_transfer_from_id = NULL,
               pending_transfer_to_id = NULL, pending_transfer_note = NULL,
               pending_transfer_at = NULL, updated_at = ?
           WHERE id = ?`
        ).run(targetGroup.id, now, task.completion_deadline, now, task.id);

        appendTransferPathStep(db, {
          taskId: task.id,
          orgId: task.org_id,
          actionType: 'TRANSFER_ACCEPTED',
          fromUserId: task.assignee_id || user.id,
          toUserId: null,
          note: `Transferred to group "${targetGroup.name}" — ${cleanNote}`,
          createdAt: now,
        });

        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.GROUP_TASK_ASSIGNED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: task.title,
            groupId: targetGroup.id,
            points: task.current_points,
          },
        });
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.TASK_TRANSFER_NOTICE,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: task.title,
            transferStatus: 'completed',
            targetUserName: ` to group ${targetGroup.name}`,
          },
        });
      })();
      rescheduleTaskReminders(db, task.id);
      processOutboxEvents(db, broadcaster);
      broadcastGroupTaskSync(task.id, 'TASK_TRANSFERRED');
      broadcaster?.([...new Set([task.creator_id, ...previousMembers, ...(task.assignee_id ? [task.assignee_id] : [])])], 'workspace:sync', { taskId: task.id, reason: 'TASK_TRANSFERRED' });
      return res.json({
        ok: true,
        target_name: targetGroup.name,
        target_group_id: targetGroup.id,
        status: 'IN_PROGRESS',
      });
    }

    const target = db
      .prepare(
        `SELECT id, name, user_code FROM users
         WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
      )
      .get(user.org_id, cleanTarget, cleanTarget, cleanTarget, cleanTarget) as
      | { id: string; name: string; user_code: string }
      | undefined;

    if (!target) {
      return notFound(res, `Target user "${cleanTarget}" not found in organization.`);
    }
    if (target.id === user.id || target.id === task.assignee_id) {
      return badRequest(res, 'You cannot transfer a task to yourself.');
    }
    if (target.id === task.creator_id) {
      return badRequest(res, 'The task creator cannot be its holder. Select another user.');
    }

    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `UPDATE tasks
         SET task_type = 'INDIVIDUAL', visibility = 'PRIVATE', group_id = NULL,
             assignee_id = ?, status = 'IN_PROGRESS', is_fixed_assignment = 0,
             pending_transfer_from_id = NULL, pending_transfer_to_id = NULL,
             pending_transfer_note = NULL, pending_transfer_at = NULL, updated_at = ?
         WHERE id = ?`
      ).run(target.id, now, task.id);

      appendTransferPathStep(db, {
        taskId: task.id,
        orgId: task.org_id,
        actionType: 'TRANSFER_ACCEPTED',
        fromUserId: task.assignee_id || user.id,
        toUserId: target.id,
        note: cleanNote,
        createdAt: now,
      });

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.TASK_ASSIGNED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          targetUserId: target.id,
          targetUserName: `${target.name} (@${target.user_code})`,
          points: task.current_points,
        },
      });
      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.TASK_TRANSFER_NOTICE,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          transferStatus: 'completed',
          targetUserName: ` to ${target.name} (@${target.user_code})`,
        },
      });
    })();

    rescheduleTaskReminders(db, task.id);
    processOutboxEvents(db, broadcaster);
    broadcastGroupTaskSync(task.id, 'TASK_TRANSFERRED');
    broadcaster?.([...new Set([task.creator_id, ...previousMembers, ...(task.assignee_id ? [task.assignee_id] : []), target.id])], 'workspace:sync', { taskId: task.id, reason: 'TASK_TRANSFERRED' });
    res.json({
      ok: true,
      assignee_id: target.id,
      status: 'IN_PROGRESS',
      target_name: target.name,
    });
  });
}

