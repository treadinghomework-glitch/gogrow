import Database from 'better-sqlite3';

/**
 * Phase 5 Optimization: Database Views for Common Queries
 * Reduces query complexity and improves readability
 */

export function createOptimizedViews(db: Database.Database): void {
  db.exec(`
    -- View: User Points Summary
    -- Used for quick leaderboards and profile displays
    DROP VIEW IF EXISTS v_user_points_summary;
    CREATE VIEW v_user_points_summary AS
    SELECT 
      u.id,
      u.user_code,
      u.name,
      u.avatar_initials,
      u.org_id,
      COALESCE(pl.total_points, 0) as total_points,
      COALESCE(pl.earned_points, 0) as earned_points,
      COALESCE(pl.transaction_count, 0) as transaction_count
    FROM users u
    LEFT JOIN (
      SELECT 
        user_id,
        SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) as earned_points,
        SUM(delta) as total_points,
        COUNT(*) as transaction_count
      FROM points_ledger
      GROUP BY user_id
    ) pl ON u.id = pl.user_id;

    -- View: Active Task Summary
    -- Used for dashboard and task lists
    DROP VIEW IF EXISTS v_active_tasks;
    CREATE VIEW v_active_tasks AS
    SELECT 
      t.id,
      t.org_id,
      t.title,
      t.status,
      t.assignee_id,
      t.creator_id,
      t.completion_deadline,
      t.created_at,
      CASE 
        WHEN t.completion_deadline IS NULL THEN NULL
        WHEN datetime(t.completion_deadline) < datetime('now') THEN 'OVERDUE'
        WHEN julianday(t.completion_deadline) - julianday('now') < 1 THEN 'DUE_TODAY'
        WHEN julianday(t.completion_deadline) - julianday('now') < 7 THEN 'DUE_SOON'
        ELSE 'ON_TRACK'
      END as deadline_status,
      (SELECT COUNT(*) FROM task_steps WHERE task_id = t.id) as step_count,
      (SELECT COUNT(*) FROM task_comments WHERE task_id = t.id) as comment_count,
      (SELECT COUNT(*) FROM task_notes WHERE task_id = t.id AND visibility = 'SHARED') as note_count
    FROM tasks t
    WHERE t.status NOT IN ('COMPLETED', 'CANCELLED', 'ARCHIVED', 'EXPIRED');

    -- View: Notification Summary
    -- Used for notification counts and priority filtering
    DROP VIEW IF EXISTS v_notification_summary;
    CREATE VIEW v_notification_summary AS
    SELECT 
      nr.user_id,
      nr.org_id,
      COUNT(*) as total_notifications,
      COUNT(CASE WHEN nr.is_read = 0 THEN 1 END) as unread_count,
      COUNT(CASE WHEN n.priority = 'P0_CRITICAL' THEN 1 END) as critical_count,
      COUNT(CASE WHEN n.priority IN ('P0_CRITICAL', 'P1_URGENT') THEN 1 END) as high_priority_count,
      COUNT(CASE WHEN nr.is_acknowledged = 0 AND nr.is_read = 1 THEN 1 END) as read_unacknowledged,
      MAX(n.created_at) as latest_at
    FROM notification_recipients nr
    LEFT JOIN notifications n ON nr.notification_id = n.id
    WHERE nr.is_archived = 0
    GROUP BY nr.user_id, nr.org_id;

    -- View: Task Assignment Summary
    -- Used for workload distribution and task assignment lists
    DROP VIEW IF EXISTS v_task_assignment_summary;
    CREATE VIEW v_task_assignment_summary AS
    SELECT 
      t.assignee_id,
      u.name as assignee_name,
      u.user_code,
      t.org_id,
      COUNT(*) as total_assigned,
      COUNT(CASE WHEN t.status IN ('PUBLISHED', 'ASSIGNED', 'ACCEPTED') THEN 1 END) as pending_acceptance,
      COUNT(CASE WHEN t.status IN ('IN_PROGRESS', 'PAUSED', 'BLOCKED') THEN 1 END) as in_progress,
      COUNT(CASE WHEN t.status = 'SUBMITTED' THEN 1 END) as pending_review,
      COUNT(CASE WHEN t.completion_deadline IS NOT NULL 
        AND datetime(t.completion_deadline) < datetime('now')
        AND t.status NOT IN ('COMPLETED', 'CANCELLED', 'ARCHIVED')
      THEN 1 END) as overdue_count,
      ROUND(AVG(CASE WHEN t.base_points > 0 THEN t.base_points ELSE NULL END), 2) as avg_points
    FROM tasks t
    LEFT JOIN users u ON t.assignee_id = u.id
    WHERE t.assignee_id IS NOT NULL
    GROUP BY t.assignee_id, t.org_id;

    -- View: Group Activity Summary
    -- Used for group dashboards and member insights
    DROP VIEW IF EXISTS v_group_activity_summary;
    CREATE VIEW v_group_activity_summary AS
    SELECT 
      g.id,
      g.name,
      g.leader_id,
      g.org_id,
      COUNT(DISTINCT gm.user_id) as member_count,
      COUNT(DISTINCT t.id) as total_tasks,
      COUNT(DISTINCT CASE WHEN t.status NOT IN ('COMPLETED', 'CANCELLED', 'ARCHIVED', 'EXPIRED') THEN t.id END) as active_tasks,
      COUNT(DISTINCT CASE WHEN t.status IN ('SUBMITTED') THEN t.id END) as pending_review,
      COUNT(DISTINCT CASE WHEN t.completion_deadline IS NOT NULL 
        AND datetime(t.completion_deadline) < datetime('now')
        AND t.status NOT IN ('COMPLETED', 'CANCELLED', 'ARCHIVED')
      THEN t.id END) as overdue_tasks
    FROM groups g
    LEFT JOIN group_members gm ON g.id = gm.group_id
    LEFT JOIN tasks t ON g.id = t.group_id
    GROUP BY g.id;

    -- View: Points Leaderboard Cache
    -- Used for quick leaderboard rendering
    DROP VIEW IF EXISTS v_points_leaderboard;
    CREATE VIEW v_points_leaderboard AS
    SELECT 
      ROW_NUMBER() OVER (PARTITION BY ups.org_id ORDER BY ups.total_points DESC) as rank,
      ups.org_id,
      ups.id as user_id,
      ups.user_code,
      ups.name,
      ups.avatar_initials,
      ups.total_points,
      ups.earned_points,
      ups.transaction_count
    FROM v_user_points_summary ups;

    -- View: Deadline Calendar
    -- Used for calendar views and deadline alerts
    DROP VIEW IF EXISTS v_deadline_calendar;
    CREATE VIEW v_deadline_calendar AS
    SELECT 
      t.id,
      t.title,
      t.assignee_id,
      t.creator_id,
      t.org_id,
      t.completion_deadline,
      date(t.completion_deadline) as deadline_date,
      t.status,
      CASE 
        WHEN datetime(t.completion_deadline) < datetime('now') THEN 'OVERDUE'
        WHEN date(t.completion_deadline) = date('now') THEN 'TODAY'
        WHEN date(t.completion_deadline) = date('now', '+1 day') THEN 'TOMORROW'
        WHEN julianday(t.completion_deadline) - julianday('now') <= 7 THEN 'THIS_WEEK'
        ELSE 'LATER'
      END as deadline_category
    FROM tasks t
    WHERE t.completion_deadline IS NOT NULL
      AND t.status NOT IN ('COMPLETED', 'CANCELLED', 'ARCHIVED', 'EXPIRED');

    -- View: Unread Activity Summary
    -- Used for quick activity counts
    DROP VIEW IF EXISTS v_unread_activity;
    CREATE VIEW v_unread_activity AS
    SELECT 
      nr.user_id,
      nr.org_id,
      COUNT(DISTINCT nr.notification_id) as unread_notifications,
      (SELECT COUNT(*) FROM task_notes n
       WHERE n.task_id IN (SELECT id FROM tasks WHERE org_id = nr.org_id)
       AND n.assigned_to_id = nr.user_id
       AND NOT EXISTS (
         SELECT 1 FROM task_note_acknowledgements a
         WHERE a.note_id = n.id AND a.user_id = nr.user_id AND a.read_at IS NOT NULL
       )) as unread_notes,
      (SELECT COUNT(*) FROM task_comments 
       WHERE task_id IN (SELECT id FROM tasks WHERE org_id = nr.org_id)
       AND recipient_id = nr.user_id) as new_comments,
      (SELECT COUNT(*) FROM messages 
       WHERE scope_type = 'INDIVIDUAL' AND recipient_id = nr.user_id AND org_id = nr.org_id) as unread_messages
    FROM notification_recipients nr
    WHERE nr.is_read = 0 AND nr.is_archived = 0
    GROUP BY nr.user_id, nr.org_id;
  `);
}
