export type PriorityLevel =
  | 'P0_CRITICAL'
  | 'P1_URGENT'
  | 'P2_HIGH'
  | 'P3_NORMAL'
  | 'P4_INFORMATION';

export type NotificationLifecycleState =
  | 'CREATED'
  | 'QUEUED'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'ACKNOWLEDGED'
  | 'SNOOZED'
  | 'ACTIONED'
  | 'EXPIRED'
  | 'ARCHIVED'
  | 'FAILED';

export type NotificationCategory =
  | 'ALL'
  | 'UNREAD'
  | 'ASSIGNED_TASKS'
  | 'GROUP_TASKS'
  | 'DEADLINE_ALERTS'
  | 'POINTS_AND_REWARDS'
  | 'NOTES_AND_COMMENTS'
  | 'MESSAGES'
  | 'APPROVALS'
  | 'AI_RECOMMENDATIONS'
  | 'SYSTEM_ALERTS';

export type NotificationActionType =
  | 'ACCEPT_TASK'
  | 'DECLINE_TASK'
  | 'OPEN_TASK'
  | 'VIEW_TASK_DETAILS'
  | 'VIEW_REWARD_HISTORY'
  | 'REPLY_TO_NOTE'
  | 'REPLY_TO_COMMENT'
  | 'REVIEW_SUBMISSION'
  | 'APPROVE_TASK'
  | 'REJECT_TASK'
  | 'SNOOZE_REMINDER'
  | 'ACKNOWLEDGE_ALERT'
  | 'REPUBLISH_TASK'
  | 'REASSIGN_TASK'
  | 'OPEN_GROUP'
  | 'VIEW_POINTS_WALLET'
  | 'DISMISS_NOTIFICATION';

export type NoteType =
  | 'GENERAL'
  | 'IMPORTANT'
  | 'INSTRUCTION'
  | 'REMINDER'
  | 'APPROVAL'
  | 'CORRECTION'
  | 'PRIVATE'
  | 'SHARED'
  | 'AI_GENERATED';

export type NoteTargetType =
  | 'INDIVIDUAL_TASK'
  | 'GROUP_TASK'
  | 'TASK_STEP'
  | 'SUBTASK'
  | 'PROJECT'
  | 'GROUP'
  | 'PROFILE';

export type DeliveryChannel =
  | 'IN_APP_WS'
  | 'FCM_ANDROID'
  | 'APNS_IOS'
  | 'WEB_PUSH'
  | 'EMAIL'
  | 'EXTERNAL_WEBHOOK';

export type TaskType = 'INDIVIDUAL' | 'GROUP';
export type TaskVisibility = 'PRIVATE' | 'GROUP' | 'ORG_MARKETPLACE';
export type TaskStatus =
  | 'DRAFT'
  | 'PUBLISHED'
  | 'ASSIGNED'
  | 'ACCEPTED'
  | 'IN_PROGRESS'
  | 'PAUSED'
  | 'BLOCKED'
  | 'SUBMITTED'
  | 'COMPLETED'
  | 'REOPENED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'RETURNED'
  | 'ARCHIVED';

