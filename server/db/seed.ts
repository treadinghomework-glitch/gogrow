import Database from 'better-sqlite3';
import { BUILTIN_EVENTS, PriorityLevel } from '../../src/shared/types.ts';

interface EventSeedDef {
  event_type: string;
  category: string;
  title_template: string;
  body_template: string;
  default_priority: PriorityLevel;
  is_mandatory?: boolean;
}

export const BUILTIN_EVENT_DEFINITIONS: EventSeedDef[] = [
  // Task Events
  { event_type: BUILTIN_EVENTS.TASK_CREATED, category: 'ASSIGNED_TASKS', title_template: 'New task created: {{taskTitle}}', body_template: '{{actorName}} created task "{{taskTitle}}" ({{points}} pts).', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.TASK_PUBLISHED, category: 'ASSIGNED_TASKS', title_template: 'Task published: {{taskTitle}}', body_template: '"{{taskTitle}}" is now active for execution.', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.TASK_ASSIGNED, category: 'ASSIGNED_TASKS', title_template: 'Task assigned to you: {{taskTitle}}', body_template: '{{actorName}} assigned "{{taskTitle}}" ({{points}} pts) to you.', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.TASK_REASSIGNED, category: 'ASSIGNED_TASKS', title_template: 'Task reassigned: {{taskTitle}}', body_template: '{{actorName}} reassigned "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.TASK_ACCEPTED, category: 'ASSIGNED_TASKS', title_template: 'Task accepted: {{taskTitle}}', body_template: '{{actorName}} accepted "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.TASK_DECLINED, category: 'ASSIGNED_TASKS', title_template: 'Task declined: {{taskTitle}}', body_template: '{{actorName}} declined "{{taskTitle}}". Reassignment may be required.', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.TASK_STARTED, category: 'ASSIGNED_TASKS', title_template: 'Work started: {{taskTitle}}', body_template: '{{actorName}} started work on "{{taskTitle}}".', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.TASK_UPDATED, category: 'ASSIGNED_TASKS', title_template: 'Task updated: {{taskTitle}}', body_template: '{{actorName}} updated details for "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.TASK_PAUSED, category: 'ASSIGNED_TASKS', title_template: 'Task paused: {{taskTitle}}', body_template: '{{actorName}} paused "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.TASK_RESUMED, category: 'ASSIGNED_TASKS', title_template: 'Task resumed: {{taskTitle}}', body_template: '{{actorName}} resumed "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.TASK_BLOCKED, category: 'ASSIGNED_TASKS', title_template: 'Task blocked: {{taskTitle}}', body_template: '{{actorName}} marked "{{taskTitle}}" as BLOCKED.', default_priority: 'P1_URGENT', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.TASK_SUBMITTED, category: 'APPROVALS', title_template: 'Submission ready: {{taskTitle}}', body_template: '{{actorName}} submitted "{{taskTitle}}" for review.', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.TASK_COMPLETED, category: 'ASSIGNED_TASKS', title_template: 'Task completed: {{taskTitle}}', body_template: '"{{taskTitle}}" was completed and finalized.', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.TASK_REOPENED, category: 'ASSIGNED_TASKS', title_template: 'Task reopened: {{taskTitle}}', body_template: '{{actorName}} reopened "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.TASK_CANCELLED, category: 'ASSIGNED_TASKS', title_template: 'Task cancelled: {{taskTitle}}', body_template: '{{actorName}} cancelled "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.TASK_EXPIRED, category: 'DEADLINE_ALERTS', title_template: 'Task expired: {{taskTitle}}', body_template: '"{{taskTitle}}" expired before completion.', default_priority: 'P1_URGENT', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.TASK_RETURNED, category: 'ASSIGNED_TASKS', title_template: 'Expired task returned: {{taskTitle}}', body_template: 'Unclaimed task "{{taskTitle}}" expired and was returned to you.', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.TASK_REPUBLISHED, category: 'ASSIGNED_TASKS', title_template: 'Task republished: {{taskTitle}}', body_template: '{{actorName}} republished "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.TASK_ARCHIVED, category: 'ASSIGNED_TASKS', title_template: 'Task archived: {{taskTitle}}', body_template: '"{{taskTitle}}" has been archived.', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.TASK_TRANSFERRED, category: 'GROUP_TASKS', title_template: 'Task transfer request: {{taskTitle}}', body_template: '{{actorName}} transferred "{{taskTitle}}" to {{targetUserName}} (awaiting acceptance).', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.TASK_TRANSFER_ACCEPTED, category: 'GROUP_TASKS', title_template: 'Task transfer accepted: {{taskTitle}}', body_template: '{{actorName}} accepted transferred task "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.TASK_TRANSFER_NOTICE, category: 'ASSIGNED_TASKS', title_template: 'Task transfer {{transferStatus}}: {{taskTitle}}', body_template: '{{actorName}} {{transferStatus}} the transfer of "{{taskTitle}}"{{targetUserName}}.', default_priority: 'P2_HIGH' },

  // Workflow Events
  { event_type: BUILTIN_EVENTS.STEP_CREATED, category: 'ASSIGNED_TASKS', title_template: 'New step added: {{stepTitle}}', body_template: 'Step "{{stepTitle}}" added to "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.STEP_ASSIGNED, category: 'ASSIGNED_TASKS', title_template: 'Step assigned: {{stepTitle}}', body_template: 'You are assigned step "{{stepTitle}}" on "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.STEP_STARTED, category: 'ASSIGNED_TASKS', title_template: 'Step started: {{stepTitle}}', body_template: '{{actorName}} started step "{{stepTitle}}".', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.STEP_COMPLETED, category: 'ASSIGNED_TASKS', title_template: 'Step completed: {{stepTitle}}', body_template: '{{actorName}} completed step "{{stepTitle}}" on "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.STEP_BLOCKED, category: 'ASSIGNED_TASKS', title_template: 'Step blocked: {{stepTitle}}', body_template: 'Step "{{stepTitle}}" on "{{taskTitle}}" is blocked.', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.STEP_OVERDUE, category: 'DEADLINE_ALERTS', title_template: 'Step overdue: {{stepTitle}}', body_template: 'Step "{{stepTitle}}" on "{{taskTitle}}" is overdue.', default_priority: 'P0_CRITICAL', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.SUBTASK_CREATED, category: 'ASSIGNED_TASKS', title_template: 'Subtask added: {{subtaskTitle}}', body_template: 'Subtask "{{subtaskTitle}}" added to "{{taskTitle}}".', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.SUBTASK_ASSIGNED, category: 'ASSIGNED_TASKS', title_template: 'Subtask assigned: {{subtaskTitle}}', body_template: 'Subtask "{{subtaskTitle}}" assigned on "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.SUBTASK_COMPLETED, category: 'ASSIGNED_TASKS', title_template: 'Subtask completed: {{subtaskTitle}}', body_template: 'Subtask "{{subtaskTitle}}" completed on "{{taskTitle}}".', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.DEPENDENCY_COMPLETED, category: 'ASSIGNED_TASKS', title_template: 'Dependency cleared: {{stepTitle}}', body_template: 'Upstream dependency completed on "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.NEXT_STEP_ACTIVATED, category: 'ASSIGNED_TASKS', title_template: 'Next step ready: {{stepTitle}}', body_template: 'Step "{{stepTitle}}" on "{{taskTitle}}" is now active.', default_priority: 'P2_HIGH' },

  // Timing Events
  { event_type: BUILTIN_EVENTS.ACCEPTANCE_DEADLINE_APPROACHING, category: 'DEADLINE_ALERTS', title_template: 'Acceptance deadline approaching: {{taskTitle}}', body_template: '{{intervalLabel}} remaining to accept "{{taskTitle}}".', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.ACCEPTANCE_DEADLINE_EXPIRED, category: 'DEADLINE_ALERTS', title_template: 'Acceptance deadline expired: {{taskTitle}}', body_template: 'Acceptance window expired for "{{taskTitle}}".', default_priority: 'P0_CRITICAL', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.COMPLETION_DEADLINE_APPROACHING, category: 'DEADLINE_ALERTS', title_template: 'Deadline approaching ({{intervalLabel}}): {{taskTitle}}', body_template: '{{intervalLabel}} left to complete "{{taskTitle}}".', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.COMPLETION_DEADLINE_EXPIRED, category: 'DEADLINE_ALERTS', title_template: 'Completion deadline expired: {{taskTitle}}', body_template: 'Completion deadline reached for "{{taskTitle}}".', default_priority: 'P0_CRITICAL', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.DEADLINE_CHANGED, category: 'DEADLINE_ALERTS', title_template: 'Deadline updated: {{taskTitle}}', body_template: '{{actorName}} updated the deadline for "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.TASK_OVERDUE, category: 'DEADLINE_ALERTS', title_template: 'CRITICAL: Task overdue — {{taskTitle}}', body_template: '"{{taskTitle}}" has passed its deadline without completion.', default_priority: 'P0_CRITICAL', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.REMINDER_TRIGGERED, category: 'DEADLINE_ALERTS', title_template: 'Reminder ({{intervalLabel}}): {{taskTitle}}', body_template: 'Scheduled reminder for "{{taskTitle}}".', default_priority: 'P2_HIGH' },

  // Points & Reward Events
  { event_type: BUILTIN_EVENTS.POINTS_INCREASED, category: 'POINTS_AND_REWARDS', title_template: 'Reward increased: {{taskTitle}}', body_template: 'Previous reward: {{previousPoints}} pts. New reward: {{newPoints}} pts. Increase: +{{delta}} pts.', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.POINTS_DECREASED, category: 'POINTS_AND_REWARDS', title_template: 'Reward decreased: {{taskTitle}}', body_template: 'Previous reward: {{previousPoints}} pts. New reward: {{newPoints}} pts. Change: {{delta}} pts.', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.POINTS_DECAY_THRESHOLD_REACHED, category: 'POINTS_AND_REWARDS', title_template: 'Decay threshold reached: {{taskTitle}}', body_template: 'Task reward decayed from {{previousPoints}} to {{newPoints}} pts.', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.REWARD_POLICY_CHANGED, category: 'POINTS_AND_REWARDS', title_template: 'Reward policy updated', body_template: '{{actorName}} updated organization reward rules.', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.BONUS_ADDED, category: 'POINTS_AND_REWARDS', title_template: 'Bonus points awarded: +{{delta}} pts', body_template: '{{actorName}} awarded a +{{delta}} pts bonus: {{reason}}.', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.PENALTY_APPLIED, category: 'POINTS_AND_REWARDS', title_template: 'Penalty applied: {{delta}} pts', body_template: '{{delta}} pts penalty applied: {{reason}}.', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.POINTS_CREDITED, category: 'POINTS_AND_REWARDS', title_template: 'Points credited: +{{delta}} pts', body_template: '+{{delta}} pts credited for "{{taskTitle}}". Balance: {{balanceAfter}} pts.', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.POINTS_ADJUSTED, category: 'POINTS_AND_REWARDS', title_template: 'Points adjusted: {{taskTitle}}', body_template: 'Points adjusted by {{delta}} pts.', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.POINTS_REDEEMED, category: 'POINTS_AND_REWARDS', title_template: 'Points redeemed: {{delta}} pts', body_template: 'Redeemed {{delta}} pts from your wallet.', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.REWARD_VERIFICATION_PENDING, category: 'APPROVALS', title_template: 'Reward verification pending: {{taskTitle}}', body_template: 'Reward payout ({{points}} pts) for "{{taskTitle}}" awaits verification.', default_priority: 'P2_HIGH' },

  // Notes & Communication Events
  { event_type: BUILTIN_EVENTS.NOTE_CREATED, category: 'NOTES_AND_COMMENTS', title_template: 'New {{noteType}} note: {{noteTitle}}', body_template: '{{actorName}} added a note on "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.NOTE_UPDATED, category: 'NOTES_AND_COMMENTS', title_template: 'Note updated: {{noteTitle}}', body_template: '{{actorName}} updated note "{{noteTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.NOTE_ASSIGNED, category: 'NOTES_AND_COMMENTS', title_template: 'Note assigned to you: {{noteTitle}}', body_template: '{{actorName}} assigned instruction note "{{noteTitle}}" to you.', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.NOTE_MENTIONED, category: 'NOTES_AND_COMMENTS', title_template: 'Mentioned in note: {{noteTitle}}', body_template: '{{actorName}} mentioned you in "{{noteTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.COMMENT_ADDED, category: 'NOTES_AND_COMMENTS', title_template: 'New comment on {{taskTitle}}', body_template: '{{actorName}} commented: "{{preview}}"', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.COMMENT_REPLIED, category: 'NOTES_AND_COMMENTS', title_template: 'Reply on {{taskTitle}}', body_template: '{{actorName}} replied: "{{preview}}"', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.MESSAGE_RECEIVED, category: 'MESSAGES', title_template: 'Message from {{actorName}}', body_template: '{{preview}}', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.ATTACHMENT_ADDED, category: 'NOTES_AND_COMMENTS', title_template: 'Attachment added: {{taskTitle}}', body_template: '{{actorName}} attached a file to "{{taskTitle}}".', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.ATTACHMENT_UPDATED, category: 'NOTES_AND_COMMENTS', title_template: 'Attachment updated: {{taskTitle}}', body_template: '{{actorName}} updated an attachment on "{{taskTitle}}".', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.USER_MENTIONED, category: 'NOTES_AND_COMMENTS', title_template: 'You were mentioned by {{actorName}}', body_template: '{{actorName}} mentioned you in "{{taskTitle}}".', default_priority: 'P2_HIGH' },

  // Group Events
  { event_type: BUILTIN_EVENTS.GROUP_CREATED, category: 'GROUP_TASKS', title_template: 'Group created: {{groupName}}', body_template: '{{actorName}} created group "{{groupName}}".', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.GROUP_MEMBER_ADDED, category: 'GROUP_TASKS', title_template: 'Added to group: {{groupName}}', body_template: '{{actorName}} added you to "{{groupName}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.GROUP_MEMBER_REMOVED, category: 'GROUP_TASKS', title_template: 'Removed from group: {{groupName}}', body_template: 'Membership changed for "{{groupName}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.GROUP_TASK_ASSIGNED, category: 'GROUP_TASKS', title_template: 'New group task: {{taskTitle}}', body_template: '"{{taskTitle}}" ({{points}} pts) assigned to group {{groupName}}.', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.GROUP_TASK_ACCEPTED, category: 'GROUP_TASKS', title_template: 'Group task accepted: {{taskTitle}}', body_template: '{{actorName}} accepted group task "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.GROUP_TASK_COMPLETED, category: 'GROUP_TASKS', title_template: 'Group task completed: {{taskTitle}}', body_template: '"{{taskTitle}}" for {{groupName}} is complete.', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.GROUP_ANNOUNCEMENT, category: 'GROUP_TASKS', title_template: 'Group announcement: {{groupName}}', body_template: '{{preview}}', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.GROUP_ROLE_CHANGED, category: 'GROUP_TASKS', title_template: 'Group admin updated: {{groupName}}', body_template: 'Group admin rights for "{{groupName}}" were updated.', default_priority: 'P2_HIGH' },
  { event_type: 'USER_ADD_REQUESTED', category: 'GROUP_TASKS', title_template: 'Add User Request from {{actorName}}', body_template: '{{actorName}} sent you an Add User request to connect for group creation.', default_priority: 'P2_HIGH' },
  { event_type: 'USER_ADD_ACCEPTED', category: 'GROUP_TASKS', title_template: 'Add User Request accepted by {{actorName}}', body_template: '{{actorName}} accepted your Add User request. You can now add each other to groups.', default_priority: 'P3_NORMAL' },
  { event_type: 'USER_ADD_REJECTED', category: 'GROUP_TASKS', title_template: 'Add User Request declined by {{actorName}}', body_template: '{{actorName}} declined your Add User request.', default_priority: 'P3_NORMAL' },

  // AI & Automation Events
  { event_type: BUILTIN_EVENTS.AI_TASK_RECOMMENDED, category: 'AI_RECOMMENDATIONS', title_template: 'AI Recommendation: {{taskTitle}}', body_template: 'High-fit task "{{taskTitle}}" ({{points}} pts) recommended for you.', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.AI_TASK_CREATED, category: 'AI_RECOMMENDATIONS', title_template: 'AI created task: {{taskTitle}}', body_template: 'Automation generated "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.AI_TASK_ASSIGNED, category: 'AI_RECOMMENDATIONS', title_template: 'AI matched task: {{taskTitle}}', body_template: 'AI routed "{{taskTitle}}" based on skill availability.', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.AI_FOLLOW_UP_GENERATED, category: 'AI_RECOMMENDATIONS', title_template: 'AI follow-up generated: {{taskTitle}}', body_template: '{{preview}}', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.AI_APPROVAL_REQUIRED, category: 'APPROVALS', title_template: 'AI action awaits approval: {{taskTitle}}', body_template: 'Automated proposal on "{{taskTitle}}" requires human sign-off.', default_priority: 'P1_URGENT', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.AI_AUTOMATION_STARTED, category: 'SYSTEM_ALERTS', title_template: 'Automation started: {{taskTitle}}', body_template: 'Scheduled workflow automation initiated.', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.AI_AUTOMATION_COMPLETED, category: 'SYSTEM_ALERTS', title_template: 'Automation completed: {{taskTitle}}', body_template: 'Automated workflow finished cleanly.', default_priority: 'P4_INFORMATION' },
  { event_type: BUILTIN_EVENTS.AI_AUTOMATION_FAILED, category: 'SYSTEM_ALERTS', title_template: 'Automation failed: {{taskTitle}}', body_template: 'Workflow automation encountered an error.', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.AI_TASK_ESCALATED, category: 'DEADLINE_ALERTS', title_template: 'Escalation Level {{level}}: {{taskTitle}}', body_template: 'Unacknowledged deadline alert for "{{taskTitle}}" escalated to {{targetRole}}.', default_priority: 'P0_CRITICAL', is_mandatory: true },

  // Verification Events
  { event_type: BUILTIN_EVENTS.VERIFICATION_REQUESTED, category: 'APPROVALS', title_template: 'Verification requested: {{taskTitle}}', body_template: 'Please verify deliverables for "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.VERIFICATION_COMPLETED, category: 'APPROVALS', title_template: 'Verification completed: {{taskTitle}}', body_template: '{{actorName}} verified "{{taskTitle}}".', default_priority: 'P3_NORMAL' },
  { event_type: BUILTIN_EVENTS.APPROVAL_REQUESTED, category: 'APPROVALS', title_template: 'Approval requested: {{taskTitle}}', body_template: 'Approval required for "{{taskTitle}}" ({{points}} pts).', default_priority: 'P1_URGENT', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.APPROVAL_GRANTED, category: 'APPROVALS', title_template: 'Approval granted: {{taskTitle}}', body_template: '{{actorName}} approved "{{taskTitle}}".', default_priority: 'P2_HIGH' },
  { event_type: BUILTIN_EVENTS.APPROVAL_REJECTED, category: 'APPROVALS', title_template: 'Approval rejected: {{taskTitle}}', body_template: '{{actorName}} rejected "{{taskTitle}}": {{reason}}.', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.CORRECTION_REQUIRED, category: 'APPROVALS', title_template: 'Correction required: {{taskTitle}}', body_template: '{{actorName}} requested revisions on "{{taskTitle}}".', default_priority: 'P1_URGENT' },
  { event_type: BUILTIN_EVENTS.DISPUTE_CREATED, category: 'APPROVALS', title_template: 'Dispute opened: {{taskTitle}}', body_template: '{{actorName}} opened a dispute on "{{taskTitle}}".', default_priority: 'P0_CRITICAL', is_mandatory: true },
  { event_type: BUILTIN_EVENTS.DISPUTE_RESOLVED, category: 'APPROVALS', title_template: 'Dispute resolved: {{taskTitle}}', body_template: 'Dispute on "{{taskTitle}}" was resolved.', default_priority: 'P2_HIGH' },
];

export function seedEventRegistry(db: Database.Database): void {
  const now = new Date().toISOString();
  const insertEvent = db.prepare(`
    INSERT OR IGNORE INTO notification_events
    (id, event_type, category, title_template, body_template, default_priority, is_mandatory, is_registered_custom, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);
  const insertTemplate = db.prepare(`
    INSERT OR IGNORE INTO notification_templates
    (id, event_type, channel, title_pattern, body_pattern, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    for (const def of BUILTIN_EVENT_DEFINITIONS) {
      insertEvent.run(
        `evtdef_${def.event_type.toLowerCase()}`,
        def.event_type,
        def.category,
        def.title_template,
        def.body_template,
        def.default_priority,
        def.is_mandatory ? 1 : 0,
        now
      );
      for (const ch of ['IN_APP_WS', 'FCM_ANDROID', 'APNS_IOS', 'EMAIL']) {
        insertTemplate.run(
          `tpl_${def.event_type.toLowerCase()}_${ch.toLowerCase()}`,
          def.event_type,
          ch,
          def.title_template,
          def.body_template,
          now
        );
      }
    }
  });
  tx();
}

export function seedInitialData(db: Database.Database): void {
  seedEventRegistry(db);

  const existingOrg = db.prepare('SELECT id FROM organizations WHERE id = ?').get('org_alpha');
  if (existingOrg) return;

  const nowMs = Date.now();
  const iso = (offsetMin: number) => new Date(nowMs + offsetMin * 60_000).toISOString();
  const now = iso(0);

  if (process.env.NODE_ENV === 'production') {
    db.prepare(
      'INSERT INTO organizations (id, name, decay_threshold_pct, created_at) VALUES (?, ?, ?, ?)'
    ).run('org_alpha', 'GoForGrow', 10, now);
    return;
  }

  const tx = db.transaction(() => {
    // Organizations
    db.prepare(`INSERT INTO organizations (id, name, decay_threshold_pct, created_at) VALUES (?, ?, ?, ?)`).run(
      'org_alpha',
      'Meridian Operations',
      10,
      now
    );
    db.prepare(`INSERT INTO organizations (id, name, decay_threshold_pct, created_at) VALUES (?, ?, ?, ?)`).run(
      'org_beta',
      'External Partner Org',
      10,
      now
    );

    // Users
    const insertUser = db.prepare(`
      INSERT INTO users (id, user_code, mobile_id, org_id, name, email, role, avatar_initials, points_balance, skills_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertUser.run('user_admin', 'elena_vance', 'MOB-4001', 'org_alpha', 'Elena Vance', 'elena@meridian.ops', 'MEMBER', 'EV', 2450, JSON.stringify(['Operations', 'Compliance', 'Escalation']), now);
    insertUser.run('user_leader', 'marcus_lead', 'MOB-4002', 'org_alpha', 'Marcus Thorne', 'marcus@meridian.ops', 'LEADER', 'MT', 1890, JSON.stringify(['Field Ops', 'Infrastructure', 'Incident Response']), now);
    insertUser.run('user_member', 'aria_lin', 'MOB-4003', 'org_alpha', 'Aria Lin', 'aria@meridian.ops', 'MEMBER', 'AL', 1420, JSON.stringify(['Cloud Failover', 'QA', 'Security Audit']), now);
    insertUser.run('user_verifier', 'devon_qa', 'MOB-4004', 'org_alpha', 'Devon Patel', 'devon@meridian.ops', 'VERIFIER', 'DP', 1640, JSON.stringify(['Verification', 'SLA Audit', 'Finance']), now);
    insertUser.run('user_external', 'soren_ext', 'MOB-9001', 'org_beta', 'Soren Lindqvist', 'soren@partner.org', 'MEMBER', 'SL', 900, JSON.stringify(['Partner Ops']), now);

    // Preferences & Unread Counters & Device Tokens
    const insertPref = db.prepare(`
      INSERT INTO notification_preferences (user_id, org_id, updated_at) VALUES (?, ?, ?)
    `);
    const insertCounter = db.prepare(`
      INSERT INTO user_unread_counters (user_id, org_id, total_unread, critical_unread, urgent_unread, unread_notes, updated_at)
      VALUES (?, ?, 0, 0, 0, 0, ?)
    `);
    const insertToken = db.prepare(`
      INSERT INTO notification_device_tokens (id, user_id, org_id, platform, token, device_label, is_active, is_online, last_seen_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
    `);

    for (const [uid, oid, uname] of [
      ['user_admin', 'org_alpha', 'Elena'],
      ['user_leader', 'org_alpha', 'Marcus'],
      ['user_member', 'org_alpha', 'Aria'],
      ['user_verifier', 'org_alpha', 'Devon'],
      ['user_external', 'org_beta', 'Soren'],
    ]) {
      insertPref.run(uid, oid, now);
      insertCounter.run(uid, oid, now);
      insertToken.run(`tok_${uid}_web`, uid, oid, 'WEB', `web-push-${uid}-01`, `${uname} Browser Workspace`, now, now);
      insertToken.run(`tok_${uid}_fcm`, uid, oid, 'ANDROID_FCM', `fcm-android-${uid}-pixel9`, `${uname} Pixel 9 (FCM)`, now, now);
      insertToken.run(`tok_${uid}_apns`, uid, oid, 'IOS_APNS', `apns-ios-${uid}-iphone16`, `${uname} iPhone 16 (APNs)`, now, now);
    }

    // Groups
    db.prepare(`INSERT INTO groups (id, org_id, name, description, leader_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
      'grp_field',
      'org_alpha',
      'Field Response Alpha',
      'High-urgency infrastructure failover, SLA triage, and rapid execution team.',
      'user_leader',
      now
    );
    db.prepare(`INSERT INTO groups (id, org_id, name, description, leader_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
      'grp_qa',
      'org_alpha',
      'Rapid QA & Audit',
      'Verification, compliance reviews, and deliverable sign-off specialists.',
      'user_verifier',
      now
    );

    const insertGM = db.prepare(`INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)`);
    insertGM.run('grp_field', 'user_leader', 'LEADER', now);
    insertGM.run('grp_field', 'user_member', 'MEMBER', now);
    insertGM.run('grp_field', 'user_admin', 'MEMBER', now);
    insertGM.run('grp_qa', 'user_verifier', 'LEADER', now);
    insertGM.run('grp_qa', 'user_member', 'MEMBER', now);

    // Seed accepted connections so existing group members are connected
    const insertConn = db.prepare(
      `INSERT OR IGNORE INTO user_connections (id, org_id, requester_id, target_id, status, created_at, updated_at)
       VALUES (?, 'org_alpha', ?, ?, 'ACCEPTED', ?, ?)`
    );
    insertConn.run('conn_seed_1', 'user_admin', 'user_leader', now, now);
    insertConn.run('conn_seed_2', 'user_admin', 'user_member', now, now);
    insertConn.run('conn_seed_3', 'user_leader', 'user_member', now, now);
    insertConn.run('conn_seed_4', 'user_verifier', 'user_member', now, now);

    // Tasks
    const insertTask = db.prepare(`
      INSERT INTO tasks (
        id, org_id, title, description, category, task_type, visibility, status, task_priority,
        creator_id, assignee_id, group_id, verifier_id, approver_id,
        base_points, current_points, decay_rate_per_min, decay_floor_points, last_decay_notified_points,
        acceptance_deadline, completion_deadline, custom_reminders_json, requires_approval, requires_verification,
        ai_recommended, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // 1. Open Group Task awaiting acceptance by any group member
    insertTask.run(
      'task_grp_open', 'org_alpha',
      'Regional DNS Failover Check',
      'Run multi-region DNS health checks and confirm replica lag across eu-west and us-east.',
      'Cloud Failover', 'GROUP', 'GROUP', 'PUBLISHED', 'HIGH',
      'user_admin', null, 'grp_field', 'user_verifier', 'user_admin',
      900, 900, 0, 900, 900,
      iso(120), iso(240), JSON.stringify(['1h', '30m', '15m', '5m', '0m']), 1, 1, 0, iso(-12), now
    );

    // 2. Critical Individual Task assigned to Aria expiring in 20 minutes
    insertTask.run(
      'task_ind_1', 'org_alpha',
      'Patch Auth Gateway Rate Limiter',
      'Deploy hotfix config for burst throttling on tenant edge gateways before peak traffic window.',
      'Security Audit', 'INDIVIDUAL', 'PRIVATE', 'ACCEPTED', 'CRITICAL',
      'user_admin', 'user_member', null, 'user_verifier', 'user_admin',
      950, 950, 0, 950, 950,
      iso(-10), iso(22), JSON.stringify(['30m', '15m', '5m', '0m']), 1, 1, 0, iso(-45), now
    );

    // 3. Group Task with Steps & Subtasks (Accepted by Aria inside Field Response Alpha)
    insertTask.run(
      'task_grp_1', 'org_alpha',
      'Q4 Incident Drill & Runbook Validation',
      'Execute coordinated failover drill across Field Response Alpha with full checklist verification.',
      'Field Ops', 'GROUP', 'GROUP', 'IN_PROGRESS', 'HIGH',
      'user_leader', 'user_member', 'grp_field', 'user_verifier', 'user_admin',
      1100, 1100, 0, 1100, 1100,
      iso(-60), iso(240), JSON.stringify(['3h', '1h', '30m', '15m', '5m']), 1, 1, 0, iso(-90), now
    );

    // 4. Submitted task awaiting verification/approval
    insertTask.run(
      'task_sub_1', 'org_alpha',
      'Reconcile Partner API Quota Ledger',
      'Verify API metering exports and reconcile overage credits for November.',
      'Finance', 'INDIVIDUAL', 'PRIVATE', 'SUBMITTED', 'MEDIUM',
      'user_admin', 'user_member', null, 'user_verifier', 'user_admin',
      650, 650, 0, 650, 650,
      iso(-120), iso(120), JSON.stringify(['1h', '15m']), 1, 1, 0, iso(-180), now
    );
    db.prepare(`UPDATE tasks SET submitted_at = updated_at WHERE id = 'task_sub_1'`).run();

    // 5. Returned expired Individual task
    insertTask.run(
      'task_ret_1', 'org_alpha',
      'Edge Cache Warmup Script Review',
      'Previously expired unclaimed task returned to creator for editing, republishing, or deletion.',
      'Infrastructure', 'INDIVIDUAL', 'PRIVATE', 'RETURNED', 'MEDIUM',
      'user_admin', 'user_member', null, null, 'user_admin',
      500, 500, 0, 500, 500,
      iso(-15), iso(180), JSON.stringify(['1h', '15m']), 0, 0, 0, iso(-240), iso(-15)
    );

    // 6. Isolated External Org Task (must never bleed into Meridian Operations!)
    insertTask.run(
      'task_ext_1', 'org_beta',
      'Confidential Partner Billing Migration',
      'External organization task isolated by org_id.',
      'Partner Ops', 'INDIVIDUAL', 'PRIVATE', 'ASSIGNED', 'HIGH',
      'user_external', 'user_external', null, null, null,
      700, 700, 0, 700, 700,
      iso(60), iso(300), JSON.stringify(['1h']), 0, 0, 0, iso(-20), now
    );

    // Seed transfer path entries for initial tasks
    const insertPath = db.prepare(
      `INSERT INTO task_transfer_path (id, task_id, org_id, step_index, action_type, from_user_id, to_user_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertPath.run('tp_grp_open_1', 'task_grp_open', 'org_alpha', 1, 'CREATED', 'user_admin', null, 'Created group task for Field Response Alpha', iso(-12));
    insertPath.run('tp_ind1_1', 'task_ind_1', 'org_alpha', 1, 'CREATED', 'user_admin', 'user_member', 'Assigned to Aria Lin', iso(-45));
    insertPath.run('tp_ind1_2', 'task_ind_1', 'org_alpha', 2, 'ACCEPTED', 'user_admin', 'user_member', 'Accepted by Aria Lin', iso(-40));
    insertPath.run('tp_grp1_1', 'task_grp_1', 'org_alpha', 1, 'CREATED', 'user_leader', null, 'Created group task for Field Response Alpha', iso(-90));
    insertPath.run('tp_grp1_2', 'task_grp_1', 'org_alpha', 2, 'ACCEPTED', 'user_leader', 'user_member', 'Accepted in group by Aria Lin', iso(-85));
    insertPath.run('tp_sub1_1', 'task_sub_1', 'org_alpha', 1, 'CREATED', 'user_admin', 'user_member', 'Assigned to Aria Lin', iso(-180));
    insertPath.run('tp_sub1_2', 'task_sub_1', 'org_alpha', 2, 'ACCEPTED', 'user_admin', 'user_member', 'Accepted by Aria Lin', iso(-170));
    insertPath.run('tp_ret1_1', 'task_ret_1', 'org_alpha', 1, 'CREATED', 'user_admin', 'user_member', 'Created task (returned after expiry)', iso(-240));
    insertPath.run('tp_ext1_1', 'task_ext_1', 'org_beta', 1, 'CREATED', 'user_external', 'user_external', 'Assigned to Soren Lindqvist', iso(-20));

    // Steps & Subtasks for Group Task
    db.prepare(`INSERT INTO task_steps (id, task_id, step_order, title, assignee_id, status, depends_on_step_id, deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'step_1', 'task_grp_1', 1, 'Isolate secondary staging cluster', 'user_leader', 'COMPLETED', null, iso(60), now
    );
    db.prepare(`INSERT INTO task_steps (id, task_id, step_order, title, assignee_id, status, depends_on_step_id, deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'step_2', 'task_grp_1', 2, 'Validate automated failover telemetry', 'user_member', 'IN_PROGRESS', 'step_1', iso(150), now
    );
    db.prepare(`INSERT INTO task_steps (id, task_id, step_order, title, assignee_id, status, depends_on_step_id, deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'step_3', 'task_grp_1', 3, 'Sign off compliance audit log', 'user_verifier', 'PENDING', 'step_2', iso(220), now
    );

    db.prepare(`INSERT INTO task_subtasks (id, task_id, step_id, title, assignee_id, status, deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'sub_1', 'task_grp_1', 'step_2', 'Check DNS TTL propagation under 30s', 'user_member', 'PENDING', iso(120), now
    );
    db.prepare(`INSERT INTO task_subtasks (id, task_id, step_id, title, assignee_id, status, deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'sub_2', 'task_grp_1', 'step_2', 'Archive replica snapshot checksums', 'user_member', 'COMPLETED', iso(90), now
    );

    // Seed an important instruction note requiring acknowledgement
    db.prepare(`
      INSERT INTO task_notes (id, org_id, target_type, target_id, task_id, author_id, note_type, visibility, title, body, requires_ack, assigned_to_id, mentions_json, current_version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      'note_1', 'org_alpha', 'INDIVIDUAL_TASK', 'task_ind_1', 'task_ind_1', 'user_admin',
      'INSTRUCTION', 'SHARED', 'Mandatory Rollback Guardrail',
      'Confirm canary error rate stays below 0.2% for 5 minutes before promoting rate-limiter rules globally.',
      1, 'user_member', JSON.stringify(['user_member']), iso(-20), iso(-20)
    );
    db.prepare(`
      INSERT INTO task_note_versions (id, note_id, version_number, title, body, edited_by, created_at)
      VALUES (?, ?, 1, ?, ?, ?, ?)
    `).run(
      'notev_1', 'note_1', 'Mandatory Rollback Guardrail',
      'Confirm canary error rate stays below 0.2% for 5 minutes before promoting rate-limiter rules globally.',
      'user_admin', iso(-20)
    );

    // Seed initial points ledger
    db.prepare(`
      INSERT INTO points_ledger (id, org_id, user_id, task_id, delta, balance_after, event_type, reason, actor_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'led_1', 'org_alpha', 'user_member', null, 420, 1420, 'POINTS_CREDITED',
      'Completed Priority Security Review & Bonus', 'user_admin', iso(-300)
    );

    // Seed initial group message
    db.prepare(`
      INSERT INTO messages (id, org_id, scope_type, scope_id, sender_id, recipient_id, body, created_at)
      VALUES (?, ?, 'GROUP', 'grp_field', 'user_leader', null, ?, ?)
    `).run(
      'msg_1', 'org_alpha', 'Step 1 is complete — Aria, Step 2 telemetry validation is live now.', iso(-15)
    );

    // Seed initial schedules for seeded active tasks
    const insertSched = db.prepare(`
      INSERT INTO notification_schedules (id, org_id, task_id, schedule_type, interval_label, trigger_at, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)
    `);
    insertSched.run('sched_grp_open_acc', 'org_alpha', 'task_grp_open', 'ACCEPTANCE', '15m', iso(105), now);
    insertSched.run('sched_ind1_15', 'org_alpha', 'task_ind_1', 'COMPLETION', '15m', iso(7), now);
    insertSched.run('sched_ind1_5', 'org_alpha', 'task_ind_1', 'COMPLETION', '5m', iso(17), now);
    insertSched.run('sched_ind1_0', 'org_alpha', 'task_ind_1', 'COMPLETION', '0m', iso(22), now);
  });

  tx();
}
