import Database from 'better-sqlite3';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';

export interface ResolvedRecipient {
  user_id: string;
  role_reason: string;
}

interface TaskRow {
  id: string;
  org_id: string;
  task_type: string;
  visibility: string;
  status: string;
  creator_id: string;
  assignee_id: string | null;
  group_id: string | null;
  pending_transfer_from_id?: string | null;
  pending_transfer_to_id?: string | null;
  verifier_id: string | null;
  approver_id: string | null;
  current_points: number;
}

interface PrefRow {
  user_id: string;
  group_alerts: number;
  points_alerts: number;
  notes_alerts: number;
  ai_recommendations: number;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  frequency_mode: string;
  blinking_enabled: number;
  reduced_motion: number;
}

function isInQuietHours(start: string | null, end: string | null): boolean {
  if (!start || !end) return false;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  if (Number.isNaN(sh) || Number.isNaN(eh)) return false;
  const sMin = sh * 60 + (sm || 0);
  const eMin = eh * 60 + (em || 0);
  if (sMin <= eMin) return cur >= sMin && cur <= eMin;
  return cur >= sMin || cur <= eMin;
}

export function resolveAuthorizedRecipients(
  db: Database.Database,
  params: {
    orgId: string;
    eventType: string;
    category: string;
    actorId: string | null;
    task?: TaskRow | null;
    groupId?: string | null;
    note?: {
      visibility: string;
      author_id: string;
      assigned_to_id: string | null;
      mentions_json: string;
      target_type: string;
      target_id: string;
    } | null;
    payload: Record<string, unknown>;
    isMandatory: boolean;
  }
): ResolvedRecipient[] {
  const map = new Map<string, string>();
  const add = (uid: string | null | undefined, reason: string) => {
    if (!uid) return;
    // Strict organization boundary check
    const user = db
      .prepare('SELECT id, org_id FROM users WHERE id = ? AND org_id = ?')
      .get(uid, params.orgId) as { id: string; org_id: string } | undefined;
    if (!user) return;
    if (!map.has(uid)) {
      map.set(uid, reason);
    }
  };

  const task = params.task;
  const gid = params.groupId || task?.group_id || null;

  if (params.eventType === BUILTIN_EVENTS.TASK_TRANSFERRED) {
    if (task?.pending_transfer_to_id) add(task.pending_transfer_to_id, 'TRANSFER_RECIPIENT');
    return filterByPreferences(
      db,
      params,
      Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason }))
    );
  }

  if (params.eventType === BUILTIN_EVENTS.TASK_TRANSFER_NOTICE) {
    if (task && task.creator_id !== params.actorId) add(task.creator_id, 'CREATOR');
    return filterByPreferences(
      db,
      params,
      Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason }))
    );
  }

  if (params.eventType === BUILTIN_EVENTS.TASK_TRANSFER_ACCEPTED) {
    const previousHolderId =
      typeof params.payload.previousHolderId === 'string' ? params.payload.previousHolderId : null;
    if (previousHolderId && previousHolderId !== task?.creator_id) {
      add(previousHolderId, 'PREVIOUS_HOLDER');
    }
    return filterByPreferences(
      db,
      params,
      Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason }))
    );
  }

  if (params.eventType === BUILTIN_EVENTS.TASK_DECLINED && params.payload.transferDeclined === true) {
    const transferSenderId =
      typeof params.payload.targetUserId === 'string' ? params.payload.targetUserId : null;
    if (transferSenderId && transferSenderId !== task?.creator_id) {
      add(transferSenderId, 'TRANSFER_SENDER');
    }
    return filterByPreferences(
      db,
      params,
      Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason }))
    );
  }

  if (task && (params.eventType === BUILTIN_EVENTS.TASK_SUBMITTED || params.eventType === BUILTIN_EVENTS.APPROVAL_REQUESTED)) {
    add(task.creator_id, 'CREATOR');
    return filterByPreferences(
      db,
      params,
      Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason }))
    );
  }

  // Private note strict isolation: ONLY author, assigned_to_id, and explicit mentions in same org
  if (params.note && params.note.visibility === 'PRIVATE') {
    add(params.note.author_id, 'NOTE_AUTHOR');
    add(params.note.assigned_to_id, 'NOTE_ASSIGNEE');
    try {
      const mentions = JSON.parse(params.note.mentions_json) as string[];
      for (const m of mentions) add(m, 'MENTIONED');
    } catch {
      // ignore
    }
    return filterByPreferences(db, params, Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason })));
  }

  // Private task strict isolation: NEVER notify non-participants or marketplace members
  if (task && task.visibility === 'PRIVATE') {
    add(task.creator_id, 'CREATOR');
    add(task.assignee_id, 'ASSIGNEE');
    add(task.pending_transfer_from_id, 'ASSIGNEE');
    add(task.pending_transfer_to_id, 'TARGET_USER');
    add(task.verifier_id, 'VERIFIER');
    add(task.approver_id, 'APPROVER');
    const followers = db
      .prepare('SELECT user_id FROM task_followers WHERE task_id = ?')
      .all(task.id) as Array<{ user_id: string }>;
    for (const f of followers) add(f.user_id, 'FOLLOWER');
    // Note: mentions only within already authorized task participants for private tasks
    if (Array.isArray(params.payload.mentions)) {
      for (const m of params.payload.mentions as string[]) {
        if (map.has(m)) add(m, 'MENTIONED');
      }
    }
    return filterByPreferences(db, params, Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason })));
  }

  if (params.eventType === BUILTIN_EVENTS.GROUP_MEMBER_ADDED) {
    add(typeof params.payload.targetUserId === 'string' ? params.payload.targetUserId : null, 'GROUP_MEMBER_ADDED');
    return filterByPreferences(
      db,
      params,
      Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason }))
    );
  }

  if (
    params.eventType === BUILTIN_EVENTS.APPROVAL_REQUESTED &&
    typeof params.payload.modifyRequestId === 'string'
  ) {
    add(typeof params.payload.targetUserId === 'string' ? params.payload.targetUserId : null, 'APPROVAL_TARGET');
    return filterByPreferences(
      db,
      params,
      Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason }))
    );
  }

  // Standard authorized routing
  if (task) {
    add(task.creator_id, 'CREATOR');
    add(task.assignee_id, 'ASSIGNEE');
    add(task.pending_transfer_from_id, 'ASSIGNEE');
    add(task.pending_transfer_to_id, 'TARGET_USER');
    add(task.verifier_id, 'VERIFIER');
    add(task.approver_id, 'APPROVER');

    const followers = db
      .prepare('SELECT user_id FROM task_followers WHERE task_id = ?')
      .all(task.id) as Array<{ user_id: string }>;
    for (const f of followers) add(f.user_id, 'FOLLOWER');

    // Step assignees
    const stepAssignees = db
      .prepare('SELECT DISTINCT assignee_id FROM task_steps WHERE task_id = ? AND assignee_id IS NOT NULL')
      .all(task.id) as Array<{ assignee_id: string }>;
    for (const sa of stepAssignees) add(sa.assignee_id, 'PARTICIPANT');
  }

  // Group routing (uniform across all group members)
  if (gid) {
    const members = db
      .prepare('SELECT user_id FROM group_members WHERE group_id = ?')
      .all(gid) as Array<{ user_id: string }>;
    for (const gm of members) add(gm.user_id, 'GROUP_MEMBER');
  }

  // Direct recipient or target user in payload (e.g. direct message, bonus, penalty, AI recommendation)
  if (typeof params.payload.targetUserId === 'string') {
    add(params.payload.targetUserId, 'TARGET_USER');
  }
  if (typeof params.payload.recipientId === 'string') {
    add(params.payload.recipientId, 'DIRECT_RECIPIENT');
  }
  if (Array.isArray(params.payload.mentions)) {
    for (const m of params.payload.mentions as string[]) add(m, 'MENTIONED');
  }
  if (params.note?.assigned_to_id) {
    add(params.note.assigned_to_id, 'NOTE_ASSIGNEE');
  }

  // Exclude self-notification for pure user-initiated chatter unless it's a confirmation/return/test event
  if (
    params.actorId &&
    [
      BUILTIN_EVENTS.COMMENT_ADDED,
      BUILTIN_EVENTS.COMMENT_REPLIED,
      BUILTIN_EVENTS.MESSAGE_RECEIVED,
      BUILTIN_EVENTS.NOTE_CREATED,
      BUILTIN_EVENTS.TASK_STARTED,
    ].includes(params.eventType as typeof BUILTIN_EVENTS.COMMENT_ADDED)
  ) {
    map.delete(params.actorId);
  }

  return filterByPreferences(
    db,
    params,
    Array.from(map.entries()).map(([user_id, role_reason]) => ({ user_id, role_reason }))
  );
}

