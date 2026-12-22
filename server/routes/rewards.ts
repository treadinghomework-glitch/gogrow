import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { withAuth, respond, badRequest, notFound, forbidden, conflict } from './requestHandlers.ts';

export function registerRewardsRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, loadWalletForUser, loadCashRewardRequestsForUser } = context;

  router.get('/wallet', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    respond(res, loadWalletForUser(user));
  });

  router.get('/rewards/summary', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const wallet = loadWalletForUser(user);
    const cashRewardRequests = loadCashRewardRequestsForUser(user) as Array<{ status: string }>;
    const paidRecords = cashRewardRequests.filter((r) => r.status === 'ACCEPTED');
    res.json({
      balance: wallet.balance,
      ledger: wallet.ledger,
      cashRewardRequests,
      paidRecords,
    });
  });

  router.post('/rewards/transfer', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const { recipient_id, points, note } = req.body as {
      recipient_id?: string;
      points?: number;
      note?: string;
    };
    const cleanRecipientId = String(recipient_id || '').trim();
    const numericPoints = Math.floor(Number(points));
    const cleanNote = String(note || '').trim().slice(0, 240);

    if (!cleanRecipientId) {
      return badRequest(res, 'Please select a user to transfer points to.');
    }
    if (cleanRecipientId === user.id) {
      return badRequest(res, 'You cannot transfer points to yourself.');
    }
    if (!Number.isFinite(numericPoints) || numericPoints < 1 || numericPoints !== Number(points)) {
      return badRequest(res, 'Points must be a whole number of at least 1.');
    }

    const recipient = db
      .prepare('SELECT id, org_id, name, user_code, points_balance FROM users WHERE id = ? AND org_id = ?')
      .get(cleanRecipientId, user.org_id) as
      | { id: string; org_id: string; name: string; user_code: string; points_balance: number }
      | undefined;
    if (!recipient) {
      return notFound(res, 'Selected user was not found in your workspace.');
    }

    const now = new Date().toISOString();
    let senderNewBalance = 0;
    let recipientNewBalance = 0;
    let errorStatus = 0;
    let errorMsg = '';

    db.transaction(() => {
      const freshSender = db
        .prepare('SELECT points_balance FROM users WHERE id = ?')
        .get(user.id) as { points_balance: number };
      const freshRecipient = db
        .prepare('SELECT points_balance FROM users WHERE id = ?')
        .get(recipient.id) as { points_balance: number };

      const reservedRow = db
        .prepare(
          `SELECT COALESCE(SUM(points), 0) AS total
           FROM cash_reward_requests
           WHERE requester_id = ? AND org_id = ? AND status = 'PENDING'`
        )
        .get(user.id, user.org_id) as { total: number };
      const available = freshSender.points_balance - (reservedRow?.total ?? 0);

      if (numericPoints > available) {
        errorStatus = 409;
        errorMsg =
          reservedRow?.total > 0
            ? `Insufficient available points. Balance: ${freshSender.points_balance} pts (${reservedRow.total} pts reserved in pending cash requests, ${available} pts available).`
            : `Insufficient points balance. You currently have ${freshSender.points_balance} pts.`;
        return;
      }

      senderNewBalance = freshSender.points_balance - numericPoints;
      recipientNewBalance = freshRecipient.points_balance + numericPoints;

      db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(senderNewBalance, user.id);
      db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(recipientNewBalance, recipient.id);

      const senderReason = `Transferred to ${recipient.name} (@${recipient.user_code})${cleanNote ? ` — ${cleanNote}` : ''}`;
      const recipientReason = `Received transfer from ${user.name} (@${user.user_code})${cleanNote ? ` — ${cleanNote}` : ''}`;

      db.prepare(
        `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, 'POINTS_TRANSFER_OUT', ?, ?, ?)`
      ).run(`led_${crypto.randomUUID()}`, user.org_id, user.id, -numericPoints, senderNewBalance, senderReason, recipient.id, now);

      db.prepare(
        `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, 'POINTS_TRANSFER_IN', ?, ?, ?)`
      ).run(`led_${crypto.randomUUID()}`, user.org_id, recipient.id, numericPoints, recipientNewBalance, recipientReason, user.id, now);

      publishSystemEvent(db, {
        orgId: user.org_id,
        eventType: BUILTIN_EVENTS.POINTS_CREDITED,
        entityType: 'REWARD',
        entityId: `transfer_${now}`,
        actorId: user.id,
        payload: {
          taskTitle: `Points Transfer from ${user.name}`,
          targetUserId: recipient.id,
          delta: numericPoints,
          balanceAfter: recipientNewBalance,
        },
      });
    })();

    if (errorStatus) {
      return res.status(errorStatus).json({ error: errorMsg });
    }

    processOutboxEvents(db, broadcaster);
    if (broadcaster) {
      broadcaster([user.id, recipient.id], 'workspace:sync', { reason: 'POINTS_TRANSFERRED' });
    }
    res.status(201).json({
      ok: true,
      points: numericPoints,
      sender_balance: senderNewBalance,
      recipient_balance: recipientNewBalance,
    });
  });

  router.post('/rewards/cash-requests', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const { recipient_id, points, note } = req.body as {
      recipient_id?: string;
      points?: number;
      note?: string;
    };
    const cleanRecipientId = String(recipient_id || '').trim();
    const numericPoints = Math.floor(Number(points));
    const cleanNote = String(note || '').trim().slice(0, 240);

    if (!cleanRecipientId) {
      return badRequest(res, 'Please select a user for this cash reward request.');
    }
    if (cleanRecipientId === user.id) {
      return badRequest(res, 'You cannot send a cash reward request to yourself.');
    }
    if (!Number.isFinite(numericPoints) || numericPoints < 1 || numericPoints !== Number(points)) {
      return badRequest(res, 'Points must be a whole number of at least 1.');
    }

    const recipient = db
      .prepare('SELECT id, org_id, name, user_code FROM users WHERE id = ? AND org_id = ?')
      .get(cleanRecipientId, user.org_id) as
      | { id: string; org_id: string; name: string; user_code: string }
      | undefined;
    if (!recipient) {
      return notFound(res, 'Selected user was not found in your workspace.');
    }

    const now = new Date().toISOString();
    const requestId = `crr_${crypto.randomUUID()}`;
    let errorStatus = 0;
    let errorMsg = '';

    db.transaction(() => {
      const freshSender = db
        .prepare('SELECT points_balance FROM users WHERE id = ?')
        .get(user.id) as { points_balance: number };
      const reservedRow = db
        .prepare(
          `SELECT COALESCE(SUM(points), 0) AS total
           FROM cash_reward_requests
           WHERE requester_id = ? AND org_id = ? AND status = 'PENDING'`
        )
        .get(user.id, user.org_id) as { total: number };
      const available = freshSender.points_balance - (reservedRow?.total ?? 0);

      if (numericPoints > available) {
        errorStatus = 409;
        errorMsg =
          reservedRow?.total > 0
            ? `Insufficient available points. Balance: ${freshSender.points_balance} pts (${reservedRow.total} pts already pending, ${available} pts available).`
            : `Insufficient points balance. You currently have ${freshSender.points_balance} pts.`;
        return;
      }

      db.prepare(
        `INSERT INTO cash_reward_requests
         (id, org_id, requester_id, recipient_id, points, note, status, response_note, created_at, responded_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', '', ?, NULL)`
      ).run(requestId, user.org_id, user.id, recipient.id, numericPoints, cleanNote, now);

      publishSystemEvent(db, {
        orgId: user.org_id,
        eventType: BUILTIN_EVENTS.APPROVAL_REQUESTED,
        entityType: 'CASH_REWARD',
        entityId: requestId,
        actorId: user.id,
        payload: {
          taskTitle: `Cash Reward Request from ${user.name}${cleanNote ? ` (${cleanNote})` : ''}`,
          points: numericPoints,
          targetUserId: recipient.id,
        },
      });
    })();

    if (errorStatus) {
      return res.status(errorStatus).json({ error: errorMsg });
    }

    processOutboxEvents(db, broadcaster);
    if (broadcaster) {
      broadcaster([user.id, recipient.id], 'workspace:sync', { reason: 'CASH_REWARD_REQUESTED' });
    }

    const created = (loadCashRewardRequestsForUser(user) as Array<{ id: string }>).find(
      (r) => r.id === requestId
    );
    respond(res, { ok: true, request: created }, 201);
  });

  router.post('/rewards/cash-requests/:id/respond', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const { decision, response_note } = req.body as {
      decision?: 'ACCEPT' | 'DENY';
      response_note?: string;
    };
    const cleanDecision = String(decision || '').toUpperCase();
    const cleanRespNote = String(response_note || '').trim().slice(0, 240);

    if (cleanDecision !== 'ACCEPT' && cleanDecision !== 'DENY') {
      return badRequest(res, 'Decision must be ACCEPT or DENY.');
    }

    const now = new Date().toISOString();
    let errorStatus = 0;
    let errorMsg = '';
    let targetRequesterId = '';
    let collapsedPoints = 0;

    db.transaction(() => {
      const reqRow = db
        .prepare('SELECT * FROM cash_reward_requests WHERE id = ? AND org_id = ?')
        .get(req.params.id, user.org_id) as
        | {
            id: string;
            org_id: string;
            requester_id: string;
            recipient_id: string;
            points: number;
            note: string;
            status: 'PENDING' | 'ACCEPTED' | 'DENIED';
          }
        | undefined;

      if (!reqRow) {
        errorStatus = 404;
        errorMsg = 'Cash reward request not found.';
        return;
      }
      if (reqRow.recipient_id !== user.id) {
        errorStatus = 403;
        errorMsg = 'Only the selected user can accept or deny this cash reward request.';
        return;
      }
      if (reqRow.status !== 'PENDING') {
        errorStatus = 409;
        errorMsg = `This cash reward request has already been ${reqRow.status.toLowerCase()}.`;
        return;
      }

      targetRequesterId = reqRow.requester_id;
      collapsedPoints = reqRow.points;

      if (cleanDecision === 'ACCEPT') {
        const requesterRow = db
          .prepare('SELECT points_balance FROM users WHERE id = ?')
          .get(reqRow.requester_id) as { points_balance: number } | undefined;

        if (!requesterRow || requesterRow.points_balance < reqRow.points) {
          errorStatus = 409;
          errorMsg = 'Requester no longer has enough points to settle this cash reward.';
          return;
        }

        // Collapse the coins: deduct from requester's wallet, do NOT credit recipient, and do NOT write to points_ledger.
        // Record exists strictly in cash_reward_requests (status = 'ACCEPTED') for the Paid page on date.
        db.prepare('UPDATE users SET points_balance = points_balance - ? WHERE id = ?').run(
          reqRow.points,
          reqRow.requester_id
        );
        db.prepare(
          `UPDATE cash_reward_requests
           SET status = 'ACCEPTED', response_note = ?, responded_at = ?
           WHERE id = ?`
        ).run(cleanRespNote, now, reqRow.id);

        publishSystemEvent(db, {
          orgId: user.org_id,
          eventType: BUILTIN_EVENTS.POINTS_REDEEMED,
          entityType: 'CASH_REWARD',
          entityId: reqRow.id,
          actorId: user.id,
          payload: {
            delta: reqRow.points,
            targetUserId: reqRow.requester_id,
          },
        });
      } else {
        db.prepare(
          `UPDATE cash_reward_requests
           SET status = 'DENIED', response_note = ?, responded_at = ?
           WHERE id = ?`
        ).run(cleanRespNote, now, reqRow.id);

        publishSystemEvent(db, {
          orgId: user.org_id,
          eventType: BUILTIN_EVENTS.APPROVAL_REJECTED,
          entityType: 'CASH_REWARD',
          entityId: reqRow.id,
          actorId: user.id,
          payload: {
            taskTitle: `Cash Reward Request (${reqRow.points} pts)`,
            reason: cleanRespNote || `Declined by ${user.name}`,
            targetUserId: reqRow.requester_id,
          },
        });
      }
    })();

    if (errorStatus) {
      return res.status(errorStatus).json({ error: errorMsg });
    }

    processOutboxEvents(db, broadcaster);
    if (broadcaster && targetRequesterId) {
      broadcaster([user.id, targetRequesterId], 'workspace:sync', {
        reason: cleanDecision === 'ACCEPT' ? 'CASH_REWARD_ACCEPTED' : 'CASH_REWARD_DENIED',
      });
    }

    res.json({
      ok: true,
      decision: cleanDecision,
      collapsedPoints: cleanDecision === 'ACCEPT' ? collapsedPoints : 0,
    });
  });

  router.delete('/rewards/cash-requests/:id', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const reqRow = db
      .prepare('SELECT id, requester_id, recipient_id, status FROM cash_reward_requests WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | { id: string; requester_id: string; recipient_id: string; status: string }
      | undefined;

    if (!reqRow) return notFound(res, 'Cash reward request not found.');
    if (reqRow.requester_id !== user.id) {
      return forbidden(res, 'Only the sender can cancel a pending cash reward request.');
    }
    if (reqRow.status !== 'PENDING') {
      return conflict(res, 'Only pending requests can be cancelled.');
    }

    db.prepare('DELETE FROM cash_reward_requests WHERE id = ?').run(reqRow.id);
    if (broadcaster) {
      broadcaster([user.id, reqRow.recipient_id], 'workspace:sync', { reason: 'CASH_REWARD_CANCELLED' });
    }
    respond(res, { ok: true });
  });
}

