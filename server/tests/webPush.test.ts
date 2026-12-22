import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import vm from 'node:vm';
import Database from 'better-sqlite3';
import express from 'express';
import webPush from 'web-push';
import { createSession } from '../auth/sessions.ts';
import { runMigrations } from '../db/schema.ts';
import { seedInitialData } from '../db/seed.ts';
import { processOutboxEvents, publishSystemEvent } from '../engine/notificationEngine.ts';
import { processWebPushQueue } from '../engine/webPush.ts';
import { createApiRouter } from '../routes/api.ts';
import { BUILTIN_EVENTS } from '../../src/shared/types.ts';

export async function runWebPushTests(): Promise<void> {
  const saved = {
    env: process.env.NODE_ENV,
    publicKey: process.env.WEB_PUSH_PUBLIC_KEY,
    privateKey: process.env.WEB_PUSH_PRIVATE_KEY,
    subject: process.env.WEB_PUSH_SUBJECT,
  };
  const keys = webPush.generateVAPIDKeys();
  process.env.NODE_ENV = 'development';
  process.env.WEB_PUSH_PUBLIC_KEY = keys.publicKey;
  process.env.WEB_PUSH_PRIVATE_KEY = keys.privateKey;
  process.env.WEB_PUSH_SUBJECT = 'mailto:push@example.test';
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  let server: http.Server | undefined;
  try {
    runMigrations(db);
    seedInitialData(db);
    const app = express();
    app.use(express.json());
    app.use('/api', createApiRouter(db, () => {}));
    server = await new Promise((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    assert.ok(server);
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const cookie = (user: string) => `goforgrow_session=${createSession(db, user)}`;
    const memberCookie = cookie('user_member');
    const outsiderCookie = cookie('user_verifier');
    const browserKey = crypto.createECDH('prime256v1');
    browserKey.generateKeys();
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test-device',
      keys: { p256dh: browserKey.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
    };
    const encryptedRequest = webPush.generateRequestDetails(subscription, 'Private alert', {
      vapidDetails: { ...keys, subject: 'mailto:push@example.test' },
      contentEncoding: 'aes128gcm',
    });
    assert.ok(Buffer.isBuffer(encryptedRequest.body));
    assert.equal(encryptedRequest.headers['Content-Encoding'], 'aes128gcm');
    const request = (path: string, method: string, auth?: string, body?: unknown) => fetch(`${base}/api${path}`, {
      method,
      headers: { origin: base, 'content-type': 'application/json', ...(auth ? { cookie: auth } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal((await request('/push/config', 'GET')).status, 401);
    assert.equal((await request('/push/subscriptions', 'POST', memberCookie, {
      subscription: { ...subscription, endpoint: 'https://127.0.0.1/private' },
    })).status, 400, 'Private destinations must not be accepted.');
    assert.equal((await request('/push/subscriptions', 'POST', memberCookie, { subscription })).status, 201);
    const outsiderSub = { ...subscription, endpoint: 'https://fcm.googleapis.com/fcm/send/other-device' };
    assert.equal((await request('/push/subscriptions', 'POST', outsiderCookie, { subscription: outsiderSub })).status, 201);

    const now = new Date().toISOString();
    db.prepare(`INSERT INTO tasks (id, org_id, title, task_type, visibility, status, task_priority, creator_id, assignee_id, created_at, updated_at)
      VALUES ('push-task', 'org_alpha', 'Private Task', 'INDIVIDUAL', 'PRIVATE', 'ASSIGNED', 'HIGH', 'user_admin', 'user_member', ?, ?)`).run(now, now);
    const publish = () => {
      publishSystemEvent(db, { orgId: 'org_alpha', eventType: BUILTIN_EVENTS.TASK_ASSIGNED, entityType: 'TASK',
        entityId: 'push-task', actorId: 'user_admin', payload: { taskId: 'push-task', targetUserId: 'user_member' } });
      processOutboxEvents(db);
    };
    publish();
    const rows = db.prepare(`SELECT s.user_id, q.status FROM web_push_queue q JOIN web_push_subscriptions s ON s.id = q.subscription_id`).all();
    assert.deepEqual(rows, [{ user_id: 'user_member', status: 'PENDING' }], 'Only authorized recipients may be queued.');
    const failure: typeof webPush.sendNotification = async () => { throw Object.assign(new Error('unavailable'), { statusCode: 503 }); };
    await processWebPushQueue(db, failure);
    assert.deepEqual(db.prepare('SELECT status, attempts FROM web_push_queue').get(), { status: 'PENDING', attempts: 1 });
    db.prepare(`UPDATE web_push_queue SET next_attempt_at = ?`).run(now);
    let payload: string | Buffer | null | undefined;
    const succeed: typeof webPush.sendNotification = async (_sub, data) => {
      payload = data;
      return { statusCode: 201, body: '', headers: {} };
    };
    await processWebPushQueue(db, succeed);
    assert.deepEqual(JSON.parse(String(payload)), { title: 'GoForGrow', body: 'New GoForGrow alert' });
    assert.deepEqual(db.prepare('SELECT status, attempts FROM web_push_queue').get(), { status: 'SENT', attempts: 2 });
    publish();
    const expired: typeof webPush.sendNotification = async () => { throw Object.assign(new Error('expired'), { statusCode: 410 }); };
    await processWebPushQueue(db, expired);
    assert.deepEqual(db.prepare(`SELECT COUNT(*) AS count FROM web_push_subscriptions WHERE user_id = 'user_member'`).get(), { count: 0 });
    assert.equal((await request('/push/subscriptions', 'POST', memberCookie, { subscription })).status, 201);
    assert.equal((await request('/auth/logout', 'POST', memberCookie)).status, 200);
    assert.deepEqual(db.prepare(`SELECT COUNT(*) AS count FROM web_push_subscriptions WHERE user_id = 'user_member'`).get(), { count: 0 });

    const handlers = new Map<string, (event: { waitUntil: (work: Promise<unknown>) => void }) => void>();
    let displayed: { title: string; options: { body: string } } | undefined;
    const worker = {
      addEventListener: (name: string, handler: (event: { waitUntil: (work: Promise<unknown>) => void }) => void) => handlers.set(name, handler),
      registration: { showNotification: async (title: string, options: { body: string }) => { displayed = { title, options }; } },
    };
    vm.runInNewContext(fs.readFileSync('public/push-sw.js', 'utf8'), { self: worker });
    let work: Promise<unknown> | undefined;
    handlers.get('push')?.({ waitUntil: (promise) => { work = promise; } });
    assert.ok(work, 'Push handler must keep the worker alive until notification display.');
    await work;
    assert.equal(displayed?.title, 'GoForGrow');
    assert.equal(displayed?.options.body, 'New GoForGrow alert');
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    db.close();
    const restore = (name: string, value: string | undefined) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    restore('NODE_ENV', saved.env);
    restore('WEB_PUSH_PUBLIC_KEY', saved.publicKey);
    restore('WEB_PUSH_PRIVATE_KEY', saved.privateKey);
    restore('WEB_PUSH_SUBJECT', saved.subject);
  }
}
