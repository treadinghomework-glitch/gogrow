import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { withAuth, respond, badRequest, notFound, forbidden, conflict } from './requestHandlers.ts';

export function registerConnectionsRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, loadConnectionsForUser } = context;

  router.get('/connections', (req, res) => {
    const activeUser = withAuth(db, req);
    if (!activeUser) return notFound(res, 'User not found');
    respond(res, { connections: loadConnectionsForUser(activeUser) });
  });

  router.post('/connections/request', (req, res) => {
    const activeUser = withAuth(db, req);
    if (!activeUser) return notFound(res, 'User not found');

    const { targetUserId } = req.body as { targetUserId?: string };
    const clean = String(targetUserId || '').trim().replace(/^@+/, '');
    if (!clean) {
      return badRequest(res, 'Target User ID is required.');
    }

    const target = db
      .prepare(
        `SELECT id, user_code, name FROM users
         WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
      )
      .get(activeUser.org_id, clean, clean, clean, clean) as
      | { id: string; user_code: string; name: string }
      | undefined;

    if (!target) {
      return notFound(res, `No profile found matching "${clean}".`);
    }
    if (target.id === activeUser.id) {
      return badRequest(res, 'You cannot send an Add User request to yourself.');
    }

    const existing = db
      .prepare(
        `SELECT * FROM user_connections
         WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)`
      )
      .get(activeUser.id, target.id, target.id, activeUser.id) as
      | { id: string; requester_id: string; target_id: string; status: string }
      | undefined;

    if (existing) {
      if (existing.status === 'ACCEPTED') {
        return res.status(409).json({
          error: `${target.name} (@${target.user_code}) is already added to your profile.`,
        });
      }
      if (existing.status === 'PENDING') {
        if (existing.requester_id === activeUser.id) {
          return res.status(409).json({
            error: `Add User request is already pending with ${target.name} (@${target.user_code}).`,
          });
        }
        return res.status(409).json({
          error: `${target.name} (@${target.user_code}) already sent you a request — accept it in your Incoming Requests.`,
        });
      }
    }

    const now = new Date().toISOString();
    const connId = existing ? existing.id : `conn_${crypto.randomUUID()}`;

    db.transaction(() => {
      if (existing) {
        db.prepare(
          `UPDATE user_connections SET requester_id = ?, target_id = ?, status = 'PENDING', updated_at = ? WHERE id = ?`
        ).run(activeUser.id, target.id, now, connId);
      } else {
        db.prepare(
          `INSERT INTO user_connections (id, org_id, requester_id, target_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'PENDING', ?, ?)`
        ).run(connId, activeUser.org_id, activeUser.id, target.id, now, now);
      }

      publishSystemEvent(db, {
        orgId: activeUser.org_id,
        eventType: 'USER_ADD_REQUESTED',
        entityType: 'PROFILE',
        entityId: connId,
        actorId: activeUser.id,
        payload: {
          actorName: `${activeUser.name} (@${activeUser.user_code})`,
          targetUserId: target.id,
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    respond(res, { id: connId, status: 'PENDING' }, 201);
  });

  router.post('/connections/:id/respond', (req, res) => {
    const activeUser = withAuth(db, req);
    if (!activeUser) return notFound(res, 'User not found');

    const { action } = req.body as { action?: 'ACCEPT' | 'REJECT' };
    if (action !== 'ACCEPT' && action !== 'REJECT') {
      return badRequest(res, 'Action must be ACCEPT or REJECT.');
    }

    const conn = db
      .prepare('SELECT * FROM user_connections WHERE id = ? AND org_id = ?')
      .get(req.params.id, activeUser.org_id) as
      | { id: string; requester_id: string; target_id: string; status: string }
      | undefined;

    if (!conn) return notFound(res, 'Add User request not found.');
    if (conn.target_id !== activeUser.id) {
      return forbidden(res, 'Only the recipient can accept or reject this request.');
    }
    if (conn.status !== 'PENDING') {
      return conflict(res, `Request is already ${conn.status}.`);
    }

    const nextStatus = action === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED';
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('UPDATE user_connections SET status = ?, updated_at = ? WHERE id = ?').run(
        nextStatus,
        now,
        conn.id
      );

      if (nextStatus === 'ACCEPTED') {
        publishSystemEvent(db, {
          orgId: activeUser.org_id,
          eventType: 'USER_ADD_ACCEPTED',
          entityType: 'PROFILE',
          entityId: conn.id,
          actorId: activeUser.id,
          payload: {
            actorName: `${activeUser.name} (@${activeUser.user_code})`,
            targetUserId: conn.requester_id,
          },
        });
      }
    })();

    processOutboxEvents(db, broadcaster);
    respond(res, { ok: true, status: nextStatus });
  });

  router.delete('/connections/:id', (req, res) => {
    const activeUser = withAuth(db, req);
    if (!activeUser) return notFound(res, 'User not found');

    const conn = db
      .prepare('SELECT * FROM user_connections WHERE id = ? AND org_id = ?')
      .get(req.params.id, activeUser.org_id) as
      | { id: string; requester_id: string; target_id: string }
      | undefined;
    if (!conn) return notFound(res, 'Connection not found.');
    if (conn.requester_id !== activeUser.id && conn.target_id !== activeUser.id) {
      return forbidden(res, 'Unauthorized to modify this connection.');
    }

    db.prepare('DELETE FROM user_connections WHERE id = ?').run(conn.id);
    respond(res, { ok: true });
  });
}


