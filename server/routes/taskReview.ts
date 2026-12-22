import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { cancelObsoleteReminders, rescheduleTaskReminders } from '../engine/scheduler.ts';
import { withAuth, respond, badRequest, notFound, conflict } from './requestHandlers.ts';

export function registerTaskReviewRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, appendTransferPathStep, broadcastGroupTaskSync } = context;

  router.get('/tasks/:id/reward-members', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return res.status(401).json({ error: 'Sign in to continue.' });
    const task = db.prepare('SELECT creator_id, group_id, task_type, status FROM tasks WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as { creator_id: string; group_id: string | null; task_type: string; status: string } | undefined;
    if (!task || task.creator_id !== user.id) return notFound(res, 'Task not found.');
    if (task.task_type !== 'GROUP' || !task.group_id || task.status !== 'SUBMITTED') {
      return conflict(res, 'This task is not awaiting group review.');
    }
    const members = db.prepare(`SELECT u.id, u.name FROM group_members gm JOIN users u ON u.id = gm.user_id
      WHERE gm.group_id = ? AND u.id != ? ORDER BY u.name`).all(task.group_id, user.id);
    return respond(res, { members });
  });

  router.post('/tasks/:id/submission-review', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const { decision, note, rewards } = req.body as {
      decision?: 'ACCEPT' | 'REVOKE' | 'DECLINE';
      note?: string;
      rewards?: Array<{ userId: string; points: number }>;
    };
    const cleanDecision = String(decision || '').toUpperCase();
    const cleanNote = String(note || '').trim().slice(0, 1000);

    if (!['ACCEPT', 'REVOKE', 'DECLINE'].includes(cleanDecision)) {
      return badRequest(res, 'Decision must be ACCEPT, REVOKE, or DECLINE.');
    }

    const task = db
      .prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          task_type: string;
          status: string;
          pre_submit_status?: string | null;
          submitted_at?: string | null;
          completion_deadline: string | null;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          completed_by_id: string | null;
          pending_transfer_to_id: string | null;
          verifier_id: string | null;
          approver_id: string | null;
          current_points: number;
        }
      | undefined;

    if (!task) return notFound(res, 'Task not found');

    if (user.id !== task.creator_id) {
      return res.status(403).json({
        error: 'Only the task creator can accept, revoke, or decline a submission.',
      });
    }

    if (task.status !== 'SUBMITTED') {
      return res.status(409).json({
        error: `Task must be in SUBMITTED status to review (current: ${task.status}).`,
      });
    }

    if (task.pending_transfer_to_id) {
      return res.status(409).json({
        error: 'Cannot review submission while a task transfer is pending acceptance.',
      });
    }
    if (task.task_type !== 'GROUP' && (!task.assignee_id || task.assignee_id === task.creator_id)) {
      return conflict(res, 'Transfer the task to another user before completing it.');
    }
    let rewardAllocations: Array<{ userId: string; points: number }> =
      task.assignee_id && task.current_points > 0 ? [{ userId: task.assignee_id, points: task.current_points }] : [];
    if (task.task_type === 'GROUP') {
      if (!task.completed_by_id) return conflict(res, 'The completion requester is missing.');
      if (cleanDecision === 'ACCEPT' && task.current_points > 0) {
        if (!Array.isArray(rewards) || rewards.length === 0 || rewards.length > 100) {
          return badRequest(res, 'Choose at least one group member and enter their points.');
        }
        const seen = new Set<string>();
        rewardAllocations = [];
        for (const reward of rewards) {
          const memberId = typeof reward?.userId === 'string' ? reward.userId.trim() : '';
          const points = reward?.points;
          const member = memberId && memberId !== task.creator_id && task.group_id &&
            db.prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?').get(task.group_id, memberId);
          if (!member || seen.has(memberId) || !Number.isSafeInteger(points) || points < 1 || points > 1_000_000) {
            return badRequest(res, 'Each reward requires a distinct current group member and 1 to 1,000,000 points.');
          }
          seen.add(memberId);
          rewardAllocations.push({ userId: memberId, points });
        }
      } else {
        rewardAllocations = [];
      }
    }

    const now = new Date().toISOString();
    let finalStatus = 'IN_PROGRESS';

    db.transaction(() => {
      if (cleanDecision === 'ACCEPT') {
        finalStatus = 'COMPLETED';
        db.prepare(
          `UPDATE tasks
           SET status = 'COMPLETED', completed_by_id = ?, pre_submit_status = NULL, submitted_at = NULL,
               last_submission_decision = 'ACCEPTED', last_submission_note = ?, updated_at = ?
           WHERE id = ?`
        ).run(task.completed_by_id || task.assignee_id, cleanNote || null, now, task.id);

        cancelObsoleteReminders(db, task.id);
        db.prepare(
          `UPDATE notification_escalations SET status = 'RESOLVED' WHERE task_id = ? AND status = 'ACTIVE'`
        ).run(task.id);

        appendTransferPathStep(db, {
          taskId: task.id,
          orgId: task.org_id,
          actionType: 'COMPLETED',
          fromUserId: task.creator_id,
          toUserId: task.completed_by_id || task.assignee_id,
          note: cleanNote ? `Completion approved: ${cleanNote}` : 'Completion approved by creator',
          createdAt: now,
        });
        for (const { userId: rewardUserId, points: rewardPoints } of rewardAllocations) {
          const assignee = db
            .prepare('SELECT name, user_code, points_balance FROM users WHERE id = ?')
            .get(rewardUserId) as { name: string; user_code: string; points_balance: number };
          const newBal = (assignee?.points_balance ?? 0) + rewardPoints;
          db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(newBal, rewardUserId);
          db.prepare(
            `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'POINTS_CREDITED', ?, ?, ?)`
          ).run(
            `led_${crypto.randomUUID()}`,
            task.org_id,
            rewardUserId,
            task.id,
            rewardPoints,
            newBal,
            `Completed "${task.title}"`,
            task.creator_id,
            now
          );

          if (task.creator_id !== rewardUserId) {
            const creatorRow = db
              .prepare('SELECT points_balance FROM users WHERE id = ?')
              .get(task.creator_id) as { points_balance: number } | undefined;
            const creatorNewBal = Math.max(0, (creatorRow?.points_balance ?? 0) - rewardPoints);
            db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(creatorNewBal, task.creator_id);
            db.prepare(
              `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'TASK_POINTS_SPENT', ?, ?, ?)`
            ).run(
              `led_${crypto.randomUUID()}`,
              task.org_id,
              task.creator_id,
              task.id,
              -rewardPoints,
              creatorNewBal,
              `Task reward issued to ${assignee?.name || rewardUserId} for "${task.title}"`,
              rewardUserId,
              now
            );
          }

          publishSystemEvent(db, {
            orgId: task.org_id,
            eventType: BUILTIN_EVENTS.POINTS_CREDITED,
            entityType: 'TASK',
            entityId: task.id,
            actorId: user.id,
            payload: {
              taskId: task.id,
              taskTitle: task.title,
              targetUserId: rewardUserId,
              delta: rewardPoints,
              balanceAfter: newBal,
            },
          });
        }

        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.APPROVAL_GRANTED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: task.title,
            points: task.current_points,
            targetUserId: task.assignee_id || task.creator_id,
          },
        });
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: task.task_type === 'GROUP' ? BUILTIN_EVENTS.GROUP_TASK_COMPLETED : BUILTIN_EVENTS.TASK_COMPLETED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: { taskId: task.id, taskTitle: task.title, points: task.current_points },
        });
      } else {
        // REVOKE (return to user) or DECLINE -> returns task back to the task holder at pre-submission stage
        finalStatus = 'IN_PROGRESS';
        const decisionTag = cleanDecision === 'REVOKE' ? 'REVOKED' : 'DECLINED';
        const noteTitle =
          cleanDecision === 'REVOKE'
            ? 'Submission Revoked — Returned to User'
            : 'Submission Declined by Creator';
        const defaultReason =
          cleanDecision === 'REVOKE'
            ? 'Creator revoked submission and returned the task to pre-submission stage'
            : 'Creator declined submission and sent the task back to pre-submission stage';
        const resumedDeadline = task.completion_deadline;

        db.prepare(
          `UPDATE tasks
           SET status = ?, completion_deadline = ?, pre_submit_status = NULL, submitted_at = NULL, completed_by_id = NULL,
               last_submission_decision = ?, last_submission_note = ?, updated_at = ?
           WHERE id = ?`
        ).run(finalStatus, resumedDeadline, decisionTag, cleanNote || defaultReason, now, task.id);

        if (cleanNote) {
          db.prepare(
            `INSERT INTO task_notes
             (id, org_id, target_type, target_id, task_id, author_id, note_type, visibility, title, body, requires_ack, assigned_to_id, mentions_json, current_version, created_at, updated_at)
             VALUES (?, ?, 'TASK', ?, ?, ?, 'IMPORTANT', 'SHARED', ?, ?, 0, ?, '[]', 1, ?, ?)`
          ).run(
            `note_${crypto.randomUUID()}`,
            task.org_id,
            task.id,
            task.id,
            user.id,
            noteTitle,
            cleanNote,
            task.assignee_id,
            now,
            now
          );
        }

        rescheduleTaskReminders(db, task.id);

        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType:
            cleanDecision === 'REVOKE'
              ? BUILTIN_EVENTS.CORRECTION_REQUIRED
              : BUILTIN_EVENTS.APPROVAL_REJECTED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: task.title,
            targetUserId: task.assignee_id || task.creator_id,
            reason: cleanNote || defaultReason,
          },
        });
      }
    })();

    processOutboxEvents(db, broadcaster);
    broadcastGroupTaskSync(task.id, `SUBMISSION_${cleanDecision}`);
    if (broadcaster) {
      const targets = [user.id, task.creator_id, task.assignee_id].filter((x): x is string => Boolean(x));
      broadcaster(targets, 'workspace:sync', { reason: `SUBMISSION_${cleanDecision}` });
    }
    respond(res, { ok: true, decision: cleanDecision, status: finalStatus });
  });
}

