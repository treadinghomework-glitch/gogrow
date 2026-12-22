import type { Router } from 'express';
import { withAuth, respond, badRequest, notFound, forbidden } from './requestHandlers.ts';
import type { ApiContext } from './apiContext.ts';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent, recomputeUnreadCounters } from '../engine/notificationEngine.ts';
import { rescheduleTaskReminders } from '../engine/scheduler.ts';

export function registerTaskEditRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster } = context;

  router.patch('/tasks/:id', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const task = db
      .prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          description: string;
          task_type: 'INDIVIDUAL' | 'GROUP';
          visibility: 'PRIVATE' | 'GROUP' | 'ORG_MARKETPLACE';
          status: string;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          base_points: number;
          current_points: number;
          decay_floor_points: number;
          acceptance_deadline: string | null;
          completion_deadline: string | null;
          completion_duration_minutes: number | null;
          submitted_at: string | null;
        }
      | undefined;

    if (!task) return notFound(res, 'Task not found');
    if (task.creator_id !== user.id) {
      return forbidden(res, 'Only the task creator can edit this task.');
    }

    const PRE_ACCEPTANCE_STATUSES = ['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'];
    if (!PRE_ACCEPTANCE_STATUSES.includes(task.status)) {
      return res.status(409).json({
        error: 'This task has already been accepted. Task details are locked and only reward points can be increased.',
      });
    }

    const {
      title,
      description,
      task_type,
      assignee_id,
      group_id,
      base_points,
      without_tokens,
      completion_deadline,
      completion_duration_minutes,
      republish,
    } = req.body as {
      title?: string;
      description?: string;
      task_type?: 'INDIVIDUAL' | 'GROUP';
      assignee_id?: string | null;
      group_id?: string | null;
      base_points?: number;
      without_tokens?: boolean;
      completion_deadline?: string | null;
      completion_duration_minutes?: number | null;
      republish?: boolean;
    };

    const nextTitle = title !== undefined ? String(title).trim() : task.title;
    if (!nextTitle) return badRequest(res, 'Task title is required.');

    const nextDesc = description !== undefined ? String(description).trim() : task.description;
    if (task_type !== undefined && !['INDIVIDUAL', 'GROUP'].includes(task_type)) {
      return badRequest(res, 'Invalid task assignment type. Choose User or Group.');
    }
    const nextType =
      task_type && ['INDIVIDUAL', 'GROUP'].includes(task_type)
        ? task_type
        : task.task_type;

    let nextAssigneeId: string | null = null;
    let nextGroupId: string | null = null;

    if (nextType === 'INDIVIDUAL') {
      const candidate = assignee_id !== undefined ? assignee_id : task.assignee_id;
      if (!candidate) {
        return badRequest(res, 'Please select a user to assign this task.');
      }
      const cleanAss = String(candidate).trim().replace(/^@+/, '');
      const matched = db
        .prepare(
          `SELECT id FROM users
           WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
        )
        .get(user.org_id, cleanAss, cleanAss, cleanAss, cleanAss) as { id: string } | undefined;
      if (!matched) {
        return notFound(res, `Receiver "${cleanAss}" was not found.`);
      }
      if (matched.id === task.creator_id) {
        return badRequest(res, 'The task creator cannot be its holder. Select another user.');
      }
      nextAssigneeId = matched.id;
    } else if (nextType === 'GROUP') {
      const candidateGrp = group_id !== undefined ? group_id : task.group_id;
      if (!candidateGrp) {
        return badRequest(res, 'Please select a group for this task.');
      }
      const grp = db
        .prepare('SELECT id FROM groups WHERE id = ? AND org_id = ?')
        .get(candidateGrp, user.org_id) as { id: string } | undefined;
      if (!grp) {
        return notFound(res, 'Selected group was not found.');
      }
      nextGroupId = grp.id;
    }

    let nextPoints = task.current_points;
    if (without_tokens === true) {
      nextPoints = 0;
    } else if (base_points !== undefined) {
      const parsedPts = Math.round(Number(base_points));
      if (Number.isNaN(parsedPts) || parsedPts < 10) {
        return badRequest(res, 'Reward points must be at least 10.');
      }
      nextPoints = parsedPts;
    } else if (without_tokens === false && task.current_points === 0) {
      return badRequest(res, 'Reward points must be at least 10.');
    }

    let nextCompDeadline = task.completion_deadline;
    let nextAccDeadline = task.acceptance_deadline;
    let nextCompletionDurationMinutes = task.completion_duration_minutes;
    let deadlineChanged = false;
    if (completion_duration_minutes !== undefined && completion_duration_minutes !== null) {
      const parsedDuration = Number(completion_duration_minutes);
      if (!Number.isInteger(parsedDuration) || parsedDuration <= 0) {
        return badRequest(res, 'Completion duration must be a positive number of minutes.');
      }
      nextCompletionDurationMinutes = parsedDuration;
      nextCompDeadline = null;
      nextAccDeadline = null;
      deadlineChanged =
        nextCompletionDurationMinutes !== task.completion_duration_minutes ||
        task.completion_deadline !== null;
    } else if (completion_deadline !== undefined && completion_deadline !== null) {
      const parsedMs = new Date(completion_deadline).getTime();
      if (Number.isNaN(parsedMs)) {
        return badRequest(res, 'Invalid completion date and time.');
      }
      if (parsedMs <= Date.now()) {
        return badRequest(res, 'Completion date and time must be in the future.');
      }
      nextCompDeadline = new Date(parsedMs).toISOString();
      nextAccDeadline = nextCompDeadline;
      nextCompletionDurationMinutes = null;
      deadlineChanged =
        nextCompDeadline !== task.completion_deadline ||
        task.completion_duration_minutes !== null;
    } else if (republish) {
      if (nextCompletionDurationMinutes !== null) {
        nextCompDeadline = null;
        nextAccDeadline = null;
      } else {
        const existingMs = task.completion_deadline ? new Date(task.completion_deadline).getTime() : 0;
        if (!existingMs || existingMs <= Date.now()) {
          return res.status(400).json({
            error: 'Please select a future date and time to republish this task.',
          });
        }
        nextAccDeadline = task.completion_deadline;
      }
      deadlineChanged = true;
    }

    const nextVis = nextType === 'GROUP' ? 'GROUP' : 'PRIVATE';
    const isRepublishAction = Boolean(republish);
    const keepUnpublishedStatus = !isRepublishAction && ['RETURNED', 'EXPIRED', 'DRAFT'].includes(task.status);
    const nextStatus = keepUnpublishedStatus
      ? task.status
      : nextAssigneeId
      ? 'ASSIGNED'
      : 'PUBLISHED';
    const ptsDelta = nextPoints - task.current_points;
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `UPDATE tasks
         SET title = ?, description = ?, task_type = ?, visibility = ?, status = ?,
             assignee_id = ?, group_id = ?,
             base_points = ?, current_points = ?, last_decay_notified_points = ?,
             points_decay_started_at = ?,
             decay_floor_points = ?,
             acceptance_deadline = ?, completion_deadline = ?, completion_duration_minutes = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        nextTitle,
        nextDesc,
        nextType,
        nextVis,
        nextStatus,
        nextAssigneeId,
        nextGroupId,
        nextPoints,
        nextPoints,
        nextPoints,
        now,
        Math.round(nextPoints * 0.5),
        nextAccDeadline,
        nextCompDeadline,
        nextCompletionDurationMinutes,
        now,
        task.id
      );

      if (deadlineChanged || isRepublishAction) {
        rescheduleTaskReminders(db, task.id);
      }

      if (isRepublishAction) {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.TASK_REPUBLISHED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: nextTitle,
            points: nextPoints,
            actorName: user.name,
          },
        });
      } else {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.TASK_UPDATED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: { taskId: task.id, taskTitle: nextTitle, points: nextPoints },
        });
      }

      if (ptsDelta !== 0) {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: ptsDelta > 0 ? BUILTIN_EVENTS.POINTS_INCREASED : BUILTIN_EVENTS.POINTS_DECREASED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: nextTitle,
            actorName: user.name,
            previousPoints: task.current_points,
            newPoints: nextPoints,
            delta: Math.abs(ptsDelta),
            signedDelta: ptsDelta,
            reason: isRepublishAction ? 'Creator republished task with updated reward' : 'Creator edited pre-acceptance reward',
            status: nextStatus,
            completionDeadline: nextCompDeadline,
          },
        });
      }
    })();

    processOutboxEvents(db, broadcaster);
    if (ptsDelta !== 0 && broadcaster) {
      const orgUsers = db.prepare('SELECT id FROM users WHERE org_id = ?').all(task.org_id) as Array<{ id: string }>;
      broadcaster(orgUsers.map((u) => u.id), 'task:reward_updated', {
        taskId: task.id,
        previousPoints: task.current_points,
        newPoints: nextPoints,
        delta: ptsDelta,
      });
    }

    respond(res, { ok: true, id: task.id, status: nextStatus });
  });

  router.delete('/tasks/:id', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const task = db
      .prepare('SELECT id, org_id, title, status, creator_id FROM tasks WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | { id: string; org_id: string; title: string; status: string; creator_id: string }
      | undefined;

    if (!task) return notFound(res, 'Task not found');
    if (task.creator_id !== user.id) {
      return forbidden(res, 'Only the task creator can delete this task.');
    }

    const orgUsers = db
      .prepare('SELECT id FROM users WHERE org_id = ?')
      .all(task.org_id) as Array<{ id: string }>;

    db.transaction(() => {
      db.prepare('UPDATE points_ledger SET task_id = NULL WHERE task_id = ?').run(task.id);
      db.prepare('DELETE FROM notifications WHERE task_id = ?').run(task.id);
      db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
      for (const ou of orgUsers) {
        recomputeUnreadCounters(db, ou.id);
      }
    })();

    if (broadcaster) {
      broadcaster(
        orgUsers.map((u) => u.id),
        'counters:sync',
        { deletedTaskId: task.id }
      );
    }

    respond(res, { ok: true, deletedTaskId: task.id });
  });
}


