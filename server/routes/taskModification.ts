import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { cancelObsoleteReminders, rescheduleTaskReminders } from '../engine/scheduler.ts';
import { withAuth, respond, badRequest, notFound } from './requestHandlers.ts';

export function registerTaskModificationRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, appendTransferPathStep } = context;

  router.post('/tasks/:id/modify-requests', (req, res) => {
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
          status: string;
          creator_id: string;
          assignee_id: string | null;
          current_points: number;
          completion_deadline: string | null;
        }
      | undefined;

    if (!task) return notFound(res, 'Task not found');
    if (task.assignee_id !== user.id) {
      return res.status(403).json({
        error: 'Only the accepted or allotted user can send a modification request for this task.',
      });
    }
    if (!['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'REOPENED'].includes(task.status)) {
      return res.status(409).json({
        error: `Modification requests cannot be submitted while task is in ${task.status} status.`,
      });
    }

    const existingPending = db
      .prepare(
        `SELECT id FROM task_modify_requests
         WHERE task_id = ? AND org_id = ? AND status = 'PENDING'
           AND (request_type IS NULL OR request_type != 'PAUSE')
         LIMIT 1`
      )
      .get(task.id, user.org_id) as { id: string } | undefined;
    if (existingPending) {
      return res.status(409).json({
        error: 'A modification request is already pending creator review for this task.',
      });
    }

    const {
      request_type,
      proposed_title,
      proposed_description,
      proposed_points,
      proposed_completion_deadline,
      proposed_assignee_id,
      proposed_status,
      reason,
    } = req.body as {
      request_type?: string;
      proposed_title?: string | null;
      proposed_description?: string | null;
      proposed_points?: number | string | null;
      proposed_completion_deadline?: string | null;
      proposed_assignee_id?: string | null;
      proposed_status?: string | null;
      reason?: string | null;
    };

    if (String(request_type || '').toUpperCase() === 'PAUSE') {
      return res.status(410).json({ error: 'Pause requests are no longer supported.' });
    }
    const cleanRequestType = 'MODIFY' as const;

    let cleanTitle: string | null = null;
    if (proposed_title !== undefined && proposed_title !== null && String(proposed_title).trim() !== '') {
      const trimmed = String(proposed_title).trim();
      if (trimmed.length > 200) {
        return badRequest(res, 'Proposed title must be 200 characters or fewer.');
      }
      if (trimmed !== task.title) {
        cleanTitle = trimmed;
      }
    }

    let cleanDesc: string | null = null;
    if (proposed_description !== undefined && proposed_description !== null) {
      const trimmed = String(proposed_description).trim();
      if (trimmed.length > 4000) {
        return badRequest(res, 'Proposed description must be 4000 characters or fewer.');
      }
      if (trimmed !== (task.description || '').trim()) {
        cleanDesc = trimmed;
      }
    }

    let cleanPoints: number | null = null;
    if (proposed_points !== undefined && proposed_points !== null && String(proposed_points).trim() !== '') {
      const parsedPts = Math.round(Number(proposed_points));
      if (Number.isNaN(parsedPts) || parsedPts < 10 || parsedPts > 1_000_000) {
        return badRequest(res, 'Proposed points must be between 10 and 1,000,000.');
      }
      if (parsedPts !== task.current_points) {
        cleanPoints = parsedPts;
      }
    }

    let cleanDeadline: string | null = null;
    if (
      proposed_completion_deadline !== undefined &&
      proposed_completion_deadline !== null &&
      String(proposed_completion_deadline).trim() !== ''
    ) {
      const parsedMs = new Date(String(proposed_completion_deadline)).getTime();
      if (Number.isNaN(parsedMs)) {
        return badRequest(res, 'Invalid proposed completion date and time.');
      }
      if (parsedMs <= Date.now()) {
        return badRequest(res, 'Proposed time limit must be in the future.');
      }
      const nextIso = new Date(parsedMs).toISOString();
      if (nextIso !== task.completion_deadline) {
        cleanDeadline = nextIso;
      }
    }

    let cleanAssigneeId: string | null = null;
    if (
      proposed_assignee_id !== undefined &&
      proposed_assignee_id !== null &&
      String(proposed_assignee_id).trim() !== '' &&
      String(proposed_assignee_id).trim() !== task.assignee_id
    ) {
      const candidate = String(proposed_assignee_id).trim().replace(/^@+/, '');
      const matchedUser = db
        .prepare(
          `SELECT id FROM users
           WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?))`
        )
        .get(user.org_id, candidate, candidate, candidate) as { id: string } | undefined;
      if (!matchedUser) {
        return notFound(res, 'Selected user was not found in your organization.');
      }
      if (matchedUser.id !== task.assignee_id) {
        cleanAssigneeId = matchedUser.id;
      }
    }

    if (
      proposed_status &&
      ['BLOCKED', 'REOPENED'].includes(String(proposed_status).trim().toUpperCase())
    ) {
      return badRequest(res, 'Blocked and reopened task statuses are no longer supported.');
    }

    const cleanProposedStatus: string | null =
      proposed_status && ['ACCEPTED', 'IN_PROGRESS'].includes(String(proposed_status))
        ? String(proposed_status)
        : null;

    const cleanReason = String(reason || '').trim().slice(0, 1000);
    if (
      cleanRequestType === 'MODIFY' &&
      cleanTitle === null &&
      cleanDesc === null &&
      cleanPoints === null &&
      cleanDeadline === null &&
      cleanAssigneeId === null &&
      cleanProposedStatus === null &&
      !cleanReason
    ) {
      return res.status(400).json({
        error: 'Specify at least one change (title, description, points, time limit, user) or a reason.',
      });
    }

    const reqId = `modreq_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `INSERT INTO task_modify_requests (
           id, task_id, org_id, requester_id, request_type, status,
           proposed_title, proposed_description, proposed_points,
           proposed_completion_deadline, proposed_assignee_id, proposed_status,
           reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        reqId,
        task.id,
        task.org_id,
        user.id,
        cleanRequestType,
        cleanTitle,
        cleanDesc,
        cleanPoints,
        cleanDeadline,
        cleanAssigneeId,
        cleanProposedStatus,
        cleanReason,
        now,
        now
      );


      db.prepare(`UPDATE tasks SET updated_at = ? WHERE id = ?`).run(now, task.id);

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.APPROVAL_REQUESTED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: `${task.title} (Modify Request by ${user.name})`,
          points: cleanPoints ?? task.current_points,
          targetUserId: task.creator_id,
          modifyRequestId: reqId,
          reason: cleanReason || 'Allotted user requested task modifications',
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    if (broadcaster) {
      broadcaster([user.id, task.creator_id], 'workspace:sync', {
        reason: 'MODIFY_REQUEST_CREATED',
      });
    }
    respond(res, { ok: true, id: reqId, request_type: cleanRequestType, status: 'PENDING' }, 201);
  });

  router.post('/tasks/:id/modify-requests/:reqId/respond', (req, res) => {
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
          status: string;
          creator_id: string;
          assignee_id: string | null;
          current_points: number;
          base_points: number;
          completion_deadline: string | null;
          acceptance_deadline: string | null;
        }
      | undefined;

    if (!task) return notFound(res, 'Task not found');
    if (task.creator_id !== user.id) {
      return res.status(403).json({
        error: 'Only the task creator can approve, modify, or decline this modification request.',
      });
    }

    const modReq = db
      .prepare('SELECT * FROM task_modify_requests WHERE id = ? AND task_id = ? AND org_id = ?')
      .get(req.params.reqId, task.id, user.org_id) as
      | {
          id: string;
          task_id: string;
          requester_id: string;
          request_type?: string;
          status: string;
          proposed_title: string | null;
          proposed_description: string | null;
          proposed_points: number | null;
          proposed_completion_deadline: string | null;
          proposed_assignee_id: string | null;
          proposed_status?: string | null;
          reason: string;
        }
      | undefined;

    if (!modReq) return notFound(res, 'Modification request not found');
    if (modReq.status !== 'PENDING') {
      return res.status(409).json({
        error: `This request has already been ${modReq.status.toLowerCase()}.`,
      });
    }

    const {
      decision,
      title,
      description,
      points,
      completion_deadline,
      assignee_id,
      status: targetStatus,
      response_note,
    } = req.body as {
      decision?: string;
      title?: string;
      description?: string;
      points?: number | string;
      completion_deadline?: string | null;
      assignee_id?: string | null;
      status?: string | null;
      response_note?: string | null;
    };

    if (decision !== 'APPROVE' && decision !== 'DECLINE') {
      return badRequest(res, 'Decision must be APPROVE or DECLINE.');
    }

    const isPauseReq = modReq.request_type === 'PAUSE';
    const cleanNote = String(response_note || '').trim().slice(0, 1000);
    const now = new Date().toISOString();

    if (decision === 'DECLINE') {
      db.transaction(() => {
        db.prepare(
          `UPDATE task_modify_requests
           SET status = 'DECLINED', creator_response_note = ?, responded_by = ?, responded_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(cleanNote || null, user.id, now, now, modReq.id);

        db.prepare(`UPDATE tasks SET updated_at = ? WHERE id = ?`).run(now, task.id);

        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.APPROVAL_REJECTED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: `${task.title} (${isPauseReq ? 'Pause' : 'Modify'} Request Declined)`,
            targetUserId: modReq.requester_id,
            reason: cleanNote || `Creator declined the ${isPauseReq ? 'pause' : 'modification'} request`,
          },
        });
      })();

      processOutboxEvents(db, broadcaster);
      if (broadcaster) {
        broadcaster([user.id, modReq.requester_id], 'workspace:sync', {
          reason: isPauseReq ? 'PAUSE_REQUEST_DECLINED' : 'MODIFY_REQUEST_DECLINED',
        });
      }
      return respond(res, { ok: true, id: modReq.id, status: 'DECLINED' });
    }

    // APPROVE: Creator can edit task details, time, points, assignee, or supported task status.
    const nextTitle =
      title !== undefined
        ? String(title).trim()
        : modReq.proposed_title !== null
        ? modReq.proposed_title
        : task.title;
    if (!nextTitle || nextTitle.length > 200) {
      return badRequest(res, 'Task title is required and must be 200 characters or fewer.');
    }

    const nextDesc =
      description !== undefined
        ? String(description).trim()
        : modReq.proposed_description !== null
        ? modReq.proposed_description
        : task.description;
    if (nextDesc.length > 4000) {
      return badRequest(res, 'Description must be 4000 characters or fewer.');
    }

    const rawPoints =
      points !== undefined && String(points).trim() !== ''
        ? points
        : modReq.proposed_points !== null
        ? modReq.proposed_points
        : task.current_points;
    const nextPoints = Math.round(Number(rawPoints));
    if (Number.isNaN(nextPoints) || nextPoints < 10 || nextPoints > 1_000_000) {
      return badRequest(res, 'Reward points must be between 10 and 1,000,000.');
    }

    let nextCompDeadline = task.completion_deadline;
    let deadlineChanged = false;
    const rawDeadline =
      completion_deadline !== undefined
        ? completion_deadline
        : modReq.proposed_completion_deadline;
    if (rawDeadline !== undefined && rawDeadline !== null && String(rawDeadline).trim() !== '') {
      const parsedMs = new Date(String(rawDeadline)).getTime();
      if (Number.isNaN(parsedMs)) {
        return badRequest(res, 'Invalid completion date and time.');
      }
      const nextIso = new Date(parsedMs).toISOString();
      if (nextIso !== task.completion_deadline) {
        if (parsedMs <= Date.now()) {
          return badRequest(res, 'New completion date and time must be in the future.');
        }
        nextCompDeadline = nextIso;
        deadlineChanged = true;
      }
    }

    let nextAssigneeId = task.assignee_id;
    let assigneeChanged = false;
    const rawAssignee =
      assignee_id !== undefined ? assignee_id : modReq.proposed_assignee_id;
    if (rawAssignee !== undefined && rawAssignee !== null && String(rawAssignee).trim() !== '') {
      const cleanAss = String(rawAssignee).trim().replace(/^@+/, '');
      const matched = db
        .prepare(
          `SELECT id FROM users
           WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?))`
        )
        .get(user.org_id, cleanAss, cleanAss, cleanAss) as { id: string } | undefined;
      if (!matched) {
        return notFound(res, 'Selected user was not found in your organization.');
      }
      if (matched.id === task.creator_id) {
        return badRequest(res, 'The task creator cannot be its holder. Select another user.');
      }
      if (matched.id !== task.assignee_id) {
        nextAssigneeId = matched.id;
        assigneeChanged = true;
      }
    }

    const allowedCreatorStatuses = ['CANCELLED'];
    let nextStatus = task.status;
    if (targetStatus !== undefined && targetStatus !== null && String(targetStatus).trim() !== '') {
      const candidateStatus = String(targetStatus).trim().toUpperCase();
      if (!allowedCreatorStatuses.includes(candidateStatus)) {
        return badRequest(res, `Invalid target status "${candidateStatus}".`);
      }
      nextStatus = candidateStatus;
    } else if (modReq.proposed_status && allowedCreatorStatuses.includes(modReq.proposed_status)) {
      nextStatus = modReq.proposed_status;
    }
    const ptsDelta = nextPoints - task.current_points;

    db.transaction(() => {
      db.prepare(
        `UPDATE tasks
         SET title = ?, description = ?, status = ?,
             assignee_id = ?,
             pending_transfer_from_id = CASE WHEN ? = 1 THEN NULL ELSE pending_transfer_from_id END,
             pending_transfer_to_id = CASE WHEN ? = 1 THEN NULL ELSE pending_transfer_to_id END,
             pending_transfer_note = CASE WHEN ? = 1 THEN NULL ELSE pending_transfer_note END,
             pending_transfer_at = CASE WHEN ? = 1 THEN NULL ELSE pending_transfer_at END,
             base_points = ?, current_points = ?, last_decay_notified_points = ?,
             points_decay_started_at = ?,
             decay_floor_points = ?,
             completion_deadline = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        nextTitle,
        nextDesc,
        nextStatus,
        nextAssigneeId,
        assigneeChanged ? 1 : 0,
        assigneeChanged ? 1 : 0,
        assigneeChanged ? 1 : 0,
        assigneeChanged ? 1 : 0,
        nextPoints,
        nextPoints,
        nextPoints,
        now,
        Math.round(nextPoints * 0.5),
        nextCompDeadline,
        now,
        task.id
      );

      if (nextStatus === 'CANCELLED') {
        cancelObsoleteReminders(db, task.id);
        db.prepare(`UPDATE notification_escalations SET status = 'RESOLVED' WHERE task_id = ? AND status = 'ACTIVE'`).run(
          task.id
        );
      }

      if (assigneeChanged && nextAssigneeId) {
        appendTransferPathStep(db, {
          taskId: task.id,
          orgId: task.org_id,
          actionType: 'TRANSFER_ACCEPTED',
          fromUserId: task.assignee_id,
          toUserId: nextAssigneeId,
          note: cleanNote
            ? `Creator shifted task via ${isPauseReq ? 'pause' : 'modify'} request: ${cleanNote}`
            : `Creator shifted task via approved ${isPauseReq ? 'pause' : 'modify'} request`,
          createdAt: now,
        });
      }

      db.prepare(
        `UPDATE task_modify_requests
         SET status = 'APPROVED', creator_response_note = ?, responded_by = ?, responded_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(cleanNote || null, user.id, now, now, modReq.id);

      if (deadlineChanged) {
        rescheduleTaskReminders(db, task.id);
      }

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.APPROVAL_GRANTED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: `${nextTitle} (${isPauseReq ? 'Pause' : 'Modify'} Request Processed)`,
          targetUserId: modReq.requester_id,
          reason: cleanNote || `Creator updated task (status: ${nextStatus})`,
        },
      });

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.TASK_UPDATED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: nextTitle,
          points: nextPoints,
        },
      });

      if (assigneeChanged && nextAssigneeId && nextAssigneeId !== modReq.requester_id) {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.TASK_REASSIGNED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: nextTitle,
            points: nextPoints,
            targetUserId: nextAssigneeId,
          },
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
            reason: cleanNote || 'Creator updated reward via modification request',
            status: task.status,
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

    res.json({
      ok: true,
      id: modReq.id,
      status: 'APPROVED',
      task: {
        id: task.id,
        title: nextTitle,
        description: nextDesc,
        current_points: nextPoints,
        completion_deadline: nextCompDeadline,
        assignee_id: nextAssigneeId,
      },
    });
  });
}

