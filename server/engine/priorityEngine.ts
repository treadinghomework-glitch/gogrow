import Database from 'better-sqlite3';
import { PriorityLevel } from '../../src/shared/types.ts';

const PRIORITY_RANK: Record<PriorityLevel, number> = {
  P0_CRITICAL: 0,
  P1_URGENT: 1,
  P2_HIGH: 2,
  P3_NORMAL: 3,
  P4_INFORMATION: 4,
};

function higherPriority(a: PriorityLevel, b: PriorityLevel): PriorityLevel {
  return PRIORITY_RANK[a] <= PRIORITY_RANK[b] ? a : b;
}

export interface PriorityContext {
  orgId: string;
  eventType: string;
  defaultPriority: PriorityLevel;
  task?: {
    task_priority: string;
    status: string;
    current_points: number;
    acceptance_deadline: string | null;
    completion_deadline: string | null;
    requires_approval: number;
    requires_verification: number;
    creator_priority_override: string | null;
  } | null;
  recipientRoleReason?: string;
}

export function computeDeterministicPriority(
  db: Database.Database,
  ctx: PriorityContext
): PriorityLevel {
  let priority: PriorityLevel = ctx.defaultPriority;

  // 1. Check Organization Policy overrides in notification_priorities
  const orgPolicy = db
    .prepare(
      `SELECT base_priority, escalate_below_minutes, min_points_for_high
       FROM notification_priorities WHERE org_id = ? AND event_type = ?`
    )
    .get(ctx.orgId, ctx.eventType) as
    | { base_priority: PriorityLevel; escalate_below_minutes: number; min_points_for_high: number }
    | undefined;

  if (orgPolicy) {
    priority = orgPolicy.base_priority;
  }

  // 2. Check Organization mandatory alerts
  const org = db
    .prepare(`SELECT mandatory_alerts_json FROM organizations WHERE id = ?`)
    .get(ctx.orgId) as { mandatory_alerts_json: string } | undefined;
  if (org) {
    try {
      const mandatory = JSON.parse(org.mandatory_alerts_json) as string[];
      if (mandatory.includes(ctx.eventType)) {
        priority = higherPriority(priority, 'P1_URGENT');
      }
    } catch {
      // ignore malformed json
    }
  }

  // 3. Task-contextual deterministic scoring
  if (ctx.task) {
    // Creator override within authorized scope
    if (
      ctx.task.creator_priority_override &&
      ctx.task.creator_priority_override in PRIORITY_RANK
    ) {
      priority = higherPriority(priority, ctx.task.creator_priority_override as PriorityLevel);
    }

    // Task urgency & status
    if (ctx.task.task_priority === 'CRITICAL') {
      priority = higherPriority(priority, 'P1_URGENT');
    }
    if (
      ctx.task.status === 'BLOCKED' ||
      ctx.task.status === 'EXPIRED' ||
      ctx.task.status === 'RETURNED'
    ) {
      priority = higherPriority(priority, 'P1_URGENT');
    }

    // Remaining time check
    const deadlineIso = ctx.task.completion_deadline || ctx.task.acceptance_deadline;
    if (deadlineIso) {
      const remainingMin = (new Date(deadlineIso).getTime() - Date.now()) / 60_000;
      const escalateThreshold = orgPolicy?.escalate_below_minutes ?? 30;
      if (remainingMin <= 0 && !['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(ctx.task.status)) {
        priority = 'P0_CRITICAL';
      } else if (remainingMin <= 15) {
        priority = higherPriority(priority, 'P0_CRITICAL');
      } else if (remainingMin <= escalateThreshold) {
        priority = higherPriority(priority, 'P1_URGENT');
      } else if (remainingMin <= 180) {
        priority = higherPriority(priority, 'P2_HIGH');
      }
    }

    // Reward points magnitude
    const minHighPts = orgPolicy?.min_points_for_high ?? 800;
    if (ctx.task.current_points >= minHighPts) {
      priority = higherPriority(priority, 'P2_HIGH');
    }

    // Approval/verification gate
    if (
      (ctx.task.requires_approval || ctx.task.requires_verification) &&
      ['TASK_SUBMITTED', 'APPROVAL_REQUESTED', 'VERIFICATION_REQUESTED', 'AI_APPROVAL_REQUIRED'].includes(
        ctx.eventType
      )
    ) {
      priority = higherPriority(priority, 'P1_URGENT');
    }
  }

  // 4. User responsibility weighting
  if (
    ctx.recipientRoleReason === 'ASSIGNEE' ||
    ctx.recipientRoleReason === 'APPROVER' ||
    ctx.recipientRoleReason === 'VERIFIER' ||
    ctx.recipientRoleReason === 'NOTE_ASSIGNEE'
  ) {
    if (priority === 'P3_NORMAL' && ctx.eventType.includes('DEADLINE')) {
      priority = 'P2_HIGH';
    }
  }

  return priority;
}

export function isPersistentWarningPriority(priority: PriorityLevel): boolean {
  return priority === 'P0_CRITICAL' || priority === 'P1_URGENT';
}
