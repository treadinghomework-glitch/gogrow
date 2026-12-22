import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import webPush from 'web-push';

export function getWebPushConfig() {
  const publicKey = process.env.WEB_PUSH_PUBLIC_KEY?.trim();
  const privateKey = process.env.WEB_PUSH_PRIVATE_KEY?.trim();
  const subject = process.env.WEB_PUSH_SUBJECT?.trim();
  if (!publicKey && !privateKey && !subject) return null;
  if (!publicKey || !privateKey || !subject) throw new Error('Web Push requires WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY and WEB_PUSH_SUBJECT.');
  const curve = crypto.createECDH('prime256v1');
  try {
    curve.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    if (curve.getPublicKey().toString('base64url') !== publicKey) throw new Error('Keys do not match');
    webPush.getVapidHeaders('https://fcm.googleapis.com', subject, publicKey, privateKey, 'aes128gcm');
  } catch {
    throw new Error('Invalid Web Push VAPID keys or subject.');
  }
  return { publicKey, privateKey, subject };
}

export function validPushSubscription(value: unknown): value is webPush.PushSubscription {
  if (!value || typeof value !== 'object') return false;
  const item = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof item.endpoint !== 'string' || item.endpoint.length > 2048 ||
      typeof item.keys?.p256dh !== 'string' || typeof item.keys.auth !== 'string') return false;
  try {
    const url = new URL(item.endpoint);
    const host = url.hostname;
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        !(host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
          host.endsWith('.push.apple.com'))) return false;
    const p256dh = item.keys.p256dh;
    const auth = item.keys.auth;
    if (!/^[A-Za-z0-9_-]+$/.test(p256dh) || !/^[A-Za-z0-9_-]+$/.test(auth)) return false;
    const publicKey = Buffer.from(p256dh, 'base64url');
    return publicKey.length === 65 && publicKey[0] === 4 && Buffer.from(auth, 'base64url').length === 16;
  } catch {
    return false;
  }
}

export function enqueueWebPush(db: Database.Database, userId: string, notificationId: string, now: string): void {
  db.prepare(`
    INSERT INTO web_push_queue (id, subscription_id, notification_id, next_attempt_at, created_at)
    SELECT 'wpq_' || lower(hex(randomblob(16))), s.id, ?, ?, ?
    FROM web_push_subscriptions s JOIN app_sessions a ON a.token_hash = s.session_hash
    WHERE s.user_id = ? AND a.expires_at > ?
  `).run(notificationId, now, now, userId, now);
}

export async function processWebPushQueue(
  db: Database.Database,
  send: typeof webPush.sendNotification = webPush.sendNotification
): Promise<void> {
  const config = getWebPushConfig();
  if (!config) return;
  const now = new Date().toISOString();
  const jobs = db.prepare(`
    SELECT q.id, q.attempts, s.id AS subscription_id, s.endpoint, s.p256dh, s.auth
    FROM web_push_queue q
    JOIN web_push_subscriptions s ON s.id = q.subscription_id
    JOIN app_sessions a ON a.token_hash = s.session_hash
    WHERE q.status = 'PENDING' AND q.next_attempt_at <= ? AND a.expires_at > ?
    ORDER BY q.created_at LIMIT 20
  `).all(now, now) as Array<{
    id: string; attempts: number; subscription_id: string; endpoint: string; p256dh: string; auth: string;
  }>;
  for (const job of jobs) {
    if (!db.open) return;
    const stillActive = db.prepare(`
      SELECT 1 FROM web_push_queue q JOIN web_push_subscriptions s ON s.id = q.subscription_id
      JOIN app_sessions a ON a.token_hash = s.session_hash
      WHERE q.id = ? AND q.status = 'PENDING' AND a.expires_at > ?
    `).get(job.id, new Date().toISOString());
    if (!stillActive) continue;
    try {
      await send(
        { endpoint: job.endpoint, keys: { p256dh: job.p256dh, auth: job.auth } },
        JSON.stringify({ title: 'GoForGrow', body: 'New GoForGrow alert' }),
        { vapidDetails: config, TTL: 3600, timeout: 10000, contentEncoding: 'aes128gcm' }
      );
      if (db.open) db.prepare(`UPDATE web_push_queue SET status = 'SENT', attempts = attempts + 1, last_error = NULL WHERE id = ?`).run(job.id);
    } catch (error) {
      if (!db.open) return;
      const status = typeof error === 'object' && error && 'statusCode' in error ? Number(error.statusCode) : 0;
      if (status === 404 || status === 410) {
        db.prepare('DELETE FROM web_push_subscriptions WHERE id = ?').run(job.subscription_id);
      } else {
        const attempts = job.attempts + 1;
        const permanent = status >= 400 && status < 500 && status !== 429;
        const nextAttempt = new Date(Date.now() + Math.min(60 * 60_000, 30_000 * 2 ** (attempts - 1))).toISOString();
        const message = status ? `Push service returned HTTP ${status}` : 'Push service request failed';
        db.prepare(`UPDATE web_push_queue SET attempts = ?, status = ?, next_attempt_at = ?, last_error = ? WHERE id = ?`)
          .run(attempts, permanent || attempts >= 5 ? 'FAILED' : 'PENDING', nextAttempt, message, job.id);
        console.error(`Web Push delivery failed: ${message}`);
      }
    }
  }
  if (db.open) db.prepare(`DELETE FROM web_push_queue WHERE status IN ('SENT', 'FAILED') AND created_at < ?`)
    .run(new Date(Date.now() - 7 * 86400_000).toISOString());
}
