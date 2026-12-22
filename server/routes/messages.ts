import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { withAuth, respond, badRequest, notFound, forbidden } from './requestHandlers.ts';

export function registerMessagesRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, loadMessagesForUser, hasAcceptedConnection } = context;

  router.get('/messages', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    respond(res, { messages: loadMessagesForUser(user) });
  });

  router.post('/messages', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { scope_type, scope_id, recipient_id, body } = req.body as {
      scope_type?: 'INDIVIDUAL' | 'GROUP';
      scope_id?: string;
      recipient_id?: string | null;
      body?: string;
    };

    const cleanBody = String(body || '').trim();
    if (!cleanBody) return badRequest(res, 'Message body is required.');
    if (cleanBody.length > 2000) {
      return badRequest(res, 'Message cannot exceed 2000 characters.');
    }
    if (scope_type !== 'INDIVIDUAL' && scope_type !== 'GROUP') {
      return badRequest(res, 'Invalid chat scope type.');
    }

    let resolvedScopeId = String(scope_id || '').trim();
    let resolvedRecipientId: string | null = null;
    let recipientName: string | null = null;
    let recipientUserCode: string | null = null;
    let broadcastTargets: string[] = [user.id];

    if (scope_type === 'INDIVIDUAL') {
      const targetId = String(recipient_id || scope_id || '').trim();
      if (!targetId || targetId === user.id) {
        return badRequest(res, 'Please select an added user to chat with.');
      }
      const target = db
        .prepare('SELECT id, name, user_code, org_id FROM users WHERE id = ? AND org_id = ?')
        .get(targetId, user.org_id) as
        | { id: string; name: string; user_code: string; org_id: string }
        | undefined;
      if (!target) {
        return notFound(res, 'Recipient user not found.');
      }
      if (!hasAcceptedConnection(user.id, target.id)) {
        return res.status(403).json({
          error: `You can chat with ${target.name} once they are added to your Chat Box.`,
        });
      }
      resolvedRecipientId = target.id;
      recipientName = target.name;
      recipientUserCode = target.user_code;
      resolvedScopeId = [user.id, target.id].sort().join(':');
      broadcastTargets = [user.id, target.id];
    } else {
      if (!resolvedScopeId) {
        return badRequest(res, 'Group ID is required for group chat.');
      }
      const group = db
        .prepare('SELECT id, org_id FROM groups WHERE id = ? AND org_id = ?')
        .get(resolvedScopeId, user.org_id) as { id: string; org_id: string } | undefined;
      if (!group) {
        return notFound(res, 'Group not found.');
      }
      const isMember = db
        .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
        .get(group.id, user.id);
      if (!isMember) {
        return forbidden(res, 'Only group members can send messages in this group.');
      }
      const members = db
        .prepare('SELECT user_id FROM group_members WHERE group_id = ?')
        .all(group.id) as Array<{ user_id: string }>;
      broadcastTargets = members.map((m) => m.user_id);
    }

    const mid = `msg_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `INSERT INTO messages (id, org_id, scope_type, scope_id, sender_id, recipient_id, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(mid, user.org_id, scope_type, resolvedScopeId, user.id, resolvedRecipientId, cleanBody, now);

      publishSystemEvent(db, {
        orgId: user.org_id,
        eventType: scope_type === 'GROUP' ? BUILTIN_EVENTS.GROUP_ANNOUNCEMENT : BUILTIN_EVENTS.MESSAGE_RECEIVED,
        entityType: scope_type === 'GROUP' ? 'GROUP' : 'MESSAGE',
        entityId: resolvedScopeId,
        actorId: user.id,
        payload: {
          groupId: scope_type === 'GROUP' ? resolvedScopeId : null,
          recipientId: resolvedRecipientId,
          preview: cleanBody.slice(0, 90),
        },
      });
    })();

    const createdMessage = {
      id: mid,
      org_id: user.org_id,
      scope_type,
      scope_id: resolvedScopeId,
      sender_id: user.id,
      sender_name: user.name,
      sender_user_code: user.user_code,
      sender_avatar_initials: user.avatar_initials,
      recipient_id: resolvedRecipientId,
      recipient_name: recipientName,
      recipient_user_code: recipientUserCode,
      body: cleanBody,
      created_at: now,
    };

    if (broadcaster) {
      broadcaster(broadcastTargets, 'chat:message', { message: createdMessage });
    }
    processOutboxEvents(db, broadcaster);
    respond(res, { id: mid, message: createdMessage }, 201);
  });
}

