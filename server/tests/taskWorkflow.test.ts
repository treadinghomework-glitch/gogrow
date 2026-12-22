import assert from 'node:assert/strict';
import http from 'node:http';
import Database from 'better-sqlite3';
import express from 'express';
import { createSession } from '../auth/sessions.ts';
import { runMigrations } from '../db/schema.ts';
import { seedInitialData } from '../db/seed.ts';
import { createApiRouter } from '../routes/api.ts';

export async function runTaskWorkflowTests(): Promise<void> {
  const savedEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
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
    const cookies = Object.fromEntries(['user_admin', 'user_member', 'user_leader', 'user_verifier'].map((id) =>
      [id, `goforgrow_session=${createSession(db, id)}`]));
    const call = (path: string, user: string, method: string, body?: object) => fetch(`${base}/api${path}`, {
      method, headers: { origin: base, cookie: cookies[user], 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const create = async (data: object) => {
      const response = await call('/tasks', 'user_admin', 'POST', data);
      assert.equal(response.status, 201, await response.clone().text());
      return (await response.json() as { id: string }).id;
    };
    const task = await create({ title: 'Direct task', task_type: 'INDIVIDUAL', assignee_id: 'user_member', base_points: 20, completion_duration_minutes: 60 });
    const created = db.prepare('SELECT status, completion_deadline, acceptance_deadline FROM tasks WHERE id = ?').get(task) as
      { status: string; completion_deadline: string; acceptance_deadline: string | null };
    assert.equal(created.status, 'IN_PROGRESS');
    assert.ok(Date.parse(created.completion_deadline) > Date.now());
    assert.equal(created.acceptance_deadline, null);
    for (const action of ['accept', 'decline', 'transfer/decline', 'transfer/cancel']) {
      assert.equal((await call(`/tasks/${task}/${action}`, 'user_member', 'POST')).status, 410);
    }
    for (const actionType of ['ACCEPT_TASK', 'DECLINE_TASK']) {
      assert.equal((await call('/notifications/legacy/action', 'user_member', 'POST', { actionType })).status, 410);
    }
    assert.deepEqual(db.prepare('SELECT status, assignee_id FROM tasks WHERE id = ?').get(task),
      { status: 'IN_PROGRESS', assignee_id: 'user_member' });
    assert.equal((await call(`/tasks/${task}/status`, 'user_member', 'PATCH', { status: 'IN_PROGRESS' })).status, 400);
    assert.equal((await call(`/tasks/${task}/transfer`, 'user_member', 'POST', { targetUserId: 'user_leader', note: 'Handoff' })).status, 200);
    assert.deepEqual(db.prepare('SELECT status, assignee_id, pending_transfer_to_id FROM tasks WHERE id = ?').get(task),
      { status: 'IN_PROGRESS', assignee_id: 'user_leader', pending_transfer_to_id: null });
    assert.equal((await call(`/tasks/${task}/status`, 'user_member', 'PATCH', { status: 'SUBMITTED' })).status, 403);
    assert.equal((await call(`/tasks/${task}/status`, 'user_leader', 'PATCH', { status: 'SUBMITTED' })).status, 200);
    assert.equal((await call(`/tasks/${task}/submission-review`, 'user_member', 'POST', { decision: 'ACCEPT' })).status, 403);
    const individualBalance = (db.prepare('SELECT points_balance FROM users WHERE id = ?').get('user_leader') as { points_balance: number }).points_balance;
    assert.equal((await call(`/tasks/${task}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT' })).status, 200);
    assert.equal((db.prepare('SELECT points_balance FROM users WHERE id = ?').get('user_leader') as { points_balance: number }).points_balance, individualBalance + 20);

    const deletableTask = await create({
      title: 'Creator can delete anywhere',
      task_type: 'INDIVIDUAL',
      assignee_id: 'user_member',
      base_points: 120,
      completion_duration_minutes: 60,
    });
    db.prepare(`UPDATE tasks SET status = 'IN_PROGRESS' WHERE id = ?`).run(deletableTask);
    assert.equal((await call(`/tasks/${deletableTask}`, 'user_member', 'DELETE')).status, 403);
    assert.equal((await call(`/tasks/${deletableTask}`, 'user_admin', 'DELETE')).status, 200);
    assert.equal(db.prepare('SELECT id FROM tasks WHERE id = ?').get(deletableTask), undefined);

    const legacy = await create({ title: 'Previously assigned task', task_type: 'INDIVIDUAL', assignee_id: 'user_member', completion_duration_minutes: 60 });
    const legacyCreatedAt = new Date(Date.now() - 600_000).toISOString();
    db.prepare(`UPDATE tasks SET status = 'ASSIGNED', completion_deadline = NULL, created_at = ? WHERE id = ?`).run(legacyCreatedAt, legacy);
    assert.equal((await call(`/tasks/${legacy}/status`, 'user_member', 'PATCH', { status: 'SUBMITTED' })).status, 200);
    assert.deepEqual(db.prepare('SELECT status, completion_deadline FROM tasks WHERE id = ?').get(legacy), {
      status: 'SUBMITTED', completion_deadline: new Date(Date.parse(legacyCreatedAt) + 60 * 60_000).toISOString(),
    });
    assert.equal((await call(`/tasks/${legacy}/status`, 'user_member', 'PATCH', { status: 'SUBMITTED' })).status, 409);

    const group = await create({ title: 'Group task', task_type: 'GROUP', group_id: 'grp_field', base_points: 25, completion_duration_minutes: 60 });
    assert.equal((await call(`/tasks/${group}/transfer`, 'user_member', 'POST', { targetUserId: 'user_leader', note: 'No' })).status, 403);
    assert.equal((await call(`/tasks/${group}/status`, 'user_verifier', 'PATCH', { status: 'SUBMITTED' })).status, 404);
    assert.equal((await call(`/tasks/${group}/status`, 'user_member', 'PATCH', { status: 'SUBMITTED' })).status, 200);
    const deadline = (db.prepare('SELECT completion_deadline FROM tasks WHERE id = ?').get(group) as { completion_deadline: string }).completion_deadline;
    db.prepare(`UPDATE tasks SET submitted_at = ? WHERE id = ?`).run(new Date(Date.now() - 600_000).toISOString(), group);
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'DECLINE' })).status, 200);
    assert.equal((db.prepare('SELECT completion_deadline FROM tasks WHERE id = ?').get(group) as { completion_deadline: string }).completion_deadline, deadline);
    assert.equal((await call(`/tasks/${group}/status`, 'user_member', 'PATCH', { status: 'SUBMITTED' })).status, 200);
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT' })).status, 400);
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT', rewards: [{ userId: 'user_verifier', points: 10 }] })).status, 400);
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT', rewards: [{ userId: 'user_admin', points: 10 }] })).status, 400);
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT', rewards: [{ userId: 'user_member', points: 0 }] })).status, 400);
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT', rewards: [{ userId: 'user_member', points: 1 }, { userId: 'user_member', points: 2 }] })).status, 400);
    const before = (db.prepare('SELECT points_balance FROM users WHERE id = ?').get('user_leader') as { points_balance: number }).points_balance;
    const memberBefore = (db.prepare('SELECT points_balance FROM users WHERE id = ?').get('user_member') as { points_balance: number }).points_balance;
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT', rewards: [{ userId: 'user_member', points: 10 }, { userId: 'user_verifier', points: 10 }] })).status, 400);
    assert.equal((db.prepare('SELECT points_balance FROM users WHERE id = ?').get('user_member') as { points_balance: number }).points_balance, memberBefore);
    assert.equal((db.prepare('SELECT status FROM tasks WHERE id = ?').get(group) as { status: string }).status, 'SUBMITTED');
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT', rewards: [{ userId: 'user_leader', points: 25 }, { userId: 'user_member', points: 100 }] })).status, 200);
    assert.equal((db.prepare('SELECT points_balance FROM users WHERE id = ?').get('user_leader') as { points_balance: number }).points_balance, before + 25);
    assert.equal((db.prepare('SELECT points_balance FROM users WHERE id = ?').get('user_member') as { points_balance: number }).points_balance, memberBefore + 100);
    assert.equal((db.prepare('SELECT completed_by_id FROM tasks WHERE id = ?').get(group) as { completed_by_id: string }).completed_by_id, 'user_member');
    assert.equal((await call(`/tasks/${group}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT', rewards: [{ userId: 'user_leader', points: 25 }] })).status, 409);

    const noReward = await create({ title: 'No reward group task', task_type: 'GROUP', group_id: 'grp_field', without_tokens: true, completion_duration_minutes: 60 });
    assert.equal((await call(`/tasks/${noReward}/status`, 'user_member', 'PATCH', { status: 'SUBMITTED' })).status, 200);
    assert.equal((await call(`/tasks/${noReward}/submission-review`, 'user_admin', 'POST', { decision: 'ACCEPT' })).status, 200);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM points_ledger WHERE task_id = ?').get(noReward) as { count: number }).count, 0);
    const legacyGroup = await create({ title: 'Previously accepted group', task_type: 'GROUP', group_id: 'grp_field', completion_duration_minutes: 60 });
    db.prepare(`UPDATE tasks SET status = 'ACCEPTED' WHERE id = ?`).run(legacyGroup);
    assert.equal((await call(`/tasks/${legacyGroup}/status`, 'user_member', 'PATCH', { status: 'SUBMITTED' })).status, 200);
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    db.close();
    if (savedEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedEnv;
  }
}