export const BUILTIN_EVENTS = {
  // Task Events
  TASK_CREATED: 'TASK_CREATED',
  TASK_PUBLISHED: 'TASK_PUBLISHED',
  TASK_ASSIGNED: 'TASK_ASSIGNED',
  TASK_REASSIGNED: 'TASK_REASSIGNED',
  TASK_ACCEPTED: 'TASK_ACCEPTED',
  TASK_DECLINED: 'TASK_DECLINED',
  TASK_STARTED: 'TASK_STARTED',
  TASK_UPDATED: 'TASK_UPDATED',
  TASK_PAUSED: 'TASK_PAUSED',
  TASK_RESUMED: 'TASK_RESUMED',
  TASK_BLOCKED: 'TASK_BLOCKED',
  TASK_SUBMITTED: 'TASK_SUBMITTED',
  TASK_COMPLETED: 'TASK_COMPLETED',
  TASK_REOPENED: 'TASK_REOPENED',
  TASK_CANCELLED: 'TASK_CANCELLED',
  TASK_EXPIRED: 'TASK_EXPIRED',
  TASK_RETURNED: 'TASK_RETURNED',
  TASK_REPUBLISHED: 'TASK_REPUBLISHED',
  TASK_ARCHIVED: 'TASK_ARCHIVED',
  TASK_TRANSFERRED: 'TASK_TRANSFERRED',
  TASK_TRANSFER_ACCEPTED: 'TASK_TRANSFER_ACCEPTED',
  // Workflow Events
  STEP_CREATED: 'STEP_CREATED',
  STEP_ASSIGNED: 'STEP_ASSIGNED',
  STEP_STARTED: 'STEP_STARTED',
  STEP_COMPLETED: 'STEP_COMPLETED',
  STEP_BLOCKED: 'STEP_BLOCKED',
  STEP_OVERDUE: 'STEP_OVERDUE',
  SUBTASK_CREATED: 'SUBTASK_CREATED',
  SUBTASK_ASSIGNED: 'SUBTASK_ASSIGNED',
  SUBTASK_COMPLETED: 'SUBTASK_COMPLETED',
  DEPENDENCY_COMPLETED: 'DEPENDENCY_COMPLETED',
  NEXT_STEP_ACTIVATED: 'NEXT_STEP_ACTIVATED',
  // Timing Events
  ACCEPTANCE_DEADLINE_APPROACHING: 'ACCEPTANCE_DEADLINE_APPROACHING',
  ACCEPTANCE_DEADLINE_EXPIRED: 'ACCEPTANCE_DEADLINE_EXPIRED',
  COMPLETION_DEADLINE_APPROACHING: 'COMPLETION_DEADLINE_APPROACHING',
  COMPLETION_DEADLINE_EXPIRED: 'COMPLETION_DEADLINE_EXPIRED',
  DEADLINE_CHANGED: 'DEADLINE_CHANGED',
  TASK_OVERDUE: 'TASK_OVERDUE',
  REMINDER_TRIGGERED: 'REMINDER_TRIGGERED',
  // Points and Reward Events
  POINTS_INCREASED: 'POINTS_INCREASED',
  POINTS_DECREASED: 'POINTS_DECREASED',
  POINTS_DECAY_THRESHOLD_REACHED: 'POINTS_DECAY_THRESHOLD_REACHED',
  REWARD_POLICY_CHANGED: 'REWARD_POLICY_CHANGED',
  BONUS_ADDED: 'BONUS_ADDED',
  PENALTY_APPLIED: 'PENALTY_APPLIED',
  POINTS_CREDITED: 'POINTS_CREDITED',
  POINTS_ADJUSTED: 'POINTS_ADJUSTED',
  POINTS_REDEEMED: 'POINTS_REDEEMED',
  REWARD_VERIFICATION_PENDING: 'REWARD_VERIFICATION_PENDING',
  // Notes and Communication Events
  NOTE_CREATED: 'NOTE_CREATED',
  NOTE_UPDATED: 'NOTE_UPDATED',
  NOTE_ASSIGNED: 'NOTE_ASSIGNED',
  NOTE_MENTIONED: 'NOTE_MENTIONED',
  COMMENT_ADDED: 'COMMENT_ADDED',
  COMMENT_REPLIED: 'COMMENT_REPLIED',
  MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
  ATTACHMENT_ADDED: 'ATTACHMENT_ADDED',
  ATTACHMENT_UPDATED: 'ATTACHMENT_UPDATED',
  USER_MENTIONED: 'USER_MENTIONED',
  // Group Events
  GROUP_CREATED: 'GROUP_CREATED',
  GROUP_MEMBER_ADDED: 'GROUP_MEMBER_ADDED',
  GROUP_MEMBER_REMOVED: 'GROUP_MEMBER_REMOVED',
  GROUP_TASK_ASSIGNED: 'GROUP_TASK_ASSIGNED',
  GROUP_TASK_ACCEPTED: 'GROUP_TASK_ACCEPTED',
  GROUP_TASK_COMPLETED: 'GROUP_TASK_COMPLETED',
  GROUP_ANNOUNCEMENT: 'GROUP_ANNOUNCEMENT',
  GROUP_ROLE_CHANGED: 'GROUP_ROLE_CHANGED',
  // AI and Automation Events
  AI_TASK_RECOMMENDED: 'AI_TASK_RECOMMENDED',
  AI_TASK_CREATED: 'AI_TASK_CREATED',
  AI_TASK_ASSIGNED: 'AI_TASK_ASSIGNED',
  AI_FOLLOW_UP_GENERATED: 'AI_FOLLOW_UP_GENERATED',
  AI_APPROVAL_REQUIRED: 'AI_APPROVAL_REQUIRED',
  AI_AUTOMATION_STARTED: 'AI_AUTOMATION_STARTED',
  AI_AUTOMATION_COMPLETED: 'AI_AUTOMATION_COMPLETED',
  AI_AUTOMATION_FAILED: 'AI_AUTOMATION_FAILED',
  AI_TASK_ESCALATED: 'AI_TASK_ESCALATED',
  // Verification Events
  VERIFICATION_REQUESTED: 'VERIFICATION_REQUESTED',
  VERIFICATION_COMPLETED: 'VERIFICATION_COMPLETED',
  APPROVAL_REQUESTED: 'APPROVAL_REQUESTED',
  APPROVAL_GRANTED: 'APPROVAL_GRANTED',
  APPROVAL_REJECTED: 'APPROVAL_REJECTED',
  CORRECTION_REQUIRED: 'CORRECTION_REQUIRED',
  DISPUTE_CREATED: 'DISPUTE_CREATED',
  DISPUTE_RESOLVED: 'DISPUTE_RESOLVED',
} as const;

