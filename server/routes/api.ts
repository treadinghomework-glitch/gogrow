import fs from 'fs';
import path from 'path';
import express from 'express';
import Database from 'better-sqlite3';
import crypto from 'crypto';
import {
  APP_GITHUB_REPO,
  APP_NAME,
  APP_RELEASE_NOTES,
  APP_VERSION,
  APP_WINDOWS_INSTALL_DIR,
} from '../../src/shared/appVersion.ts';
import {
  BUILTIN_EVENTS,
  NotificationActionType,
  NoteTargetType,
  NoteType,
  PriorityLevel,
} from '../../src/shared/types.ts';
import {
  listRegisteredEvents,
  registerCustomNotificationEvent,
} from '../engine/eventRegistry.ts';
import {
  processOutboxEvents,
  publishSystemEvent,
  RealtimeBroadcaster,
  recomputeUnreadCounters,
} from '../engine/notificationEngine.ts';
import {
  cancelObsoleteReminders,
  rescheduleTaskReminders,
  runBackgroundTick,
} from '../engine/scheduler.ts';
import {
  askNotificationIntelligence,
  summarizeNotificationsAndRecommendations,
} from '../services/aiService.ts';

function getBoundAppProfileId(db: Database.Database): string | null {
  const row = db
    .prepare('SELECT user_id FROM app_profile_binding WHERE id = 1')
    .get() as { user_id: string } | undefined;
  return row ? row.user_id : null;
}