function filterByPreferences(
  db: Database.Database,
  params: {
    orgId: string;
    eventType: string;
    category: string;
    task?: TaskRow | null;
    isMandatory: boolean;
  },
  candidates: ResolvedRecipient[]
): ResolvedRecipient[] {
  const org = db
    .prepare('SELECT mandatory_alerts_json FROM organizations WHERE id = ?')
    .get(params.orgId) as { mandatory_alerts_json: string } | undefined;
  let orgMandatory: string[] = [];
  if (org) {
    try {
      orgMandatory = JSON.parse(org.mandatory_alerts_json) as string[];
    } catch {
      orgMandatory = [];
    }
  }
  const mandatory = params.isMandatory || orgMandatory.includes(params.eventType);

  const getPref = db.prepare('SELECT * FROM notification_preferences WHERE user_id = ?');

  return candidates.filter((c) => {
    if (mandatory) return true;
    const pref = getPref.get(c.user_id) as PrefRow | undefined;
    if (!pref) return true;

    if (params.category === 'GROUP_TASKS' && !pref.group_alerts) return false;
    if (params.category === 'POINTS_AND_REWARDS' && !pref.points_alerts) return false;
    if (params.category === 'NOTES_AND_COMMENTS' && !pref.notes_alerts) return false;
    if (params.category === 'AI_RECOMMENDATIONS' && !pref.ai_recommendations) return false;

    if (isInQuietHours(pref.quiet_hours_start, pref.quiet_hours_end)) {
      if (c.role_reason === 'GROUP_MEMBER' && params.eventType === BUILTIN_EVENTS.GROUP_ANNOUNCEMENT) {
        return false;
      }
    }

    return true;
  });
}