export interface UserProfile {
  id: string;
  user_code: string;
  mobile_id: string;
  org_id: string;
  org_name?: string;
  name: string;
  email: string;
  role: 'LEADER' | 'MEMBER' | 'VERIFIER';
  avatar_initials: string;
  points_balance: number;
  skills: string[];
}

export interface UserConnectionDTO {
  id: string;
  requester_id: string;
  target_id: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
  direction: 'INCOMING' | 'OUTGOING';
  other_user: {
    id: string;
    user_code: string;
    mobile_id: string;
    email: string;
    name: string;
    role: string;
    avatar_initials: string;
  };
  created_at: string;
  updated_at: string;
}

export interface UserLookupResultDTO {
  id: string;
  user_code: string;
  mobile_id: string;
  email: string;
  name: string;
  role: string;
  avatar_initials: string;
  connection_status: 'NONE' | 'PENDING_OUTGOING' | 'PENDING_INCOMING' | 'ACCEPTED' | 'REJECTED';
  connection_id?: string | null;
}

export interface GroupDTO {
  id: string;
  org_id: string;
  name: string;
  description: string;
  leader_id: string;
  leader_name?: string;
  leader_user_code?: string;
  members: Array<{
    user_id: string;
    user_code?: string;
    mobile_id?: string;
    email?: string;
    name: string;
    role: string;
    avatar_initials: string;
  }>;
  active_task_count?: number;
  unread_alert_count?: number;
}

export interface TaskStepDTO {
  id: string;
  task_id: string;
  step_order: number;
  title: string;
  assignee_id: string | null;
  assignee_name?: string | null;
  status: 'PENDING' | 'ACTIVE' | 'IN_PROGRESS' | 'BLOCKED' | 'COMPLETED' | 'OVERDUE';
  depends_on_step_id: string | null;
  deadline: string | null;
}

export interface TaskSubtaskDTO {
  id: string;
  task_id: string;
  step_id: string | null;
  title: string;
  assignee_id: string | null;
  status: 'PENDING' | 'COMPLETED';
  deadline: string | null;
}

export interface TaskNoteDTO {
  id: string;
  org_id: string;
  target_type: NoteTargetType;
  target_id: string;
  task_id: string | null;
  author_id: string;
  author_name?: string;
  note_type: NoteType;
  visibility: 'SHARED' | 'PRIVATE';
  title: string;
  body: string;
  requires_ack: boolean;
  assigned_to_id: string | null;
  mentions: string[];
  current_version: number;
  is_read?: boolean;
  is_acknowledged?: boolean;
  created_at: string;
  updated_at: string;
}

