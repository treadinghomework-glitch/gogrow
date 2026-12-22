import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { createOptimizedViews } from './views.ts';

let dbInstance: Database.Database | null = null;

export function getDb(dbPath?: string): Database.Database {
  if (dbInstance) return dbInstance;
  const resolvedPath =
    dbPath ||
    process.env.PULSEGRID_DB_PATH ||
    path.resolve(process.cwd(), 'data', 'pulsegrid.db');
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }
  const db = new Database(resolvedPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('temp_store = MEMORY');
  db.pragma('cache_size = -16000');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  createOptimizedViews(db);
  dbInstance = db;
  return db;
}

export function resetDbForTests(dbPath = ':memory:'): Database.Database {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
  return getDb(dbPath);
}

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Core Marketplace & Organization Tables
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mandatory_alerts_json TEXT NOT NULL DEFAULT '["TASK_OVERDUE","ACCEPTANCE_DEADLINE_EXPIRED","APPROVAL_REQUIRED","DISPUTE_CREATED"]',
      decay_threshold_pct INTEGER NOT NULL DEFAULT 10,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      user_code TEXT,
      mobile_id TEXT NOT NULL DEFAULT '',
      org_id TEXT NOT NULL REFERENCES organizations(id),
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      role TEXT NOT NULL CHECK (role IN ('LEADER','MEMBER','VERIFIER')),
      avatar_initials TEXT NOT NULL,
      points_balance INTEGER NOT NULL DEFAULT 0,
      skills_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    -- Enforces a single bound profile per app instance (maximum 1 row: id = 1)
    CREATE TABLE IF NOT EXISTS app_profile_binding (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      leader_id TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'MEMBER',
      joined_at TEXT NOT NULL,
      PRIMARY KEY (group_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS user_connections (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('PENDING','ACCEPTED','REJECTED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (requester_id, target_id)
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Operations',
      task_type TEXT NOT NULL CHECK (task_type IN ('INDIVIDUAL','GROUP')),
      visibility TEXT NOT NULL CHECK (visibility IN ('PRIVATE','GROUP','ORG_MARKETPLACE')),
      status TEXT NOT NULL,
      task_priority TEXT NOT NULL CHECK (task_priority IN ('CRITICAL','HIGH','MEDIUM','LOW')),
      creator_id TEXT NOT NULL REFERENCES users(id),
      assignee_id TEXT REFERENCES users(id),
      group_id TEXT REFERENCES groups(id),
      pending_transfer_from_id TEXT REFERENCES users(id),
      pending_transfer_to_id TEXT REFERENCES users(id),
      pending_transfer_note TEXT,
      pending_transfer_at TEXT,
      completed_by_id TEXT REFERENCES users(id),
      verifier_id TEXT REFERENCES users(id),
      approver_id TEXT REFERENCES users(id),
      base_points INTEGER NOT NULL DEFAULT 100,
      current_points INTEGER NOT NULL DEFAULT 100,
      decay_rate_per_min REAL NOT NULL DEFAULT 0,
      decay_floor_points INTEGER NOT NULL DEFAULT 50,
      last_decay_notified_points INTEGER NOT NULL DEFAULT 100,
      acceptance_deadline TEXT,
      completion_deadline TEXT,
      timing_paused_at TEXT,
      completion_duration_minutes INTEGER,
      recurring_cron TEXT,
      custom_reminders_json TEXT NOT NULL DEFAULT '[]',
      creator_priority_override TEXT,
      requires_approval INTEGER NOT NULL DEFAULT 0,
      requires_verification INTEGER NOT NULL DEFAULT 0,
      ai_recommended INTEGER NOT NULL DEFAULT 0,
      is_fixed_assignment INTEGER NOT NULL DEFAULT 0,
      transfer_permission_status TEXT NOT NULL DEFAULT 'NONE',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_transfer_path (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      step_index INTEGER NOT NULL,
      action_type TEXT NOT NULL CHECK (action_type IN ('CREATED','ACCEPTED','TRANSFER_REQUESTED','TRANSFER_ACCEPTED','TRANSFER_DECLINED','TRANSFER_CANCELLED','COMPLETED')),
      from_user_id TEXT REFERENCES users(id),
      to_user_id TEXT REFERENCES users(id),
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_modify_requests (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      requester_id TEXT NOT NULL REFERENCES users(id),
      request_type TEXT NOT NULL DEFAULT 'MODIFY',
      status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','DECLINED')) DEFAULT 'PENDING',
      proposed_title TEXT,
      proposed_description TEXT,
      proposed_points INTEGER,
      proposed_completion_deadline TEXT,
      proposed_assignee_id TEXT REFERENCES users(id),
      proposed_status TEXT,
      reason TEXT NOT NULL DEFAULT '',
      creator_response_note TEXT,
      responded_by TEXT REFERENCES users(id),
      responded_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_followers (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS task_steps (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      step_order INTEGER NOT NULL,
      title TEXT NOT NULL,
      assignee_id TEXT REFERENCES users(id),
      status TEXT NOT NULL,
      depends_on_step_id TEXT,
      deadline TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_subtasks (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      step_id TEXT REFERENCES task_steps(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      assignee_id TEXT REFERENCES users(id),
      status TEXT NOT NULL,
      deadline TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_comments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      author_id TEXT NOT NULL REFERENCES users(id),
      recipient_id TEXT REFERENCES users(id),
      parent_comment_id TEXT,
      body TEXT NOT NULL,
      mentions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS points_ledger (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      task_id TEXT REFERENCES tasks(id),
      delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_id TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cash_reward_requests (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      requester_id TEXT NOT NULL REFERENCES users(id),
      recipient_id TEXT NOT NULL REFERENCES users(id),
      points INTEGER NOT NULL CHECK (points > 0),
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('PENDING','ACCEPTED','DENIED')) DEFAULT 'PENDING',
      response_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      responded_at TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      scope_type TEXT NOT NULL CHECK (scope_type IN ('INDIVIDUAL','GROUP')),
      scope_id TEXT NOT NULL,
      sender_id TEXT NOT NULL REFERENCES users(id),
      recipient_id TEXT REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 20 Required Universal Notification & Activity Tables
    CREATE TABLE IF NOT EXISTS system_events (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      event_type TEXT NOT NULL,
      category TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      actor_id TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      idempotency_key TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'PENDING',
      processed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      title_template TEXT NOT NULL,
      body_template TEXT NOT NULL,
      default_priority TEXT NOT NULL,
      is_mandatory INTEGER NOT NULL DEFAULT 0,
      is_registered_custom INTEGER NOT NULL DEFAULT 0,
      schema_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      system_event_id TEXT REFERENCES system_events(id),
      event_type TEXT NOT NULL,
      category TEXT NOT NULL,
      priority TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      task_id TEXT,
      group_id TEXT,
      creator_id TEXT,
      action_payload_json TEXT NOT NULL DEFAULT '{}',
      available_actions_json TEXT NOT NULL DEFAULT '[]',
      group_key TEXT,
      dedup_key TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_recipients (
      id TEXT PRIMARY KEY,
      notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_reason TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL DEFAULT 'CREATED',
      is_read INTEGER NOT NULL DEFAULT 0,
      is_acknowledged INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      is_dismissed INTEGER NOT NULL DEFAULT 0,
      blink_active INTEGER NOT NULL DEFAULT 0,
      persistent_warning INTEGER NOT NULL DEFAULT 0,
      snoozed_until TEXT,
      delivered_at TEXT,
      read_at TEXT,
      acknowledged_at TEXT,
      actioned_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (notification_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS notification_preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      sound_enabled INTEGER NOT NULL DEFAULT 1,
      vibration_enabled INTEGER NOT NULL DEFAULT 1,
      blinking_enabled INTEGER NOT NULL DEFAULT 1,
      reduced_motion INTEGER NOT NULL DEFAULT 0,
      group_alerts INTEGER NOT NULL DEFAULT 1,
      points_alerts INTEGER NOT NULL DEFAULT 1,
      notes_alerts INTEGER NOT NULL DEFAULT 1,
      ai_recommendations INTEGER NOT NULL DEFAULT 1,
      reminder_intervals_json TEXT NOT NULL DEFAULT '["24h","12h","6h","3h","1h","30m","15m","5m","0m"]',
      quiet_hours_start TEXT,
      quiet_hours_end TEXT,
      frequency_mode TEXT NOT NULL DEFAULT 'REALTIME',
      preferred_categories_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_templates (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      channel TEXT NOT NULL,
      title_pattern TEXT NOT NULL,
      body_pattern TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (event_type, channel)
    );

    CREATE TABLE IF NOT EXISTS notification_priorities (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      event_type TEXT NOT NULL,
      base_priority TEXT NOT NULL,
      escalate_below_minutes INTEGER NOT NULL DEFAULT 30,
      min_points_for_high INTEGER NOT NULL DEFAULT 500,
      updated_by TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (org_id, event_type)
    );

    CREATE TABLE IF NOT EXISTS notification_delivery_logs (
      id TEXT PRIMARY KEY,
      notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      recipient_id TEXT NOT NULL REFERENCES notification_recipients(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      org_id TEXT NOT NULL REFERENCES organizations(id),
      channel TEXT NOT NULL,
      device_token_id TEXT,
      status TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 1,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      next_retry_at TEXT,
      error_message TEXT,
      provider_payload_json TEXT NOT NULL DEFAULT '{}',
      confirmed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_read_receipts (
      id TEXT PRIMARY KEY,
      notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      device_id TEXT,
      read_at TEXT NOT NULL,
      UNIQUE (notification_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS notification_acknowledgements (
      id TEXT PRIMARY KEY,
      notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      device_id TEXT,
      note TEXT,
      acknowledged_at TEXT NOT NULL,
      UNIQUE (notification_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS notification_actions (
      id TEXT PRIMARY KEY,
      notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      action_type TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      payload_json TEXT NOT NULL DEFAULT '{}',
      result_status TEXT NOT NULL,
      result_message TEXT NOT NULL,
      executed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_schedules (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      step_id TEXT,
      subtask_id TEXT,
      schedule_type TEXT NOT NULL,
      interval_label TEXT NOT NULL,
      trigger_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL,
      triggered_at TEXT
    );

    CREATE TABLE IF NOT EXISTS notification_escalations (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      rule_name TEXT NOT NULL,
      level INTEGER NOT NULL DEFAULT 1,
      max_levels INTEGER NOT NULL DEFAULT 3,
      target_role TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      last_escalated_at TEXT,
      next_check_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_snoozes (
      id TEXT PRIMARY KEY,
      notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      snoozed_until TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_device_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      platform TEXT NOT NULL CHECK (platform IN ('WEB','ANDROID_FCM','IOS_APNS')),
      token TEXT NOT NULL UNIQUE,
      device_label TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_online INTEGER NOT NULL DEFAULT 1,
      last_seen_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_activity_feed (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
      group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,
      actor_id TEXT REFERENCES users(id),
      event_type TEXT NOT NULL,
      priority TEXT NOT NULL,
      summary TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      visibility TEXT NOT NULL DEFAULT 'ORG_MARKETPLACE',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_notes (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      note_type TEXT NOT NULL,
      visibility TEXT NOT NULL CHECK (visibility IN ('SHARED','PRIVATE')),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      requires_ack INTEGER NOT NULL DEFAULT 0,
      assigned_to_id TEXT REFERENCES users(id),
      mentions_json TEXT NOT NULL DEFAULT '[]',
      current_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_note_versions (
      id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL REFERENCES task_notes(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      edited_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_note_acknowledgements (
      id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL REFERENCES task_notes(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      read_at TEXT,
      acknowledged_at TEXT,
      UNIQUE (note_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS user_unread_counters (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      total_unread INTEGER NOT NULL DEFAULT 0,
      critical_unread INTEGER NOT NULL DEFAULT 0,
      urgent_unread INTEGER NOT NULL DEFAULT 0,
      unread_notes INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    -- Indexed Queries for Performance & Org Isolation
    CREATE INDEX IF NOT EXISTS idx_tasks_org_status ON tasks(org_id, status);
    CREATE INDEX IF NOT EXISTS idx_tasks_org_created ON tasks(org_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_group_status ON tasks(group_id, status);
    CREATE INDEX IF NOT EXISTS idx_tasks_type_vis ON tasks(org_id, task_type, visibility);
    CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id, group_id);
    CREATE INDEX IF NOT EXISTS idx_task_steps_task ON task_steps(task_id, step_order);
    CREATE INDEX IF NOT EXISTS idx_task_subtasks_task ON task_subtasks(task_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_task_followers_user ON task_followers(user_id, task_id);
    CREATE INDEX IF NOT EXISTS idx_transfer_path_task ON task_transfer_path(task_id, step_index ASC);
    CREATE INDEX IF NOT EXISTS idx_transfer_path_users ON task_transfer_path(from_user_id, to_user_id, task_id);
    CREATE INDEX IF NOT EXISTS idx_task_modify_requests_task ON task_modify_requests(task_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sys_events_status ON system_events(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_notif_org_created ON notifications(org_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notif_task ON notifications(task_id);
    CREATE INDEX IF NOT EXISTS idx_notif_group ON notifications(group_id);
    CREATE INDEX IF NOT EXISTS idx_notif_dedup ON notifications(dedup_key, created_at);
    CREATE INDEX IF NOT EXISTS idx_rec_user_unread ON notification_recipients(user_id, org_id, is_read, is_archived, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_rec_notif_user ON notification_recipients(notification_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_delivery_retry ON notification_delivery_logs(status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_schedules_pending ON notification_schedules(status, trigger_at);
    CREATE INDEX IF NOT EXISTS idx_escalations_active ON notification_escalations(status, next_check_at);
    CREATE INDEX IF NOT EXISTS idx_activity_task ON task_activity_feed(task_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_task ON task_notes(task_id, org_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_points_ledger_user ON points_ledger(user_id, org_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_org_created ON messages(org_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(org_id, scope_type, sender_id, recipient_id);
  `);

  const hasMigration = db
    .prepare('SELECT 1 FROM schema_migrations WHERE version = 1')
    .get();
  if (!hasMigration) {
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      1,
      'initial_universal_notification_schema'
    );
  }

  // Migration 2: Ensure user_code (globally unique single User ID) and mobile_id exist
  const userCols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
  const colNames = new Set(userCols.map((c) => c.name));
  if (!colNames.has('user_code')) {
    db.exec(`ALTER TABLE users ADD COLUMN user_code TEXT`);
  }
  if (!colNames.has('mobile_id')) {
    db.exec(`ALTER TABLE users ADD COLUMN mobile_id TEXT NOT NULL DEFAULT ''`);
  }

  const defaultUserMeta: Record<string, { code: string; mobile: string }> = {
    user_admin: { code: 'elena_vance', mobile: 'MOB-4001' },
    user_leader: { code: 'marcus_lead', mobile: 'MOB-4002' },
    user_member: { code: 'aria_lin', mobile: 'MOB-4003' },
    user_verifier: { code: 'devon_qa', mobile: 'MOB-4004' },
    user_external: { code: 'soren_ext', mobile: 'MOB-9001' },
  };
  const existingUsers = db
    .prepare(`SELECT id, user_code, mobile_id FROM users`)
    .all() as Array<{ id: string; user_code: string | null; mobile_id: string | null }>;

  existingUsers.forEach((u, idx) => {
    const preset = defaultUserMeta[u.id];
    const resolvedCode = (u.user_code && u.user_code.trim()) || preset?.code || u.id.toLowerCase();
    const resolvedMobile = (u.mobile_id && u.mobile_id.trim()) || preset?.mobile || `MOB-${4100 + idx}`;
    if (u.user_code !== resolvedCode || u.mobile_id !== resolvedMobile) {
      db.prepare(`UPDATE users SET user_code = ?, mobile_id = ? WHERE id = ?`).run(
        resolvedCode,
        resolvedMobile,
        u.id
      );
    }
  });

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_user_code_unique ON users(LOWER(user_code));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(LOWER(email));
  `);

  const hasMigration2 = db
    .prepare('SELECT 1 FROM schema_migrations WHERE version = 2')
    .get();
  if (!hasMigration2) {
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      2,
      'user_identity_user_code_and_mobile_id'
    );
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_user_connections_req ON user_connections(requester_id, status);
    CREATE INDEX IF NOT EXISTS idx_user_connections_tgt ON user_connections(target_id, status);
  `);

  const hasMigration3 = db
    .prepare('SELECT 1 FROM schema_migrations WHERE version = 3')
    .get();
  if (!hasMigration3) {
    // Seed initial accepted connections for pre-existing demo group members if none exist yet
    const connCount = (db.prepare('SELECT COUNT(*) AS cnt FROM user_connections').get() as { cnt: number }).cnt;
    if (connCount === 0) {
      const now = new Date().toISOString();
      const adminExists = db.prepare(`SELECT id FROM users WHERE id = 'user_admin'`).get();
      const leaderExists = db.prepare(`SELECT id FROM users WHERE id = 'user_leader'`).get();
      const memberExists = db.prepare(`SELECT id FROM users WHERE id = 'user_member'`).get();
      if (adminExists && leaderExists) {
        db.prepare(
          `INSERT OR IGNORE INTO user_connections (id, org_id, requester_id, target_id, status, created_at, updated_at)
           VALUES ('conn_seed_1', 'org_alpha', 'user_admin', 'user_leader', 'ACCEPTED', ?, ?)`
        ).run(now, now);
      }
      if (adminExists && memberExists) {
        db.prepare(
          `INSERT OR IGNORE INTO user_connections (id, org_id, requester_id, target_id, status, created_at, updated_at)
           VALUES ('conn_seed_2', 'org_alpha', 'user_admin', 'user_member', 'ACCEPTED', ?, ?)`
        ).run(now, now);
      }
      if (leaderExists && memberExists) {
        db.prepare(
          `INSERT OR IGNORE INTO user_connections (id, org_id, requester_id, target_id, status, created_at, updated_at)
           VALUES ('conn_seed_3', 'org_alpha', 'user_leader', 'user_member', 'ACCEPTED', ?, ?)`
        ).run(now, now);
      }
    }
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      3,
      'user_connections_request_acceptance'
    );
  }

  // Migration 4: Remove Free Hold system & add group task transfer path tracking
  const hasMigration4 = db
    .prepare('SELECT 1 FROM schema_migrations WHERE version = 4')
    .get();
  if (!hasMigration4) {
    const taskCols = db.prepare(`PRAGMA table_info(tasks)`).all() as Array<{ name: string }>;
    const taskColNames = new Set(taskCols.map((c) => c.name));
    if (!taskColNames.has('pending_transfer_from_id')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN pending_transfer_from_id TEXT REFERENCES users(id)`);
    }
    if (!taskColNames.has('pending_transfer_to_id')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN pending_transfer_to_id TEXT REFERENCES users(id)`);
    }
    if (!taskColNames.has('pending_transfer_note')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN pending_transfer_note TEXT`);
    }
    if (!taskColNames.has('pending_transfer_at')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN pending_transfer_at TEXT`);
    }
    if (!taskColNames.has('completed_by_id')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN completed_by_id TEXT REFERENCES users(id)`);
    }

    // Remove legacy Free Hold tasks, events, notifications, and templates
    const fhTaskRows = db
      .prepare(`SELECT id FROM tasks WHERE task_type = 'FREE_HOLD'`)
      .all() as Array<{ id: string }>;
    for (const fh of fhTaskRows) {
      db.prepare(`UPDATE points_ledger SET task_id = NULL WHERE task_id = ?`).run(fh.id);
      db.prepare(`DELETE FROM notifications WHERE task_id = ?`).run(fh.id);
      db.prepare(`DELETE FROM tasks WHERE id = ?`).run(fh.id);
    }
    db.prepare(`DELETE FROM notifications WHERE event_type LIKE 'FREE_HOLD_%' OR category = 'FREE_HOLD_TASKS'`).run();
    db.prepare(`DELETE FROM notification_events WHERE event_type LIKE 'FREE_HOLD_%'`).run();
    db.prepare(`DELETE FROM notification_templates WHERE event_type LIKE 'FREE_HOLD_%'`).run();
    db.prepare(`UPDATE notification_events SET category = 'ASSIGNED_TASKS' WHERE event_type = 'TASK_REPUBLISHED'`).run();

    // Rebuild tasks table if its CHECK constraint still allows FREE_HOLD
    const tasksSchema = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'`)
      .get() as { sql: string } | undefined;
    if (tasksSchema?.sql && tasksSchema.sql.includes('FREE_HOLD')) {
      db.pragma('foreign_keys = OFF');
      db.transaction(() => {
        db.exec(`
          CREATE TABLE tasks_new (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL REFERENCES organizations(id),
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT 'Operations',
            task_type TEXT NOT NULL CHECK (task_type IN ('INDIVIDUAL','GROUP')),
            visibility TEXT NOT NULL CHECK (visibility IN ('PRIVATE','GROUP','ORG_MARKETPLACE')),
            status TEXT NOT NULL,
            task_priority TEXT NOT NULL CHECK (task_priority IN ('CRITICAL','HIGH','MEDIUM','LOW')),
            creator_id TEXT NOT NULL REFERENCES users(id),
            assignee_id TEXT REFERENCES users(id),
            group_id TEXT REFERENCES groups(id),
            pending_transfer_from_id TEXT REFERENCES users(id),
            pending_transfer_to_id TEXT REFERENCES users(id),
            pending_transfer_note TEXT,
            pending_transfer_at TEXT,
            completed_by_id TEXT REFERENCES users(id),
            verifier_id TEXT REFERENCES users(id),
            approver_id TEXT REFERENCES users(id),
            base_points INTEGER NOT NULL DEFAULT 100,
            current_points INTEGER NOT NULL DEFAULT 100,
            decay_rate_per_min REAL NOT NULL DEFAULT 0,
            decay_floor_points INTEGER NOT NULL DEFAULT 50,
            last_decay_notified_points INTEGER NOT NULL DEFAULT 100,
            acceptance_deadline TEXT,
            completion_deadline TEXT,
            recurring_cron TEXT,
            custom_reminders_json TEXT NOT NULL DEFAULT '[]',
            creator_priority_override TEXT,
            requires_approval INTEGER NOT NULL DEFAULT 0,
            requires_verification INTEGER NOT NULL DEFAULT 0,
            ai_recommended INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO tasks_new (
            id, org_id, title, description, category, task_type, visibility, status, task_priority,
            creator_id, assignee_id, group_id, pending_transfer_from_id, pending_transfer_to_id,
            pending_transfer_note, pending_transfer_at, completed_by_id, verifier_id, approver_id,
            base_points, current_points, decay_rate_per_min, decay_floor_points, last_decay_notified_points,
            acceptance_deadline, completion_deadline, recurring_cron, custom_reminders_json,
            creator_priority_override, requires_approval, requires_verification, ai_recommended, created_at, updated_at
          )
          SELECT
            id, org_id, title, description, category, task_type, visibility, status, task_priority,
            creator_id, assignee_id, group_id, pending_transfer_from_id, pending_transfer_to_id,
            pending_transfer_note, pending_transfer_at, completed_by_id, verifier_id, approver_id,
            base_points, current_points, decay_rate_per_min, decay_floor_points, last_decay_notified_points,
            acceptance_deadline, completion_deadline, recurring_cron, custom_reminders_json,
            creator_priority_override, requires_approval, requires_verification, ai_recommended, created_at, updated_at
          FROM tasks;
          DROP TABLE tasks;
          ALTER TABLE tasks_new RENAME TO tasks;
          CREATE INDEX IF NOT EXISTS idx_tasks_org_status ON tasks(org_id, status);
          CREATE INDEX IF NOT EXISTS idx_tasks_type_vis ON tasks(org_id, task_type, visibility);
        `);
      })();
      db.pragma('foreign_keys = ON');
    }

    // Drop legacy free_hold columns if present on existing DBs
    const prefCols = db.prepare(`PRAGMA table_info(notification_preferences)`).all() as Array<{ name: string }>;
    const prefColNames = new Set(prefCols.map((c) => c.name));
    if (prefColNames.has('free_hold_alerts')) {
      try { db.exec(`ALTER TABLE notification_preferences DROP COLUMN free_hold_alerts`); } catch { /* ignore */ }
    }
    if (prefColNames.has('min_free_hold_points')) {
      try { db.exec(`ALTER TABLE notification_preferences DROP COLUMN min_free_hold_points`); } catch { /* ignore */ }
    }
    const counterCols = db.prepare(`PRAGMA table_info(user_unread_counters)`).all() as Array<{ name: string }>;
    if (counterCols.some((c) => c.name === 'free_hold_unread')) {
      try { db.exec(`ALTER TABLE user_unread_counters DROP COLUMN free_hold_unread`); } catch { /* ignore */ }
    }

    // Backfill initial transfer path rows for existing tasks if missing
    const existingTasks = db
      .prepare(`SELECT id, org_id, task_type, status, creator_id, assignee_id, group_id, created_at, updated_at FROM tasks`)
      .all() as Array<{
      id: string;
      org_id: string;
      task_type: string;
      status: string;
      creator_id: string;
      assignee_id: string | null;
      group_id: string | null;
      created_at: string;
      updated_at: string;
    }>;

    const hasPathStmt = db.prepare(`SELECT 1 FROM task_transfer_path WHERE task_id = ? LIMIT 1`);
    const insertPathStmt = db.prepare(
      `INSERT INTO task_transfer_path (id, task_id, org_id, step_index, action_type, from_user_id, to_user_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const et of existingTasks) {
      if (hasPathStmt.get(et.id)) continue;
      let idx = 1;
      insertPathStmt.run(
        `tpath_${et.id}_${idx}`,
        et.id,
        et.org_id,
        idx++,
        'CREATED',
        et.creator_id,
        et.task_type === 'INDIVIDUAL' ? et.assignee_id : null,
        et.task_type === 'GROUP' ? 'Created group task' : 'Created individual task',
        et.created_at
      );
      if (
        et.assignee_id &&
        ['ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'SUBMITTED', 'REOPENED', 'COMPLETED'].includes(et.status)
      ) {
        insertPathStmt.run(
          `tpath_${et.id}_${idx}`,
          et.id,
          et.org_id,
          idx++,
          'ACCEPTED',
          et.creator_id,
          et.assignee_id,
          et.task_type === 'GROUP' ? 'Accepted group task' : 'Accepted assigned task',
          et.updated_at
        );
      }
      if (et.status === 'COMPLETED' && et.assignee_id) {
        db.prepare(`UPDATE tasks SET completed_by_id = ? WHERE id = ?`).run(et.assignee_id, et.id);
        insertPathStmt.run(
          `tpath_${et.id}_${idx}`,
          et.id,
          et.org_id,
          idx++,
          'COMPLETED',
          et.creator_id,
          et.assignee_id,
          'Completed and reward settled',
          et.updated_at
        );
      }
    }

    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      4,
      'remove_free_hold_and_add_task_transfer_path'
    );
  }

  const hasV5 = db.prepare('SELECT version FROM schema_migrations WHERE version = 5').get();
  if (!hasV5) {
    const taskCols = db.prepare(`PRAGMA table_info(tasks)`).all() as Array<{ name: string }>;
    const taskColNames = new Set(taskCols.map((c) => c.name));
    if (!taskColNames.has('is_fixed_assignment')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN is_fixed_assignment INTEGER NOT NULL DEFAULT 0`);
    }
    if (!taskColNames.has('transfer_permission_status')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN transfer_permission_status TEXT NOT NULL DEFAULT 'NONE'`);
    }
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      5,
      'add_fixed_assignment_and_transfer_permission'
    );
  }

  const hasV6 = db.prepare('SELECT version FROM schema_migrations WHERE version = 6').get();
  if (!hasV6) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_modify_requests (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        org_id TEXT NOT NULL REFERENCES organizations(id),
        requester_id TEXT NOT NULL REFERENCES users(id),
        status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','DECLINED')) DEFAULT 'PENDING',
        proposed_title TEXT,
        proposed_description TEXT,
        proposed_points INTEGER,
        proposed_completion_deadline TEXT,
        proposed_assignee_id TEXT REFERENCES users(id),
        reason TEXT NOT NULL DEFAULT '',
        creator_response_note TEXT,
        responded_by TEXT REFERENCES users(id),
        responded_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_task_modify_requests_task ON task_modify_requests(task_id, created_at DESC);
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      6,
      'add_task_modify_requests'
    );
  }

  const hasV7 = db.prepare('SELECT version FROM schema_migrations WHERE version = 7').get();
  if (!hasV7) {
    const commentCols = db.prepare(`PRAGMA table_info(task_comments)`).all() as Array<{ name: string }>;
    if (!commentCols.some((c) => c.name === 'recipient_id')) {
      db.exec(`ALTER TABLE task_comments ADD COLUMN recipient_id TEXT REFERENCES users(id)`);
    }
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_task_comments_task_pair ON task_comments(task_id, author_id, recipient_id, created_at ASC)`
    );
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      7,
      'add_recipient_id_to_task_comments'
    );
  }

  const hasV8 = db.prepare('SELECT version FROM schema_migrations WHERE version = 8').get();
  if (!hasV8) {
    // Remove global ADMIN user role across existing databases; Group Admin (groups.leader_id) is the sole admin concept
    db.prepare(`UPDATE users SET role = 'MEMBER' WHERE role = 'ADMIN'`).run();
    db.prepare(`UPDATE users SET user_code = 'elena_vance' WHERE id = 'user_admin' AND LOWER(user_code) = 'elena_admin'`).run();
    db.prepare(`UPDATE group_members SET role = 'MEMBER' WHERE role = 'ADMIN'`).run();

    const usersSchema = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
      .get() as { sql: string } | undefined;
    if (usersSchema?.sql && usersSchema.sql.includes("'ADMIN'")) {
      db.pragma('foreign_keys = OFF');
      db.transaction(() => {
        db.exec(`
          CREATE TABLE users_new (
            id TEXT PRIMARY KEY,
            user_code TEXT,
            mobile_id TEXT NOT NULL DEFAULT '',
            org_id TEXT NOT NULL REFERENCES organizations(id),
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            role TEXT NOT NULL CHECK (role IN ('LEADER','MEMBER','VERIFIER')),
            avatar_initials TEXT NOT NULL,
            points_balance INTEGER NOT NULL DEFAULT 0,
            skills_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
          );
          INSERT INTO users_new (
            id, user_code, mobile_id, org_id, name, email, role, avatar_initials, points_balance, skills_json, created_at
          )
          SELECT
            id, user_code, mobile_id, org_id, name, email,
            CASE WHEN role = 'ADMIN' THEN 'MEMBER' ELSE role END,
            avatar_initials, points_balance, skills_json, created_at
          FROM users;
          DROP TABLE users;
          ALTER TABLE users_new RENAME TO users;
          CREATE UNIQUE INDEX IF NOT EXISTS idx_users_user_code_unique ON users(LOWER(user_code));
          CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(LOWER(email));
        `);
      })();
      db.pragma('foreign_keys = ON');
    }

    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      8,
      'remove_global_admin_role'
    );
  }

  const hasV9 = db.prepare('SELECT version FROM schema_migrations WHERE version = 9').get();
  if (!hasV9) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS cash_reward_requests (
        id TEXT PRIMARY KEY,
        org_id TEXT NOT NULL REFERENCES organizations(id),
        requester_id TEXT NOT NULL REFERENCES users(id),
        recipient_id TEXT NOT NULL REFERENCES users(id),
        points INTEGER NOT NULL CHECK (points > 0),
        note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('PENDING','ACCEPTED','DENIED')) DEFAULT 'PENDING',
        response_note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        responded_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_cash_rewards_org_users ON cash_reward_requests(org_id, requester_id, recipient_id, status, created_at DESC);
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      9,
      'add_cash_reward_requests'
    );
  }

  const hasV10 = db.prepare('SELECT version FROM schema_migrations WHERE version = 10').get();
  if (!hasV10) {
    const modCols = db.prepare(`PRAGMA table_info(task_modify_requests)`).all() as Array<{ name: string }>;
    const modColNames = new Set(modCols.map((c) => c.name));
    if (!modColNames.has('request_type')) {
      db.exec(`ALTER TABLE task_modify_requests ADD COLUMN request_type TEXT NOT NULL DEFAULT 'MODIFY'`);
    }
    if (!modColNames.has('proposed_status')) {
      db.exec(`ALTER TABLE task_modify_requests ADD COLUMN proposed_status TEXT`);
    }

    const taskCols = db.prepare(`PRAGMA table_info(tasks)`).all() as Array<{ name: string }>;
    const taskColNames = new Set(taskCols.map((c) => c.name));
    if (!taskColNames.has('pre_submit_status')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN pre_submit_status TEXT`);
    }
    if (!taskColNames.has('last_submission_decision')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN last_submission_decision TEXT`);
    }
    if (!taskColNames.has('last_submission_note')) {
      db.exec(`ALTER TABLE tasks ADD COLUMN last_submission_note TEXT`);
    }

    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      10,
      'add_pause_requests_and_submission_review_fields'
    );
  }

  const hasV11 = db.prepare('SELECT version FROM schema_migrations WHERE version = 11').get();
  if (!hasV11) {
    const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
    if (!userCols.some((column) => column.name === 'password_hash')) {
      db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
    }
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      11,
      'add_profile_password_hash'
    );
  }

  const hasV12 = db.prepare('SELECT version FROM schema_migrations WHERE version = 12').get();
  if (!hasV12) {
    const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
    if (!taskCols.some((column) => column.name === 'completion_duration_minutes')) {
      db.exec('ALTER TABLE tasks ADD COLUMN completion_duration_minutes INTEGER');
    }
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      12,
      'add_acceptance_relative_completion_deadline'
    );
  }

  const hasV13 = db.prepare('SELECT version FROM schema_migrations WHERE version = 13').get();
  if (!hasV13) {
    const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
    if (!taskCols.some((column) => column.name === 'submitted_at')) {
      db.exec('ALTER TABLE tasks ADD COLUMN submitted_at TEXT');
    }
    db.prepare(
      `UPDATE tasks SET submitted_at = updated_at WHERE status = 'SUBMITTED' AND submitted_at IS NULL`
    ).run();
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      13,
      'pause_task_deadline_while_submission_is_reviewed'
    );
  }

  const hasV14 = db.prepare('SELECT version FROM schema_migrations WHERE version = 14').get();
  if (!hasV14) {
    const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
    if (!taskCols.some((column) => column.name === 'points_decay_started_at')) {
      db.exec('ALTER TABLE tasks ADD COLUMN points_decay_started_at TEXT');
    }
    db.prepare(
      `UPDATE tasks SET points_decay_started_at = created_at WHERE points_decay_started_at IS NULL`
    ).run();
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      14,
      'track_task_reward_decay_start_time'
    );
  }

  const hasV15 = db.prepare('SELECT version FROM schema_migrations WHERE version = 15').get();
  if (!hasV15) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_app_sessions_user ON app_sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_app_sessions_expiry ON app_sessions(expires_at);
      DELETE FROM app_profile_binding;
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      15,
      'replace_global_profile_binding_with_per_user_sessions'
    );
  }

  const hasV16 = db.prepare('SELECT version FROM schema_migrations WHERE version = 16').get();
  if (!hasV16) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        code_hash TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        request_count INTEGER NOT NULL DEFAULT 0,
        window_started_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_password_reset_expiry ON password_reset_tokens(expires_at);
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      16,
      'require_email_verification_for_password_recovery'
    );
  }

  const hasV17 = db.prepare('SELECT version FROM schema_migrations WHERE version = 17').get();
  if (!hasV17) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS failed_login_attempts (
        attempt_key TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL,
        window_started_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_failed_login_window ON failed_login_attempts(window_started_at);
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      17,
      'rate_limit_failed_login_attempts'
    );
  }

  const hasV18 = db.prepare('SELECT version FROM schema_migrations WHERE version = 18').get();
  if (!hasV18) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_pending_acceptance_deadline
      ON tasks(acceptance_deadline)
      WHERE status IN ('PUBLISHED', 'ASSIGNED') AND acceptance_deadline IS NOT NULL;
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      18,
      'index_pending_task_acceptance_deadlines'
    );
  }

  const hasV19 = db.prepare('SELECT version FROM schema_migrations WHERE version = 19').get();
  if (!hasV19) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_transfer_path_org_from
      ON task_transfer_path(org_id, from_user_id, task_id);
      CREATE INDEX IF NOT EXISTS idx_transfer_path_org_to
      ON task_transfer_path(org_id, to_user_id, task_id);
      CREATE INDEX IF NOT EXISTS idx_recipients_snoozed_until
      ON notification_recipients(snoozed_until) WHERE lifecycle_state = 'SNOOZED';
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      19,
      'index_transfer_visibility_and_snoozed_notifications'
    );
  }

  const hasV20 = db.prepare('SELECT version FROM schema_migrations WHERE version = 20').get();
  if (!hasV20) {
    db.exec(`
      CREATE TABLE web_push_subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_hash TEXT NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_web_push_user ON web_push_subscriptions(user_id);
      CREATE TABLE web_push_queue (
        id TEXT PRIMARY KEY,
        subscription_id TEXT NOT NULL REFERENCES web_push_subscriptions(id) ON DELETE CASCADE,
        notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'PENDING',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(subscription_id, notification_id)
      );
      CREATE INDEX idx_web_push_queue ON web_push_queue(status, next_attempt_at);
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      20,
      'add_web_push_subscriptions_and_queue'
    );
  }

  const hasV21 = db.prepare('SELECT version FROM schema_migrations WHERE version = 21').get();
  if (!hasV21) {
    const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
    if (!taskCols.some((column) => column.name === 'timing_paused_at')) {
      db.exec('ALTER TABLE tasks ADD COLUMN timing_paused_at TEXT');
    }
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      21,
      'add_creator_controlled_task_timing_pause'
    );
  }

  // Phase 5: Database Query Optimization Indexes
  const hasV22 = db.prepare('SELECT version FROM schema_migrations WHERE version = 22').get();
  if (!hasV22) {
    db.exec(`
      -- Performance indexes for common query patterns
      CREATE INDEX IF NOT EXISTS idx_tasks_assignee_status ON tasks(org_id, assignee_id, status);
      CREATE INDEX IF NOT EXISTS idx_tasks_creator_created ON tasks(org_id, creator_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notifications_recipient_read ON notification_recipients(user_id, is_read, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notifications_category ON notifications(org_id, category, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_points_ledger_task ON points_ledger(user_id, task_id);
      CREATE INDEX IF NOT EXISTS idx_messages_scope_created ON messages(scope_type, scope_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_task_comments_task_created ON task_comments(task_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_task_notes_created ON task_notes(org_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_unread_counters_org ON user_unread_counters(org_id, user_id);
      CREATE INDEX IF NOT EXISTS idx_activity_created ON task_activity_feed(org_id, created_at DESC);
    `);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      22,
      'add_query_optimization_indexes'
    );
  }
}
