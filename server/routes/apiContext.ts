import type Database from 'better-sqlite3';
import crypto from 'crypto';
import { withAuth } from './requestHandlers.ts';
import { BUILTIN_EVENTS, type NotificationActionType } from '../../src/shared/types.ts';
import type { RealtimeBroadcaster } from '../engine/notificationEngine.ts';

function hashProfilePassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyProfilePassword(password: string, storedHash: string | null): boolean {
  if (!storedHash) return false;
  const [algorithm, salt, expectedHex] = storedHash.split('$');
  if (algorithm !== 'scrypt' || !salt || !expectedHex || !/^[a-f0-9]{128}$/i.test(expectedHex)) {
    return false;
  }
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function getCompletionDeadlineOnAcceptance(task: {
  completion_duration_minutes: number | null;
  completion_deadline: string | null;
}, acceptedAt: string): string | null {
  return task.completion_duration_minutes !== null
    ? new Date(Date.parse(acceptedAt) + task.completion_duration_minutes * 60_000).toISOString()
    : task.completion_deadline;
}

function toLoginProfile(row: {
  id: string;
  user_code: string | null;
  mobile_id: string;
  org_id: string;
  name: string;
  email: string;
  role: 'LEADER' | 'MEMBER' | 'VERIFIER';
  avatar_initials: string;
  points_balance: number;
  skills_json: string;
}) {
  return {
    id: row.id,
    user_code: row.user_code || row.id,
    mobile_id: row.mobile_id || '',
    org_id: row.org_id,
    name: row.name,
    email: row.email,
    role: row.role,
    avatar_initials: row.avatar_initials,
    points_balance: row.points_balance,
    skills: JSON.parse(row.skills_json || '[]'),
  };
}

function canViewTask(db: Database.Database, user: { id: string; org_id: string; role: string }, task: {
  id: string;
  org_id: string;
  visibility: string;
  creator_id: string;
  assignee_id: string | null;
  group_id: string | null;
  pending_transfer_from_id?: string | null;
  pending_transfer_to_id?: string | null;
  verifier_id: string | null;
  approver_id: string | null;
}): boolean {
  if (task.org_id !== user.org_id) return false;
  if (task.visibility === 'ORG_MARKETPLACE') return true;
  if (
    task.creator_id === user.id ||
    task.assignee_id === user.id ||
    task.pending_transfer_to_id === user.id ||
    task.pending_transfer_from_id === user.id ||
    task.verifier_id === user.id ||
    task.approver_id === user.id
  ) {
    return true;
  }
  if (task.group_id) {
    const member = db
      .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
      .get(task.group_id, user.id);
    if (member) return true;
  }
  const inPath = db
    .prepare('SELECT 1 FROM task_transfer_path WHERE task_id = ? AND (from_user_id = ? OR to_user_id = ?)')
    .get(task.id, user.id, user.id);
  if (inPath) return true;
  const follower = db
    .prepare('SELECT 1 FROM task_followers WHERE task_id = ? AND user_id = ?')
    .get(task.id, user.id);
  if (follower) return true;
  // Private tasks remain invisible unless directly involved
  return false;
}

function canAccessTaskCollaboration(
  db: Database.Database,
  user: { id: string; org_id: string },
  task: {
    id: string;
    org_id: string;
    creator_id: string;
    assignee_id: string | null;
    group_id: string | null;
    pending_transfer_from_id?: string | null;
    pending_transfer_to_id?: string | null;
    verifier_id: string | null;
    approver_id: string | null;
  },
  includeTaskNotes = true,
  knownGroupIds?: ReadonlySet<string>
): boolean {
  if (task.org_id !== user.org_id) return false;
  if (
    task.creator_id === user.id ||
    task.assignee_id === user.id ||
    task.pending_transfer_from_id === user.id ||
    task.pending_transfer_to_id === user.id ||
    task.verifier_id === user.id ||
    task.approver_id === user.id
  ) {
    return true;
  }

  if (task.group_id && knownGroupIds?.has(task.group_id)) return true;

  const participation = db
    .prepare(
      `SELECT 1
       WHERE (? IS NOT NULL AND EXISTS (
         SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?
       ))
       OR EXISTS (
         SELECT 1 FROM task_transfer_path
         WHERE task_id = ? AND (from_user_id = ? OR to_user_id = ?)
       )
       OR EXISTS (
         SELECT 1 FROM task_comments
         WHERE task_id = ? AND org_id = ? AND (author_id = ? OR recipient_id = ?)
       )
       OR (? = 1 AND EXISTS (
         SELECT 1 FROM task_notes
         WHERE task_id = ? AND org_id = ? AND (author_id = ? OR assigned_to_id = ?)
       ))`
    )
    .get(
      task.group_id,
      task.group_id,
      user.id,
      task.id,
      user.id,
      user.id,
      task.id,
      user.org_id,
      user.id,
      user.id,
      includeTaskNotes ? 1 : 0,
      task.id,
      user.org_id,
      user.id,
      user.id
    );
  return Boolean(participation);
}

function appendTransferPathStep(
  db: Database.Database,
  params: {
    taskId: string;
    orgId: string;
    actionType:
      | 'CREATED'
      | 'ACCEPTED'
      | 'TRANSFER_REQUESTED'
      | 'TRANSFER_ACCEPTED'
      | 'TRANSFER_DECLINED'
      | 'TRANSFER_CANCELLED'
      | 'COMPLETED';
    fromUserId: string | null;
    toUserId: string | null;
    note?: string | null;
    createdAt?: string;
  }
): void {
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(step_index), 0) AS max_idx FROM task_transfer_path WHERE task_id = ?')
    .get(params.taskId) as { max_idx: number };
  const nextIndex = (maxRow?.max_idx ?? 0) + 1;
  db.prepare(
    `INSERT INTO task_transfer_path (id, task_id, org_id, step_index, action_type, from_user_id, to_user_id, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `tp_${crypto.randomUUID()}`,
    params.taskId,
    params.orgId,
    nextIndex,
    params.actionType,
    params.fromUserId,
    params.toUserId,
    params.note || null,
    params.createdAt || new Date().toISOString()
  );
}

export function createApiContext(db: Database.Database, broadcaster?: RealtimeBroadcaster) {
  const broadcastGroupTaskSync = (taskId: string, reason: string) => {
    if (!broadcaster) return;
    const task = db.prepare(`SELECT task_type, group_id, creator_id, assignee_id FROM tasks WHERE id = ?`)
      .get(taskId) as { task_type: string; group_id: string | null; creator_id: string; assignee_id: string | null } | undefined;
    if (!task || task.task_type !== 'GROUP') return;
    const members = task.group_id
      ? db.prepare('SELECT user_id FROM group_members WHERE group_id = ?').all(task.group_id) as Array<{ user_id: string }>
      : [];
    const targets = new Set([task.creator_id, ...members.map((member) => member.user_id)]);
    if (task.assignee_id) targets.add(task.assignee_id);
    broadcaster([...targets], 'workspace:sync', { taskId, reason });
  };

  type ActiveUserRow = NonNullable<ReturnType<typeof withAuth>>;

  const loadBootstrapData = (activeUser: ActiveUserRow, includeCounters = true) => {
    const allUsers = db
      .prepare(
        `SELECT u.id, u.user_code, u.mobile_id, u.org_id, o.name AS org_name, u.name, u.email, u.role, u.avatar_initials, u.points_balance, u.skills_json
         FROM users u JOIN organizations o ON o.id = u.org_id ORDER BY u.org_id ASC, u.created_at ASC`
      )
      .all() as Array<{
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
    }>;

    const counters = includeCounters ? db
      .prepare('SELECT * FROM user_unread_counters WHERE user_id = ?')
      .get(activeUser.id) : undefined;

    const org = db
      .prepare('SELECT * FROM organizations WHERE id = ?')
      .get(activeUser.org_id) as {
      id: string;
      name: string;
      mandatory_alerts_json: string;
      decay_threshold_pct: number;
    };

    return {
      activeUser: {
        ...activeUser,
        org_name: org?.name,
        skills: JSON.parse(activeUser.skills_json || '[]'),
      },
      allUsers: allUsers.map((u) => ({
        ...u,
        skills: JSON.parse(u.skills_json || '[]'),
      })),
      counters,
      organization: {
        ...org,
        mandatory_alerts: JSON.parse(org?.mandatory_alerts_json || '[]'),
      },
    };
  };

  const loadGroupsForUser = (user: ActiveUserRow) => {
    const groups = db
      .prepare(
        `SELECT g.*, u.name AS leader_name, u.user_code AS leader_user_code
         FROM groups g JOIN users u ON u.id = g.leader_id
         WHERE g.org_id = ?
           AND EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = g.id AND gm.user_id = ?)
         ORDER BY g.created_at DESC`
      )
      .all(user.org_id, user.id) as Array<{
      id: string;
      org_id: string;
      name: string;
      description: string;
      leader_id: string;
      leader_name: string;
      leader_user_code: string;
    }>;

    if (groups.length === 0) return [];

    const groupIds = groups.map((g) => g.id);
    const placeholders = groupIds.map(() => '?').join(',');

    const allMembers = db
      .prepare(
        `SELECT gm.group_id, gm.user_id, u.user_code, u.mobile_id, u.email, u.name, gm.role, u.avatar_initials
         FROM group_members gm JOIN users u ON u.id = gm.user_id
         WHERE gm.group_id IN (${placeholders})
         ORDER BY gm.joined_at ASC, gm.rowid ASC`
      )
      .all(...groupIds) as Array<Record<string, unknown> & { group_id: string }>;

    const membersByGroup = new Map<string, Array<Record<string, unknown>>>();
    for (const m of allMembers) {
      const { group_id: gid, ...member } = m;
      const list = membersByGroup.get(gid);
      if (list) list.push(member);
      else membersByGroup.set(gid, [member]);
    }

    const taskCountRows = db
      .prepare(
        `SELECT group_id, COUNT(*) AS cnt FROM tasks
         WHERE group_id IN (${placeholders}) AND status NOT IN ('COMPLETED','CANCELLED','ARCHIVED')
         GROUP BY group_id`
      )
      .all(...groupIds) as Array<{ group_id: string; cnt: number }>;
    const taskCountByGroup = new Map(taskCountRows.map((r) => [r.group_id, r.cnt]));

    const alertCountRows = db
      .prepare(
        `SELECT n.group_id, COUNT(*) AS cnt FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.user_id = ? AND n.group_id IN (${placeholders}) AND nr.is_read = 0 AND nr.is_archived = 0
         GROUP BY n.group_id`
      )
      .all(user.id, ...groupIds) as Array<{ group_id: string; cnt: number }>;
    const alertCountByGroup = new Map(alertCountRows.map((r) => [r.group_id, r.cnt]));

    return groups.map((g) => ({
      ...g,
      members: membersByGroup.get(g.id) || [],
      active_task_count: taskCountByGroup.get(g.id) ?? 0,
      unread_alert_count: alertCountByGroup.get(g.id) ?? 0,
    }));
  };

  const loadVisibleTasksForUser = (user: ActiveUserRow, includeActivity = true) => {
    const userGroupIds = (
      db.prepare('SELECT group_id FROM group_members WHERE user_id = ?')
        .all(user.id) as Array<{ group_id: string }>
    ).map((row) => row.group_id);
    const followedTaskIds = (
      db.prepare('SELECT task_id FROM task_followers WHERE user_id = ?')
        .all(user.id) as Array<{ task_id: string }>
    ).map((row) => row.task_id);
    const pathTaskIds = (
      db.prepare(
        `SELECT task_id FROM task_transfer_path WHERE org_id = ? AND from_user_id = ?
         UNION
         SELECT task_id FROM task_transfer_path WHERE org_id = ? AND to_user_id = ?`
      ).all(user.org_id, user.id, user.org_id, user.id) as Array<{ task_id: string }>
    ).map((row) => row.task_id);

    const rows = db
      .prepare(
        `SELECT t.*,
                c.name AS creator_name, c.user_code AS creator_user_code, c.mobile_id AS creator_mobile_id, c.email AS creator_email,
                a.name AS assignee_name, a.user_code AS assignee_user_code, a.mobile_id AS assignee_mobile_id, a.email AS assignee_email,
                ptf.name AS pending_transfer_from_name, ptf.user_code AS pending_transfer_from_user_code,
                ptt.name AS pending_transfer_to_name, ptt.user_code AS pending_transfer_to_user_code,
                cb.name AS completed_by_name, cb.user_code AS completed_by_user_code,
                g.name AS group_name
         FROM tasks t
         JOIN users c ON c.id = t.creator_id
         LEFT JOIN users a ON a.id = t.assignee_id
         LEFT JOIN users ptf ON ptf.id = t.pending_transfer_from_id
         LEFT JOIN users ptt ON ptt.id = t.pending_transfer_to_id
         LEFT JOIN users cb ON cb.id = t.completed_by_id
         LEFT JOIN groups g ON g.id = t.group_id
         WHERE t.org_id = ?
           AND (
             t.visibility = 'ORG_MARKETPLACE'
             OR t.creator_id = ? OR t.assignee_id = ?
             OR t.pending_transfer_to_id = ? OR t.pending_transfer_from_id = ?
             OR t.verifier_id = ? OR t.approver_id = ?
             OR t.group_id IN (SELECT value FROM json_each(?))
             OR t.id IN (SELECT value FROM json_each(?))
             OR t.id IN (SELECT value FROM json_each(?))
           )
         ORDER BY t.created_at DESC`
      )
      .all(
        user.org_id,
        user.id, user.id, user.id, user.id, user.id, user.id,
        JSON.stringify(userGroupIds), JSON.stringify(pathTaskIds), JSON.stringify(followedTaskIds)
      ) as Array<Record<string, unknown> & {
        id: string;
        org_id: string;
        visibility: string;
        creator_id: string;
        assignee_id: string | null;
        group_id: string | null;
        pending_transfer_from_id: string | null;
        pending_transfer_to_id: string | null;
        base_points: number;
        current_points: number;
        decay_rate_per_min: number;
        decay_floor_points: number;
        points_decay_started_at: string | null;
        created_at: string;
        verifier_id: string | null;
        approver_id: string | null;
        custom_reminders_json: string;
        requires_approval: number;
        requires_verification: number;
        ai_recommended: number;
        is_fixed_assignment?: number;
      }>;

    if (rows.length === 0) return [];

    const taskIdsJson = JSON.stringify(rows.map((t) => t.id));

    const allSteps = db
      .prepare(
        `SELECT ts.*, u.name AS assignee_name FROM task_steps ts
         LEFT JOIN users u ON u.id = ts.assignee_id
         WHERE ts.task_id IN (SELECT value FROM json_each(?))
         ORDER BY ts.step_order ASC`
      )
      .all(taskIdsJson) as Array<Record<string, unknown> & { task_id: string }>;
    const stepsByTask = new Map<string, Array<Record<string, unknown>>>();
    for (const s of allSteps) {
      const list = stepsByTask.get(s.task_id);
      if (list) list.push(s);
      else stepsByTask.set(s.task_id, [s]);
    }

    const allSubtasks = db
      .prepare(
        `SELECT * FROM task_subtasks WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY created_at ASC`
      )
      .all(taskIdsJson) as Array<Record<string, unknown> & { task_id: string }>;
    const subtasksByTask = new Map<string, Array<Record<string, unknown>>>();
    for (const st of allSubtasks) {
      const list = subtasksByTask.get(st.task_id);
      if (list) list.push(st);
      else subtasksByTask.set(st.task_id, [st]);
    }

    const allPaths = db
      .prepare(
        `SELECT tp.*,
                fu.name AS from_user_name, fu.user_code AS from_user_code,
                tu.name AS to_user_name, tu.user_code AS to_user_code
         FROM task_transfer_path tp
         LEFT JOIN users fu ON fu.id = tp.from_user_id
         LEFT JOIN users tu ON tu.id = tp.to_user_id
         WHERE tp.task_id IN (SELECT value FROM json_each(?))
         ORDER BY tp.step_index ASC`
      )
      .all(taskIdsJson) as Array<Record<string, unknown> & { task_id: string }>;
    const pathsByTask = new Map<string, Array<Record<string, unknown>>>();
    for (const p of allPaths) {
      const list = pathsByTask.get(p.task_id);
      if (list) list.push(p);
      else pathsByTask.set(p.task_id, [p]);
    }

    const allModifyRequests = db
      .prepare(
        `SELECT mr.*,
                ru.name AS requester_name, ru.user_code AS requester_user_code,
                pu.name AS proposed_assignee_name, pu.user_code AS proposed_assignee_user_code,
                rsu.name AS responded_by_name
         FROM task_modify_requests mr
         JOIN users ru ON ru.id = mr.requester_id
         LEFT JOIN users pu ON pu.id = mr.proposed_assignee_id
         LEFT JOIN users rsu ON rsu.id = mr.responded_by
         WHERE mr.task_id IN (SELECT value FROM json_each(?))
         ORDER BY mr.created_at DESC`
      )
      .all(taskIdsJson) as Array<Record<string, unknown> & { task_id: string }>;
    const modifyRequestsByTask = new Map<string, Array<Record<string, unknown>>>();
    for (const mr of allModifyRequests) {
      const list = modifyRequestsByTask.get(mr.task_id);
      if (list) list.push(mr);
      else modifyRequestsByTask.set(mr.task_id, [mr]);
    }

    const unreadNoteRows = db
      .prepare(
        `SELECT tn.task_id, COUNT(*) AS cnt FROM task_notes tn
         LEFT JOIN task_note_acknowledgements tna ON tna.note_id = tn.id AND tna.user_id = ?
         WHERE tn.task_id IN (SELECT value FROM json_each(?))
           AND (tn.visibility = 'SHARED' OR tn.author_id = ? OR tn.assigned_to_id = ?)
           AND tna.read_at IS NULL
         GROUP BY tn.task_id`
      )
      .all(user.id, taskIdsJson, user.id, user.id) as Array<{ task_id: string; cnt: number }>;
    const unreadNotesByTask = new Map(unreadNoteRows.map((r) => [r.task_id, r.cnt]));

    const alertRows = db
      .prepare(
        `SELECT n.task_id,
          COUNT(CASE WHEN nr.is_read = 0 AND nr.is_archived = 0 THEN 1 END) AS unread_cnt,
          COUNT(CASE WHEN nr.persistent_warning = 1 AND nr.is_acknowledged = 0 AND nr.is_archived = 0 THEN 1 END) AS crit_cnt
         FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.user_id = ? AND n.task_id IN (SELECT value FROM json_each(?))
         GROUP BY n.task_id`
      )
      .all(user.id, taskIdsJson) as Array<{ task_id: string; unread_cnt: number; crit_cnt: number }>;
    const alertsByTask = new Map(alertRows.map((r) => [r.task_id, r]));

    const activityRows = includeActivity ? db
      .prepare(
        `SELECT taf.*, u.name AS actor_name, u.user_code AS actor_user_code
         FROM task_activity_feed taf
         LEFT JOIN users u ON u.id = taf.actor_id
         WHERE taf.task_id IN (SELECT value FROM json_each(?))
           AND NOT EXISTS (
             SELECT 1 FROM task_notes n
             WHERE n.id = json_extract(CASE WHEN json_valid(taf.details_json) THEN taf.details_json ELSE '{}' END, '$.noteId')
               AND n.visibility = 'PRIVATE' AND n.author_id != ? AND COALESCE(n.assigned_to_id, '') != ?
           )
         ORDER BY taf.created_at ASC`
      )
      .all(taskIdsJson, user.id, user.id) as Array<
      Record<string, unknown> & { task_id: string; details_json?: string; event_type: string }
    > : [];
    const activityByTask = new Map<string, Array<Record<string, unknown>>>();
    const tasksById = new Map(rows.map((task) => [task.id, task]));
    const noteAccessByTask = new Map<string, boolean>();
    const userGroupIdSet = new Set(userGroupIds);
    for (const a of activityRows) {
      if (['NOTE_CREATED', 'NOTE_UPDATED', 'NOTE_ASSIGNED', 'NOTE_MENTIONED'].includes(a.event_type)) {
        if (!noteAccessByTask.has(a.task_id)) {
          const task = tasksById.get(a.task_id);
          noteAccessByTask.set(a.task_id, Boolean(task && canAccessTaskCollaboration(db, user, task, true, userGroupIdSet)));
        }
        if (!noteAccessByTask.get(a.task_id)) continue;
      }
      let parsedDetails: Record<string, unknown> = {};
      try {
        parsedDetails = JSON.parse(String(a.details_json || '{}'));
      } catch {
        parsedDetails = {};
      }
      const item = { ...a, details: parsedDetails };
      const list = activityByTask.get(a.task_id);
      if (list) list.push(item);
      else activityByTask.set(a.task_id, [item]);
    }

    return rows.map((t) => {
      const alertInfo = alertsByTask.get(t.id);
      return {
        ...t,
        custom_reminders: JSON.parse(t.custom_reminders_json || '[]'),
        requires_approval: t.requires_approval === 1,
        requires_verification: t.requires_verification === 1,
        ai_recommended: t.ai_recommended === 1,
        is_fixed_assignment: Number(t.is_fixed_assignment ?? 0) === 1,
        steps: stepsByTask.get(t.id) || [],
        subtasks: subtasksByTask.get(t.id) || [],
        transfer_path: pathsByTask.get(t.id) || [],
        modify_requests: modifyRequestsByTask.get(t.id) || [],
        activity_log: activityByTask.get(t.id) || [],
        unread_note_count: unreadNotesByTask.get(t.id) ?? 0,
        has_unread_alert: (alertInfo?.unread_cnt ?? 0) > 0,
        has_critical_alert: (alertInfo?.crit_cnt ?? 0) > 0,
      };
    });
  };

  const loadNotificationsForUser = (
    user: ActiveUserRow,
    filters: {
      category?: string;
      priority?: string;
      search?: string;
      creatorId?: string;
      groupId?: string;
      taskId?: string;
      includeArchived?: string;
    } = {}
  ) => {
    const { category, priority, search, creatorId, groupId, taskId, includeArchived } = filters;
    const rows = db
      .prepare(
        `SELECT
          nr.id AS recipient_id,
          nr.notification_id,
          nr.org_id,
          n.event_type,
          n.category,
          n.priority,
          n.title,
          n.body,
          n.entity_type,
          n.entity_id,
          n.task_id,
          n.group_id,
          n.creator_id,
          u.name AS creator_name,
          nr.lifecycle_state,
          nr.is_read,
          nr.is_acknowledged,
          nr.is_archived,
          nr.is_dismissed,
          nr.blink_active,
          nr.persistent_warning,
          nr.snoozed_until,
          n.available_actions_json,
          n.action_payload_json,
          n.created_at,
          nr.delivered_at,
          nr.read_at,
          nr.acknowledged_at,
          nr.actioned_at
         FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         LEFT JOIN users u ON u.id = n.creator_id
         WHERE nr.user_id = ? AND nr.org_id = ?
           AND nr.is_dismissed = 0
           ${includeArchived === 'true' ? '' : 'AND nr.is_archived = 0'}
         ORDER BY n.created_at DESC LIMIT 200`
      )
      .all(user.id, user.org_id) as Array<Record<string, unknown> & {
        category: string;
        priority: string;
        title: string;
        body: string;
        creator_id: string | null;
        group_id: string | null;
        task_id: string | null;
        is_read: number;
        is_acknowledged: number;
        is_archived: number;
        is_dismissed: number;
        blink_active: number;
        persistent_warning: number;
        available_actions_json: string;
        action_payload_json: string;
      }>;

    const notifications = rows
      .filter((r) => {
        if (category && category !== 'ALL') {
          if (category === 'UNREAD') {
            if (r.is_read === 1) return false;
          } else if (r.category !== category) {
            return false;
          }
        }
        if (priority && priority !== 'ALL' && r.priority !== priority) return false;
        if (creatorId && r.creator_id !== creatorId) return false;
        if (groupId && r.group_id !== groupId) return false;
        if (taskId && r.task_id !== taskId) return false;
        if (search) {
          const q = search.toLowerCase();
          if (
            !r.title.toLowerCase().includes(q) &&
            !r.body.toLowerCase().includes(q) &&
            !String(r.category).toLowerCase().includes(q)
          ) {
            return false;
          }
        }
        return true;
      })
      .map((r) => {
        const actions = (JSON.parse(r.available_actions_json || '[]') as NotificationActionType[])
          .filter((action) => !['ACCEPT_TASK', 'DECLINE_TASK'].includes(action));
        const isTaskReview = r.task_id && (
          r.event_type === BUILTIN_EVENTS.TASK_SUBMITTED || r.event_type === BUILTIN_EVENTS.APPROVAL_REQUESTED
        );
        return {
          ...r,
          is_read: r.is_read === 1,
          is_acknowledged: r.is_acknowledged === 1,
          is_archived: r.is_archived === 1,
          is_dismissed: r.is_dismissed === 1,
          blink_active: r.blink_active === 1,
          persistent_warning: r.persistent_warning === 1,
          available_actions: isTaskReview && r.creator_id !== user.id
            ? actions.filter((action) => !['REVIEW_SUBMISSION', 'APPROVE_TASK', 'REJECT_TASK'].includes(action))
            : actions,
          action_payload: JSON.parse(r.action_payload_json || '{}'),
        };
      });

    const counters = db
      .prepare('SELECT * FROM user_unread_counters WHERE user_id = ?')
      .get(user.id);

    return { notifications, counters };
  };

  const loadPreferencesForUser = (user: ActiveUserRow) => {
    const pref = db
      .prepare('SELECT * FROM notification_preferences WHERE user_id = ?')
      .get(user.id) as Record<string, unknown> & {
      sound_enabled: number;
      vibration_enabled: number;
      blinking_enabled: number;
      reduced_motion: number;
      group_alerts: number;
      points_alerts: number;
      notes_alerts: number;
      ai_recommendations: number;
      reminder_intervals_json: string;
      preferred_categories_json: string;
    };
    const org = db
      .prepare('SELECT mandatory_alerts_json FROM organizations WHERE id = ?')
      .get(user.org_id) as { mandatory_alerts_json: string };

    return {
      ...pref,
      sound_enabled: pref.sound_enabled === 1,
      vibration_enabled: pref.vibration_enabled === 1,
      blinking_enabled: pref.blinking_enabled === 1,
      reduced_motion: pref.reduced_motion === 1,
      group_alerts: pref.group_alerts === 1,
      points_alerts: pref.points_alerts === 1,
      notes_alerts: pref.notes_alerts === 1,
      ai_recommendations: pref.ai_recommendations === 1,
      reminder_intervals: JSON.parse(pref.reminder_intervals_json || '[]'),
      preferred_categories: JSON.parse(pref.preferred_categories_json || '[]'),
      mandatory_events: JSON.parse(org?.mandatory_alerts_json || '[]'),
    };
  };

  const loadWalletForUser = (user: ActiveUserRow) => {
    const ledger = db
      .prepare(
        `SELECT pl.*, t.title AS task_title, u.name AS actor_name, u.user_code AS actor_user_code
         FROM points_ledger pl
         LEFT JOIN tasks t ON t.id = pl.task_id
         LEFT JOIN users u ON u.id = pl.actor_id
         WHERE pl.user_id = ? AND pl.org_id = ?
           AND pl.event_type != 'CASH_REWARD_COLLAPSED'
         ORDER BY pl.created_at DESC LIMIT 200`
      )
      .all(user.id, user.org_id);
    return { balance: user.points_balance, ledger };
  };

  const loadCashRewardRequestsForUser = (user: ActiveUserRow) => {
    return db
      .prepare(
        `SELECT crr.*,
                req.name AS requester_name,
                req.user_code AS requester_user_code,
                req.avatar_initials AS requester_avatar_initials,
                rec.name AS recipient_name,
                rec.user_code AS recipient_user_code,
                rec.avatar_initials AS recipient_avatar_initials
         FROM cash_reward_requests crr
         JOIN users req ON req.id = crr.requester_id
         JOIN users rec ON rec.id = crr.recipient_id
         WHERE crr.org_id = ?
           AND (crr.requester_id = ? OR crr.recipient_id = ?)
         ORDER BY COALESCE(crr.responded_at, crr.created_at) DESC, crr.created_at DESC
         LIMIT 200`
      )
      .all(user.org_id, user.id, user.id);
  };

  const loadConnectionsForUser = (user: ActiveUserRow) => {
    const rows = db
      .prepare(
        `SELECT uc.*,
                CASE WHEN uc.requester_id = ? THEN 'OUTGOING' ELSE 'INCOMING' END AS direction,
                ou.id AS other_id, ou.user_code AS other_user_code, ou.mobile_id AS other_mobile_id,
                ou.email AS other_email, ou.name AS other_name, ou.role AS other_role,
                ou.avatar_initials AS other_avatar_initials
         FROM user_connections uc
         JOIN users ou ON ou.id = CASE WHEN uc.requester_id = ? THEN uc.target_id ELSE uc.requester_id END
         WHERE uc.org_id = ? AND (uc.requester_id = ? OR uc.target_id = ?)
         ORDER BY uc.updated_at DESC`
      )
      .all(user.id, user.id, user.org_id, user.id, user.id) as Array<{
      id: string;
      requester_id: string;
      target_id: string;
      status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
      direction: 'INCOMING' | 'OUTGOING';
      created_at: string;
      updated_at: string;
      other_id: string;
      other_user_code: string;
      other_mobile_id: string;
      other_email: string;
      other_name: string;
      other_role: string;
      other_avatar_initials: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      requester_id: r.requester_id,
      target_id: r.target_id,
      status: r.status,
      direction: r.direction,
      created_at: r.created_at,
      updated_at: r.updated_at,
      other_user: {
        id: r.other_id,
        user_code: r.other_user_code,
        mobile_id: r.other_mobile_id,
        email: r.other_email,
        name: r.other_name,
        role: r.other_role,
        avatar_initials: r.other_avatar_initials,
      },
    }));
  };

  const loadMessagesForUser = (user: ActiveUserRow) => {
    const rows = db
      .prepare(
        `SELECT m.*,
                su.name AS sender_name,
                su.user_code AS sender_user_code,
                su.avatar_initials AS sender_avatar_initials,
                ru.name AS recipient_name,
                ru.user_code AS recipient_user_code
         FROM messages m
         JOIN users su ON su.id = m.sender_id
         LEFT JOIN users ru ON ru.id = m.recipient_id
         WHERE m.org_id = ?
           AND (
             (m.scope_type = 'INDIVIDUAL' AND (m.sender_id = ? OR m.recipient_id = ?))
             OR (
               m.scope_type = 'GROUP'
               AND EXISTS (
                 SELECT 1 FROM group_members gm
                 WHERE gm.group_id = m.scope_id AND gm.user_id = ?
               )
             )
           )
         ORDER BY m.created_at DESC
         LIMIT 200`
      )
      .all(user.org_id, user.id, user.id, user.id) as Array<Record<string, unknown>>;
    return rows.reverse();
  };

  const hasAcceptedConnection = (userA: string, userB: string): boolean => {
    if (userA === userB) return true;
    const row = db
      .prepare(
        `SELECT 1 FROM user_connections
         WHERE status = 'ACCEPTED'
           AND ((requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?))`
      )
      .get(userA, userB, userB, userA);
    return Boolean(row);
  };

  return {
    db,
    broadcaster,
    hashProfilePassword,
    verifyProfilePassword,
    getCompletionDeadlineOnAcceptance,
    toLoginProfile,
    canViewTask,
    canAccessTaskCollaboration,
    appendTransferPathStep,
    broadcastGroupTaskSync,
    loadBootstrapData,
    loadGroupsForUser,
    loadVisibleTasksForUser,
    loadNotificationsForUser,
    loadPreferencesForUser,
    loadWalletForUser,
    loadCashRewardRequestsForUser,
    loadConnectionsForUser,
    loadMessagesForUser,
    hasAcceptedConnection,
  };
}

export type ApiContext = ReturnType<typeof createApiContext>;