function getUserContext(db: Database.Database, _req: express.Request) {
  // Single-profile app lock: always resolve strictly to the bound owner profile.
  const boundUserId = getBoundAppProfileId(db);
  if (!boundUserId) return undefined;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(boundUserId) as
    | {
        id: string;
        user_code: string;
        mobile_id: string;
        org_id: string;
        name: string;
        email: string;
        role: 'LEADER' | 'MEMBER' | 'VERIFIER';
        avatar_initials: string;
        points_balance: number;
        skills_json: string;
      }
    | undefined;
  return user;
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

export function createApiRouter(
  db: Database.Database,
  broadcaster?: RealtimeBroadcaster
): express.Router {
  const router = express.Router();

  type ActiveUserRow = NonNullable<ReturnType<typeof getUserContext>>;

  const loadBootstrapData = (activeUser: ActiveUserRow) => {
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

    const counters = db
      .prepare('SELECT * FROM user_unread_counters WHERE user_id = ?')
      .get(activeUser.id);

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

  const loadVisibleTasksForUser = (user: ActiveUserRow) => {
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
         ORDER BY t.created_at DESC`
      )
      .all(user.org_id) as Array<Record<string, unknown> & {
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
        custom_reminders_json: string;
        requires_approval: number;
        requires_verification: number;
        ai_recommended: number;
        is_fixed_assignment?: number;
        transfer_permission_status?: string;
      }>;

    if (rows.length === 0) return [];

    // Pre-fetch visibility sets once (eliminates O(N) queries inside canViewTask)
    const userGroupIds = new Set(
      (
        db
          .prepare(`SELECT group_id FROM group_members WHERE user_id = ?`)
          .all(user.id) as Array<{ group_id: string }>
      ).map((r) => r.group_id)
    );
    const followedTaskIds = new Set(
      (
        db
          .prepare('SELECT task_id FROM task_followers WHERE user_id = ?')
          .all(user.id) as Array<{ task_id: string }>
      ).map((r) => r.task_id)
    );
    const pathTaskIds = new Set(
      (
        db
          .prepare(
            'SELECT DISTINCT task_id FROM task_transfer_path WHERE org_id = ? AND (from_user_id = ? OR to_user_id = ?)'
          )
          .all(user.org_id, user.id, user.id) as Array<{ task_id: string }>
      ).map((r) => r.task_id)
    );

    const visibleRows = rows.filter((t) => {
      if (t.org_id !== user.org_id) return false;
      if (t.visibility === 'ORG_MARKETPLACE') return true;
      if (
        t.creator_id === user.id ||
        t.assignee_id === user.id ||
        t.pending_transfer_to_id === user.id ||
        t.pending_transfer_from_id === user.id ||
        t.verifier_id === user.id ||
        t.approver_id === user.id
      ) {
        return true;
      }
      if (t.group_id && userGroupIds.has(t.group_id)) return true;
      if (pathTaskIds.has(t.id)) return true;
      if (followedTaskIds.has(t.id)) return true;
      return false;
    });

    if (visibleRows.length === 0) return [];

    const taskIds = visibleRows.map((t) => t.id);
    const placeholders = taskIds.map(() => '?').join(',');

    const allSteps = db
      .prepare(
        `SELECT ts.*, u.name AS assignee_name FROM task_steps ts
         LEFT JOIN users u ON u.id = ts.assignee_id
         WHERE ts.task_id IN (${placeholders})
         ORDER BY ts.step_order ASC`
      )
      .all(...taskIds) as Array<Record<string, unknown> & { task_id: string }>;
    const stepsByTask = new Map<string, Array<Record<string, unknown>>>();
    for (const s of allSteps) {
      const list = stepsByTask.get(s.task_id);
      if (list) list.push(s);
      else stepsByTask.set(s.task_id, [s]);
    }

    const allSubtasks = db
      .prepare(
        `SELECT * FROM task_subtasks WHERE task_id IN (${placeholders}) ORDER BY created_at ASC`
      )
      .all(...taskIds) as Array<Record<string, unknown> & { task_id: string }>;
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
         WHERE tp.task_id IN (${placeholders})
         ORDER BY tp.step_index ASC`
      )
      .all(...taskIds) as Array<Record<string, unknown> & { task_id: string }>;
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
         WHERE mr.task_id IN (${placeholders})
         ORDER BY mr.created_at DESC`
      )
      .all(...taskIds) as Array<Record<string, unknown> & { task_id: string }>;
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
         WHERE tn.task_id IN (${placeholders})
           AND (tn.visibility = 'SHARED' OR tn.author_id = ? OR tn.assigned_to_id = ?)
           AND tna.read_at IS NULL
         GROUP BY tn.task_id`
      )
      .all(user.id, ...taskIds, user.id, user.id) as Array<{ task_id: string; cnt: number }>;
    const unreadNotesByTask = new Map(unreadNoteRows.map((r) => [r.task_id, r.cnt]));

    const alertRows = db
      .prepare(
        `SELECT n.task_id,
          COUNT(CASE WHEN nr.is_read = 0 AND nr.is_archived = 0 THEN 1 END) AS unread_cnt,
          COUNT(CASE WHEN nr.persistent_warning = 1 AND nr.is_acknowledged = 0 AND nr.is_archived = 0 THEN 1 END) AS crit_cnt
         FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.user_id = ? AND n.task_id IN (${placeholders})
         GROUP BY n.task_id`
      )
      .all(user.id, ...taskIds) as Array<{ task_id: string; unread_cnt: number; crit_cnt: number }>;
    const alertsByTask = new Map(alertRows.map((r) => [r.task_id, r]));

    const activityRows = db
      .prepare(
        `SELECT taf.*, u.name AS actor_name, u.user_code AS actor_user_code
         FROM task_activity_feed taf
         LEFT JOIN users u ON u.id = taf.actor_id
         WHERE taf.task_id IN (${placeholders})
         ORDER BY taf.created_at ASC`
      )
      .all(...taskIds) as Array<
      Record<string, unknown> & { task_id: string; details_json?: string }
    >;
    const activityByTask = new Map<string, Array<Record<string, unknown>>>();
    for (const a of activityRows) {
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

    return visibleRows.map((t) => {
      const alertInfo = alertsByTask.get(t.id);
      return {
        ...t,
        custom_reminders: JSON.parse(t.custom_reminders_json || '[]'),
        requires_approval: t.requires_approval === 1,
        requires_verification: t.requires_verification === 1,
        ai_recommended: t.ai_recommended === 1,
        is_fixed_assignment: Number(t.is_fixed_assignment ?? 0) === 1,
        transfer_permission_status: (t.transfer_permission_status || 'NONE') as
          | 'NONE'
          | 'REQUESTED'
          | 'APPROVED'
          | 'DENIED',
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
      .map((r) => ({
        ...r,
        is_read: r.is_read === 1,
        is_acknowledged: r.is_acknowledged === 1,
        is_archived: r.is_archived === 1,
        is_dismissed: r.is_dismissed === 1,
        blink_active: r.blink_active === 1,
        persistent_warning: r.persistent_warning === 1,
        available_actions: JSON.parse(r.available_actions_json || '[]'),
        action_payload: JSON.parse(r.action_payload_json || '{}'),
      }));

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

  // 1. Bootstrap & Consolidated Workspace Sync
  router.get('/bootstrap', (req, res) => {
    const activeUser = getUserContext(db, req);
    if (!activeUser) return res.status(404).json({ error: 'User not found' });
    res.json(loadBootstrapData(activeUser));
  });

  router.get('/workspace', (req, res) => {
    const activeUser = getUserContext(db, req);
    if (!activeUser) return res.status(404).json({ error: 'User not found' });
    const boot = loadBootstrapData(activeUser);
    const tasks = loadVisibleTasksForUser(activeUser);
    const groups = loadGroupsForUser(activeUser);
    const notif = loadNotificationsForUser(activeUser);
    const preferences = loadPreferencesForUser(activeUser);
    const wallet = loadWalletForUser(activeUser);
    const cashRewardRequests = loadCashRewardRequestsForUser(activeUser);
    const connections = loadConnectionsForUser(activeUser);
    const messages = loadMessagesForUser(activeUser);
    res.json({
      activeUser: boot.activeUser,
      allUsers: boot.allUsers,
      counters: notif.counters || boot.counters,
      organization: boot.organization,
      tasks,
      groups,
      notifications: notif.notifications,
      preferences,
      balance: wallet.balance,
      ledger: wallet.ledger,
      cashRewardRequests,
      connections,
      messages,
    });
  });

  // Public App Version & Live Update Check Endpoint (always uncached)
  const serverBootBuildId = `${APP_VERSION}-${Date.now().toString(36)}`;
  router.get('/app-version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    let buildId = serverBootBuildId;
    try {
      const distIndex = path.resolve(process.cwd(), 'dist', 'index.html');
      if (fs.existsSync(distIndex)) {
        const stat = fs.statSync(distIndex);
        buildId = `${APP_VERSION}-${Math.floor(stat.mtimeMs).toString(36)}-${stat.size}`;
      }
    } catch {
      // Fallback to boot build ID
    }

    return res.json({
      name: APP_NAME,
      version: APP_VERSION,
      buildId,
      repository: APP_GITHUB_REPO,
      windowsInstallDir: APP_WINDOWS_INSTALL_DIR,
      releaseNotes: APP_RELEASE_NOTES,
      checkedAt: new Date().toISOString(),
    });
  });

  // Downloadable Windows Installer & Auto-Updater (.bat) attached to GoForGrow GitHub repo
  router.get('/installer/windows', (_req, res) => {
    const installerPath = path.resolve(process.cwd(), 'installer', 'GoForGrow-Install-Update.bat');
    if (!fs.existsSync(installerPath)) {
      return res.status(404).json({ error: 'Windows installer file not found' });
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="GoForGrow-Install-Update.bat"');
    return res.sendFile(installerPath);
  });

  // Single-Profile App Status & First-Launch Setup
  router.get('/app-profile', (_req, res) => {
    const boundUserId = getBoundAppProfileId(db);
    if (!boundUserId) {
      return res.json({ initialized: false, profile: null });
    }
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(boundUserId) as
      | {
          id: string;
          user_code: string;
          mobile_id: string;
          org_id: string;
          name: string;
          email: string;
          role: 'LEADER' | 'MEMBER' | 'VERIFIER';
          avatar_initials: string;
          points_balance: number;
          skills_json: string;
        }
      | undefined;
    if (!row) {
      return res.json({ initialized: false, profile: null });
    }
    return res.json({
      initialized: true,
      profile: {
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
      },
    });
  });

  router.post('/app-profile', (req, res) => {
    const existingBound = getBoundAppProfileId(db);
    if (existingBound) {
      return res.status(409).json({
        error: 'A profile is already registered for this app. Only one profile is allowed.',
      });
    }

    const { name, user_id, mobile_id, email, role } = req.body as {
      name?: string;
      user_id?: string;
      mobile_id?: string;
      email?: string;
      role?: 'LEADER' | 'MEMBER' | 'VERIFIER';
    };

    const cleanName = String(name || '').trim();
    const cleanUserId = String(user_id || '').trim().replace(/^@+/, '').toLowerCase();
    const cleanMobileId = String(mobile_id || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();

    if (!cleanName || cleanName.length < 2 || cleanName.length > 80) {
      return res.status(400).json({ error: 'Name must be between 2 and 80 characters.' });
    }
    if (!/^[a-z0-9_-]{3,32}$/.test(cleanUserId)) {
      return res.status(400).json({
        error: 'User ID must be 3-32 characters using letters, numbers, underscore (_) or hyphen (-).',
      });
    }
    if (!cleanMobileId || cleanMobileId.length < 3 || cleanMobileId.length > 40) {
      return res.status(400).json({ error: 'Mobile ID must be between 3 and 40 characters.' });
    }
    if (!cleanEmail || cleanEmail.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'A valid Mail ID is required.' });
    }

    // Every profile holder has equal power across the software (task creators hold creator-specific controls)
    const validRole: 'MEMBER' = 'MEMBER';

    const takenUserId = db
      .prepare(`SELECT id FROM users WHERE LOWER(id) = ? OR LOWER(user_code) = ?`)
      .get(cleanUserId, cleanUserId) as { id: string } | undefined;

    if (takenUserId) {
      return res.status(409).json({
        error: `User ID "${cleanUserId}" is already taken. Please choose a different User ID.`,
      });
    }

    const takenEmail = db
      .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
      .get(cleanEmail) as { id: string } | undefined;

    if (takenEmail) {
      return res.status(409).json({
        error: `Mail ID "${cleanEmail}" is already registered. Please use a different Mail ID.`,
      });
    }

    const orgRow = db.prepare('SELECT id FROM organizations LIMIT 1').get() as
      | { id: string }
      | undefined;
    const orgId = orgRow?.id || 'org_alpha';

    const parts = cleanName.split(/\s+/).filter(Boolean);
    const initials =
      parts.length >= 2
        ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
        : cleanName.slice(0, 2).toUpperCase();

    const now = new Date().toISOString();

    try {
      db.transaction(() => {
        const alreadyBound = db
          .prepare('SELECT user_id FROM app_profile_binding WHERE id = 1')
          .get() as { user_id: string } | undefined;
        if (alreadyBound) {
          throw new Error('ALREADY_BOUND');
        }

        db.prepare(
          `INSERT INTO users (id, user_code, mobile_id, org_id, name, email, role, avatar_initials, points_balance, skills_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?)`
        ).run(
          cleanUserId,
          cleanUserId,
          cleanMobileId,
          orgId,
          cleanName,
          cleanEmail,
          validRole,
          initials,
          now
        );

        db.prepare(
          `INSERT INTO notification_preferences (user_id, org_id, updated_at) VALUES (?, ?, ?)`
        ).run(cleanUserId, orgId, now);

        db.prepare(
          `INSERT INTO user_unread_counters (user_id, org_id, total_unread, critical_unread, urgent_unread, unread_notes, updated_at)
           VALUES (?, ?, 0, 0, 0, 0, ?)`
        ).run(cleanUserId, orgId, now);

        db.prepare(
          `INSERT INTO notification_device_tokens (id, user_id, org_id, platform, token, device_label, is_active, is_online, last_seen_at, created_at)
           VALUES (?, ?, ?, 'ANDROID_FCM', ?, ?, 1, 1, ?, ?)`
        ).run(
          `tok_${cleanUserId}_mobile`,
          cleanUserId,
          orgId,
          `fcm-${cleanUserId}-${cleanMobileId}`,
          `${cleanName} (${cleanMobileId})`,
          now,
          now
        );

        db.prepare(
          `INSERT INTO app_profile_binding (id, user_id, created_at) VALUES (1, ?, ?)`
        ).run(cleanUserId, now);
      })();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'ALREADY_BOUND') {
        return res.status(409).json({
          error: 'A profile is already registered for this app. Only one profile is allowed.',
        });
      }
      if (msg.includes('UNIQUE')) {
        return res.status(409).json({
          error: 'User ID or Mail ID is already taken.',
        });
      }
      throw err;
    }

    return res.status(201).json({
      initialized: true,
      profile: {
        id: cleanUserId,
        user_code: cleanUserId,
        mobile_id: cleanMobileId,
        org_id: orgId,
        name: cleanName,
        email: cleanEmail,
        role: validRole,
        avatar_initials: initials,
        points_balance: 0,
        skills: [],
      },
    });
  });

  // Check single globally unique User ID availability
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
    res.json({ available: true, normalizedUserId: normalized });
  });

  // Disabled in single-profile mode once profile is set up (use POST /api/app-profile on first launch)
  router.post('/users', (_req, res) => {
    return res.status(403).json({
      error: 'GoForGrow holds a single profile per app. Additional profiles cannot be created.',
    });
  });

  // Edit active user profile (User ID is permanently immutable once created)
  router.patch('/users/me', (req, res) => {
    const activeUser = getUserContext(db, req);
    if (!activeUser) return res.status(404).json({ error: 'User not found' });

    const { name, mobile_id, email, role, user_id, user_code } = req.body as {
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
      return res.status(400).json({ error: 'Name is required (at least 2 characters).' });
    }
    if (!cleanMobileId || cleanMobileId.length < 3) {
      return res.status(400).json({ error: 'Mobile ID is required (at least 3 characters).' });
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'A valid Mail ID is required.' });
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

  // Lookup user strictly by search query to send Add User Request
  router.get('/users/lookup', (req, res) => {
    const activeUser = getUserContext(db, req);
    if (!activeUser) return res.status(404).json({ error: 'User not found' });

    const rawQ = String(req.query.q || '').trim().replace(/^@+/, '').toLowerCase();
    if (rawQ.length < 2) {
      return res.json({ users: [] });
    }

    const like = `%${rawQ}%`;
    const matched = db
      .prepare(
        `SELECT id, user_code, mobile_id, email, name, role, avatar_initials
         FROM users
         WHERE org_id = ? AND id != ?
           AND (LOWER(user_code) LIKE ? OR LOWER(name) LIKE ? OR LOWER(mobile_id) LIKE ? OR LOWER(email) LIKE ?)
         ORDER BY name ASC
         LIMIT 20`
      )
      .all(activeUser.org_id, activeUser.id, like, like, like, like) as Array<{
      id: string;
      user_code: string;
      mobile_id: string;
      email: string;
      name: string;
      role: string;
      avatar_initials: string;
    }>;

    const results = matched.map((u) => {
      const conn = db
        .prepare(
          `SELECT id, requester_id, target_id, status FROM user_connections
           WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)`
        )
        .get(activeUser.id, u.id, u.id, activeUser.id) as
        | { id: string; requester_id: string; target_id: string; status: string }
        | undefined;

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

    res.json({ users: results });
  });

  // Helper to check if two users have an ACCEPTED connection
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

  // List incoming/outgoing requests and accepted added users for logged-in profile
  router.get('/connections', (req, res) => {
    const activeUser = getUserContext(db, req);
    if (!activeUser) return res.status(404).json({ error: 'User not found' });
    res.json({ connections: loadConnectionsForUser(activeUser) });
  });

  // Send Add User Request by lookup ID
  router.post('/connections/request', (req, res) => {
    const activeUser = getUserContext(db, req);
    if (!activeUser) return res.status(404).json({ error: 'User not found' });

    const { targetUserId } = req.body as { targetUserId?: string };
    const clean = String(targetUserId || '').trim().replace(/^@+/, '');
    if (!clean) {
      return res.status(400).json({ error: 'Target User ID is required.' });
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
      return res.status(404).json({ error: `No profile found matching "${clean}".` });
    }
    if (target.id === activeUser.id) {
      return res.status(400).json({ error: 'You cannot send an Add User request to yourself.' });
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
    res.status(201).json({ id: connId, status: 'PENDING' });
  });

  // Accept or Reject an incoming Add User Request
  router.post('/connections/:id/respond', (req, res) => {
    const activeUser = getUserContext(db, req);
    if (!activeUser) return res.status(404).json({ error: 'User not found' });

    const { action } = req.body as { action?: 'ACCEPT' | 'REJECT' };
    if (action !== 'ACCEPT' && action !== 'REJECT') {
      return res.status(400).json({ error: 'Action must be ACCEPT or REJECT.' });
    }

    const conn = db
      .prepare('SELECT * FROM user_connections WHERE id = ? AND org_id = ?')
      .get(req.params.id, activeUser.org_id) as
      | { id: string; requester_id: string; target_id: string; status: string }
      | undefined;

    if (!conn) return res.status(404).json({ error: 'Add User request not found.' });
    if (conn.target_id !== activeUser.id) {
      return res.status(403).json({ error: 'Only the recipient can accept or reject this request.' });
    }
    if (conn.status !== 'PENDING') {
      return res.status(409).json({ error: `Request is already ${conn.status}.` });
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
    res.json({ ok: true, status: nextStatus });
  });

  // Cancel pending request or remove connection
  router.delete('/connections/:id', (req, res) => {
    const activeUser = getUserContext(db, req);
    if (!activeUser) return res.status(404).json({ error: 'User not found' });

    const conn = db
      .prepare('SELECT * FROM user_connections WHERE id = ? AND org_id = ?')
      .get(req.params.id, activeUser.org_id) as
      | { id: string; requester_id: string; target_id: string }
      | undefined;
    if (!conn) return res.status(404).json({ error: 'Connection not found.' });
    if (conn.requester_id !== activeUser.id && conn.target_id !== activeUser.id) {
      return res.status(403).json({ error: 'Unauthorized to modify this connection.' });
    }

    db.prepare('DELETE FROM user_connections WHERE id = ?').run(conn.id);
    res.json({ ok: true });
  });

  // 2. Groups
  router.get('/groups', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ groups: loadGroupsForUser(user) });
  });

  router.post('/groups', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { name, description, memberIds } = req.body as {
      name: string;
      description?: string;
      memberIds?: string[];
    };
    if (!name?.trim()) return res.status(400).json({ error: 'Group name required' });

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
          return res.status(404).json({ error: `User "${clean}" was not found.` });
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
    res.status(201).json({ id: gid });
  });

  // Add member to existing group (Group Admin only + requires accepted Add User request)
  router.post('/groups/:id/members', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { userId, identifier } = req.body as { userId?: string; identifier?: string };
    const rawLookup = String(userId || identifier || '').trim().replace(/^@+/, '');
    if (!rawLookup) {
      return res.status(400).json({ error: 'Please select or enter an Added User ID.' });
    }

    const group = db
      .prepare('SELECT id, name, org_id, leader_id FROM groups WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | { id: string; name: string; org_id: string; leader_id: string }
      | undefined;
    if (!group) return res.status(404).json({ error: 'Group not found' });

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

  // Remove member or remove self from group; auto-shifts Group Admin to next user if Admin leaves/removes self
  router.delete('/groups/:id/members/:targetUserId', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const group = db
      .prepare('SELECT id, name, org_id, leader_id FROM groups WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | { id: string; name: string; org_id: string; leader_id: string }
      | undefined;
    if (!group) return res.status(404).json({ error: 'Group not found' });

    const targetParam = req.params.targetUserId.trim().replace(/^@+/, '');
    const targetUser = db
      .prepare(
        `SELECT id, name, user_code FROM users WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?))`
      )
      .get(user.org_id, targetParam, targetParam) as
      | { id: string; name: string; user_code: string }
      | undefined;

    if (!targetUser) return res.status(404).json({ error: 'Member not found' });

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
      return res.status(404).json({ error: 'User is not a member of this group.' });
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

  // 3. Tasks & Marketplace
  router.get('/tasks', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ tasks: loadVisibleTasksForUser(user) });
  });

  router.post('/tasks', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const {
      title,
      description,
      category,
      task_type,
      visibility,
      task_priority,
      assignee_id,
      group_id,
      verifier_id,
      approver_id,
      base_points,
      decay_rate_per_min,
      decay_floor_points,
      acceptance_minutes,
      completion_minutes,
      acceptance_deadline,
      completion_deadline,
      custom_reminders,
      creator_priority_override,
      requires_approval,
      requires_verification,
      is_fixed_assignment,
      steps,
    } = req.body as {
      title: string;
      description?: string;
      category?: string;
      task_type: 'INDIVIDUAL' | 'GROUP';
      visibility?: 'PRIVATE' | 'GROUP' | 'ORG_MARKETPLACE';
      task_priority?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
      assignee_id?: string | null;
      group_id?: string | null;
      verifier_id?: string | null;
      approver_id?: string | null;
      base_points?: number;
      decay_rate_per_min?: number;
      decay_floor_points?: number;
      acceptance_minutes?: number | null;
      completion_minutes?: number | null;
      acceptance_deadline?: string | null;
      completion_deadline?: string | null;
      custom_reminders?: string[];
      creator_priority_override?: PriorityLevel | null;
      requires_approval?: boolean;
      requires_verification?: boolean;
      is_fixed_assignment?: boolean;
      steps?: Array<{ title: string; assignee_id?: string | null }>;
    };

    if (!title?.trim()) return res.status(400).json({ error: 'Task title is required' });
    if (!['INDIVIDUAL', 'GROUP'].includes(task_type)) {
      return res.status(400).json({ error: 'Invalid task assignment type. Choose User or Group.' });
    }

    const taskId = `task_${crypto.randomUUID()}`;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    let compDeadline: string;
    if (completion_deadline) {
      const parsedComp = new Date(completion_deadline).getTime();
      if (Number.isNaN(parsedComp)) {
        return res.status(400).json({ error: 'Invalid completion date and time.' });
      }
      if (parsedComp <= nowMs) {
        return res.status(400).json({ error: 'Completion date and time must be in the future.' });
      }
      compDeadline = new Date(parsedComp).toISOString();
    } else if (completion_minutes && completion_minutes > 0) {
      compDeadline = new Date(nowMs + completion_minutes * 60_000).toISOString();
    } else {
      compDeadline = new Date(nowMs + 120 * 60_000).toISOString();
    }

    let accDeadline: string | null;
    if (acceptance_deadline) {
      const parsedAcc = new Date(acceptance_deadline).getTime();
      if (Number.isNaN(parsedAcc)) {
        return res.status(400).json({ error: 'Invalid acceptance deadline.' });
      }
      accDeadline = new Date(parsedAcc).toISOString();
    } else if (acceptance_minutes && acceptance_minutes > 0) {
      accDeadline = new Date(nowMs + acceptance_minutes * 60_000).toISOString();
    } else {
      accDeadline = compDeadline;
    }

    let resolvedAssigneeId: string | null = null;
    if (task_type === 'INDIVIDUAL') {
      if (!assignee_id) {
        return res.status(400).json({ error: 'Please select a user to assign this task.' });
      }
      const cleanAss = String(assignee_id).trim().replace(/^@+/, '');
      const matched = db
        .prepare(
          `SELECT id FROM users
           WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
        )
        .get(user.org_id, cleanAss, cleanAss, cleanAss, cleanAss) as { id: string } | undefined;
      if (!matched) {
        return res.status(404).json({ error: `Receiver "${cleanAss}" was not found in this organization.` });
      }
      resolvedAssigneeId = matched.id;
    }

    let resolvedGroupId: string | null = null;
    if (task_type === 'GROUP') {
      if (!group_id) {
        return res.status(400).json({ error: 'Please select a group for this task.' });
      }
      const grp = db
        .prepare('SELECT id FROM groups WHERE id = ? AND org_id = ?')
        .get(group_id, user.org_id) as { id: string } | undefined;
      if (!grp) {
        return res.status(404).json({ error: 'Selected group was not found.' });
      }
      resolvedGroupId = grp.id;
    }

    const pts = Math.max(10, Math.round(Number(base_points ?? 300)));
    if (Number.isNaN(pts)) {
      return res.status(400).json({ error: 'Valid reward points (minimum 10) are required.' });
    }
    const resolvedVis = visibility || (task_type === 'GROUP' ? 'GROUP' : 'PRIVATE');
    const isFixedAssignment =
      task_type === 'INDIVIDUAL' && Boolean(resolvedAssigneeId) && Boolean(is_fixed_assignment);
    const initialStatus = isFixedAssignment
      ? 'ACCEPTED'
      : resolvedAssigneeId
      ? 'ASSIGNED'
      : 'PUBLISHED';
    const resolvedAccDeadline = isFixedAssignment ? null : accDeadline;

    db.transaction(() => {
      db.prepare(
        `INSERT INTO tasks (
           id, org_id, title, description, category, task_type, visibility, status, task_priority,
           creator_id, assignee_id, group_id, verifier_id, approver_id,
           base_points, current_points, decay_rate_per_min, decay_floor_points, last_decay_notified_points,
           acceptance_deadline, completion_deadline, custom_reminders_json, creator_priority_override,
           requires_approval, requires_verification, ai_recommended, is_fixed_assignment, transfer_permission_status,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'NONE', ?, ?)`
      ).run(
        taskId,
        user.org_id,
        title.trim(),
        description || '',
        category || 'Operations',
        task_type,
        resolvedVis,
        initialStatus,
        task_priority || 'MEDIUM',
        user.id,
        resolvedAssigneeId,
        resolvedGroupId,
        verifier_id || null,
        approver_id || user.id,
        pts,
        pts,
        Number(decay_rate_per_min ?? 0),
        Number(decay_floor_points ?? Math.round(pts * 0.5)),
        pts,
        resolvedAccDeadline,
        compDeadline,
        JSON.stringify(custom_reminders || []),
        creator_priority_override || null,
        requires_approval ? 1 : 0,
        requires_verification ? 1 : 0,
        isFixedAssignment ? 1 : 0,
        now,
        now
      );

      if (Array.isArray(steps)) {
        let prevStepId: string | null = null;
        steps.forEach((st, idx) => {
          const stepId = `step_${crypto.randomUUID()}`;
          db.prepare(
            `INSERT INTO task_steps (id, task_id, step_order, title, assignee_id, status, depends_on_step_id, deadline, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            stepId,
            taskId,
            idx + 1,
            st.title,
            st.assignee_id || resolvedAssigneeId || null,
            idx === 0 ? 'ACTIVE' : 'PENDING',
            prevStepId,
            compDeadline,
            now
          );
          prevStepId = stepId;
        });
      }

      appendTransferPathStep(db, {
        taskId,
        orgId: user.org_id,
        actionType: 'CREATED',
        fromUserId: user.id,
        toUserId: resolvedAssigneeId,
        note: isFixedAssignment
          ? 'Created fixed task (auto-accepted for allotted user)'
          : task_type === 'GROUP'
          ? 'Created group task'
          : 'Created and assigned task',
        createdAt: now,
      });

      if (isFixedAssignment && resolvedAssigneeId) {
        appendTransferPathStep(db, {
          taskId,
          orgId: user.org_id,
          actionType: 'ACCEPTED',
          fromUserId: user.id,
          toUserId: resolvedAssigneeId,
          note: 'Automatically accepted (Fixed assignment — transfer requires creator permission)',
          createdAt: now,
        });
      }

      rescheduleTaskReminders(db, taskId);

      // Emit appropriate domain events
      publishSystemEvent(db, {
        orgId: user.org_id,
        eventType: BUILTIN_EVENTS.TASK_CREATED,
        entityType: 'TASK',
        entityId: taskId,
        actorId: user.id,
        payload: { taskId, taskTitle: title.trim(), points: pts },
      });

      if (task_type === 'GROUP' && resolvedGroupId) {
        publishSystemEvent(db, {
          orgId: user.org_id,
          eventType: BUILTIN_EVENTS.GROUP_TASK_ASSIGNED,
          entityType: 'TASK',
          entityId: taskId,
          actorId: user.id,
          payload: { taskId, taskTitle: title.trim(), groupId: resolvedGroupId, points: pts },
        });
      } else if (resolvedAssigneeId) {
        publishSystemEvent(db, {
          orgId: user.org_id,
          eventType: BUILTIN_EVENTS.TASK_ASSIGNED,
          entityType: 'TASK',
          entityId: taskId,
          actorId: user.id,
          payload: { taskId, taskTitle: title.trim(), targetUserId: resolvedAssigneeId, points: pts },
        });
        if (isFixedAssignment) {
          publishSystemEvent(db, {
            orgId: user.org_id,
            eventType: BUILTIN_EVENTS.TASK_ACCEPTED,
            entityType: 'TASK',
            entityId: taskId,
            actorId: resolvedAssigneeId,
            payload: {
              taskId,
              taskTitle: title.trim(),
              points: pts,
              targetUserId: user.id,
            },
          });
        }
      }
    })();

    processOutboxEvents(db, broadcaster);
    res.status(201).json({ id: taskId, status: initialStatus, is_fixed_assignment: isFixedAssignment });
  });

  // Accept Task (Initial Individual/Group Acceptance OR Pending Transfer Acceptance)
  router.post('/tasks/:id/accept', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          task_type: string;
          visibility: string;
          status: string;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          pending_transfer_from_id: string | null;
          pending_transfer_to_id: string | null;
          pending_transfer_note: string | null;
          verifier_id: string | null;
          approver_id: string | null;
          current_points: number;
          acceptance_deadline: string | null;
        }
      | undefined;

    if (!task || !canViewTask(db, user, task)) {
      return res.status(404).json({ error: 'Task not found or unauthorized' });
    }

    const now = new Date().toISOString();

    // Case A: Pending transfer acceptance by the target transferee
    if (task.pending_transfer_to_id) {
      if (task.pending_transfer_to_id !== user.id) {
        return res.status(403).json({
          error: 'This task transfer is awaiting acceptance by the designated recipient.',
        });
      }
      if (!['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'REOPENED'].includes(task.status)) {
        return res.status(409).json({
          error: `Transferred task cannot be accepted in status ${task.status}`,
        });
      }

      const prevHolderId = task.assignee_id || task.pending_transfer_from_id;
      db.transaction(() => {
        db.prepare(
          `UPDATE tasks
           SET status = 'ACCEPTED',
               assignee_id = ?,
               pending_transfer_from_id = NULL,
               pending_transfer_to_id = NULL,
               pending_transfer_note = NULL,
               pending_transfer_at = NULL,
               transfer_permission_status = 'NONE',
               updated_at = ?
           WHERE id = ?`
        ).run(user.id, now, task.id);

        appendTransferPathStep(db, {
          taskId: task.id,
          orgId: task.org_id,
          actionType: 'TRANSFER_ACCEPTED',
          fromUserId: prevHolderId,
          toUserId: user.id,
          note: task.pending_transfer_note || 'Accepted transferred task',
          createdAt: now,
        });

        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.TASK_TRANSFER_ACCEPTED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: task.title,
            points: task.current_points,
            targetUserId: task.creator_id,
            recipientId: prevHolderId,
            previousHolderId: prevHolderId,
          },
        });
      })();

      processOutboxEvents(db, broadcaster);
      return res.json({ ok: true, status: 'ACCEPTED', assignee_id: user.id, transferAccepted: true });
    }

    // Case B: Initial task acceptance
    if (!['PUBLISHED', 'ASSIGNED'].includes(task.status)) {
      return res.status(409).json({ error: `Task cannot be accepted in status ${task.status}` });
    }
    if (task.acceptance_deadline && new Date(task.acceptance_deadline).getTime() <= Date.now()) {
      return res.status(409).json({ error: 'Acceptance deadline has already expired' });
    }
    if (task.task_type === 'INDIVIDUAL' && task.assignee_id && task.assignee_id !== user.id) {
      return res.status(403).json({ error: 'Task is assigned to another member' });
    }
    if (task.task_type === 'GROUP' && task.group_id) {
      const isMember = db
        .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
        .get(task.group_id, user.id);
      if (!isMember && task.creator_id !== user.id) {
        return res.status(403).json({ error: 'Only members of this group can accept the group task.' });
      }
    }

    db.transaction(() => {
      db.prepare(`UPDATE tasks SET status = 'ACCEPTED', assignee_id = ?, updated_at = ? WHERE id = ?`).run(
        user.id,
        now,
        task.id
      );
      cancelObsoleteReminders(db, task.id, ['ACCEPTANCE']);

      appendTransferPathStep(db, {
        taskId: task.id,
        orgId: task.org_id,
        actionType: 'ACCEPTED',
        fromUserId: task.creator_id,
        toUserId: user.id,
        note: task.task_type === 'GROUP' ? 'Accepted group task' : 'Accepted assigned task',
        createdAt: now,
      });

      const eventType =
        task.task_type === 'GROUP' ? BUILTIN_EVENTS.GROUP_TASK_ACCEPTED : BUILTIN_EVENTS.TASK_ACCEPTED;

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          points: task.current_points,
          targetUserId: task.creator_id,
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    res.json({ ok: true, status: 'ACCEPTED', assignee_id: user.id });
  });

  // Transfer an accepted task to another user (multi-hop supported; full path visible to first creator)
  router.post('/tasks/:id/transfer', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { targetUserId, note } = req.body as { targetUserId?: string; note?: string };
    const cleanTarget = String(targetUserId || '').trim().replace(/^@+/, '');
    if (!cleanTarget) {
      return res.status(400).json({ error: 'Please select or enter a target user to transfer this task to.' });
    }

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          status: string;
          creator_id: string;
          assignee_id: string | null;
          pending_transfer_to_id: string | null;
          current_points: number;
          is_fixed_assignment?: number;
          transfer_permission_status?: string;
        }
      | undefined;

    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.assignee_id !== user.id) {
      return res.status(403).json({
        error: 'Only the user who currently holds this task can transfer it to another user.',
      });
    }
    if (
      Number(task.is_fixed_assignment ?? 0) === 1 &&
      task.transfer_permission_status !== 'APPROVED'
    ) {
      return res.status(403).json({
        error:
          'This task is fixed exclusively to you by the creator. Request and receive creator permission before transferring it to another user.',
      });
    }
    if (!['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'REOPENED'].includes(task.status)) {
      return res.status(409).json({
        error: `Task cannot be transferred while in status ${task.status}.`,
      });
    }

    const target = db
      .prepare(
        `SELECT id, name, user_code FROM users
         WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
      )
      .get(user.org_id, cleanTarget, cleanTarget, cleanTarget, cleanTarget) as
      | { id: string; name: string; user_code: string }
      | undefined;

    if (!target) {
      return res.status(404).json({ error: `Target user "${cleanTarget}" not found in organization.` });
    }
    if (target.id === user.id) {
      return res.status(400).json({ error: 'You cannot transfer a task to yourself.' });
    }

    const cleanNote = String(note || '').trim();
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `UPDATE tasks
         SET pending_transfer_from_id = ?,
             pending_transfer_to_id = ?,
             pending_transfer_note = ?,
             pending_transfer_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(user.id, target.id, cleanNote || null, now, now, task.id);

      appendTransferPathStep(db, {
        taskId: task.id,
        orgId: task.org_id,
        actionType: 'TRANSFER_REQUESTED',
        fromUserId: user.id,
        toUserId: target.id,
        note: cleanNote || `Transfer offered to ${target.name} (@${target.user_code})`,
        createdAt: now,
      });

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.TASK_TRANSFERRED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          targetUserId: target.id,
          targetUserName: `${target.name} (@${target.user_code})`,
          points: task.current_points,
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    res.json({
      ok: true,
      pending_transfer_from_id: user.id,
      pending_transfer_to_id: target.id,
      target_name: target.name,
    });
  });

  // Decline a pending task transfer (target user only)
  router.post('/tasks/:id/transfer/decline', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          creator_id: string;
          pending_transfer_from_id: string | null;
          pending_transfer_to_id: string | null;
        }
      | undefined;

    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.pending_transfer_to_id !== user.id) {
      return res.status(403).json({ error: 'Only the pending transfer recipient can decline this transfer.' });
    }

    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE tasks
         SET pending_transfer_from_id = NULL,
             pending_transfer_to_id = NULL,
             pending_transfer_note = NULL,
             pending_transfer_at = NULL,
             updated_at = ?
         WHERE id = ?`
      ).run(now, task.id);

      appendTransferPathStep(db, {
        taskId: task.id,
        orgId: task.org_id,
        actionType: 'TRANSFER_DECLINED',
        fromUserId: user.id,
        toUserId: task.pending_transfer_from_id,
        note: 'Transfer declined by recipient',
        createdAt: now,
      });

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.TASK_DECLINED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          targetUserId: task.pending_transfer_from_id || task.creator_id,
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    res.json({ ok: true });
  });

  // Cancel a pending task transfer (current holder only)
  router.post('/tasks/:id/transfer/cancel', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          assignee_id: string | null;
          pending_transfer_to_id: string | null;
        }
      | undefined;

    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.assignee_id !== user.id) {
      return res.status(403).json({ error: 'Only the current task holder can cancel a pending transfer.' });
    }
    if (!task.pending_transfer_to_id) {
      return res.status(409).json({ error: 'No pending transfer to cancel.' });
    }

    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE tasks
         SET pending_transfer_from_id = NULL,
             pending_transfer_to_id = NULL,
             pending_transfer_note = NULL,
             pending_transfer_at = NULL,
             updated_at = ?
         WHERE id = ?`
      ).run(now, task.id);

      appendTransferPathStep(db, {
        taskId: task.id,
        orgId: task.org_id,
        actionType: 'TRANSFER_CANCELLED',
        fromUserId: user.id,
        toUserId: task.pending_transfer_to_id,
        note: 'Transfer request cancelled by current holder',
        createdAt: now,
      });
    })();

    if (broadcaster) {
      const orgUsers = db.prepare('SELECT id FROM users WHERE org_id = ?').all(task.org_id) as Array<{ id: string }>;
      broadcaster(orgUsers.map((u) => u.id), 'counters:sync', { taskId: task.id, action: 'TRANSFER_CANCELLED' });
    }
    res.json({ ok: true });
  });

  // Request creator permission to transfer a fixed task (allotted holder only)
  router.post('/tasks/:id/transfer-permission/request', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          status: string;
          creator_id: string;
          assignee_id: string | null;
          current_points: number;
          is_fixed_assignment?: number;
          transfer_permission_status?: string;
        }
      | undefined;

    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (Number(task.is_fixed_assignment ?? 0) !== 1) {
      return res.status(400).json({ error: 'This task is not a fixed assignment and does not require transfer permission.' });
    }
    if (task.assignee_id !== user.id) {
      return res.status(403).json({ error: 'Only the allotted user holding this fixed task can request transfer permission.' });
    }
    if (!['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'REOPENED'].includes(task.status)) {
      return res.status(409).json({ error: `Cannot request transfer permission in status ${task.status}.` });
    }
    if (task.transfer_permission_status === 'APPROVED') {
      return res.json({ ok: true, transfer_permission_status: 'APPROVED' });
    }

    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE tasks SET transfer_permission_status = 'REQUESTED', updated_at = ? WHERE id = ?`
      ).run(now, task.id);

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.APPROVAL_REQUESTED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: `${task.title} (Transfer Permission Request)`,
          targetUserId: task.creator_id,
          points: task.current_points,
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    res.json({ ok: true, transfer_permission_status: 'REQUESTED' });
  });

  // Approve or deny/revoke transfer permission on a fixed task (creator only)
  router.post('/tasks/:id/transfer-permission/respond', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { decision } = req.body as { decision?: string };
    if (decision !== 'APPROVE' && decision !== 'DENY') {
      return res.status(400).json({ error: 'Decision must be APPROVE or DENY.' });
    }

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          status: string;
          creator_id: string;
          assignee_id: string | null;
          current_points: number;
          is_fixed_assignment?: number;
        }
      | undefined;

    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (Number(task.is_fixed_assignment ?? 0) !== 1) {
      return res.status(400).json({ error: 'This task is not a fixed assignment.' });
    }
    if (task.creator_id !== user.id) {
      return res.status(403).json({
        error: 'Only the task creator can approve or deny transfer permission for a fixed task.',
      });
    }

    const nextPermission = decision === 'APPROVE' ? 'APPROVED' : 'DENIED';
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE tasks SET transfer_permission_status = ?, updated_at = ? WHERE id = ?`
      ).run(nextPermission, now, task.id);

      if (task.assignee_id) {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType:
            decision === 'APPROVE'
              ? BUILTIN_EVENTS.APPROVAL_GRANTED
              : BUILTIN_EVENTS.APPROVAL_REJECTED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: `${task.title} (Transfer Permission ${decision === 'APPROVE' ? 'Approved' : 'Denied'})`,
            targetUserId: task.assignee_id,
            reason:
              decision === 'APPROVE'
                ? 'Creator granted transfer permission'
                : 'Creator kept this fixed task locked to you',
          },
        });
      }
    })();

    processOutboxEvents(db, broadcaster);
    res.json({ ok: true, transfer_permission_status: nextPermission });
  });

  // Submit a Task Modification Request (accepted or allotted user -> creator)
  router.post('/tasks/:id/modify-requests', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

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

    if (!task) return res.status(404).json({ error: 'Task not found' });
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
        `SELECT id FROM task_modify_requests WHERE task_id = ? AND org_id = ? AND status = 'PENDING' LIMIT 1`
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
      request_type?: 'MODIFY' | 'PAUSE';
      proposed_title?: string | null;
      proposed_description?: string | null;
      proposed_points?: number | string | null;
      proposed_completion_deadline?: string | null;
      proposed_assignee_id?: string | null;
      proposed_status?: string | null;
      reason?: string | null;
    };

    const cleanRequestType: 'MODIFY' | 'PAUSE' =
      String(request_type || '').toUpperCase() === 'PAUSE' ? 'PAUSE' : 'MODIFY';

    if (cleanRequestType === 'PAUSE' && task.status === 'PAUSED') {
      return res.status(409).json({ error: 'This task is already paused.' });
    }

    let cleanTitle: string | null = null;
    if (proposed_title !== undefined && proposed_title !== null && String(proposed_title).trim() !== '') {
      const trimmed = String(proposed_title).trim();
      if (trimmed.length > 200) {
        return res.status(400).json({ error: 'Proposed title must be 200 characters or fewer.' });
      }
      if (trimmed !== task.title) {
        cleanTitle = trimmed;
      }
    }

    let cleanDesc: string | null = null;
    if (proposed_description !== undefined && proposed_description !== null) {
      const trimmed = String(proposed_description).trim();
      if (trimmed.length > 4000) {
        return res.status(400).json({ error: 'Proposed description must be 4000 characters or fewer.' });
      }
      if (trimmed !== (task.description || '').trim()) {
        cleanDesc = trimmed;
      }
    }

    let cleanPoints: number | null = null;
    if (proposed_points !== undefined && proposed_points !== null && String(proposed_points).trim() !== '') {
      const parsedPts = Math.round(Number(proposed_points));
      if (Number.isNaN(parsedPts) || parsedPts < 10 || parsedPts > 1_000_000) {
        return res.status(400).json({ error: 'Proposed points must be between 10 and 1,000,000.' });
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
        return res.status(400).json({ error: 'Invalid proposed completion date and time.' });
      }
      if (parsedMs <= Date.now()) {
        return res.status(400).json({ error: 'Proposed time limit must be in the future.' });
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
        return res.status(404).json({ error: 'Selected user was not found in your organization.' });
      }
      if (matchedUser.id !== task.assignee_id) {
        cleanAssigneeId = matchedUser.id;
      }
    }

    const cleanProposedStatus: string | null =
      cleanRequestType === 'PAUSE'
        ? 'PAUSED'
        : proposed_status && ['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'REOPENED'].includes(String(proposed_status))
        ? String(proposed_status)
        : null;

    const cleanReason = String(reason || '').trim().slice(0, 1000);
    if (cleanRequestType === 'PAUSE' && !cleanReason) {
      return res.status(400).json({
        error: 'Please enter a reason note explaining why you are requesting to pause this task.',
      });
    }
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
        error: 'Specify at least one change (title, description, points, time limit, user, pause) or a reason.',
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

      // Log pause request reason as a shared task note so it is permanently recorded in task notes
      if (cleanRequestType === 'PAUSE' && cleanReason) {
        db.prepare(
          `INSERT INTO task_notes
           (id, org_id, target_type, target_id, task_id, author_id, note_type, visibility, title, body, requires_ack, assigned_to_id, mentions_json, current_version, created_at, updated_at)
           VALUES (?, ?, 'TASK', ?, ?, ?, 'IMPORTANT', 'SHARED', 'Pause Request Reason', ?, 0, ?, '[]', 1, ?, ?)`
        ).run(
          `note_${crypto.randomUUID()}`,
          task.org_id,
          task.id,
          task.id,
          user.id,
          cleanReason,
          task.creator_id,
          now,
          now
        );
      }

      db.prepare(`UPDATE tasks SET updated_at = ? WHERE id = ?`).run(now, task.id);

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.APPROVAL_REQUESTED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle:
            cleanRequestType === 'PAUSE'
              ? `${task.title} (Pause Request by ${user.name})`
              : `${task.title} (Modify Request by ${user.name})`,
          points: cleanPoints ?? task.current_points,
          targetUserId: task.creator_id,
          modifyRequestId: reqId,
          reason:
            cleanReason ||
            (cleanRequestType === 'PAUSE'
              ? 'Task holder requested to pause this task'
              : 'Allotted user requested task modifications'),
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    if (broadcaster) {
      broadcaster([user.id, task.creator_id], 'workspace:sync', {
        reason: cleanRequestType === 'PAUSE' ? 'PAUSE_REQUEST_CREATED' : 'MODIFY_REQUEST_CREATED',
      });
    }
    res.status(201).json({ ok: true, id: reqId, request_type: cleanRequestType, status: 'PENDING' });
  });

  // Creator Responds to Modification Request (Approve with any edits OR Decline)
  router.post('/tasks/:id/modify-requests/:reqId/respond', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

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

    if (!task) return res.status(404).json({ error: 'Task not found' });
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

    if (!modReq) return res.status(404).json({ error: 'Modification request not found' });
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
      return res.status(400).json({ error: 'Decision must be APPROVE or DECLINE.' });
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
      return res.json({ ok: true, id: modReq.id, status: 'DECLINED' });
    }

    // APPROVE: Creator can pause, edit time, points, title, description, shift user, or change task status freely
    const nextTitle =
      title !== undefined
        ? String(title).trim()
        : modReq.proposed_title !== null
        ? modReq.proposed_title
        : task.title;
    if (!nextTitle || nextTitle.length > 200) {
      return res.status(400).json({ error: 'Task title is required and must be 200 characters or fewer.' });
    }

    const nextDesc =
      description !== undefined
        ? String(description).trim()
        : modReq.proposed_description !== null
        ? modReq.proposed_description
        : task.description;
    if (nextDesc.length > 4000) {
      return res.status(400).json({ error: 'Description must be 4000 characters or fewer.' });
    }

    const rawPoints =
      points !== undefined && String(points).trim() !== ''
        ? points
        : modReq.proposed_points !== null
        ? modReq.proposed_points
        : task.current_points;
    const nextPoints = Math.round(Number(rawPoints));
    if (Number.isNaN(nextPoints) || nextPoints < 10 || nextPoints > 1_000_000) {
      return res.status(400).json({ error: 'Reward points must be between 10 and 1,000,000.' });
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
        return res.status(400).json({ error: 'Invalid completion date and time.' });
      }
      const nextIso = new Date(parsedMs).toISOString();
      if (nextIso !== task.completion_deadline) {
        if (parsedMs <= Date.now()) {
          return res.status(400).json({ error: 'New completion date and time must be in the future.' });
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
        return res.status(404).json({ error: 'Selected user was not found in your organization.' });
      }
      if (matched.id !== task.assignee_id) {
        nextAssigneeId = matched.id;
        assigneeChanged = true;
      }
    }

    const allowedCreatorStatuses = ['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'REOPENED', 'CANCELLED'];
    let nextStatus = task.status;
    if (targetStatus !== undefined && targetStatus !== null && String(targetStatus).trim() !== '') {
      const candidateStatus = String(targetStatus).trim().toUpperCase();
      if (!allowedCreatorStatuses.includes(candidateStatus)) {
        return res.status(400).json({ error: `Invalid target status "${candidateStatus}".` });
      }
      nextStatus = candidateStatus;
    } else if (modReq.proposed_status && allowedCreatorStatuses.includes(modReq.proposed_status)) {
      nextStatus = modReq.proposed_status;
    } else if (isPauseReq) {
      nextStatus = 'PAUSED';
    }
    const statusChanged = nextStatus !== task.status;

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
             transfer_permission_status = CASE WHEN ? = 1 THEN 'NONE' ELSE transfer_permission_status END,
             base_points = ?, current_points = ?, last_decay_notified_points = ?,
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
        assigneeChanged ? 1 : 0,
        nextPoints,
        nextPoints,
        nextPoints,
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

      if (statusChanged && nextStatus === 'PAUSED') {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.TASK_PAUSED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: nextTitle,
            points: nextPoints,
            reason: cleanNote || modReq.reason || 'Paused by creator',
          },
        });
      } else {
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
      }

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

  // Edit Task & Rewards BEFORE Acceptance (Creator only)
  router.patch('/tasks/:id', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const task = db
      .prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          description: string;
          task_type: 'INDIVIDUAL' | 'GROUP';
          visibility: 'PRIVATE' | 'GROUP' | 'ORG_MARKETPLACE';
          status: string;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          base_points: number;
          current_points: number;
          decay_floor_points: number;
          acceptance_deadline: string | null;
          completion_deadline: string | null;
        }
      | undefined;

    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.creator_id !== user.id) {
      return res.status(403).json({ error: 'Only the task creator can edit this task.' });
    }

    const PRE_ACCEPTANCE_STATUSES = ['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'];
    if (!PRE_ACCEPTANCE_STATUSES.includes(task.status)) {
      return res.status(409).json({
        error: 'This task has already been accepted. Task details are locked and only reward points can be increased.',
      });
    }

    const {
      title,
      description,
      task_type,
      assignee_id,
      group_id,
      base_points,
      completion_deadline,
      republish,
    } = req.body as {
      title?: string;
      description?: string;
      task_type?: 'INDIVIDUAL' | 'GROUP';
      assignee_id?: string | null;
      group_id?: string | null;
      base_points?: number;
      completion_deadline?: string | null;
      republish?: boolean;
    };

    const nextTitle = title !== undefined ? String(title).trim() : task.title;
    if (!nextTitle) return res.status(400).json({ error: 'Task title is required.' });

    const nextDesc = description !== undefined ? String(description).trim() : task.description;
    if (task_type !== undefined && !['INDIVIDUAL', 'GROUP'].includes(task_type)) {
      return res.status(400).json({ error: 'Invalid task assignment type. Choose User or Group.' });
    }
    const nextType =
      task_type && ['INDIVIDUAL', 'GROUP'].includes(task_type)
        ? task_type
        : task.task_type;

    let nextAssigneeId: string | null = null;
    let nextGroupId: string | null = null;

    if (nextType === 'INDIVIDUAL') {
      const candidate = assignee_id !== undefined ? assignee_id : task.assignee_id;
      if (!candidate) {
        return res.status(400).json({ error: 'Please select a user to assign this task.' });
      }
      const cleanAss = String(candidate).trim().replace(/^@+/, '');
      const matched = db
        .prepare(
          `SELECT id FROM users
           WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
        )
        .get(user.org_id, cleanAss, cleanAss, cleanAss, cleanAss) as { id: string } | undefined;
      if (!matched) {
        return res.status(404).json({ error: `Receiver "${cleanAss}" was not found.` });
      }
      nextAssigneeId = matched.id;
    } else if (nextType === 'GROUP') {
      const candidateGrp = group_id !== undefined ? group_id : task.group_id;
      if (!candidateGrp) {
        return res.status(400).json({ error: 'Please select a group for this task.' });
      }
      const grp = db
        .prepare('SELECT id FROM groups WHERE id = ? AND org_id = ?')
        .get(candidateGrp, user.org_id) as { id: string } | undefined;
      if (!grp) {
        return res.status(404).json({ error: 'Selected group was not found.' });
      }
      nextGroupId = grp.id;
    }

    let nextPoints = task.current_points;
    if (base_points !== undefined) {
      const parsedPts = Math.round(Number(base_points));
      if (Number.isNaN(parsedPts) || parsedPts < 10) {
        return res.status(400).json({ error: 'Reward points must be at least 10.' });
      }
      nextPoints = parsedPts;
    }

    let nextCompDeadline = task.completion_deadline;
    let nextAccDeadline = task.acceptance_deadline;
    let deadlineChanged = false;
    if (completion_deadline !== undefined && completion_deadline !== null) {
      const parsedMs = new Date(completion_deadline).getTime();
      if (Number.isNaN(parsedMs)) {
        return res.status(400).json({ error: 'Invalid completion date and time.' });
      }
      if (parsedMs <= Date.now()) {
        return res.status(400).json({ error: 'Completion date and time must be in the future.' });
      }
      nextCompDeadline = new Date(parsedMs).toISOString();
      nextAccDeadline = nextCompDeadline;
      deadlineChanged = nextCompDeadline !== task.completion_deadline;
    } else if (republish) {
      const existingMs = task.completion_deadline ? new Date(task.completion_deadline).getTime() : 0;
      if (!existingMs || existingMs <= Date.now()) {
        return res.status(400).json({
          error: 'Please select a future date and time to republish this task.',
        });
      }
      nextAccDeadline = task.completion_deadline;
    }

    const nextVis = nextType === 'GROUP' ? 'GROUP' : 'PRIVATE';
    const isRepublishAction = Boolean(republish);
    const keepUnpublishedStatus = !isRepublishAction && ['RETURNED', 'EXPIRED', 'DRAFT'].includes(task.status);
    const nextStatus = keepUnpublishedStatus
      ? task.status
      : nextAssigneeId
      ? 'ASSIGNED'
      : 'PUBLISHED';
    const ptsDelta = nextPoints - task.current_points;
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `UPDATE tasks
         SET title = ?, description = ?, task_type = ?, visibility = ?, status = ?,
             assignee_id = ?, group_id = ?,
             base_points = ?, current_points = ?, last_decay_notified_points = ?,
             decay_floor_points = ?,
             acceptance_deadline = ?, completion_deadline = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        nextTitle,
        nextDesc,
        nextType,
        nextVis,
        nextStatus,
        nextAssigneeId,
        nextGroupId,
        nextPoints,
        nextPoints,
        nextPoints,
        Math.round(nextPoints * 0.5),
        nextAccDeadline,
        nextCompDeadline,
        now,
        task.id
      );

      if (deadlineChanged || isRepublishAction) {
        rescheduleTaskReminders(db, task.id);
      }

      if (isRepublishAction) {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.TASK_REPUBLISHED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: nextTitle,
            points: nextPoints,
            actorName: user.name,
          },
        });
      } else {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.TASK_UPDATED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: { taskId: task.id, taskTitle: nextTitle, points: nextPoints },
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
            reason: isRepublishAction ? 'Creator republished task with updated reward' : 'Creator edited pre-acceptance reward',
            status: nextStatus,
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

    res.json({ ok: true, id: task.id, status: nextStatus });
  });

  // Delete Task (Creator only — allowed for returned, expired, or pre-acceptance tasks)
  router.delete('/tasks/:id', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const task = db
      .prepare('SELECT id, org_id, title, status, creator_id FROM tasks WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | { id: string; org_id: string; title: string; status: string; creator_id: string }
      | undefined;

    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.creator_id !== user.id) {
      return res.status(403).json({ error: 'Only the task creator can delete this task.' });
    }

    const DELETABLE_STATUSES = ['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED', 'CANCELLED'];
    if (!DELETABLE_STATUSES.includes(task.status)) {
      return res.status(409).json({
        error: 'Task cannot be deleted after it has been accepted or completed.',
      });
    }

    const orgUsers = db
      .prepare('SELECT id FROM users WHERE org_id = ?')
      .all(task.org_id) as Array<{ id: string }>;

    db.transaction(() => {
      db.prepare('UPDATE points_ledger SET task_id = NULL WHERE task_id = ?').run(task.id);
      db.prepare('DELETE FROM notifications WHERE task_id = ?').run(task.id);
      db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
      for (const ou of orgUsers) {
        recomputeUnreadCounters(db, ou.id);
      }
    })();

    if (broadcaster) {
      broadcaster(
        orgUsers.map((u) => u.id),
        'counters:sync',
        { deletedTaskId: task.id }
      );
    }

    res.json({ ok: true, deletedTaskId: task.id });
  });

  // Update Reward Points (Before acceptance: increase/decrease allowed; After acceptance: increase ONLY)
  router.patch('/tasks/:id/reward', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { newPoints, reason } = req.body as { newPoints: number; reason?: string };

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          creator_id: string;
          current_points: number;
          status: string;
          completion_deadline: string | null;
        }
      | undefined;
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.creator_id !== user.id) {
      return res.status(403).json({ error: 'Only the task creator can modify reward points.' });
    }
    if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status)) {
      return res.status(409).json({ error: `Cannot modify reward points when task is ${task.status}.` });
    }

    const parsedPts = Math.round(Number(newPoints));
    if (Number.isNaN(parsedPts) || parsedPts < 10) {
      return res.status(400).json({ error: 'Reward points must be at least 10.' });
    }

    const prevPts = task.current_points;
    const isAccepted = !['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'].includes(task.status);
    if (isAccepted && parsedPts < prevPts) {
      return res.status(409).json({
        error: 'After a task is accepted, reward points can only be increased — decreasing points is not allowed.',
      });
    }

    const updatedPts = parsedPts;
    const delta = updatedPts - prevPts;
    if (delta === 0) return res.json({ ok: true, previousPoints: prevPts, currentPoints: updatedPts, delta: 0 });

    const now = new Date().toISOString();
    db.transaction(() => {
      if (isAccepted) {
        db.prepare(
          `UPDATE tasks SET current_points = ?, last_decay_notified_points = ?, updated_at = ? WHERE id = ?`
        ).run(updatedPts, updatedPts, now, task.id);
      } else {
        db.prepare(
          `UPDATE tasks SET base_points = ?, current_points = ?, last_decay_notified_points = ?, updated_at = ? WHERE id = ?`
        ).run(updatedPts, updatedPts, updatedPts, now, task.id);
      }

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: delta > 0 ? BUILTIN_EVENTS.POINTS_INCREASED : BUILTIN_EVENTS.POINTS_DECREASED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          actorName: user.name,
          previousPoints: prevPts,
          newPoints: updatedPts,
          delta: delta > 0 ? delta : Math.abs(delta),
          signedDelta: delta,
          reason: reason || 'Creator reward adjustment',
          status: task.status,
          completionDeadline: task.completion_deadline,
        },
      });
    })();

    processOutboxEvents(db, broadcaster);
    if (broadcaster) {
      const orgUsers = db.prepare('SELECT id FROM users WHERE org_id = ?').all(task.org_id) as Array<{ id: string }>;
      broadcaster(orgUsers.map((u) => u.id), 'task:reward_updated', {
        taskId: task.id,
        previousPoints: prevPts,
        newPoints: updatedPts,
        delta,
      });
    }
    res.json({ ok: true, previousPoints: prevPts, currentPoints: updatedPts, delta });
  });

  // Update Task Status (Start, Pause, Resume, Block, Submit, Complete, Cancel, Republish, Reassign)
  router.patch('/tasks/:id/status', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { status, reason, assignee_id, completion_minutes } = req.body as {
      status: string;
      reason?: string;
      assignee_id?: string | null;
      completion_minutes?: number;
    };

    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | {
          id: string;
          org_id: string;
          title: string;
          task_type: string;
          visibility: string;
          status: string;
          creator_id: string;
          assignee_id: string | null;
          group_id: string | null;
          pending_transfer_from_id: string | null;
          pending_transfer_to_id: string | null;
          verifier_id: string | null;
          approver_id: string | null;
          current_points: number;
          requires_approval: number;
          requires_verification: number;
        }
      | undefined;

    if (!task || !canViewTask(db, user, task)) {
      return res.status(404).json({ error: 'Task not found or unauthorized' });
    }

    if (['SUBMITTED', 'COMPLETED'].includes(status) && task.pending_transfer_to_id) {
      return res.status(409).json({
        error: 'Cannot submit or complete while a task transfer is pending acceptance.',
      });
    }

    if (status === 'PAUSED' && user.id !== task.creator_id) {
      return res.status(403).json({
        error: 'Task holder cannot pause directly. Please send a Pause Request with a reason note to the task creator.',
      });
    }

    if (
      status === 'SUBMITTED' &&
      task.assignee_id !== user.id &&
      task.creator_id !== user.id
    ) {
      return res.status(403).json({
        error: 'Only the current task holder can submit this task for completion.',
      });
    }

    if (
      status === 'COMPLETED' &&
      user.id !== task.creator_id &&
      user.id !== task.approver_id &&
      user.id !== task.verifier_id
    ) {
      return res.status(403).json({
        error: 'Only the task creator can finalize completion and reward payout.',
      });
    }

    const now = new Date().toISOString();
    let newDeadline: string | null = null;
    if (completion_minutes && completion_minutes > 0) {
      newDeadline = new Date(Date.now() + completion_minutes * 60_000).toISOString();
    }

    const savedPreSubmitStatus =
      status === 'SUBMITTED'
        ? ['ACCEPTED', 'IN_PROGRESS', 'REOPENED', 'PAUSED', 'BLOCKED'].includes(task.status)
          ? task.status
          : 'IN_PROGRESS'
        : null;

    db.transaction(() => {
      if (assignee_id !== undefined) {
        db.prepare(`UPDATE tasks SET status = ?, assignee_id = ?, updated_at = ? WHERE id = ?`).run(
          status,
          assignee_id,
          now,
          task.id
        );
      } else if (newDeadline) {
        db.prepare(`UPDATE tasks SET status = ?, completion_deadline = ?, acceptance_deadline = ?, updated_at = ? WHERE id = ?`).run(
          status,
          newDeadline,
          newDeadline,
          now,
          task.id
        );
        rescheduleTaskReminders(db, task.id);
      } else if (status === 'SUBMITTED') {
        db.prepare(
          `UPDATE tasks SET status = 'SUBMITTED', pre_submit_status = ?, last_submission_decision = NULL, last_submission_note = NULL, updated_at = ? WHERE id = ?`
        ).run(savedPreSubmitStatus, now, task.id);
      } else {
        db.prepare(`UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?`).run(status, now, task.id);
      }

      if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(status)) {
        cancelObsoleteReminders(db, task.id);
        db.prepare(`UPDATE notification_escalations SET status = 'RESOLVED' WHERE task_id = ? AND status = 'ACTIVE'`).run(
          task.id
        );
      }

      // Credit points when completed strictly to task.assignee_id (last user who holds & completes the task)
      if (status === 'COMPLETED' && task.status !== 'COMPLETED' && task.assignee_id) {
        db.prepare(`UPDATE tasks SET completed_by_id = ?, updated_at = ? WHERE id = ?`).run(
          task.assignee_id,
          now,
          task.id
        );

        appendTransferPathStep(db, {
          taskId: task.id,
          orgId: task.org_id,
          actionType: 'COMPLETED',
          fromUserId: task.creator_id,
          toUserId: task.assignee_id,
          note: `Approved by first creator & ${task.current_points} pts credited to final completer`,
          createdAt: now,
        });

        const assignee = db.prepare('SELECT name, user_code, points_balance FROM users WHERE id = ?').get(task.assignee_id) as {
          name: string;
          user_code: string;
          points_balance: number;
        };
        const newBal = (assignee?.points_balance ?? 0) + task.current_points;
        db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(newBal, task.assignee_id);
        db.prepare(
          `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'POINTS_CREDITED', ?, ?, ?)`
        ).run(
          `led_${crypto.randomUUID()}`,
          task.org_id,
          task.assignee_id,
          task.id,
          task.current_points,
          newBal,
          `Completed "${task.title}"`,
          task.creator_id,
          now
        );

        if (task.creator_id && task.creator_id !== task.assignee_id && task.current_points > 0) {
          const creatorRow = db
            .prepare('SELECT points_balance FROM users WHERE id = ?')
            .get(task.creator_id) as { points_balance: number } | undefined;
          const creatorNewBal = Math.max(0, (creatorRow?.points_balance ?? 0) - task.current_points);
          db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(creatorNewBal, task.creator_id);
          db.prepare(
            `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'TASK_POINTS_SPENT', ?, ?, ?)`
          ).run(
            `led_${crypto.randomUUID()}`,
            task.org_id,
            task.creator_id,
            task.id,
            -task.current_points,
            creatorNewBal,
            `Task reward issued to ${assignee?.name || task.assignee_id} for "${task.title}"`,
            task.assignee_id,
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
            targetUserId: task.assignee_id,
            delta: task.current_points,
            balanceAfter: newBal,
          },
        });
      }

      const eventMap: Record<string, string> = {
        IN_PROGRESS: BUILTIN_EVENTS.TASK_STARTED,
        PAUSED: BUILTIN_EVENTS.TASK_PAUSED,
        BLOCKED: BUILTIN_EVENTS.TASK_BLOCKED,
        SUBMITTED: BUILTIN_EVENTS.TASK_SUBMITTED,
        COMPLETED: task.task_type === 'GROUP' ? BUILTIN_EVENTS.GROUP_TASK_COMPLETED : BUILTIN_EVENTS.TASK_COMPLETED,
        CANCELLED: BUILTIN_EVENTS.TASK_CANCELLED,
        REOPENED: BUILTIN_EVENTS.TASK_REOPENED,
        PUBLISHED: BUILTIN_EVENTS.TASK_REPUBLISHED,
        ASSIGNED: BUILTIN_EVENTS.TASK_REASSIGNED,
      };
      const evtType = eventMap[status] || BUILTIN_EVENTS.TASK_UPDATED;

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: evtType,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: {
          taskId: task.id,
          taskTitle: task.title,
          points: task.current_points,
          reason: reason || '',
        },
      });

      if (status === 'SUBMITTED') {
        publishSystemEvent(db, {
          orgId: task.org_id,
          eventType: BUILTIN_EVENTS.APPROVAL_REQUESTED,
          entityType: 'TASK',
          entityId: task.id,
          actorId: user.id,
          payload: {
            taskId: task.id,
            taskTitle: `${task.title} (Submitted for Review)`,
            points: task.current_points,
            targetUserId: task.creator_id,
          },
        });
      }
    })();

    processOutboxEvents(db, broadcaster);
    if (broadcaster) {
      const targets = [user.id, task.creator_id, task.assignee_id].filter((x): x is string => Boolean(x));
      broadcaster(targets, 'workspace:sync', { reason: `TASK_STATUS_${status}` });
    }
    res.json({ ok: true, status });
  });

  // Creator Review of Submitted Task: ACCEPT (Complete + Credit), REVOKE (Return to User at Pre-Submission Stage), or DECLINE (Back to Pre-Submission Stage)
  router.post('/tasks/:id/submission-review', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { decision, note } = req.body as {
      decision?: 'ACCEPT' | 'REVOKE' | 'DECLINE';
      note?: string;
    };
    const cleanDecision = String(decision || '').toUpperCase();
    const cleanNote = String(note || '').trim().slice(0, 1000);

    if (!['ACCEPT', 'REVOKE', 'DECLINE'].includes(cleanDecision)) {
      return res.status(400).json({ error: 'Decision must be ACCEPT, REVOKE, or DECLINE.' });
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
          creator_id: string;
          assignee_id: string | null;
          pending_transfer_to_id: string | null;
          verifier_id: string | null;
          approver_id: string | null;
          current_points: number;
        }
      | undefined;

    if (!task) return res.status(404).json({ error: 'Task not found' });

    if (
      user.id !== task.creator_id &&
      user.id !== task.approver_id &&
      user.id !== task.verifier_id
    ) {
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

    const now = new Date().toISOString();
    let finalStatus = 'IN_PROGRESS';

    db.transaction(() => {
      if (cleanDecision === 'ACCEPT') {
        finalStatus = 'COMPLETED';
        db.prepare(
          `UPDATE tasks
           SET status = 'COMPLETED', completed_by_id = ?, pre_submit_status = NULL,
               last_submission_decision = 'ACCEPTED', last_submission_note = ?, updated_at = ?
           WHERE id = ?`
        ).run(task.assignee_id, cleanNote || null, now, task.id);

        cancelObsoleteReminders(db, task.id);
        db.prepare(
          `UPDATE notification_escalations SET status = 'RESOLVED' WHERE task_id = ? AND status = 'ACTIVE'`
        ).run(task.id);

        if (task.assignee_id) {
          appendTransferPathStep(db, {
            taskId: task.id,
            orgId: task.org_id,
            actionType: 'COMPLETED',
            fromUserId: task.creator_id,
            toUserId: task.assignee_id,
            note: cleanNote
              ? `Submission accepted by creator (${task.current_points} pts): ${cleanNote}`
              : `Submission accepted by creator & ${task.current_points} pts credited to final completer`,
            createdAt: now,
          });

          const assignee = db
            .prepare('SELECT name, user_code, points_balance FROM users WHERE id = ?')
            .get(task.assignee_id) as { name: string; user_code: string; points_balance: number };
          const newBal = (assignee?.points_balance ?? 0) + task.current_points;
          db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(newBal, task.assignee_id);
          db.prepare(
            `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'POINTS_CREDITED', ?, ?, ?)`
          ).run(
            `led_${crypto.randomUUID()}`,
            task.org_id,
            task.assignee_id,
            task.id,
            task.current_points,
            newBal,
            `Completed "${task.title}"`,
            task.creator_id,
            now
          );

          if (task.creator_id && task.creator_id !== task.assignee_id && task.current_points > 0) {
            const creatorRow = db
              .prepare('SELECT points_balance FROM users WHERE id = ?')
              .get(task.creator_id) as { points_balance: number } | undefined;
            const creatorNewBal = Math.max(0, (creatorRow?.points_balance ?? 0) - task.current_points);
            db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(creatorNewBal, task.creator_id);
            db.prepare(
              `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'TASK_POINTS_SPENT', ?, ?, ?)`
            ).run(
              `led_${crypto.randomUUID()}`,
              task.org_id,
              task.creator_id,
              task.id,
              -task.current_points,
              creatorNewBal,
              `Task reward issued to ${assignee?.name || task.assignee_id} for "${task.title}"`,
              task.assignee_id,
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
              targetUserId: task.assignee_id,
              delta: task.current_points,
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
      } else {
        // REVOKE (return to user) or DECLINE -> returns task back to the task holder at pre-submission stage
        const prior = task.pre_submit_status;
        finalStatus = prior === 'ACCEPTED' ? 'ACCEPTED' : 'IN_PROGRESS';
        const decisionTag = cleanDecision === 'REVOKE' ? 'REVOKED' : 'DECLINED';
        const noteTitle =
          cleanDecision === 'REVOKE'
            ? 'Submission Revoked — Returned to User'
            : 'Submission Declined by Creator';
        const defaultReason =
          cleanDecision === 'REVOKE'
            ? 'Creator revoked submission and returned the task to pre-submission stage'
            : 'Creator declined submission and sent the task back to pre-submission stage';

        db.prepare(
          `UPDATE tasks
           SET status = ?, pre_submit_status = NULL,
               last_submission_decision = ?, last_submission_note = ?, updated_at = ?
           WHERE id = ?`
        ).run(finalStatus, decisionTag, cleanNote || defaultReason, now, task.id);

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
    if (broadcaster) {
      const targets = [user.id, task.creator_id, task.assignee_id].filter((x): x is string => Boolean(x));
      broadcaster(targets, 'workspace:sync', { reason: `SUBMISSION_${cleanDecision}` });
    }
    res.json({ ok: true, decision: cleanDecision, status: finalStatus });
  });

  // Update Deadline (cancels obsolete reminders & reschedules)
  router.patch('/tasks/:id/deadline', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { completion_deadline, acceptance_deadline } = req.body as {
      completion_deadline?: string;
      acceptance_deadline?: string;
    };
    const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(req.params.id, user.org_id) as
      | { id: string; org_id: string; title: string; creator_id: string; status: string }
      | undefined;
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.creator_id !== user.id) {
      return res.status(403).json({ error: 'Only the task creator can update the deadline.' });
    }
    if (!['DRAFT', 'PUBLISHED', 'ASSIGNED', 'RETURNED', 'EXPIRED'].includes(task.status)) {
      return res.status(409).json({
        error: 'Deadline cannot be changed after the task has been accepted.',
      });
    }

    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE tasks SET
           completion_deadline = COALESCE(?, completion_deadline),
           acceptance_deadline = COALESCE(?, acceptance_deadline),
           updated_at = ?
         WHERE id = ?`
      ).run(completion_deadline || null, acceptance_deadline || null, now, task.id);

      rescheduleTaskReminders(db, task.id);

      publishSystemEvent(db, {
        orgId: task.org_id,
        eventType: BUILTIN_EVENTS.DEADLINE_CHANGED,
        entityType: 'TASK',
        entityId: task.id,
        actorId: user.id,
        payload: { taskId: task.id, taskTitle: task.title },
      });
    })();

    processOutboxEvents(db, broadcaster);
    res.json({ ok: true });
  });

  // Steps & Subtasks completion (activates dependent next step!)
  router.patch('/steps/:id', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { status } = req.body as { status: 'IN_PROGRESS' | 'BLOCKED' | 'COMPLETED' };

    const step = db
      .prepare(
        `SELECT ts.*, t.org_id, t.title AS task_title
         FROM task_steps ts JOIN tasks t ON t.id = ts.task_id
         WHERE ts.id = ? AND t.org_id = ?`
      )
      .get(req.params.id, user.org_id) as
      | { id: string; task_id: string; title: string; org_id: string; task_title: string }
      | undefined;
    if (!step) return res.status(404).json({ error: 'Step not found' });

    db.transaction(() => {
      db.prepare('UPDATE task_steps SET status = ? WHERE id = ?').run(status, step.id);

      const evt =
        status === 'COMPLETED'
          ? BUILTIN_EVENTS.STEP_COMPLETED
          : status === 'BLOCKED'
          ? BUILTIN_EVENTS.STEP_BLOCKED
          : BUILTIN_EVENTS.STEP_STARTED;

      publishSystemEvent(db, {
        orgId: step.org_id,
        eventType: evt,
        entityType: 'STEP',
        entityId: step.id,
        actorId: user.id,
        payload: { taskId: step.task_id, taskTitle: step.task_title, stepTitle: step.title },
      });

      if (status === 'COMPLETED') {
        const dependentSteps = db
          .prepare(`SELECT * FROM task_steps WHERE depends_on_step_id = ? AND status = 'PENDING'`)
          .all(step.id) as Array<{ id: string; title: string; assignee_id: string | null }>;
        for (const dep of dependentSteps) {
          db.prepare(`UPDATE task_steps SET status = 'ACTIVE' WHERE id = ?`).run(dep.id);
          publishSystemEvent(db, {
            orgId: step.org_id,
            eventType: BUILTIN_EVENTS.NEXT_STEP_ACTIVATED,
            entityType: 'STEP',
            entityId: dep.id,
            actorId: user.id,
            payload: {
              taskId: step.task_id,
              taskTitle: step.task_title,
              stepTitle: dep.title,
              targetUserId: dep.assignee_id,
            },
          });
        }
      }
    })();

    processOutboxEvents(db, broadcaster);
    res.json({ ok: true });
  });

  router.patch('/subtasks/:id', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { status } = req.body as { status: 'PENDING' | 'COMPLETED' };
    const sub = db
      .prepare(
        `SELECT s.*, t.org_id, t.title AS task_title
         FROM task_subtasks s JOIN tasks t ON t.id = s.task_id
         WHERE s.id = ? AND t.org_id = ?`
      )
      .get(req.params.id, user.org_id) as
      | { id: string; task_id: string; title: string; org_id: string; task_title: string }
      | undefined;
    if (!sub) return res.status(404).json({ error: 'Subtask not found' });

    db.prepare('UPDATE task_subtasks SET status = ? WHERE id = ?').run(status, sub.id);
    if (status === 'COMPLETED') {
      publishSystemEvent(db, {
        orgId: sub.org_id,
        eventType: BUILTIN_EVENTS.SUBTASK_COMPLETED,
        entityType: 'SUBTASK',
        entityId: sub.id,
        actorId: user.id,
        payload: { taskId: sub.task_id, taskTitle: sub.task_title, subtaskTitle: sub.title },
      });
      processOutboxEvents(db, broadcaster);
    }
    res.json({ ok: true });
  });

  // 4. Universal Notes & Comments
  router.get('/notes', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const taskId = req.query.taskId as string | undefined;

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
           AND (t.id IS NULL OR t.visibility != 'PRIVATE' OR t.creator_id = ? OR t.assignee_id = ? OR t.verifier_id = ? OR t.approver_id = ?)
         ORDER BY tn.created_at DESC`
      )
      .all(
        ...(taskId
          ? [user.id, user.org_id, taskId, user.id, user.id, user.id, user.id, user.id, user.id]
          : [user.id, user.org_id, user.id, user.id, user.id, user.id, user.id, user.id])
      ) as Array<Record<string, unknown> & { mentions_json: string; requires_ack: number; read_at: string | null; acknowledged_at: string | null }>;

    res.json({
      notes: rows.map((n) => ({
        ...n,
        mentions: JSON.parse(n.mentions_json || '[]'),
        requires_ack: n.requires_ack === 1,
        is_read: Boolean(n.read_at),
        is_acknowledged: Boolean(n.acknowledged_at),
      })),
    });
  });

  router.post('/notes', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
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
      return res.status(400).json({ error: 'Note content is required' });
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
      if (!relatedTask || !canViewTask(db, user, relatedTask)) {
        return res.status(404).json({ error: 'Task not found or unauthorized' });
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
    res.status(201).json({ id: noteId });
  });

  router.post('/notes/:id/ack', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO task_note_acknowledgements (id, note_id, user_id, read_at, acknowledged_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(note_id, user_id) DO UPDATE SET
         read_at = COALESCE(read_at, excluded.read_at),
         acknowledged_at = excluded.acknowledged_at`
    ).run(`nack_${crypto.randomUUID()}`, req.params.id, user.id, now, now);
    res.json({ ok: true });
  });

  router.post('/notes/:id/read', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO task_note_acknowledgements (id, note_id, user_id, read_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(note_id, user_id) DO UPDATE SET
         read_at = COALESCE(read_at, excluded.read_at)`
    ).run(`nack_${crypto.randomUUID()}`, req.params.id, user.id, now);
    res.json({ ok: true });
  });

  // Per-Task Direct Chat (Writer <-> Task Creator, isolated per task from general Chat Box)
  router.get('/tasks/:id/comments', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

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

    if (!task || !canViewTask(db, user, task)) {
      return res.status(404).json({ error: 'Task not found or unauthorized' });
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
      const isGroupMember = Boolean(
        db
          .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
          .get(task.group_id, user.id)
      );
      if (!isDirectParticipant && !isGroupMember) {
        return res.status(403).json({ error: 'Only group members or task participants can view this group task chat.' });
      }
    }

    let rows: Array<Record<string, unknown> & { mentions_json: string }>;

    if (isGroupTask || isCreator) {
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
             AND (
               (c.author_id = ? AND (c.recipient_id = ? OR c.recipient_id IS NULL))
               OR (c.author_id = ? AND (c.recipient_id = ? OR c.recipient_id IS NULL))
             )
           ORDER BY c.created_at ASC`
        )
        .all(task.id, user.org_id, user.id, task.creator_id, task.creator_id, user.id) as Array<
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
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { body, parent_comment_id, mentions, recipient_id } = req.body as {
      body?: string;
      parent_comment_id?: string | null;
      mentions?: string[];
      recipient_id?: string | null;
    };

    const cleanBody = String(body || '').trim();
    if (!cleanBody) return res.status(400).json({ error: 'Message cannot be empty.' });
    if (cleanBody.length > 2000) {
      return res.status(400).json({ error: 'Message cannot exceed 2000 characters.' });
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
    if (!task || !canViewTask(db, user, task)) {
      return res.status(404).json({ error: 'Task not found or unauthorized' });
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
      const isGroupMember = Boolean(
        db
          .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
          .get(task.group_id, user.id)
      );
      if (!isDirectParticipant && !isGroupMember) {
        return res.status(403).json({ error: 'Only group members or task participants can send messages in this group task chat.' });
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
          return res.status(404).json({ error: 'Selected recipient was not found in your organization.' });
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

  // 5. Messages (Authorized Group & Direct Added-User Chat)
  router.get('/messages', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ messages: loadMessagesForUser(user) });
  });

  router.post('/messages', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { scope_type, scope_id, recipient_id, body } = req.body as {
      scope_type?: 'INDIVIDUAL' | 'GROUP';
      scope_id?: string;
      recipient_id?: string | null;
      body?: string;
    };

    const cleanBody = String(body || '').trim();
    if (!cleanBody) return res.status(400).json({ error: 'Message body is required.' });
    if (cleanBody.length > 2000) {
      return res.status(400).json({ error: 'Message cannot exceed 2000 characters.' });
    }
    if (scope_type !== 'INDIVIDUAL' && scope_type !== 'GROUP') {
      return res.status(400).json({ error: 'Invalid chat scope type.' });
    }

    let resolvedScopeId = String(scope_id || '').trim();
    let resolvedRecipientId: string | null = null;
    let recipientName: string | null = null;
    let recipientUserCode: string | null = null;
    let broadcastTargets: string[] = [user.id];

    if (scope_type === 'INDIVIDUAL') {
      const targetId = String(recipient_id || scope_id || '').trim();
      if (!targetId || targetId === user.id) {
        return res.status(400).json({ error: 'Please select an added user to chat with.' });
      }
      const target = db
        .prepare('SELECT id, name, user_code, org_id FROM users WHERE id = ? AND org_id = ?')
        .get(targetId, user.org_id) as
        | { id: string; name: string; user_code: string; org_id: string }
        | undefined;
      if (!target) {
        return res.status(404).json({ error: 'Recipient user not found.' });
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
        return res.status(400).json({ error: 'Group ID is required for group chat.' });
      }
      const group = db
        .prepare('SELECT id, org_id FROM groups WHERE id = ? AND org_id = ?')
        .get(resolvedScopeId, user.org_id) as { id: string; org_id: string } | undefined;
      if (!group) {
        return res.status(404).json({ error: 'Group not found.' });
      }
      const isMember = db
        .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
        .get(group.id, user.id);
      if (!isMember) {
        return res.status(403).json({ error: 'Only group members can send messages in this group.' });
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
    res.status(201).json({ id: mid, message: createdMessage });
  });

  // 6. Central Notification Center & Lifecycle
  router.get('/notifications', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const filters = req.query as Record<string, string | undefined>;
    res.json(loadNotificationsForUser(user, filters));
  });

  // Mark notification read (stops temporary blinking, keeps persistent warning if P0/P1 unresolved)
  router.post('/notifications/:notificationId/read', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const now = new Date().toISOString();
    const deviceId = (req.body?.deviceId as string) || 'web-session';

    db.transaction(() => {
      db.prepare(
        `UPDATE notification_recipients
         SET is_read = 1, blink_active = 0, read_at = COALESCE(read_at, ?),
             lifecycle_state = CASE WHEN lifecycle_state IN ('CREATED','QUEUED','SENT','DELIVERED','SNOOZED') THEN 'READ' ELSE lifecycle_state END,
             updated_at = ?
         WHERE notification_id = ? AND user_id = ?`
      ).run(now, now, req.params.notificationId, user.id);

      db.prepare(
        `INSERT OR IGNORE INTO notification_read_receipts (id, notification_id, user_id, device_id, read_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(`rr_${crypto.randomUUID()}`, req.params.notificationId, user.id, deviceId, now);

      recomputeUnreadCounters(db, user.id);
    })();

    if (broadcaster) {
      broadcaster([user.id], 'counters:sync', { notificationId: req.params.notificationId, action: 'READ' });
    }
    res.json({ ok: true });
  });

  router.post('/notifications/read-all', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `UPDATE notification_recipients
         SET is_read = 1, blink_active = 0, read_at = COALESCE(read_at, ?),
             lifecycle_state = CASE WHEN lifecycle_state IN ('CREATED','QUEUED','SENT','DELIVERED') THEN 'READ' ELSE lifecycle_state END,
             updated_at = ?
         WHERE user_id = ? AND org_id = ? AND is_read = 0`
      ).run(now, now, user.id, user.org_id);
      recomputeUnreadCounters(db, user.id);
    })();

    if (broadcaster) {
      broadcaster([user.id], 'counters:sync', { action: 'READ_ALL' });
    }
    res.json({ ok: true });
  });

  router.post('/notifications/:notificationId/acknowledge', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `UPDATE notification_recipients
         SET is_read = 1, is_acknowledged = 1, blink_active = 0,
             read_at = COALESCE(read_at, ?), acknowledged_at = COALESCE(acknowledged_at, ?),
             lifecycle_state = 'ACKNOWLEDGED', updated_at = ?
         WHERE notification_id = ? AND user_id = ?`
      ).run(now, now, now, req.params.notificationId, user.id);

      db.prepare(
        `INSERT OR IGNORE INTO notification_acknowledgements (id, notification_id, user_id, device_id, note, acknowledged_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(`ack_${crypto.randomUUID()}`, req.params.notificationId, user.id, 'web-session', req.body?.note || '', now);

      recomputeUnreadCounters(db, user.id);
    })();

    if (broadcaster) broadcaster([user.id], 'counters:sync', { action: 'ACKNOWLEDGE' });
    res.json({ ok: true });
  });

  router.post('/notifications/:notificationId/snooze', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const minutes = Math.max(1, Number(req.body?.minutes ?? 15));
    const until = new Date(Date.now() + minutes * 60_000).toISOString();
    const now = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `UPDATE notification_recipients
         SET lifecycle_state = 'SNOOZED', snoozed_until = ?, blink_active = 0, updated_at = ?
         WHERE notification_id = ? AND user_id = ?`
      ).run(until, now, req.params.notificationId, user.id);

      db.prepare(
        `INSERT INTO notification_snoozes (id, notification_id, user_id, snoozed_until, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(`snz_${crypto.randomUUID()}`, req.params.notificationId, user.id, until, now);
    })();

    res.json({ ok: true, snoozed_until: until });
  });

  router.post('/notifications/:notificationId/archive', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE notification_recipients
         SET is_archived = 1, is_read = 1, blink_active = 0, lifecycle_state = 'ARCHIVED', updated_at = ?
         WHERE notification_id = ? AND user_id = ?`
      ).run(now, req.params.notificationId, user.id);
      recomputeUnreadCounters(db, user.id);
    })();
    if (broadcaster) broadcaster([user.id], 'counters:sync', { action: 'ARCHIVE' });
    res.json({ ok: true });
  });

  // Interactive Notification Actions (ALL 17 Actions, backend-validated & idempotent)
  router.post('/notifications/:notificationId/action', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { actionType, idempotencyKey, payload } = req.body as {
      actionType: NotificationActionType;
      idempotencyKey?: string;
      payload?: Record<string, unknown>;
    };

    const idemKey = idempotencyKey || `act_${req.params.notificationId}_${user.id}_${actionType}`;
    const prior = db
      .prepare('SELECT * FROM notification_actions WHERE idempotency_key = ?')
      .get(idemKey) as { result_status: string; result_message: string } | undefined;
    if (prior) {
      return res.status(409).json({
        error: 'Duplicate action prevented',
        priorResult: prior,
      });
    }

    const rec = db
      .prepare(
        `SELECT nr.*, n.task_id, n.group_id, n.event_type
         FROM notification_recipients nr
         JOIN notifications n ON n.id = nr.notification_id
         WHERE nr.notification_id = ? AND nr.user_id = ? AND nr.org_id = ?`
      )
      .get(req.params.notificationId, user.id, user.org_id) as
      | {
          id: string;
          task_id: string | null;
          group_id: string | null;
          event_type: string;
        }
      | undefined;

    if (!rec) {
      return res.status(404).json({ error: 'Notification not found for user' });
    }

    const now = new Date().toISOString();
    let resultMessage = 'Action completed';

    try {
      db.transaction(() => {
        const task = rec.task_id
          ? (db.prepare('SELECT * FROM tasks WHERE id = ? AND org_id = ?').get(rec.task_id, user.org_id) as
              | {
                  id: string;
                  org_id: string;
                  title: string;
                  task_type: string;
                  status: string;
                  creator_id: string;
                  assignee_id: string | null;
                  group_id: string | null;
                  pending_transfer_from_id: string | null;
                  pending_transfer_to_id: string | null;
                  pending_transfer_note: string | null;
                  verifier_id: string | null;
                  approver_id: string | null;
                  current_points: number;
                  acceptance_deadline: string | null;
                }
              | undefined)
          : undefined;

        switch (actionType) {
          case 'ACCEPT_TASK': {
            if (!task) throw new Error('Related task no longer exists');
            if (task.pending_transfer_to_id) {
              if (task.pending_transfer_to_id !== user.id) {
                throw new Error('This task transfer is designated for another user');
              }
              const prevHolderId = task.assignee_id || task.pending_transfer_from_id;
              db.prepare(
                `UPDATE tasks
                 SET status = 'ACCEPTED', assignee_id = ?,
                     pending_transfer_from_id = NULL, pending_transfer_to_id = NULL,
                     pending_transfer_note = NULL, pending_transfer_at = NULL, updated_at = ?
                 WHERE id = ?`
              ).run(user.id, now, task.id);
              appendTransferPathStep(db, {
                taskId: task.id,
                orgId: task.org_id,
                actionType: 'TRANSFER_ACCEPTED',
                fromUserId: prevHolderId,
                toUserId: user.id,
                note: task.pending_transfer_note || 'Accepted transferred task',
                createdAt: now,
              });
              publishSystemEvent(db, {
                orgId: task.org_id,
                eventType: BUILTIN_EVENTS.TASK_TRANSFER_ACCEPTED,
                entityType: 'TASK',
                entityId: task.id,
                actorId: user.id,
                payload: {
                  taskId: task.id,
                  taskTitle: task.title,
                  points: task.current_points,
                  targetUserId: task.creator_id,
                  recipientId: prevHolderId,
                  previousHolderId: prevHolderId,
                },
              });
              resultMessage = `Accepted transfer of "${task.title}" (${task.current_points} pts)`;
              break;
            }
            if (!['PUBLISHED', 'ASSIGNED'].includes(task.status)) {
              throw new Error(`Task unavailable (current status: ${task.status})`);
            }
            if (task.acceptance_deadline && new Date(task.acceptance_deadline).getTime() <= Date.now()) {
              throw new Error('Acceptance deadline expired');
            }
            if (task.task_type === 'INDIVIDUAL' && task.assignee_id && task.assignee_id !== user.id) {
              throw new Error('Task is assigned to another user');
            }
            if (task.task_type === 'GROUP' && task.group_id) {
              const isMember = db
                .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
                .get(task.group_id, user.id);
              if (!isMember && task.creator_id !== user.id) {
                throw new Error('Only group members can accept this group task');
              }
            }
            db.prepare(`UPDATE tasks SET status = 'ACCEPTED', assignee_id = ?, updated_at = ? WHERE id = ?`).run(
              user.id,
              now,
              task.id
            );
            cancelObsoleteReminders(db, task.id, ['ACCEPTANCE']);
            appendTransferPathStep(db, {
              taskId: task.id,
              orgId: task.org_id,
              actionType: 'ACCEPTED',
              fromUserId: task.creator_id,
              toUserId: user.id,
              note: task.task_type === 'GROUP' ? 'Accepted group task' : 'Accepted assigned task',
              createdAt: now,
            });
            publishSystemEvent(db, {
              orgId: task.org_id,
              eventType:
                task.task_type === 'GROUP'
                  ? BUILTIN_EVENTS.GROUP_TASK_ACCEPTED
                  : BUILTIN_EVENTS.TASK_ACCEPTED,
              entityType: 'TASK',
              entityId: task.id,
              actorId: user.id,
              payload: { taskId: task.id, taskTitle: task.title, points: task.current_points, targetUserId: task.creator_id },
            });
            resultMessage = `Accepted "${task.title}" (${task.current_points} pts)`;
            break;
          }
          case 'DECLINE_TASK': {
            if (!task) throw new Error('Related task not found');
            if (task.pending_transfer_to_id === user.id) {
              db.prepare(
                `UPDATE tasks
                 SET pending_transfer_from_id = NULL, pending_transfer_to_id = NULL,
                     pending_transfer_note = NULL, pending_transfer_at = NULL, updated_at = ?
                 WHERE id = ?`
              ).run(now, task.id);
              appendTransferPathStep(db, {
                taskId: task.id,
                orgId: task.org_id,
                actionType: 'TRANSFER_DECLINED',
                fromUserId: user.id,
                toUserId: task.pending_transfer_from_id,
                note: 'Transfer declined',
                createdAt: now,
              });
              publishSystemEvent(db, {
                orgId: task.org_id,
                eventType: BUILTIN_EVENTS.TASK_DECLINED,
                entityType: 'TASK',
                entityId: task.id,
                actorId: user.id,
                payload: {
                  taskId: task.id,
                  taskTitle: task.title,
                  targetUserId: task.pending_transfer_from_id || task.creator_id,
                },
              });
              resultMessage = `Declined transfer of "${task.title}"`;
              break;
            }
            if (!['PUBLISHED', 'ASSIGNED'].includes(task.status)) {
              throw new Error(`Task cannot be declined in status ${task.status}`);
            }
            db.prepare(`UPDATE tasks SET status = 'PUBLISHED', assignee_id = NULL, updated_at = ? WHERE id = ?`).run(
              now,
              task.id
            );
            publishSystemEvent(db, {
              orgId: task.org_id,
              eventType: BUILTIN_EVENTS.TASK_DECLINED,
              entityType: 'TASK',
              entityId: task.id,
              actorId: user.id,
              payload: { taskId: task.id, taskTitle: task.title, targetUserId: task.creator_id },
            });
            resultMessage = `Declined "${task.title}"`;
            break;
          }
          case 'APPROVE_TASK': {
            if (!task) throw new Error('Related task not found');
            if (user.id !== task.approver_id && user.id !== task.creator_id && user.id !== task.verifier_id) {
              throw new Error('Only the task creator can approve this task');
            }
            if (task.pending_transfer_to_id) {
              throw new Error('Cannot approve while a task transfer is pending acceptance');
            }
            if (task.status !== 'SUBMITTED') {
              throw new Error(`Task must be SUBMITTED before approval (current: ${task.status})`);
            }
            db.prepare(
              `UPDATE tasks SET status = 'COMPLETED', completed_by_id = ?, updated_at = ? WHERE id = ?`
            ).run(task.assignee_id, now, task.id);
            cancelObsoleteReminders(db, task.id);
            if (task.assignee_id) {
              appendTransferPathStep(db, {
                taskId: task.id,
                orgId: task.org_id,
                actionType: 'COMPLETED',
                fromUserId: task.creator_id,
                toUserId: task.assignee_id,
                note: `Approved & ${task.current_points} pts credited to final completer`,
                createdAt: now,
              });
              const assignee = db
                .prepare('SELECT name, user_code, points_balance FROM users WHERE id = ?')
                .get(task.assignee_id) as { name: string; user_code: string; points_balance: number };
              const newBal = (assignee?.points_balance ?? 0) + task.current_points;
              db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(newBal, task.assignee_id);
              db.prepare(
                `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, 'POINTS_CREDITED', ?, ?, ?)`
              ).run(`led_${crypto.randomUUID()}`, task.org_id, task.assignee_id, task.id, task.current_points, newBal, `Approved "${task.title}"`, task.creator_id, now);

              if (task.creator_id && task.creator_id !== task.assignee_id && task.current_points > 0) {
                const creatorRow = db
                  .prepare('SELECT points_balance FROM users WHERE id = ?')
                  .get(task.creator_id) as { points_balance: number } | undefined;
                const creatorNewBal = Math.max(0, (creatorRow?.points_balance ?? 0) - task.current_points);
                db.prepare('UPDATE users SET points_balance = ? WHERE id = ?').run(creatorNewBal, task.creator_id);
                db.prepare(
                  `INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, 'TASK_POINTS_SPENT', ?, ?, ?)`
                ).run(
                  `led_${crypto.randomUUID()}`,
                  task.org_id,
                  task.creator_id,
                  task.id,
                  -task.current_points,
                  creatorNewBal,
                  `Task reward issued to ${assignee?.name || task.assignee_id} for "${task.title}"`,
                  task.assignee_id,
                  now
                );
              }
            }
            publishSystemEvent(db, {
              orgId: task.org_id,
              eventType: BUILTIN_EVENTS.APPROVAL_GRANTED,
              entityType: 'TASK',
              entityId: task.id,
              actorId: user.id,
              payload: { taskId: task.id, taskTitle: task.title, points: task.current_points },
            });
            resultMessage = `Approved "${task.title}" and credited ${task.current_points} pts`;
            break;
          }
          case 'REJECT_TASK': {
            if (!task) throw new Error('Related task not found');
            if (user.id !== task.approver_id && user.id !== task.creator_id && user.id !== task.verifier_id) {
              throw new Error('Only the task creator can reject this task');
            }
            db.prepare(`UPDATE tasks SET status = 'REOPENED', updated_at = ? WHERE id = ?`).run(now, task.id);
            publishSystemEvent(db, {
              orgId: task.org_id,
              eventType: BUILTIN_EVENTS.APPROVAL_REJECTED,
              entityType: 'TASK',
              entityId: task.id,
              actorId: user.id,
              payload: { taskId: task.id, taskTitle: task.title, reason: String(payload?.reason || 'Needs revision') },
            });
            resultMessage = `Requested corrections for "${task.title}"`;
            break;
          }
          case 'REPUBLISH_TASK': {
            if (!task) throw new Error('Related task not found');
            const newAcc = new Date(Date.now() + 60 * 60_000).toISOString();
            const newComp = new Date(Date.now() + 180 * 60_000).toISOString();
            db.prepare(
              `UPDATE tasks SET status = 'PUBLISHED', assignee_id = NULL, acceptance_deadline = ?, completion_deadline = ?, updated_at = ? WHERE id = ?`
            ).run(newAcc, newComp, now, task.id);
            rescheduleTaskReminders(db, task.id);
            publishSystemEvent(db, {
              orgId: task.org_id,
              eventType: BUILTIN_EVENTS.TASK_REPUBLISHED,
              entityType: 'TASK',
              entityId: task.id,
              actorId: user.id,
              payload: { taskId: task.id, taskTitle: task.title, points: task.current_points },
            });
            resultMessage = `Republished "${task.title}"`;
            break;
          }
          case 'REASSIGN_TASK': {
            if (!task) throw new Error('Related task not found');
            const nextAssignee = typeof payload?.assigneeId === 'string' ? payload.assigneeId : null;
            if (!nextAssignee) throw new Error('Target assigneeId required');
            db.prepare(`UPDATE tasks SET status = 'ASSIGNED', assignee_id = ?, updated_at = ? WHERE id = ?`).run(
              nextAssignee,
              now,
              task.id
            );
            publishSystemEvent(db, {
              orgId: task.org_id,
              eventType: BUILTIN_EVENTS.TASK_REASSIGNED,
              entityType: 'TASK',
              entityId: task.id,
              actorId: user.id,
              payload: { taskId: task.id, taskTitle: task.title, targetUserId: nextAssignee },
            });
            resultMessage = `Reassigned "${task.title}"`;
            break;
          }
          case 'SNOOZE_REMINDER': {
            const until = new Date(Date.now() + 15 * 60_000).toISOString();
            db.prepare(
              `UPDATE notification_recipients SET lifecycle_state = 'SNOOZED', snoozed_until = ?, blink_active = 0, updated_at = ?
               WHERE notification_id = ? AND user_id = ?`
            ).run(until, now, req.params.notificationId, user.id);
            resultMessage = 'Snoozed for 15 minutes';
            break;
          }
          case 'ACKNOWLEDGE_ALERT': {
            db.prepare(
              `UPDATE notification_recipients SET is_read = 1, is_acknowledged = 1, blink_active = 0,
               read_at = COALESCE(read_at, ?), acknowledged_at = ?, lifecycle_state = 'ACKNOWLEDGED', updated_at = ?
               WHERE notification_id = ? AND user_id = ?`
            ).run(now, now, now, req.params.notificationId, user.id);
            resultMessage = 'Alert acknowledged';
            break;
          }
          case 'DISMISS_NOTIFICATION': {
            db.prepare(
              `UPDATE notification_recipients SET is_dismissed = 1, is_read = 1, blink_active = 0, lifecycle_state = 'ARCHIVED', updated_at = ?
               WHERE notification_id = ? AND user_id = ?`
            ).run(now, req.params.notificationId, user.id);
            resultMessage = 'Notification dismissed';
            break;
          }
          case 'REPLY_TO_NOTE':
          case 'REPLY_TO_COMMENT': {
            const replyText = String(payload?.text || 'Acknowledged and reviewing now.');
            if (task) {
              db.prepare(
                `INSERT INTO task_comments (id, task_id, org_id, author_id, body, mentions_json, created_at)
                 VALUES (?, ?, ?, ?, ?, '[]', ?)`
              ).run(`cmt_${crypto.randomUUID()}`, task.id, task.org_id, user.id, replyText, now);
              publishSystemEvent(db, {
                orgId: task.org_id,
                eventType: BUILTIN_EVENTS.COMMENT_REPLIED,
                entityType: 'TASK',
                entityId: task.id,
                actorId: user.id,
                payload: { taskId: task.id, taskTitle: task.title, preview: replyText.slice(0, 90) },
              });
            }
            resultMessage = 'Reply posted';
            break;
          }
          default:
            // Navigation actions (OPEN_TASK, VIEW_TASK_DETAILS, VIEW_REWARD_HISTORY, REVIEW_SUBMISSION, OPEN_GROUP, VIEW_POINTS_WALLET)
            resultMessage = `Executed ${actionType}`;
        }

        if (actionType !== 'SNOOZE_REMINDER' && actionType !== 'DISMISS_NOTIFICATION') {
          db.prepare(
            `UPDATE notification_recipients
             SET is_read = 1, is_acknowledged = 1, blink_active = 0,
                 read_at = COALESCE(read_at, ?), acknowledged_at = COALESCE(acknowledged_at, ?),
                 actioned_at = ?, lifecycle_state = 'ACTIONED', updated_at = ?
             WHERE notification_id = ? AND user_id = ?`
          ).run(now, now, now, now, req.params.notificationId, user.id);
        }

        db.prepare(
          `INSERT INTO notification_actions (id, notification_id, user_id, action_type, idempotency_key, payload_json, result_status, result_message, executed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'SUCCESS', ?, ?)`
        ).run(
          `nact_${crypto.randomUUID()}`,
          req.params.notificationId,
          user.id,
          actionType,
          idemKey,
          JSON.stringify(payload || {}),
          resultMessage,
          now
        );

        recomputeUnreadCounters(db, user.id);
      })();

      processOutboxEvents(db, broadcaster);
      if (broadcaster) broadcaster([user.id], 'counters:sync', { action: actionType });
      res.json({ ok: true, message: resultMessage });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Action validation failed';
      res.status(409).json({ error: msg });
    }
  });

  // 7. Preferences, Devices, Offline Sync & Delivery Logs
  router.get('/preferences', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ preferences: loadPreferencesForUser(user) });
  });

  router.put('/preferences', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const p = req.body;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE notification_preferences SET
        sound_enabled = ?,
        vibration_enabled = ?,
        blinking_enabled = ?,
        reduced_motion = ?,
        group_alerts = ?,
        points_alerts = ?,
        notes_alerts = ?,
        ai_recommendations = ?,
        reminder_intervals_json = ?,
        quiet_hours_start = ?,
        quiet_hours_end = ?,
        frequency_mode = ?,
        preferred_categories_json = ?,
        updated_at = ?
       WHERE user_id = ?`
    ).run(
      p.sound_enabled ? 1 : 0,
      p.vibration_enabled ? 1 : 0,
      p.blinking_enabled ? 1 : 0,
      p.reduced_motion ? 1 : 0,
      p.group_alerts ? 1 : 0,
      p.points_alerts ? 1 : 0,
      p.notes_alerts ? 1 : 0,
      p.ai_recommendations ? 1 : 0,
      JSON.stringify(p.reminder_intervals || []),
      p.quiet_hours_start || null,
      p.quiet_hours_end || null,
      p.frequency_mode || 'REALTIME',
      JSON.stringify(p.preferred_categories || []),
      now,
      user.id
    );

    if (broadcaster) broadcaster([user.id], 'preferences:updated', { reduced_motion: Boolean(p.reduced_motion) });
    res.json({ ok: true });
  });

  router.get('/devices', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const devices = db
      .prepare('SELECT * FROM notification_device_tokens WHERE user_id = ? ORDER BY created_at ASC')
      .all(user.id);
    const logs = db
      .prepare(
        `SELECT * FROM notification_delivery_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 40`
      )
      .all(user.id) as Array<Record<string, unknown> & { provider_payload_json: string }>;
    res.json({
      devices,
      deliveryLogs: logs.map((l) => ({
        ...l,
        provider_payload: JSON.parse(l.provider_payload_json || '{}'),
      })),
    });
  });

  router.post('/devices/:id/connectivity', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const isOnline = Boolean(req.body?.isOnline);
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE notification_device_tokens SET is_online = ?, last_seen_at = ? WHERE id = ? AND user_id = ?`
    ).run(isOnline ? 1 : 0, now, req.params.id, user.id);

    let syncedCount = 0;
    if (isOnline) {
      const resRec = db
        .prepare(
          `UPDATE notification_recipients
           SET lifecycle_state = 'DELIVERED', delivered_at = COALESCE(delivered_at, ?), updated_at = ?
           WHERE user_id = ? AND lifecycle_state = 'QUEUED'`
        )
        .run(now, now, user.id);
      syncedCount = resRec.changes;
      db.prepare(
        `UPDATE notification_delivery_logs
         SET status = 'DELIVERED', confirmed_at = COALESCE(confirmed_at, ?)
         WHERE user_id = ? AND status = 'QUEUED'`
      ).run(now, user.id);
      recomputeUnreadCounters(db, user.id);
      if (broadcaster) broadcaster([user.id], 'counters:sync', { syncedCount });
    }
    res.json({ ok: true, isOnline, syncedCount });
  });

  // 8. Wallet, Rewards (Earnings & Expenditure, Transfer, Cash Rewards & Paid) & Activity Feed
  router.get('/wallet', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(loadWalletForUser(user));
  });

  router.get('/rewards/summary', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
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

  // Direct Points Transfer between users (recorded in Earnings & Expenditure on date)
  router.post('/rewards/transfer', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { recipient_id, points, note } = req.body as {
      recipient_id?: string;
      points?: number;
      note?: string;
    };
    const cleanRecipientId = String(recipient_id || '').trim();
    const numericPoints = Math.floor(Number(points));
    const cleanNote = String(note || '').trim().slice(0, 240);

    if (!cleanRecipientId) {
      return res.status(400).json({ error: 'Please select a user to transfer points to.' });
    }
    if (cleanRecipientId === user.id) {
      return res.status(400).json({ error: 'You cannot transfer points to yourself.' });
    }
    if (!Number.isFinite(numericPoints) || numericPoints < 1 || numericPoints !== Number(points)) {
      return res.status(400).json({ error: 'Points must be a whole number of at least 1.' });
    }

    const recipient = db
      .prepare('SELECT id, org_id, name, user_code, points_balance FROM users WHERE id = ? AND org_id = ?')
      .get(cleanRecipientId, user.org_id) as
      | { id: string; org_id: string; name: string; user_code: string; points_balance: number }
      | undefined;
    if (!recipient) {
      return res.status(404).json({ error: 'Selected user was not found in your workspace.' });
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

  // Send Cash Reward Request to selected user (on accept, coins collapse and appear ONLY on Paid page)
  router.post('/rewards/cash-requests', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { recipient_id, points, note } = req.body as {
      recipient_id?: string;
      points?: number;
      note?: string;
    };
    const cleanRecipientId = String(recipient_id || '').trim();
    const numericPoints = Math.floor(Number(points));
    const cleanNote = String(note || '').trim().slice(0, 240);

    if (!cleanRecipientId) {
      return res.status(400).json({ error: 'Please select a user for this cash reward request.' });
    }
    if (cleanRecipientId === user.id) {
      return res.status(400).json({ error: 'You cannot send a cash reward request to yourself.' });
    }
    if (!Number.isFinite(numericPoints) || numericPoints < 1 || numericPoints !== Number(points)) {
      return res.status(400).json({ error: 'Points must be a whole number of at least 1.' });
    }

    const recipient = db
      .prepare('SELECT id, org_id, name, user_code FROM users WHERE id = ? AND org_id = ?')
      .get(cleanRecipientId, user.org_id) as
      | { id: string; org_id: string; name: string; user_code: string }
      | undefined;
    if (!recipient) {
      return res.status(404).json({ error: 'Selected user was not found in your workspace.' });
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
    res.status(201).json({ ok: true, request: created });
  });

  // Accept or Deny a Cash Reward Request (ONLY the selected recipient can respond; ACCEPT collapses coins to Paid page only)
  router.post('/rewards/cash-requests/:id/respond', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { decision, response_note } = req.body as {
      decision?: 'ACCEPT' | 'DENY';
      response_note?: string;
    };
    const cleanDecision = String(decision || '').toUpperCase();
    const cleanRespNote = String(response_note || '').trim().slice(0, 240);

    if (cleanDecision !== 'ACCEPT' && cleanDecision !== 'DENY') {
      return res.status(400).json({ error: 'Decision must be ACCEPT or DENY.' });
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

  // Allow requester to cancel their own still-PENDING cash reward request
  router.delete('/rewards/cash-requests/:id', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const reqRow = db
      .prepare('SELECT id, requester_id, recipient_id, status FROM cash_reward_requests WHERE id = ? AND org_id = ?')
      .get(req.params.id, user.org_id) as
      | { id: string; requester_id: string; recipient_id: string; status: string }
      | undefined;

    if (!reqRow) return res.status(404).json({ error: 'Cash reward request not found.' });
    if (reqRow.requester_id !== user.id) {
      return res.status(403).json({ error: 'Only the sender can cancel a pending cash reward request.' });
    }
    if (reqRow.status !== 'PENDING') {
      return res.status(409).json({ error: 'Only pending requests can be cancelled.' });
    }

    db.prepare('DELETE FROM cash_reward_requests WHERE id = ?').run(reqRow.id);
    if (broadcaster) {
      broadcaster([user.id, reqRow.recipient_id], 'workspace:sync', { reason: 'CASH_REWARD_CANCELLED' });
    }
    res.json({ ok: true });
  });

  router.get('/activity-feed', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const taskId = req.query.taskId as string | undefined;
    const rows = db
      .prepare(
        `SELECT taf.*, u.name AS actor_name, u.user_code AS actor_user_code
         FROM task_activity_feed taf
         LEFT JOIN users u ON u.id = taf.actor_id
         LEFT JOIN tasks t ON t.id = taf.task_id
         WHERE taf.org_id = ?
           ${taskId ? 'AND taf.task_id = ?' : ''}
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
          ? [user.org_id, taskId, user.id, user.id, user.id, user.id, user.id, user.id, user.id]
          : [user.org_id, user.id, user.id, user.id, user.id, user.id, user.id, user.id])
      ) as Array<Record<string, unknown> & { details_json: string }>;

    res.json({
      feed: rows.map((r) => ({ ...r, details: JSON.parse(r.details_json || '{}') })),
    });
  });

  // 9. Extensible Event Registry, Escalations & Background Worker Control
  router.get('/events/registry', (_req, res) => {
    res.json({ events: listRegisteredEvents(db) });
  });

  router.post('/events/register', (req, res) => {
    const user = getUserContext(db, req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required to register custom notification events' });
    }
    const { event_type, category, title_template, body_template, default_priority, is_mandatory } = req.body;
    if (!event_type || !title_template || !body_template) {
      return res.status(400).json({ error: 'event_type, title_template, and body_template are required' });
    }
    const def = registerCustomNotificationEvent(db, {
      event_type,
      category: category || 'SYSTEM_ALERTS',
      title_template,
      body_template,
      default_priority: default_priority || 'P3_NORMAL',
      is_mandatory: Boolean(is_mandatory),
    });
    res.status(201).json({ event: def });
  });

  router.post('/worker/tick', (_req, res) => {
    const result = runBackgroundTick(db, broadcaster);
    res.json(result);
  });

  // 10. AI Notification Intelligence
  router.post('/ai/ask', async (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { question } = req.body as { question: string };
    if (!question?.trim()) return res.status(400).json({ error: 'Question is required' });
    try {
      const result = await askNotificationIntelligence(db, user.id, user.org_id, question.trim());
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI query failed';
      res.status(500).json({ error: msg });
    }
  });

  router.post('/ai/summarize', async (req, res) => {
    const user = getUserContext(db, req);
    if (!user) return res.status(404).json({ error: 'User not found' });
    try {
      const result = await summarizeNotificationsAndRecommendations(db, user.id, user.org_id);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI summary failed';
      res.status(500).json({ error: msg });
    }
  });

  return router;
}
