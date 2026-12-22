import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { BUILTIN_EVENTS, NoteTargetType, NoteType } from '../../src/shared/types.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { withAuth, respond, badRequest, notFound, forbidden } from './requestHandlers.ts';

export function registerCollaborationRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, canAccessTaskCollaboration } = context;

  router.get('/notes', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const taskId = req.query.taskId as string | undefined;

    if (taskId) {
      const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(taskId, user.org_id) as
        | {
            id: string;
            org_id: string;
            creator_id: string;
            assignee_id: string | null;
            group_id: string | null;
            pending_transfer_from_id: string | null;
            pending_transfer_to_id: string | null;
            verifier_id: string | null;
            approver_id: string | null;
          }
        | undefined;
      if (!task || !canAccessTaskCollaboration(db, user, task)) {
        return notFound(res, 'Task not found or unauthorized');
      }
    }

    const rows = db
      .prepare(
        `SELECT tn.*, u.name AS author_name,
          tna.read_at, tna.acknowledged_at
         FROM task_notes tn
         JOIN users u ON u.id = tn.author_id
         LEFT JOIN task_note_acknowledgements tna ON tna.note_id = tn.id AND tna.user_id = ?
         LEFT JOIN tasks t ON t.id = tn.task_id
         WHERE tn.org_id = ?
           ${taskId ? 'AND tn.task_id = ?' : ''}
           AND (tn.visibility = 'SHARED' OR tn.author_id = ? OR tn.assigned_to_id = ?)
         ORDER BY tn.created_at DESC`
      )
      .all(
        ...(taskId
          ? [user.id, user.org_id, taskId, user.id, user.id]
          : [user.id, user.org_id, user.id, user.id])
      ) as Array<Record<string, unknown> & { mentions_json: string; requires_ack: number; read_at: string | null; acknowledged_at: string | null }>;

    const taskAccess = new Map<string, boolean>();
    const visibleRows = rows.filter((note) => {
      if (typeof note.task_id !== 'string') return true;
      const noteTaskId = note.task_id;
      if (!taskAccess.has(noteTaskId)) {
        const task = db
          .prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?')
          .get(noteTaskId, user.org_id) as
          | {
              id: string;
              org_id: string;
              creator_id: string;
              assignee_id: string | null;
              group_id: string | null;
              pending_transfer_from_id: string | null;
              pending_transfer_to_id: string | null;
              verifier_id: string | null;
              approver_id: string | null;
            }
          | undefined;
        taskAccess.set(noteTaskId, Boolean(task && canAccessTaskCollaboration(db, user, task)));
      }
      return taskAccess.get(noteTaskId) === true;
    });

    res.json({
      notes: visibleRows.map((n) => ({
        ...n,
        mentions: JSON.parse(n.mentions_json || '[]'),
        requires_ack: n.requires_ack === 1,
        is_read: Boolean(n.read_at),
        is_acknowledged: Boolean(n.acknowledged_at),
      })),
    });
  });

  router.post('/notes', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const {
      target_type,
      target_id,
      task_id,
      note_type,
      visibility,
      title,
      body,
      requires_ack,
      assigned_to_id,
      mentions,
    } = req.body as {
      target_type: NoteTargetType;
      target_id: string;
      task_id?: string | null;
      note_type: NoteType;
      visibility: 'SHARED' | 'PRIVATE';
      title: string;
      body: string;
      requires_ack?: boolean;
      assigned_to_id?: string | null;
      mentions?: string[];
    };

    if (!body?.trim()) {
      return badRequest(res, 'Note content is required');
    }

    if (task_id) {
      const relatedTask = db
        .prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?')
        .get(task_id, user.org_id) as
        | {
            id: string;
            org_id: string;
            visibility: string;
            creator_id: string;
            assignee_id: string | null;
            group_id: string | null;
            pending_transfer_from_id: string | null;
            pending_transfer_to_id: string | null;
            verifier_id: string | null;
            approver_id: string | null;
          }
        | undefined;
      if (!relatedTask || !canAccessTaskCollaboration(db, user, relatedTask)) {
        return notFound(res, 'Task not found or unauthorized');
      }
    }

    const resolvedTitle = title?.trim()
      ? title.trim()
      : body.trim().length > 60
      ? `${body.trim().slice(0, 57)}...`
      : body.trim();

    const noteId = `note_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const resolvedVis = note_type === 'PRIVATE' ? 'PRIVATE' : visibility || 'SHARED';

    db.transaction(() => {
      db.prepare(
        `INSERT INTO task_notes (
           id, org_id, target_type, target_id, task_id, author_id, note_type, visibility,
           title, body, requires_ack, assigned_to_id, mentions_json, current_version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(
        noteId,
        user.org_id,
        target_type || 'INDIVIDUAL_TASK',
        target_id || task_id || user.id,
        task_id || null,
        user.id,
        note_type || 'GENERAL',
        resolvedVis,
        resolvedTitle,
        body.trim(),
        requires_ack ? 1 : 0,
        assigned_to_id || null,
        JSON.stringify(mentions || []),
        now,
        now
      );

      db.prepare(
        `INSERT INTO task_note_versions (id, note_id, version_number, title, body, edited_by, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?)`
      ).run(`notev_${crypto.randomUUID()}`, noteId, resolvedTitle, body.trim(), user.id, now);

      // Author has automatically read their own note
      db.prepare(
        `INSERT INTO task_note_acknowledgements (id, note_id, user_id, read_at, acknowledged_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(`nack_${crypto.randomUUID()}`, noteId, user.id, now, now);

      const eventType = assigned_to_id
        ? BUILTIN_EVENTS.NOTE_ASSIGNED
        : mentions && mentions.length > 0
        ? BUILTIN_EVENTS.NOTE_MENTIONED
        : BUILTIN_EVENTS.NOTE_CREATED;

      publishSystemEvent(db, {
        orgId: user.org_id,
        eventType,
        entityType: 'NOTE',
        entityId: noteId,
        actorId: user.id,
        payload: {
          noteId,
          taskId: task_id || null,
          noteTitle: resolvedTitle,
          noteType: note_type || 'GENERAL',
          mentions: mentions || [],
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    respond(res, { id: noteId }, 201);
  });

  router.post('/notes/:id/ack', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO task_note_acknowledgements (id, note_id, user_id, read_at, acknowledged_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(note_id, user_id) DO UPDATE SET
         read_at = COALESCE(read_at, excluded.read_at),
         acknowledged_at = excluded.acknowledged_at`
    ).run(`nack_${crypto.randomUUID()}`, req.params.id, user.id, now, now);
    respond(res, { ok: true });
  });

  router.post('/tasks/:id/notes/read', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { noteIds } = req.body as { noteIds?: unknown };
    if (!Array.isArray(noteIds) || noteIds.length === 0 ||
        !noteIds.every((id) => typeof id === 'string' && id.length > 0) ||
        new Set(noteIds).size !== noteIds.length) {
      return badRequest(res, 'Provide a non-empty list of unique note IDs.');
    }

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          pending_transfer_from_id: string | null;
          pending_transfer_to_id: string | null;
          verifier_id: string | null;
          approver_id: string | null;
        }
      | undefined;
    if (!task || !canAccessTaskCollaboration(db, user, task)) {
      return notFound(res, 'Task not found or unauthorized');
    }

    const idsJson = JSON.stringify(noteIds);
    const visible = db.prepare(
      `SELECT COUNT(*) AS count FROM task_notes
       WHERE task_id = ? AND org_id = ? AND id IN (SELECT value FROM json_each(?))
         AND (visibility = 'SHARED' OR author_id = ? OR assigned_to_id = ?)`
    ).get(task.id, user.org_id, idsJson, user.id, user.id) as { count: number };
    if (visible.count !== noteIds.length) {
      return notFound(res, 'One or more notes were not found or are not accessible.');
    }

    const now = new Date().toISOString();
    const entries = noteIds.map((id) => ({ noteId: id, acknowledgementId: `nack_${crypto.randomUUID()}` }));
    db.prepare(
      `INSERT INTO task_note_acknowledgements (id, note_id, user_id, read_at)
       SELECT json_extract(value, '$.acknowledgementId'), json_extract(value, '$.noteId'), ?, ?
       FROM json_each(?) WHERE 1
       ON CONFLICT(note_id, user_id) DO UPDATE SET read_at = COALESCE(read_at, excluded.read_at)`
    ).run(user.id, now, JSON.stringify(entries));
    respond(res, { ok: true });
  });

  router.post('/notes/:id/read', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO task_note_acknowledgements (id, note_id, user_id, read_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(note_id, user_id) DO UPDATE SET
         read_at = COALESCE(read_at, excluded.read_at)`
    ).run(`nack_${crypto.randomUUID()}`, req.params.id, user.id, now);
    respond(res, { ok: true });
  });

  router.get('/tasks/:id/comments', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');

    const task = db
      .prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          task_type: 'INDIVIDUAL' | 'GROUP';
          visibility: string;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          pending_transfer_from_id: string | null;
          pending_transfer_to_id: string | null;
          verifier_id: string | null;
          approver_id: string | null;
        }
      | undefined;

    if (!task || !canAccessTaskCollaboration(db, user, task, false)) {
      return notFound(res, 'Task not found or unauthorized');
    }

    const isCreator = user.id === task.creator_id;
    const isGroupTask = task.task_type === 'GROUP' && Boolean(task.group_id);

    if (isGroupTask && task.group_id) {
      const isDirectParticipant =
        isCreator ||
        task.assignee_id === user.id ||
        task.verifier_id === user.id ||
        task.approver_id === user.id ||
        task.pending_transfer_from_id === user.id ||
        task.pending_transfer_to_id === user.id;
      const hasChatHistory = Boolean(
        db
          .prepare(
            `SELECT 1 FROM task_comments
             WHERE task_id = ? AND org_id = ? AND (author_id = ? OR recipient_id = ?)
             LIMIT 1`
          )
          .get(task.id, user.org_id, user.id, user.id)
      );
      const isGroupMember = Boolean(
        db
          .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
          .get(task.group_id, user.id)
      );
      if (!isDirectParticipant && !isGroupMember && !hasChatHistory) {
        return forbidden(res, 'Only group members or task participants can view this group task chat.');
      }
    }

    let rows: Array<Record<string, unknown> & { mentions_json: string }>;

    if (isGroupTask) {
      rows = db
        .prepare(
          `SELECT c.*,
                  au.name AS author_name, au.user_code AS author_user_code,
                  ru.name AS recipient_name, ru.user_code AS recipient_user_code
           FROM task_comments c
           JOIN users au ON au.id = c.author_id
           LEFT JOIN users ru ON ru.id = c.recipient_id
           WHERE c.task_id = ? AND c.org_id = ?
           ORDER BY c.created_at ASC`
        )
        .all(task.id, user.org_id) as Array<Record<string, unknown> & { mentions_json: string }>;
    } else {
      rows = db
        .prepare(
          `SELECT c.*,
                  au.name AS author_name, au.user_code AS author_user_code,
                  ru.name AS recipient_name, ru.user_code AS recipient_user_code
           FROM task_comments c
           JOIN users au ON au.id = c.author_id
           LEFT JOIN users ru ON ru.id = c.recipient_id
           WHERE c.task_id = ? AND c.org_id = ?
             AND (c.author_id = ? OR c.recipient_id = ? OR (c.author_id = ? AND c.recipient_id IS NULL))
           ORDER BY c.created_at ASC`
        )
        .all(task.id, user.org_id, user.id, user.id, task.creator_id) as Array<
        Record<string, unknown> & { mentions_json: string }
      >;
    }

    // Build participant list (group members + creator for group tasks; individual counterparty for individual tasks)
    const participants: Array<{ id: string; name: string; user_code: string }> = [];
    const seen = new Set<string>();
    const addParticipantById = (uid: string | null | undefined) => {
      if (!uid || uid === user.id || seen.has(uid)) return;
      const uRow = db
        .prepare('SELECT id, name, user_code FROM users WHERE id = ? AND org_id = ?')
        .get(uid, user.org_id) as { id: string; name: string; user_code: string } | undefined;
      if (uRow) {
        seen.add(uRow.id);
        participants.push(uRow);
      }
    };

    let groupName: string | null = null;
    if (isGroupTask && task.group_id) {
      const grp = db
        .prepare('SELECT name FROM groups WHERE id = ? AND org_id = ?')
        .get(task.group_id, user.org_id) as { name: string } | undefined;
      groupName = grp?.name ?? null;
      addParticipantById(task.creator_id);
      const gMembers = db
        .prepare('SELECT user_id FROM group_members WHERE group_id = ?')
        .all(task.group_id) as Array<{ user_id: string }>;
      for (const gm of gMembers) {
        addParticipantById(gm.user_id);
      }
    } else if (isCreator) {
      addParticipantById(task.assignee_id);
      for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i] as { author_id?: string; recipient_id?: string | null };
        if (r.author_id && r.author_id !== task.creator_id) addParticipantById(r.author_id);
        if (r.recipient_id && r.recipient_id !== task.creator_id) addParticipantById(r.recipient_id);
      }
    } else {
      addParticipantById(task.creator_id);
    }

    res.json({
      comments: rows.map((r) => ({ ...r, mentions: JSON.parse(r.mentions_json || '[]') })),
      participants,
      chat_mode: isGroupTask ? 'GROUP' : 'INDIVIDUAL',
      group_id: isGroupTask ? task.group_id : null,
      group_name: groupName,
    });
  });

  router.post('/tasks/:id/comments', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { body, parent_comment_id, mentions, recipient_id } = req.body as {
      body?: string;
      parent_comment_id?: string | null;
      mentions?: string[];
      recipient_id?: string | null;
    };

    const cleanBody = String(body || '').trim();
    if (!cleanBody) return badRequest(res, 'Message cannot be empty.');
    if (cleanBody.length > 2000) {
      return badRequest(res, 'Message cannot exceed 2000 characters.');
    }

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          title: string;
          org_id: string;
          task_type: 'INDIVIDUAL' | 'GROUP';
          visibility: string;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          pending_transfer_from_id: string | null;
          pending_transfer_to_id: string | null;
          verifier_id: string | null;
          approver_id: string | null;
        }
      | undefined;
    if (!task || !canAccessTaskCollaboration(db, user, task, false)) {
      return notFound(res, 'Task not found or unauthorized');
    }

    const isGroupTask = task.task_type === 'GROUP' && Boolean(task.group_id);

    if (isGroupTask && task.group_id) {
      const isDirectParticipant =
        user.id === task.creator_id ||
        task.assignee_id === user.id ||
        task.verifier_id === user.id ||
        task.approver_id === user.id ||
        task.pending_transfer_from_id === user.id ||
        task.pending_transfer_to_id === user.id;
      const hasChatHistory = Boolean(
        db
          .prepare(
            `SELECT 1 FROM task_comments
             WHERE task_id = ? AND org_id = ? AND (author_id = ? OR recipient_id = ?)
             LIMIT 1`
          )
          .get(task.id, user.org_id, user.id, user.id)
      );
      const isGroupMember = Boolean(
        db
          .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
          .get(task.group_id, user.id)
      );
      if (!isDirectParticipant && !isGroupMember && !hasChatHistory) {
        return forbidden(res, 'Only group members or task participants can send messages in this group task chat.');
      }
    }

    let resolvedRecipientId: string | null = null;
    if (isGroupTask) {
      // Group tasks always post to the shared group task chat (visible to all group members + creator)
      resolvedRecipientId = null;
    } else if (user.id !== task.creator_id) {
      // Individual task: non-creator writers always send directly to the individual task creator
      resolvedRecipientId = task.creator_id;
    } else {
      // Individual task: creator replies directly to selected participant, current assignee, or latest writer
      if (recipient_id && String(recipient_id).trim() && String(recipient_id).trim() !== user.id) {
        const target = db
          .prepare('SELECT id FROM users WHERE id = ? AND org_id = ?')
          .get(String(recipient_id).trim(), user.org_id) as { id: string } | undefined;
        if (!target) {
          return notFound(res, 'Selected recipient was not found in your organization.');
        }
        resolvedRecipientId = target.id;
      } else if (task.assignee_id && task.assignee_id !== user.id) {
        resolvedRecipientId = task.assignee_id;
      } else {
        const lastWriter = db
          .prepare(
            `SELECT author_id FROM task_comments
             WHERE task_id = ? AND org_id = ? AND author_id != ?
             ORDER BY created_at DESC LIMIT 1`
          )
          .get(task.id, user.org_id, user.id) as { author_id: string } | undefined;
        resolvedRecipientId = lastWriter?.author_id ?? null;
      }
    }

    const cid = `cmt_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO task_comments (id, task_id, org_id, author_id, recipient_id, parent_comment_id, body, mentions_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      cid,
      task.id,
      user.org_id,
      user.id,
      resolvedRecipientId,
      parent_comment_id || null,
      cleanBody,
      JSON.stringify(mentions || []),
      now
    );

    const recipientRow = resolvedRecipientId
      ? (db
          .prepare('SELECT name, user_code FROM users WHERE id = ?')
          .get(resolvedRecipientId) as { name: string; user_code: string } | undefined)
      : undefined;

    publishSystemEvent(db, {
      orgId: user.org_id,
      eventType: isGroupTask
        ? BUILTIN_EVENTS.COMMENT_ADDED
        : resolvedRecipientId
        ? BUILTIN_EVENTS.MESSAGE_RECEIVED
        : parent_comment_id
        ? BUILTIN_EVENTS.COMMENT_REPLIED
        : BUILTIN_EVENTS.COMMENT_ADDED,
      entityType: 'TASK',
      entityId: task.id,
      actorId: user.id,
      payload: {
        taskId: task.id,
        taskTitle: task.title,
        groupId: isGroupTask ? task.group_id : null,
        recipientId: resolvedRecipientId,
        targetUserId: resolvedRecipientId,
        preview: cleanBody.slice(0, 90),
        mentions: mentions || [],
      },
    });
    processOutboxEvents(db, broadcaster);

    const createdComment = {
      id: cid,
      task_id: task.id,
      author_id: user.id,
      author_name: user.name,
      author_user_code: user.user_code,
      recipient_id: resolvedRecipientId,
      recipient_name: recipientRow?.name ?? null,
      recipient_user_code: recipientRow?.user_code ?? null,
      parent_comment_id: parent_comment_id || null,
      body: cleanBody,
      mentions: mentions || [],
      created_at: now,
    };

    if (broadcaster) {
      if (isGroupTask && task.group_id) {
        const gMembers = db
          .prepare('SELECT user_id FROM group_members WHERE group_id = ?')
          .all(task.group_id) as Array<{ user_id: string }>;
        const targetSet = new Set<string>([user.id, task.creator_id]);
        if (task.assignee_id) targetSet.add(task.assignee_id);
        for (const gm of gMembers) targetSet.add(gm.user_id);
        broadcaster(Array.from(targetSet), 'task:message', { taskId: task.id, comment: createdComment });
      } else {
        const targets = resolvedRecipientId ? [user.id, resolvedRecipientId] : [user.id];
        broadcaster(targets, 'task:message', { taskId: task.id, comment: createdComment });
      }
    }

    res.status(201).json({
      id: cid,
      comment: createdComment,
      chat_mode: isGroupTask ? 'GROUP' : 'INDIVIDUAL',
    });
  });
}

