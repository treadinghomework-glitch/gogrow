import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { withAuth, respond, badRequest, notFound } from './requestHandlers.ts';

export function registerGroupsRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, loadGroupsForUser, hasAcceptedConnection } = context;

  router.get('/groups', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    respond(res, { groups: loadGroupsForUser(user) });
  });

  router.post('/groups', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { name, description, memberIds } = req.body as {
      name: string;
      description?: string;
      memberIds?: string[];
    };
    if (!name?.trim()) return badRequest(res, 'Group name required');

    // Resolve and verify every requested member has an ACCEPTED add-user request
    const resolvedMembers: Array<{ id: string; name: string; user_code: string }> = [];
    if (Array.isArray(memberIds)) {
      for (const rawMid of memberIds) {
        const clean = String(rawMid || '').trim().replace(/^@+/, '');
        if (!clean) continue;
        const valid = db
          .prepare(
            `SELECT id, name, user_code FROM users
             WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
          )
          .get(user.org_id, clean, clean, clean, clean) as
          | { id: string; name: string; user_code: string }
          | undefined;
        if (!valid) {
          return notFound(res, `User "${clean}" was not found.`);
        }
        if (valid.id === user.id) continue;
        if (!hasAcceptedConnection(user.id, valid.id)) {
          return res.status(403).json({
            error: `Cannot add ${valid.name} (@${valid.user_code}) until they accept your Add User request.`,
          });
        }
        if (!resolvedMembers.some((m) => m.id === valid.id)) {
          resolvedMembers.push(valid);
        }
      }
    }

    const gid = `grp_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO groups (id, org_id, name, description, leader_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(gid, user.org_id, name.trim(), description || '', user.id, now);
      db.prepare(
        `INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'LEADER', ?)`
      ).run(gid, user.id, now);

      for (const m of resolvedMembers) {
        db.prepare(
          `INSERT OR IGNORE INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'MEMBER', ?)`
        ).run(gid, m.id, now);
        publishSystemEvent(db, {
          orgId: user.org_id,
          eventType: BUILTIN_EVENTS.GROUP_MEMBER_ADDED,
          entityType: 'GROUP',
          entityId: gid,
          actorId: user.id,
          payload: { groupId: gid, groupName: name.trim(), targetUserId: m.id },
        });
      }

      publishSystemEvent(db, {
        orgId: user.org_id,
        eventType: BUILTIN_EVENTS.GROUP_CREATED,
        entityType: 'GROUP',
        entityId: gid,
        actorId: user.id,
        payload: { groupId: gid, groupName: name.trim() },
      });
    })();
    processOutboxEvents(db, broadcaster);
    respond(res, { id: gid }, 201);
  });

  router.post('/groups/:id/members', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const { userId, identifier } = req.body as { userId?: string; identifier?: string };
    const rawLookup = String(userId || identifier || '').trim().replace(/^@+/, '');
    if (!rawLookup) {
      return badRequest(res, 'Please select or enter an Added User ID.');
    }

    const group = db
      .prepare('SELECT id, name, org_id, leader_id FROM groups WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | { id: string; name: string; org_id: string; leader_id: string }
      | undefined;
    if (!group) return notFound(res, 'Group not found');

    if (group.leader_id !== user.id) {
      return res.status(403).json({
        error: 'Only the Group Admin can add or remove members in this group.',
      });
    }

    const target = db
      .prepare(
        `SELECT id, user_code, mobile_id, email, name, role, avatar_initials
         FROM users
         WHERE org_id = ?
           AND (LOWER(user_code) = LOWER(?) OR LOWER(id) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
      )
      .get(user.org_id, rawLookup, rawLookup, rawLookup, rawLookup) as
      | {
          id: string;
          user_code: string;
          mobile_id: string;
          email: string;
          name: string;
          role: string;
          avatar_initials: string;
        }
      | undefined;

    if (!target) {
      return res.status(404).json({
        error: `No profile found matching "${rawLookup}" in this organization.`,
      });
    }

    if (!hasAcceptedConnection(user.id, target.id)) {
      return res.status(403).json({
        error: `You can only assign users who accepted your Add User request. Send a request to @${target.user_code} first.`,
      });
    }

    const already = db
      .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
      .get(group.id, target.id);
    if (already) {
      return res.status(409).json({
        error: `${target.name} (@${target.user_code}) is already in "${group.name}".`,
      });
    }

    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, 'MEMBER', ?)`
      ).run(group.id, target.id, now);
      publishSystemEvent(db, {
        orgId: user.org_id,
        eventType: BUILTIN_EVENTS.GROUP_MEMBER_ADDED,
        entityType: 'GROUP',
        entityId: group.id,
        actorId: user.id,
        payload: { groupId: group.id, groupName: group.name, targetUserId: target.id },
      });
    })();
    processOutboxEvents(db, broadcaster);

    res.status(201).json({
      ok: true,
      member: {
        user_id: target.id,
        user_code: target.user_code,
        mobile_id: target.mobile_id,
        email: target.email,
        name: target.name,
        role: 'MEMBER',
        avatar_initials: target.avatar_initials,
      },
    });
  });

  router.delete('/groups/:id/members/:targetUserId', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const group = db
      .prepare('SELECT id, name, org_id, leader_id FROM groups WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | { id: string; name: string; org_id: string; leader_id: string }
      | undefined;
    if (!group) return notFound(res, 'Group not found');

    const targetParam = req.params.targetUserId.trim().replace(/^@+/, '');
    const targetUser = db
      .prepare(
        `SELECT id, name, user_code FROM users WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?))`
      )
      .get(user.org_id, targetParam, targetParam) as
      | { id: string; name: string; user_code: string }
      | undefined;

    if (!targetUser) return notFound(res, 'Member not found');

    // Only Group Admin can remove others; any member (including Admin) can remove themselves
    if (group.leader_id !== user.id && targetUser.id !== user.id) {
      return res.status(403).json({
        error: 'Only the Group Admin can remove other members from this group.',
      });
    }

    const membership = db
      .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
      .get(group.id, targetUser.id);
    if (!membership) {
      return notFound(res, 'User is not a member of this group.');
    }

    let newAdminUser: { id: string; name: string; user_code: string } | null = null;
    let groupDeleted = false;

    db.transaction(() => {
      db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(
        group.id,
        targetUser.id
      );

      if (targetUser.id === group.leader_id) {
        const nextMember = db
          .prepare(
            `SELECT u.id, u.name, u.user_code
             FROM group_members gm
             JOIN users u ON u.id = gm.user_id
             WHERE gm.group_id = ?
             ORDER BY gm.joined_at ASC, gm.rowid ASC
             LIMIT 1`
          )
          .get(group.id) as { id: string; name: string; user_code: string } | undefined;

        if (nextMember) {
          db.prepare('UPDATE groups SET leader_id = ? WHERE id = ?').run(nextMember.id, group.id);
          db.prepare(
            `UPDATE group_members SET role = 'LEADER' WHERE group_id = ? AND user_id = ?`
          ).run(group.id, nextMember.id);
          newAdminUser = nextMember;

          publishSystemEvent(db, {
            orgId: user.org_id,
            eventType: BUILTIN_EVENTS.GROUP_ROLE_CHANGED,
            entityType: 'GROUP',
            entityId: group.id,
            actorId: user.id,
            payload: {
              groupId: group.id,
              groupName: group.name,
              targetUserId: nextMember.id,
            },
          });
        } else {
          // No members remain — detach group reference from tasks cleanly and remove empty group
          db.prepare(
            `UPDATE tasks SET group_id = NULL, visibility = CASE WHEN visibility = 'GROUP' THEN 'PRIVATE' ELSE visibility END WHERE group_id = ?`
          ).run(group.id);
          db.prepare('DELETE FROM groups WHERE id = ?').run(group.id);
          groupDeleted = true;
        }
      }

      if (!groupDeleted) {
        publishSystemEvent(db, {
          orgId: user.org_id,
          eventType: BUILTIN_EVENTS.GROUP_MEMBER_REMOVED,
          entityType: 'GROUP',
          entityId: group.id,
          actorId: user.id,
          payload: {
            groupId: group.id,
            groupName: group.name,
            targetUserId: targetUser.id,
          },
        });
      }
    })();

    processOutboxEvents(db, broadcaster);
    res.json({
      ok: true,
      removedUserId: targetUser.id,
      newAdminUser,
      groupDeleted,
    });
  });
}

