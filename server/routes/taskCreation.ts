import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { BUILTIN_EVENTS, PriorityLevel } from '../../src/shared/types.ts';
import { DEFAULT_TASK_DECAY_RATE_PER_MIN } from '../../src/shared/taskRewards.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { rescheduleTaskReminders } from '../engine/scheduler.ts';
import { withAuth, respond, badRequest, notFound } from './requestHandlers.ts';

export function registerTaskCreationRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, appendTransferPathStep, loadVisibleTasksForUser } = context;

  router.get('/tasks', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    respond(res, { tasks: loadVisibleTasksForUser(user) });
  });

  router.post(['/tasks/:id/accept', '/tasks/:id/decline', '/tasks/:id/transfer/decline', '/tasks/:id/transfer/cancel'], (_req, res) => {
    return res.status(410).json({ error: 'Task acceptance and transfer offers are no longer supported.' });
  });

  router.post('/tasks', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const {
      title,
      description,
      category,
      task_type,
      visibility,
      task_priority,
      assignee_id,
      group_id,
      verifier_id,
      approver_id,
      base_points,
      decay_rate_per_min,
      decay_floor_points,
      completion_minutes,
      acceptance_deadline,
      completion_deadline,
      completion_duration_minutes,
      custom_reminders,
      creator_priority_override,
      requires_approval,
      requires_verification,
      without_tokens,
      is_fixed_assignment,
      steps,
    } = req.body as {
      title: string;
      description?: string;
      category?: string;
      task_type: 'INDIVIDUAL' | 'GROUP';
      visibility?: 'PRIVATE' | 'GROUP' | 'ORG_MARKETPLACE';
      task_priority?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
      assignee_id?: string | null;
      group_id?: string | null;
      verifier_id?: string | null;
      approver_id?: string | null;
      base_points?: number;
      decay_rate_per_min?: number;
      decay_floor_points?: number;
      acceptance_minutes?: number | null;
      completion_minutes?: number | null;
      acceptance_deadline?: string | null;
      completion_deadline?: string | null;
      completion_duration_minutes?: number | null;
      custom_reminders?: string[];
      creator_priority_override?: PriorityLevel | null;
      requires_approval?: boolean;
      requires_verification?: boolean;
      without_tokens?: boolean;
      is_fixed_assignment?: boolean;
      steps?: Array<{ title: string; assignee_id?: string | null }>;
    };

    if (!title?.trim()) return badRequest(res, 'Task title is required');
    if (!['INDIVIDUAL', 'GROUP'].includes(task_type)) {
      return badRequest(res, 'Invalid task assignment type. Choose User or Group.');
    }

    const taskId = `task_${crypto.randomUUID()}`;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    let completionDurationMinutes: number | null = null;
    if (completion_duration_minutes !== undefined && completion_duration_minutes !== null) {
      const parsedDuration = Number(completion_duration_minutes);
      if (!Number.isInteger(parsedDuration) || parsedDuration <= 0) {
        return badRequest(res, 'Completion duration must be a positive number of minutes.');
      }
      completionDurationMinutes = parsedDuration;
    }

    let compDeadline: string | null;
    if (completionDurationMinutes !== null) {
      compDeadline = new Date(nowMs + completionDurationMinutes * 60_000).toISOString();
    } else if (completion_deadline) {
      const parsedComp = new Date(completion_deadline).getTime();
      if (Number.isNaN(parsedComp)) {
        return badRequest(res, 'Invalid completion date and time.');
      }
      if (parsedComp <= nowMs) {
        return badRequest(res, 'Completion date and time must be in the future.');
      }
      compDeadline = new Date(parsedComp).toISOString();
    } else if (completion_minutes && completion_minutes > 0) {
      compDeadline = new Date(nowMs + completion_minutes * 60_000).toISOString();
    } else {
      compDeadline = new Date(nowMs + 120 * 60_000).toISOString();
    }

    if (acceptance_deadline) {
      const parsedAcc = new Date(acceptance_deadline).getTime();
      if (Number.isNaN(parsedAcc)) {
        return badRequest(res, 'Invalid acceptance deadline.');
      }
    }

    let resolvedAssigneeId: string | null = null;
    if (task_type === 'INDIVIDUAL') {
      if (!assignee_id) {
        return badRequest(res, 'Please select a user to assign this task.');
      }
      const cleanAss = String(assignee_id).trim().replace(/^@+/, '');
      const matched = db
        .prepare(
          `SELECT id FROM users
           WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
        )
        .get(user.org_id, cleanAss, cleanAss, cleanAss, cleanAss) as { id: string } | undefined;
      if (!matched) {
        return notFound(res, `Receiver "${cleanAss}" was not found in this organization.`);
      }
      if (matched.id === user.id) {
        return badRequest(res, 'The task creator cannot be its holder. Select another user.');
      }
      resolvedAssigneeId = matched.id;
    }

    let resolvedGroupId: string | null = null;
    if (task_type === 'GROUP') {
      if (!group_id) {
        return badRequest(res, 'Please select a group for this task.');
      }
      const grp = db
        .prepare('SELECT id FROM groups WHERE id = ? AND org_id = ?')
        .get(group_id, user.org_id) as { id: string } | undefined;
      if (!grp) {
        return notFound(res, 'Selected group was not found.');
      }
      resolvedGroupId = grp.id;
    }

    const requestedPoints = Number(base_points ?? 300);
    if (!Number.isFinite(requestedPoints)) {
      return badRequest(res, 'Valid reward points (minimum 10) are required.');
    }
    const pts = without_tokens ? 0 : Math.max(10, Math.round(requestedPoints));
    const resolvedVis = visibility || (task_type === 'GROUP' ? 'GROUP' : 'PRIVATE');
    const isFixedAssignment =
      task_type === 'INDIVIDUAL' && Boolean(resolvedAssigneeId) && Boolean(is_fixed_assignment);
    const initialStatus = 'IN_PROGRESS';
    const resolvedAccDeadline = null;

    db.transaction(() => {
      db.prepare(
        `INSERT INTO tasks (
           id, org_id, title, description, category, task_type, visibility, status, task_priority,
           creator_id, assignee_id, group_id, verifier_id, approver_id,
           base_points, current_points, decay_rate_per_min, decay_floor_points, last_decay_notified_points,
           points_decay_started_at,
           acceptance_deadline, completion_deadline, completion_duration_minutes, custom_reminders_json, creator_priority_override,
           requires_approval, requires_verification, ai_recommended, is_fixed_assignment,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      ).run(
        taskId,
        user.org_id,
        title.trim(),
        description || '',
        category || 'Operations',
        task_type,
        resolvedVis,
        initialStatus,
        task_priority || 'MEDIUM',
        user.id,
        resolvedAssigneeId,
        resolvedGroupId,
        verifier_id || null,
        approver_id || user.id,
        pts,
        pts,
        Number(decay_rate_per_min ?? pts * DEFAULT_TASK_DECAY_RATE_PER_MIN),
        Number(decay_floor_points ?? Math.round(pts * 0.5)),
        pts,
        now,
        resolvedAccDeadline,
        compDeadline,
        completionDurationMinutes,
        JSON.stringify(custom_reminders || []),
        creator_priority_override || null,
        requires_approval ? 1 : 0,
        requires_verification ? 1 : 0,
        isFixedAssignment ? 1 : 0,
        now,
        now
      );

      if (Array.isArray(steps)) {
        let prevStepId: string | null = null;
        steps.forEach((st, idx) => {
          const stepId = `step_${crypto.randomUUID()}`;
          db.prepare(
            `INSERT INTO task_steps (id, task_id, step_order, title, assignee_id, status, depends_on_step_id, deadline, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            stepId,
            taskId,
            idx + 1,
            st.title,
            st.assignee_id || resolvedAssigneeId || null,
            idx === 0 ? 'ACTIVE' : 'PENDING',
            prevStepId,
            compDeadline,
            now
          );
          prevStepId = stepId;
        });
      }

      appendTransferPathStep(db, {
        taskId,
        orgId: user.org_id,
        actionType: 'CREATED',
        fromUserId: user.id,
        toUserId: resolvedAssigneeId,
        note: task_type === 'GROUP'
          ? 'Created group task'
          : 'Created and assigned task',
        createdAt: now,
      });

      rescheduleTaskReminders(db, taskId);

      // Emit appropriate domain events
      publishSystemEvent(db, {
        orgId: user.org_id,
        eventType: BUILTIN_EVENTS.TASK_CREATED,
        entityType: 'TASK',
        entityId: taskId,
        actorId: user.id,
        payload: { taskId, taskTitle: title.trim(), points: pts },
      });

      if (task_type === 'GROUP' && resolvedGroupId) {
        publishSystemEvent(db, {
          orgId: user.org_id,
          eventType: BUILTIN_EVENTS.GROUP_TASK_ASSIGNED,
          entityType: 'TASK',
          entityId: taskId,
          actorId: user.id,
          payload: { taskId, taskTitle: title.trim(), groupId: resolvedGroupId, points: pts },
        });
      } else if (resolvedAssigneeId) {
        publishSystemEvent(db, {
          orgId: user.org_id,
          eventType: BUILTIN_EVENTS.TASK_ASSIGNED,
          entityType: 'TASK',
          entityId: taskId,
          actorId: user.id,
          payload: { taskId, taskTitle: title.trim(), targetUserId: resolvedAssigneeId, points: pts },
        });
      }
    })();

    processOutboxEvents(db, broadcaster);
    respond(res, { id: taskId, status: initialStatus, is_fixed_assignment: isFixedAssignment }, 201);
  });
}