export interface TaskChatParticipantDTO {
  id: string;
  name: string;
  user_code: string;
}

export interface TaskCommentDTO {
  id: string;
  task_id: string;
  author_id: string;
  author_name?: string;
  author_user_code?: string;
  recipient_id?: string | null;
  recipient_name?: string | null;
  recipient_user_code?: string | null;
  parent_comment_id: string | null;
  body: string;
  mentions: string[];
  created_at: string;
}

export interface TaskTransferStepDTO {
  id: string;
  task_id: string;
  step_index: number;
  action_type:
    | 'CREATED'
    | 'ACCEPTED'
    | 'TRANSFER_REQUESTED'
    | 'TRANSFER_ACCEPTED'
    | 'TRANSFER_DECLINED'
    | 'TRANSFER_CANCELLED'
    | 'COMPLETED';
  from_user_id: string | null;
  from_user_name?: string | null;
  from_user_code?: string | null;
  to_user_id: string | null;
  to_user_name?: string | null;
  to_user_code?: string | null;
  note?: string | null;
  created_at: string;
}

export interface TaskModifyRequestDTO {
  id: string;
  task_id: string;
  org_id: string;
  requester_id: string;
  requester_name?: string;
  requester_user_code?: string;
  request_type?: 'MODIFY' | 'PAUSE';
  status: 'PENDING' | 'APPROVED' | 'DECLINED';
  proposed_title: string | null;
  proposed_description: string | null;
  proposed_points: number | null;
  proposed_completion_deadline: string | null;
  proposed_assignee_id: string | null;
  proposed_assignee_name?: string | null;
  proposed_assignee_user_code?: string | null;
  proposed_status?: string | null;
  reason: string;
  creator_response_note: string | null;
  responded_by: string | null;
  responded_by_name?: string | null;
  responded_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskDTO {
  id: string;
  org_id: string;
  title: string;
  description: string;
  category: string;
  task_type: TaskType;
  visibility: TaskVisibility;
  status: TaskStatus;
  task_priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  creator_id: string;
  creator_name?: string;
  creator_user_code?: string;
  creator_mobile_id?: string;
  creator_email?: string;
  assignee_id: string | null;
  assignee_name?: string | null;
  assignee_user_code?: string | null;
  assignee_mobile_id?: string | null;
  assignee_email?: string | null;
  group_id: string | null;
  group_name?: string | null;
  pending_transfer_from_id?: string | null;
  pending_transfer_from_name?: string | null;
  pending_transfer_from_user_code?: string | null;
  pending_transfer_to_id?: string | null;
  pending_transfer_to_name?: string | null;
  pending_transfer_to_user_code?: string | null;
  pending_transfer_note?: string | null;
  pending_transfer_at?: string | null;
  completed_by_id?: string | null;
  completed_by_name?: string | null;
  completed_by_user_code?: string | null;
  transfer_path?: TaskTransferStepDTO[];
  modify_requests?: TaskModifyRequestDTO[];
  activity_log?: ActivityFeedItemDTO[];
  verifier_id: string | null;
  approver_id: string | null;
  base_points: number;
  current_points: number;
  decay_rate_per_min: number;
  decay_floor_points: number;
  acceptance_deadline: string | null;
  completion_deadline: string | null;
  recurring_cron: string | null;
  custom_reminders: string[];
  creator_priority_override: PriorityLevel | null;
  requires_approval: boolean;
  requires_verification: boolean;
  ai_recommended: boolean;
  is_fixed_assignment?: boolean;
  transfer_permission_status?: 'NONE' | 'REQUESTED' | 'APPROVED' | 'DENIED';
  pre_submit_status?: string | null;
  last_submission_decision?: 'ACCEPTED' | 'REVOKED' | 'DECLINED' | null;
  last_submission_note?: string | null;
  created_at: string;
  updated_at: string;
  steps?: TaskStepDTO[];
  subtasks?: TaskSubtaskDTO[];
  unread_note_count?: number;
  has_unread_alert?: boolean;
  has_critical_alert?: boolean;
  reward_delta?: number;
}

export interface NotificationItemDTO {
  recipient_id: string;
  notification_id: string;
  org_id: string;
  event_type: string;
  category: NotificationCategory;
  priority: PriorityLevel;
  title: string;
  body: string;
  entity_type: string;
  entity_id: string;
  task_id: string | null;
  group_id: string | null;
  creator_id: string | null;
  creator_name?: string | null;
  lifecycle_state: NotificationLifecycleState;
  is_read: boolean;
  is_acknowledged: boolean;
  is_archived: boolean;
  is_dismissed: boolean;
  blink_active: boolean;
  persistent_warning: boolean;
  snoozed_until: string | null;
  available_actions: NotificationActionType[];
  action_payload: Record<string, unknown>;
  created_at: string;
  delivered_at: string | null;
  read_at: string | null;
  acknowledged_at: string | null;
  actioned_at: string | null;
}

export interface UnreadCountersDTO {
  user_id: string;
  org_id: string;
  total_unread: number;
  critical_unread: number;
  urgent_unread: number;
  unread_notes: number;
  updated_at: string;
}

export interface NotificationPreferencesDTO {
  user_id: string;
  org_id: string;
  sound_enabled: boolean;
  vibration_enabled: boolean;
  blinking_enabled: boolean;
  reduced_motion: boolean;
  group_alerts: boolean;
  points_alerts: boolean;
  notes_alerts: boolean;
  ai_recommendations: boolean;
  reminder_intervals: string[];
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  frequency_mode: 'REALTIME' | 'DIGEST_HOURLY' | 'CRITICAL_ONLY';
  preferred_categories: string[];
  mandatory_events?: string[];
}

export interface PointsLedgerDTO {
  id: string;
  org_id: string;
  user_id: string;
  task_id: string | null;
  task_title?: string | null;
  delta: number;
  balance_after: number;
  event_type: string;
  reason: string;
  actor_id: string | null;
  actor_name?: string | null;
  actor_user_code?: string | null;
  created_at: string;
}

export interface CashRewardRequestDTO {
  id: string;
  org_id: string;
  requester_id: string;
  requester_name: string;
  requester_user_code: string;
  requester_avatar_initials: string;
  recipient_id: string;
  recipient_name: string;
  recipient_user_code: string;
  recipient_avatar_initials: string;
  points: number;
  note: string;
  status: 'PENDING' | 'ACCEPTED' | 'DENIED';
  response_note: string;
  created_at: string;
  responded_at: string | null;
}

export interface ActivityFeedItemDTO {
  id: string;
  org_id: string;
  task_id: string | null;
  group_id: string | null;
  actor_id: string | null;
  actor_name?: string | null;
  actor_user_code?: string | null;
  event_type: string;
  priority: PriorityLevel;
  summary: string;
  details: Record<string, unknown>;
  visibility: string;
  created_at: string;
}

export interface MessageDTO {
  id: string;
  org_id: string;
  scope_type: 'INDIVIDUAL' | 'GROUP';
  scope_id: string;
  sender_id: string;
  sender_name?: string;
  sender_user_code?: string;
  sender_avatar_initials?: string;
  recipient_id: string | null;
  recipient_name?: string | null;
  recipient_user_code?: string | null;
  body: string;
  created_at: string;
}

export interface DeviceTokenDTO {
  id: string;
  user_id: string;
  org_id: string;
  platform: 'WEB' | 'ANDROID_FCM' | 'IOS_APNS';
  token: string;
  device_label: string;
  is_active: boolean;
  is_online: boolean;
  last_seen_at: string;
}

export interface DeliveryLogDTO {
  id: string;
  notification_id: string;
  user_id: string;
  channel: DeliveryChannel;
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED' | 'RETRYING';
  attempt_count: number;
  max_attempts: number;
  next_retry_at: string | null;
  error_message: string | null;
  provider_payload: Record<string, unknown>;
  confirmed_at: string | null;
  created_at: string;
}
