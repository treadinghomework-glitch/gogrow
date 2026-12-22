import Database from 'better-sqlite3';
import crypto from 'crypto';
import { recomputeUnreadCounters } from '../engine/notificationEngine.ts';

// Consolidated notification state change handler
export const handleNotificationStateChange = (
  db: Database.Database,
  userId: string,
  notificationId: string,
  updates: { is_read?: 0 | 1; is_acknowledged?: 0 | 1; is_archived?: 0 | 1; lifecycle_state?: string; blink_active?: 0 | 1 },
  receipt?: { type: 'read' | 'ack'; deviceId: string; note?: string }
) => {
  const now = new Date().toISOString();
  const setClauses: string[] = ['updated_at = ?'];
  const params: (string | number)[] = [now];

  if (updates.is_read !== undefined) {
    setClauses.push('is_read = ?', 'blink_active = 0');
    params.push(updates.is_read, updates.is_read);
  }
  if (updates.is_acknowledged !== undefined) {
    setClauses.push('is_acknowledged = ?');
    params.push(updates.is_acknowledged);
  }
  if (updates.is_archived !== undefined) {
    setClauses.push('is_archived = ?');
    params.push(updates.is_archived);
  }
  if (updates.lifecycle_state) {
    setClauses.push('lifecycle_state = ?');
    params.push(updates.lifecycle_state);
  }

  db.transaction(() => {
    db.prepare(`UPDATE notification_recipients SET ${setClauses.join(', ')} WHERE notification_id = ? AND user_id = ?`)
      .run(...params, notificationId, userId);

    if (receipt?.type === 'read') {
      db.prepare(
        `INSERT OR IGNORE INTO notification_read_receipts (id, notification_id, user_id, device_id, read_at) VALUES (?, ?, ?, ?, ?)`
      ).run(`rr_${crypto.randomUUID()}`, notificationId, userId, receipt.deviceId, now);
    } else if (receipt?.type === 'ack') {
      db.prepare(
        `INSERT OR IGNORE INTO notification_acknowledgements (id, notification_id, user_id, device_id, note, acknowledged_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(`ack_${crypto.randomUUID()}`, notificationId, userId, receipt.deviceId, receipt.note || '', now);
    }

    recomputeUnreadCounters(db, userId);
  })();
};

// Consolidated bulk notification state change handler
export const handleBulkNotificationStateChange = (
  db: Database.Database,
  userId: string,
  orgId: string,
  updates: { is_read?: 0 | 1; is_acknowledged?: 0 | 1; lifecycle_state?: string; blink_active?: 0 | 1 },
  whereCondition: string = 'is_read = 0'
) => {
  const now = new Date().toISOString();
  const setClauses = ['updated_at = ?'];
  const params: (string | number)[] = [now];

  if (updates.is_read !== undefined) {
    setClauses.push('is_read = ?', 'blink_active = 0');
    params.push(updates.is_read);
  }
  if (updates.lifecycle_state) {
    setClauses.push('lifecycle_state = ?');
    params.push(updates.lifecycle_state);
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE notification_recipients SET ${setClauses.join(', ')} WHERE user_id = ? AND org_id = ? AND ${whereCondition}`
    ).run(...params, userId, orgId);
    recomputeUnreadCounters(db, userId);
  })();
};
