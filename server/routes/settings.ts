import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { recomputeUnreadCounters } from '../engine/notificationEngine.ts';
import { withAuth, respond, notFound } from './requestHandlers.ts';

export function registerSettingsRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster, loadPreferencesForUser } = context;

  router.get('/preferences', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    respond(res, { preferences: loadPreferencesForUser(user) });
  });

  router.put('/preferences', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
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
    respond(res, { ok: true });
  });

  router.get('/devices', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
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
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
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
    respond(res, { ok: true, isOnline, syncedCount });
  });
}

