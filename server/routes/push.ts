import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Router } from 'express';
import { getSessionFromRequest } from '../auth/sessions.ts';
import { getWebPushConfig, validPushSubscription } from '../engine/webPush.ts';
import { respond, badRequest } from './requestHandlers.ts';

export function registerPushRoutes(router: Router, db: Database.Database): void {
  router.get('/push/config', (req, res) => {
    const session = getSessionFromRequest(db, req);
    if (!session) return res.status(401).json({ error: 'Sign in to continue.' });
    const config = getWebPushConfig();
    const subscribed = Boolean(db.prepare('SELECT 1 FROM web_push_subscriptions WHERE session_hash = ?').get(session.tokenHash));
    return respond(res, { publicKey: config?.publicKey ?? null, subscribed });
  });

  router.post('/push/subscriptions', (req, res) => {
    const session = getSessionFromRequest(db, req);
    if (!session) return res.status(401).json({ error: 'Sign in to continue.' });
    if (!getWebPushConfig()) return res.status(503).json({ error: 'Push notifications are not configured on this server.' });
    const subscription: unknown = req.body?.subscription;
    if (!validPushSubscription(subscription)) return badRequest(res, 'Invalid or unsupported push subscription.');
    db.transaction(() => {
      db.prepare('DELETE FROM web_push_subscriptions WHERE endpoint = ? OR session_hash = ?')
        .run(subscription.endpoint, session.tokenHash);
      db.prepare(`
        INSERT INTO web_push_subscriptions (id, user_id, session_hash, endpoint, p256dh, auth, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(`wps_${crypto.randomUUID()}`, session.userId, session.tokenHash, subscription.endpoint,
        subscription.keys.p256dh, subscription.keys.auth, new Date().toISOString());
    })();
    return respond(res, { ok: true }, 201);
  });

  router.delete('/push/subscriptions', (req, res) => {
    const session = getSessionFromRequest(db, req);
    if (!session) return res.status(401).json({ error: 'Sign in to continue.' });
    db.prepare('DELETE FROM web_push_subscriptions WHERE session_hash = ?').run(session.tokenHash);
    return respond(res, { ok: true });
  });
}

