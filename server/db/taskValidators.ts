import Database from 'better-sqlite3';

export interface ValidationError {
  field: string;
  message: string;
}

export interface ParsedTaskDeadline {
  completionDurationMinutes: number | null;
  compDeadline: string;
  acceptanceDeadline: string | null;
}

export interface ParsedTaskAssignment {
  resolvedAssigneeId: string | null;
  resolvedGroupId: string | null;
}

/**
 * Validates and parses task completion deadline from various input formats.
 * Handles: duration_minutes, completion_deadline ISO string, or completion_minutes fallback.
 */
export function parseTaskDeadline(
  completion_duration_minutes: number | undefined | null,
  completion_deadline: string | undefined | null,
  completion_minutes: number | undefined | null,
  acceptance_deadline: string | undefined | null,
  nowMs: number = Date.now()
): ParsedTaskDeadline | ValidationError {
  // Parse completion duration
  let completionDurationMinutes: number | null = null;
  if (completion_duration_minutes !== undefined && completion_duration_minutes !== null) {
    const parsedDuration = Number(completion_duration_minutes);
    if (!Number.isInteger(parsedDuration) || parsedDuration <= 0) {
      return { field: 'completion_duration_minutes', message: 'Completion duration must be a positive number of minutes.' };
    }
    completionDurationMinutes = parsedDuration;
  }

  // Parse completion deadline
  let compDeadline: string;
  if (completionDurationMinutes !== null) {
    compDeadline = new Date(nowMs + completionDurationMinutes * 60_000).toISOString();
  } else if (completion_deadline) {
    const parsedComp = new Date(completion_deadline).getTime();
    if (Number.isNaN(parsedComp)) {
      return { field: 'completion_deadline', message: 'Invalid completion date and time.' };
    }
    if (parsedComp <= nowMs) {
      return { field: 'completion_deadline', message: 'Completion date and time must be in the future.' };
    }
    compDeadline = new Date(parsedComp).toISOString();
  } else if (completion_minutes && completion_minutes > 0) {
    compDeadline = new Date(nowMs + completion_minutes * 60_000).toISOString();
  } else {
    compDeadline = new Date(nowMs + 120 * 60_000).toISOString();
  }

  // Parse acceptance deadline
  let acceptanceDeadline: string | null = null;
  if (acceptance_deadline) {
    const parsedAcc = new Date(acceptance_deadline).getTime();
    if (Number.isNaN(parsedAcc)) {
      return { field: 'acceptance_deadline', message: 'Invalid acceptance deadline.' };
    }
    acceptanceDeadline = new Date(parsedAcc).toISOString();
  }

  return {
    completionDurationMinutes,
    compDeadline,
    acceptanceDeadline,
  };
}

/**
 * Validates and resolves task assignment (individual user or group).
 * Performs database lookups to validate assignee/group existence.
 */
export function parseTaskAssignment(
  db: Database.Database,
  task_type: string | undefined,
  assignee_id: string | undefined,
  group_id: string | undefined,
  org_id: string,
  creator_id: string,
  defaultType?: string,
  defaultAssigneeId?: string | null,
  defaultGroupId?: string | null
): ParsedTaskAssignment | ValidationError {
  // Determine task type
  const type = task_type || defaultType || 'INDIVIDUAL';
  if (!['INDIVIDUAL', 'GROUP'].includes(type)) {
    return { field: 'task_type', message: 'Invalid task assignment type. Choose User or Group.' };
  }

  if (type === 'INDIVIDUAL') {
    const candidate = assignee_id !== undefined ? assignee_id : defaultAssigneeId;
    if (!candidate) {
      return { field: 'assignee_id', message: 'Please select a user to assign this task.' };
    }

    const cleanAss = String(candidate).trim().replace(/^@+/, '');
    const matched = db
      .prepare(
        `SELECT id FROM users
         WHERE org_id = ? AND (LOWER(id) = LOWER(?) OR LOWER(user_code) = LOWER(?) OR LOWER(email) = LOWER(?) OR LOWER(mobile_id) = LOWER(?))`
      )
      .get(org_id, cleanAss, cleanAss, cleanAss, cleanAss) as { id: string } | undefined;

    if (!matched) {
      return { field: 'assignee_id', message: `Receiver "${cleanAss}" was not found.` };
    }

    if (matched.id === creator_id) {
      return { field: 'assignee_id', message: 'The task creator cannot be its holder. Select another user.' };
    }

    return { resolvedAssigneeId: matched.id, resolvedGroupId: null };
  } else {
    const candidateGrp = group_id !== undefined ? group_id : defaultGroupId;
    if (!candidateGrp) {
      return { field: 'group_id', message: 'Please select a group for this task.' };
    }

    const grp = db
      .prepare('SELECT id FROM groups WHERE id = ? AND org_id = ?')
      .get(candidateGrp, org_id) as { id: string } | undefined;

    if (!grp) {
      return { field: 'group_id', message: 'Selected group was not found.' };
    }

    return { resolvedAssigneeId: null, resolvedGroupId: grp.id };
  }
}

/**
 * Utility to check if a validation result is an error.
 */
export function isValidationError(result: any): result is ValidationError {
  return result && 'field' in result && 'message' in result;
}
