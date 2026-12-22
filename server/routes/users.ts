import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { withAuth, respond, badRequest, notFound } from './requestHandlers.ts';

export function registerUsersRoutes(router: Router, context: ApiContext): void {
  const { db } = context;

  router.get('/users/check', (req, res) => {
    const raw = String(req.query.userId || '').trim().replace(/^@+/, '');
    const normalized = raw.toLowerCase();
    if (!normalized || !/^[a-z0-9_-]{3,32}$/.test(normalized)) {
      return res.json({
        available: false,
        normalizedUserId: normalized,
        reason: 'User ID must be 3-32 characters (letters, numbers, _ or -).',
      });
    }
    const existing = db
      .prepare(`SELECT id, name, user_code FROM users WHERE LOWER(id) = ? OR LOWER(user_code) = ?`)
      .get(normalized, normalized) as { id: string; name: string; user_code: string } | undefined;

    if (existing) {
      return res.json({
        available: false,
        normalizedUserId: normalized,
        reason: `User ID "${normalized}" is already taken by another user.`,
      });
    }
    respond(res, { available: true, normalizedUserId: normalized });
  });

  router.post('/users', (_req, res) => {
    return res.status(403).json({
      error: 'Use profile registration to create an account with a password.',
    });
  });

  router.patch('/users/me', (req, res) => {
    const activeUser = withAuth(db, req);
    if (!activeUser) return notFound(res, 'User not found');

    const { name, mobile_id, email, user_id, user_code } = req.body as {
      name?: string;
      mobile_id?: string;
      email?: string;
      role?: 'LEADER' | 'MEMBER' | 'VERIFIER';
      user_id?: string;
      user_code?: string;
    };

    // Enforce immutable User ID
    const attemptedId = String(user_id ?? user_code ?? '').trim().replace(/^@+/, '').toLowerCase();
    if (attemptedId && attemptedId !== activeUser.user_code.toLowerCase()) {
      return res.status(400).json({
        error: 'User ID cannot be changed once your profile is created.',
      });
    }

    const cleanName = name !== undefined ? String(name).trim() : activeUser.name;
    const cleanMobileId = mobile_id !== undefined ? String(mobile_id).trim() : activeUser.mobile_id;
    const cleanEmail = email !== undefined ? String(email).trim().toLowerCase() : activeUser.email.toLowerCase();

    if (!cleanName || cleanName.length < 2) {
      return badRequest(res, 'Name is required (at least 2 characters).');
    }
    if (!cleanMobileId || cleanMobileId.length < 3) {
      return badRequest(res, 'Mobile ID is required (at least 3 characters).');
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return badRequest(res, 'A valid Mail ID is required.');
    }

    // Every profile holder has equal power across the software
    const validRole: 'MEMBER' = 'MEMBER';

    const takenEmail = db
      .prepare(`SELECT id FROM users WHERE LOWER(email) = ? AND id != ?`)
      .get(cleanEmail, activeUser.id) as { id: string } | undefined;
    if (takenEmail) {
      return res.status(409).json({
        error: `Mail ID "${cleanEmail}" is already registered to another profile.`,
      });
    }

    const parts = cleanName.split(/\s+/).filter(Boolean);
    const initials =
      parts.length >= 2
        ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
        : cleanName.slice(0, 2).toUpperCase();

    db.prepare(
      `UPDATE users SET name = ?, mobile_id = ?, email = ?, role = ?, avatar_initials = ? WHERE id = ?`
    ).run(cleanName, cleanMobileId, cleanEmail, validRole, initials, activeUser.id);

    const updated = db
      .prepare(
        `SELECT u.id, u.user_code, u.mobile_id, u.org_id, o.name AS org_name, u.name, u.email, u.role, u.avatar_initials, u.points_balance, u.skills_json
         FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = ?`
      )
      .get(activeUser.id) as {
      id: string;
      user_code: string;
      mobile_id: string;
      org_id: string;
      org_name: string;
      name: string;
      email: string;
      role: string;
      avatar_initials: string;
      points_balance: number;
      skills_json: string;
    };

    res.json({
      user: {
        ...updated,
        skills: JSON.parse(updated.skills_json || '[]'),
      },
    });
  });

  router.get('/users/lookup', (req, res) => {
    const activeUser = withAuth(db, req);
    if (!activeUser) return notFound(res, 'User not found');

    const rawQ = String(req.query.q || '').trim().replace(/^@+/, '').toLowerCase();
    if (rawQ.length < 2) {
      return respond(res, { users: [] });
    }

    const like = `%${rawQ}%`;
    const matched = db
      .prepare(
        `SELECT id, user_code, name, role, avatar_initials
         FROM users
         WHERE org_id = ? AND id != ?
           AND (LOWER(id) LIKE ? OR LOWER(user_code) LIKE ? OR LOWER(name) LIKE ?)
         ORDER BY name ASC
         LIMIT 20`
      )
      .all(activeUser.org_id, activeUser.id, like, like, like) as Array<{
      id: string;
      user_code: string;
      name: string;
      role: string;
      avatar_initials: string;
    }>;

    const matchedIds = JSON.stringify(matched.map((u) => u.id));
    const connections = matched.length ? db.prepare(
      `SELECT id, requester_id, target_id, status FROM user_connections
       WHERE (requester_id = ? AND target_id IN (SELECT value FROM json_each(?)))
          OR (target_id = ? AND requester_id IN (SELECT value FROM json_each(?)))`
    ).all(activeUser.id, matchedIds, activeUser.id, matchedIds) as Array<{
      id: string; requester_id: string; target_id: string; status: string;
    }> : [];
    const connectionsByUser = new Map<string, (typeof connections)[number]>();
    for (const connection of connections) {
      const otherId = connection.requester_id === activeUser.id ? connection.target_id : connection.requester_id;
      if (!connectionsByUser.has(otherId)) connectionsByUser.set(otherId, connection);
    }

    const results = matched.map((u) => {
      const conn = connectionsByUser.get(u.id);
      let connectionStatus:
        | 'NONE'
        | 'PENDING_OUTGOING'
        | 'PENDING_INCOMING'
        | 'ACCEPTED'
        | 'REJECTED' = 'NONE';
      if (conn) {
        if (conn.status === 'ACCEPTED') connectionStatus = 'ACCEPTED';
        else if (conn.status === 'REJECTED') connectionStatus = 'REJECTED';
        else if (conn.requester_id === activeUser.id) connectionStatus = 'PENDING_OUTGOING';
        else connectionStatus = 'PENDING_INCOMING';
      }

      return {
        ...u,
        connection_status: connectionStatus,
        connection_id: conn?.id || null,
      };
    });

    respond(res, { users: results });
  });
}


