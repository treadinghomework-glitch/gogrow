import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';
import { withAuth, notFound } from './requestHandlers.ts';

export function registerActivityRoutes(router: Router, context: ApiContext): void {
  const { db, canAccessTaskCollaboration } = context;

  router.get('/activity-feed', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const taskId = req.query.taskId as string | undefined;
    const rows = db
      .prepare(
        `SELECT taf.*, u.name AS actor_name, u.user_code AS actor_user_code
         FROM task_activity_feed taf
         LEFT JOIN users u ON u.id = taf.actor_id
         LEFT JOIN tasks t ON t.id = taf.task_id
         WHERE taf.org_id = ?
           ${taskId ? 'AND taf.task_id = ?' : ''}
           AND NOT EXISTS (
             SELECT 1 FROM task_notes n
             WHERE n.id = json_extract(CASE WHEN json_valid(taf.details_json) THEN taf.details_json ELSE '{}' END, '$.noteId')
               AND n.visibility = 'PRIVATE' AND n.author_id != ? AND COALESCE(n.assigned_to_id, '') != ?
           )
           AND (
             taf.visibility != 'PRIVATE'
             OR t.creator_id = ?
             OR t.assignee_id = ?
             OR t.verifier_id = ?
             OR t.approver_id = ?
             OR taf.actor_id = ?
             OR EXISTS (
               SELECT 1 FROM task_transfer_path tp
               WHERE tp.task_id = t.id AND (tp.from_user_id = ? OR tp.to_user_id = ?)
             )
           )
         ORDER BY taf.created_at DESC LIMIT 80`
      )
      .all(
        ...(taskId
          ? [user.org_id, taskId, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id]
          : [user.org_id, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id])
      ) as Array<Record<string, unknown> & { details_json: string }>;

    const collaborationEventTypes = new Set<string>([
      BUILTIN_EVENTS.NOTE_CREATED,
      BUILTIN_EVENTS.NOTE_UPDATED,
      BUILTIN_EVENTS.NOTE_ASSIGNED,
      BUILTIN_EVENTS.NOTE_MENTIONED,
      BUILTIN_EVENTS.COMMENT_ADDED,
      BUILTIN_EVENTS.COMMENT_REPLIED,
      BUILTIN_EVENTS.MESSAGE_RECEIVED,
    ]);
    const collaborationAccess = new Map<string, boolean>();
    const visibleRows = rows.filter((row) => {
      if (!collaborationEventTypes.has(String(row.event_type))) return true;
      if (row.actor_id === user.id) return true;
      if (typeof row.task_id !== 'string') return false;

      const taskId = row.task_id;
      if (!collaborationAccess.has(taskId)) {
        const task = db
          .prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?')
          .get(taskId, user.org_id) as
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
        collaborationAccess.set(
          taskId,
          Boolean(task && canAccessTaskCollaboration(db, user, task))
        );
      }
      return collaborationAccess.get(taskId) === true;
    });

    res.json({
      feed: visibleRows.map((r) => ({ ...r, details: JSON.parse(r.details_json || '{}') })),
    });
  });
}

