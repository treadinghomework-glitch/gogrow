import assert from 'node:assert/strict';
import express from 'express';
import compression from 'compression';
import http from 'node:http';
import Database from 'better-sqlite3';
import { createApiRouter } from '../routes/api.ts';
import { handleAsyncRoute, respond } from '../routes/requestHandlers.ts';
import { runMigrations } from '../db/schema.ts';
import { seedInitialData } from '../db/seed.ts';
import { buildTaskTimeline } from '../../src/components/TaskHistoryView.tsx';
import { updateTaskAlerts } from '../../src/utils/taskAlerts.ts';
import { WorkspaceRefreshCoordinator } from '../../src/utils/workspaceRefresh.ts';
import { HorizontalTaskBox, TaskDeadline } from '../../src/components/HorizontalTaskBox.tsx';
import { MarketplaceAndTasksView } from '../../src/components/MarketplaceAndTasksView.tsx';
import { formatTaskDeadline, getTaskDeadlineDisplay } from '../../src/utils/formatTaskDeadline.ts';
import { ApiClient } from '../../src/utils/apiClient.ts';
import type { ActivityFeedItemDTO, GroupDTO, TaskDTO, TaskTransferStepDTO, UserProfile } from '../../src/shared/types.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { gunzipSync } from 'node:zlib';
import { APP_NAME, APP_VERSION } from '../../src/shared/appVersion.ts';

function cookieFrom(response: Response): string {
  const setCookie = response.headers.get('set-cookie');
  assert.ok(setCookie, 'Expected authentication response to set a session cookie.');
  return setCookie.split(';', 1)[0];
}

export async function runAuthenticationIntegrationTests(): Promise<void> {
  const coordinator = new WorkspaceRefreshCoordinator();
  const refreshes: string[] = [];
  let releaseFirst: () => void = () => {};
  const firstRefresh = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const execute = async (scope: string) => {
    refreshes.push(scope);
    if (refreshes.length === 1) await firstRefresh;
  };
  const initial = coordinator.refresh('alerts', execute);
  const queued = coordinator.refresh('preferences', execute);
  assert.strictEqual(initial, queued);
  assert.deepEqual(refreshes, ['alerts']);
  releaseFirst();
  await queued;
  assert.deepEqual(refreshes, ['alerts', 'preferences']);
  let releaseOld: () => void = () => {};
  const oldRefresh = new Promise<void>((resolve) => { releaseOld = resolve; });
  const old = coordinator.refresh('alerts', () => oldRefresh);
  void coordinator.refresh('full', execute);
  coordinator.reset();
  const fresh = coordinator.refresh('preferences', execute);
  await fresh;
  releaseOld();
  await old;
  assert.deepEqual(refreshes, ['alerts', 'preferences', 'preferences']);

  const previousNodeEnv = process.env.NODE_ENV;
  const previousResendApiKey = process.env.RESEND_API_KEY;
  const previousResendFromEmail = process.env.RESEND_FROM_EMAIL;
  const originalFetch = globalThis.fetch;
  let mailedRecoveryCode: string | null = null;
  process.env.NODE_ENV = 'production';
  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.RESEND_FROM_EMAIL = 'GoForGrow <noreply@example.com>';
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.resend.com/emails') {
      const email = JSON.parse(String(init?.body)) as { text?: string };
      mailedRecoveryCode = email.text?.match(/\b\d{6}\b/)?.[0] || null;
      return new Response('{}', { status: 200 });
    }
    return originalFetch(input, init);
  };
  const db = new Database(':memory:');
  let server: http.Server | undefined;

  try {
    runMigrations(db);
    seedInitialData(db);

    const broadcasts: Array<{ userIds: string[]; event: string; payload: Record<string, unknown> }> = [];
    const app = express();
    app.use(express.json());
    app.get('/response-values', (req, res) => respond(res, req.query.value === 'false' ? false : req.query.value === 'zero' ? 0 : ''));
    app.get('/async-error', handleAsyncRoute(() => { throw new Error('Asynchronous route failure'); }));
    app.use('/api', compression(), createApiRouter(db, (userIds, event, payload) => {
      broadcasts.push({ userIds, event, payload });
    }));
    app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: error.message });
    });

    server = await new Promise<http.Server>((resolve) => {
      const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    for (const [value, expected] of [['false', false], ['zero', 0], ['empty', '']] as const) {
      const response = await fetch(`${baseUrl}/response-values?value=${value}`);
      assert.equal(response.status, 200);
      assert.equal(await response.json(), expected);
    }
    const asyncError = await fetch(`${baseUrl}/async-error`);
    assert.equal(asyncError.status, 500);
    assert.deepEqual(await asyncError.json(), { error: 'Asynchronous route failure' });

    const request = (path: string, init: RequestInit = {}) =>
      fetch(`${baseUrl}/api${path}`, {
        ...init,
        headers: {
          origin: baseUrl,
          ...(init.headers || {}),
        },
      });

    const unauthenticated = await request('/workspace');
    assert.equal(unauthenticated.status, 401, 'Protected workspace requests must require login.');
    assert.equal((await request('/workspace/alerts')).status, 401, 'Partial workspace requests must require login.');

    const appVersion = await request('/app-version');
    assert.equal(appVersion.status, 200);
    assert.match(appVersion.headers.get('cache-control') || '', /no-store/);
    const versionInfo = await appVersion.json() as { name: string; version: string; buildId: string; releaseNotes: string[] };
    assert.equal(versionInfo.name, APP_NAME);
    assert.equal(versionInfo.version, APP_VERSION);
    assert.ok(versionInfo.buildId);
    assert.ok(Array.isArray(versionInfo.releaseNotes));
    const installer = await request('/installer/windows');
    assert.equal(installer.status, 200);
    assert.match(installer.headers.get('content-disposition') || '', /GoForGrow-Install-Update\.bat/);
    assert.match(installer.headers.get('cache-control') || '', /no-store/);
    await installer.arrayBuffer();

    const crossOrigin = await request('/auth/login', {
      method: 'POST',
      headers: { origin: 'https://attacker.example', 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'alice', password: 'a-secure-password' }),
    });
    assert.equal(crossOrigin.status, 403, 'Cross-origin state-changing requests must be rejected.');

    for (let attempt = 0; attempt < 5; attempt++) {
      const failedLogin = await request('/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier: 'unknown-account', password: 'wrong-password' }),
      });
      assert.equal(failedLogin.status, 401);
    }
    const rateLimitedLogin = await request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'unknown-account', password: 'wrong-password' }),
    });
    assert.equal(rateLimitedLogin.status, 429, 'Repeated failed login attempts must be rate limited.');

    const register = async (profile: {
      name: string;
      user_id: string;
      mobile_id: string;
      email: string;
      password: string;
    }) => {
      const response = await request('/app-profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(profile),
      });
      assert.equal(response.status, 201);
      const cookieHeader = response.headers.get('set-cookie');
      assert.ok(cookieHeader);
      assert.match(cookieHeader, /HttpOnly/i);
      assert.match(cookieHeader, /SameSite=Strict/i);
      assert.match(cookieHeader, /Secure/i);
      return cookieFrom(response);
    };

    const aliceCookie = await register({
      name: 'Alice Example',
      user_id: 'alice',
      mobile_id: 'MOB-ALICE-01',
      email: 'alice@example.com',
      password: 'a-secure-password',
    });
    const bobCookie = await register({
      name: 'Bob Example',
      user_id: 'bob',
      mobile_id: 'MOB-BOB-0001',
      email: 'bob@example.com',
      password: 'another-secure-password',
    });
    const charlieCookie = await register({
      name: 'Charlie Example',
      user_id: 'charlie',
      mobile_id: 'MOB-CHARLIE-01',
      email: 'charlie@example.com',
      password: 'a-third-secure-password',
    });
    const danaCookie = await register({
      name: 'Dana Example',
      user_id: 'dana',
      mobile_id: 'MOB-DANA-0001',
      email: 'dana@example.com',
      password: 'a-fourth-secure-password',
    });
    const lookup = await request('/users/lookup?q=example', { headers: { cookie: aliceCookie } });
    assert.equal(lookup.status, 200);
    const lookupUsers = (await lookup.json() as {
      users: Array<{ id: string; connection_status: string; connection_id: string | null }>;
    }).users;
    assert.deepEqual(lookupUsers.map((user) => user.id).sort(), ['bob', 'charlie', 'dana']);
    assert.ok(lookupUsers.every((user) => user.connection_status === 'NONE' && user.connection_id === null));
    const lookupOrg = db.prepare('SELECT org_id FROM users WHERE id = ?').get('alice') as { org_id: string };
    const lookupNow = new Date().toISOString();
    db.prepare(`INSERT INTO user_connections (id, org_id, requester_id, target_id, status, created_at, updated_at)
      VALUES ('lookup_connection', ?, 'alice', 'bob', 'PENDING', ?, ?)`)
      .run(lookupOrg.org_id, lookupNow, lookupNow);
    const outgoing = await request('/users/lookup?q=bob', { headers: { cookie: aliceCookie } });
    const incoming = await request('/users/lookup?q=alice', { headers: { cookie: bobCookie } });
    const outgoingUser = (await outgoing.json() as {
      users: Array<{ connection_status: string; connection_id: string }>;
    }).users[0];
    const incomingUser = (await incoming.json() as { users: Array<{ connection_status: string; connection_id: string }> }).users[0];
    assert.equal(outgoingUser.connection_status, 'PENDING_OUTGOING');
    assert.equal(incomingUser.connection_status, 'PENDING_INCOMING');
    assert.equal(outgoingUser.connection_id, incomingUser.connection_id);
    db.prepare('DELETE FROM user_connections WHERE id = ?').run('lookup_connection');
    assert.ok(!('password_hash' in (await (await request('/app-profile', {
      headers: { cookie: aliceCookie },
    })).json() as { profile: Record<string, unknown> }).profile));
    assert.notEqual(aliceCookie, bobCookie, 'Different users must receive distinct session cookies.');
    assert.notEqual(bobCookie, charlieCookie, 'Each account must receive its own session cookie.');

    const transferTaskId = 'auth_test_transfer';
    const transferCreatedAt = new Date().toISOString();
    const aliceOrg = db.prepare(`SELECT org_id FROM users WHERE id = 'alice'`).get() as {
      org_id: string;
    };
    const visibilityIds = [
      'workspace_created', 'workspace_assigned', 'workspace_pending_from', 'workspace_pending_to',
      'workspace_verifier', 'workspace_approver', 'workspace_group', 'workspace_followed',
      'workspace_path', 'workspace_path_from', 'workspace_marketplace',
    ];
    const insertWorkspaceTask = db.prepare(
      `INSERT INTO tasks (
        id, org_id, title, task_type, visibility, status, task_priority, creator_id, created_at, updated_at
      ) VALUES (?, ?, ?, 'INDIVIDUAL', ?, 'ACCEPTED', 'MEDIUM', ?, ?, ?)`
    );
    const insertActivity = db.prepare(
      `INSERT INTO task_activity_feed (id, org_id, task_id, actor_id, event_type, priority, summary, visibility, created_at)
       VALUES (?, ?, ?, 'alice', ?, 'P3_NORMAL', ?, 'PRIVATE', ?)`
    );
    db.transaction(() => {
      for (const id of [...visibilityIds, 'workspace_hidden']) {
        insertWorkspaceTask.run(
          id, aliceOrg.org_id, id,
          id === 'workspace_marketplace' ? 'ORG_MARKETPLACE' : 'PRIVATE',
          id === 'workspace_created' ? 'alice' : 'bob',
          transferCreatedAt, transferCreatedAt
        );
      }
      for (const [id, column] of [
        ['workspace_assigned', 'assignee_id'],
        ['workspace_pending_from', 'pending_transfer_from_id'],
        ['workspace_pending_to', 'pending_transfer_to_id'],
        ['workspace_verifier', 'verifier_id'],
        ['workspace_approver', 'approver_id'],
      ]) {
        db.prepare(`UPDATE tasks SET ${column} = 'alice' WHERE id = ?`).run(id);
      }
      db.prepare(`INSERT INTO groups (id, org_id, name, leader_id, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run('workspace_group_id', aliceOrg.org_id, 'Test group', 'bob', transferCreatedAt);
      db.prepare(`INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)`)
        .run('workspace_group_id', 'alice', transferCreatedAt);
      db.prepare(`UPDATE tasks SET group_id = ? WHERE id = ?`).run('workspace_group_id', 'workspace_group');
      db.prepare(`INSERT INTO task_followers (task_id, user_id) VALUES (?, ?)`).run('workspace_followed', 'alice');
      db.prepare(
        `INSERT INTO task_transfer_path (id, task_id, org_id, step_index, action_type, from_user_id, to_user_id, created_at)
         VALUES (?, ?, ?, 1, 'TRANSFER_ACCEPTED', 'bob', 'alice', ?)`
      ).run('workspace_path_step', 'workspace_path', aliceOrg.org_id, transferCreatedAt);
      db.prepare(
        `INSERT INTO task_transfer_path (id, task_id, org_id, step_index, action_type, from_user_id, to_user_id, created_at)
         VALUES (?, ?, ?, ?, 'TRANSFER_ACCEPTED', 'alice', 'bob', ?)`
      ).run('workspace_path_return', 'workspace_path', aliceOrg.org_id, 2, transferCreatedAt);
      db.prepare(
        `INSERT INTO task_transfer_path (id, task_id, org_id, step_index, action_type, from_user_id, to_user_id, created_at)
         VALUES (?, ?, ?, 1, 'TRANSFER_ACCEPTED', 'alice', 'bob', ?)`
      ).run('workspace_path_from_step', 'workspace_path_from', aliceOrg.org_id, transferCreatedAt);
      db.prepare(`INSERT INTO task_steps (id, task_id, step_order, title, status, created_at) VALUES (?, ?, 1, ?, 'ACTIVE', ?)`)
        .run('workspace_step', 'workspace_created', 'Test step', transferCreatedAt);
      db.prepare(
        `INSERT INTO task_activity_feed (id, org_id, task_id, actor_id, event_type, priority, summary, visibility, created_at)
         VALUES (?, ?, ?, 'alice', 'TASK_UPDATED', 'P3_NORMAL', 'Test activity', 'PRIVATE', ?)`
      ).run('workspace_activity', aliceOrg.org_id, 'workspace_created', transferCreatedAt);
      insertActivity.run(
        'marketplace_note_activity', aliceOrg.org_id, 'workspace_marketplace',
        'NOTE_UPDATED', 'Private collaboration activity', transferCreatedAt
      );
      const assignGroup = db.prepare(`UPDATE tasks SET group_id = ? WHERE id = ?`);
      for (let i = 0; i < 1200; i++) {
        const id = `workspace_bulk_${i}`;
        insertWorkspaceTask.run(id, aliceOrg.org_id, id, 'PRIVATE', 'bob', transferCreatedAt, transferCreatedAt);
        assignGroup.run('workspace_group_id', id);
        for (let j = 0; j < 5; j++) {
          insertActivity.run(
            `benchmark_activity_${i}_${j}`, aliceOrg.org_id, id,
            j === 0 ? 'NOTE_UPDATED' : 'TASK_UPDATED', `Activity ${j} for ${id}`, transferCreatedAt
          );
        }
      }
    })();
    const benchmarkGet = async (path: string) => {
      const response = await request(path, { headers: { cookie: aliceCookie } });
      assert.equal(response.status, 200);
      return { body: await response.text() };
    };
    const fullSamples = [];
    const compactSamples = [];
    const alertSamples = [];
    for (let i = 0; i < 6; i++) {
      fullSamples.push(await benchmarkGet('/workspace'));
      compactSamples.push(await benchmarkGet('/workspace?includeActivity=0'));
      alertSamples.push(await benchmarkGet('/workspace/alerts'));
    }
    const visibilityWorkspace = JSON.parse(fullSamples[0].body) as {
      activeUser: UserProfile;
      tasks: TaskDTO[];
      notifications: unknown[];
      counters: unknown;
      groups: unknown[];
    };
    const alertsWorkspace = JSON.parse(alertSamples[0].body) as {
      notifications: unknown[];
      counters: unknown;
      groups: unknown[];
      taskAlerts: Array<{ task_id: string; unread_cnt: number; crit_cnt: number }>;
    };
    const compactWorkspace = JSON.parse(compactSamples[0].body) as typeof visibilityWorkspace;
    const rawWorkspace = (encoding: string) => new Promise<{ body: Buffer; encoding?: string }>((resolve, reject) => {
      http.get(`${baseUrl}/api/workspace?includeActivity=0`, {
        headers: { cookie: aliceCookie, 'accept-encoding': encoding },
      }, (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`Workspace request failed (${response.statusCode})`));
          return;
        }
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({
          body: Buffer.concat(chunks),
          encoding: response.headers['content-encoding'],
        }));
      }).on('error', reject);
    });
    const identityResponse = await rawWorkspace('identity');
    const gzipResponse = await rawWorkspace('gzip');
    assert.equal(identityResponse.encoding, undefined);
    assert.equal(gzipResponse.encoding, 'gzip');
    assert.deepEqual(JSON.parse(gunzipSync(gzipResponse.body).toString()), JSON.parse(identityResponse.body.toString()));
    assert.deepEqual(
      compactWorkspace.tasks,
      visibilityWorkspace.tasks.map((task) => ({ ...task, activity_log: [] })),
      'Compact sync must preserve every task field apart from deferred activity.'
    );
    const historyResponse = await request('/tasks', { headers: { cookie: aliceCookie } });
    assert.equal(historyResponse.status, 200);
    const historyTasks = (await historyResponse.json() as { tasks: TaskDTO[] }).tasks;
    assert.deepEqual(historyTasks, visibilityWorkspace.tasks, 'History must retain the full activity and transfer paths.');
    assert.equal((await request('/tasks')).status, 401, 'History must require authentication.');
    assert.deepEqual(alertsWorkspace.notifications, visibilityWorkspace.notifications);
    assert.deepEqual(alertsWorkspace.counters, visibilityWorkspace.counters);
    assert.deepEqual(alertsWorkspace.groups, visibilityWorkspace.groups);
    const alertsByTask = new Map(alertsWorkspace.taskAlerts.map((item) => [item.task_id, item]));
    for (const task of visibilityWorkspace.tasks) {
      const alert = alertsByTask.get(task.id);
      assert.equal(task.has_unread_alert, Boolean(alert && alert.unread_cnt > 0));
      assert.equal(task.has_critical_alert, Boolean(alert && alert.crit_cnt > 0));
    }
    const visibleIds = new Set(visibilityWorkspace.tasks.map((task) => task.id));
    for (const id of visibilityIds) assert.ok(visibleIds.has(id), `Workspace must include ${id}.`);
    assert.equal(visibilityWorkspace.tasks.filter((task) => task.id === 'workspace_path').length, 1);
    assert.ok(!visibleIds.has('workspace_hidden'), 'Another user’s private task must stay hidden.');
    assert.ok(
      !visibilityWorkspace.tasks.find((task) => task.id === 'workspace_marketplace')
        ?.activity_log?.some((event) => event.id === 'marketplace_note_activity'),
      'Marketplace visibility alone must not grant access to note history.'
    );
    assert.equal(visibilityWorkspace.tasks.filter((task) => task.id.startsWith('workspace_bulk_')).length, 1200);
    assert.ok(
      visibilityWorkspace.tasks
        .filter((task) => task.id.startsWith('workspace_bulk_'))
        .every((task) => task.activity_log?.some((event) => event.event_type === 'NOTE_UPDATED')),
      'Group members must retain access to note history.'
    );
    const detailedTask = visibilityWorkspace.tasks.find((task) => task.id === 'workspace_created');
    assert.ok(detailedTask);
    assert.equal(detailedTask?.steps?.[0]?.title, 'Test step');
    assert.equal(detailedTask?.activity_log?.[0]?.summary, 'Test activity');
    const alertTasks = [
      { ...detailedTask, has_unread_alert: false, has_critical_alert: false },
      { ...detailedTask, id: 'other-task', has_unread_alert: true, has_critical_alert: true },
    ];
    const unchangedAlerts = [{ task_id: 'other-task', unread_cnt: 2, crit_cnt: 1 }];
    assert.strictEqual(updateTaskAlerts(alertTasks, unchangedAlerts), alertTasks);
    const updatedAlerts = updateTaskAlerts(alertTasks, [{ task_id: detailedTask.id, unread_cnt: 1, crit_cnt: 0 }]);
    assert.notStrictEqual(updatedAlerts, alertTasks);
    assert.equal(updatedAlerts[0].has_unread_alert, true);
    assert.equal(updatedAlerts[0].has_critical_alert, false);
    assert.equal(updatedAlerts[1].has_unread_alert, false);
    assert.equal(updatedAlerts[1].has_critical_alert, false);
    assert.deepEqual(alertTasks[1], { ...detailedTask, id: 'other-task', has_unread_alert: true, has_critical_alert: true });
    const partlyUpdated = updateTaskAlerts(alertTasks, [
      ...unchangedAlerts,
      { task_id: detailedTask.id, unread_cnt: 1, crit_cnt: 0 },
    ]);
    assert.strictEqual(partlyUpdated[1], alertTasks[1]);
    assert.notStrictEqual(partlyUpdated[0], alertTasks[0]);
    const dashboard = renderToStaticMarkup(createElement(MarketplaceAndTasksView, {
      tasks: [],
      groups: [],
      activeUser: visibilityWorkspace.activeUser,
      reducedMotion: false,
      blinkingEnabled: false,
      recentlyRewardedTaskIds: {},
      api: new ApiClient(),
      onSelectTask: () => {},
      onOpenTaskChat: () => {},
      onOpenCreator: () => {},
      onOpenProfile: () => {},
      onRefresh: async () => {},
      onToast: () => {},
    }));
    assert.match(dashboard, /<button[^>]*aria-expanded="false"[^>]*aria-controls="dashboard-details"/);
    assert.match(dashboard, /<div id="dashboard-details" hidden="">/);
    for (const label of ['Assigned by me', 'My Tasks', 'Needs Attention', 'Points Balance']) {
      assert.ok(dashboard.includes(label), `Dashboard details must retain ${label}.`);
    }
    assert.doesNotMatch(dashboard, /(?:Show|Hide) dashboard details/);
    const renderCard = (task: TaskDTO, dashboardSection?: 'assigned' | 'mine') => renderToStaticMarkup(createElement(HorizontalTaskBox, {
      task,
      dashboardSection,
      activeUser: visibilityWorkspace.activeUser,
      groups: [],
      api: new ApiClient(),
      maxPoints: 500,
      onSelectTask: () => {},
      onOpenTaskChat: () => {},
      onRefresh: async () => {},
      onToast: () => {},
    }));
    const individualCard = renderCard(detailedTask);
    assert.match(individualCard, /Alice Example/);
    const activeCreatorCard = renderCard({ ...detailedTask, status: 'IN_PROGRESS' });
    assert.doesNotMatch(activeCreatorCard, /Change .* status to Cancelled|>Cancelled<\/button>/);
    const cancellation = await request('/tasks/workspace_created/status', {
      method: 'PATCH', headers: { cookie: aliceCookie, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'CANCELLED' }),
    });
    assert.equal(cancellation.status, 410);
    assert.match((await cancellation.json() as { error: string }).error, /no longer supported/);
    assert.match(individualCard, />Message<\/span>/);
    assert.match(individualCard, />Points \/ Time<\/button>/);
    assert.match(individualCard, /aria-expanded="false"[^>]*>[\s\S]*?Notes/);
    assert.doesNotMatch(individualCard, />Individual<\/span>/);
    const groupCard = renderCard({ ...detailedTask, task_type: 'GROUP', group_id: 'group_id', group_name: 'Example Group' });
    assert.match(groupCard, /Alice Example/);
    assert.match(groupCard, /Example Group/);
    assert.doesNotMatch(groupCard, />Message<\/span>/);
    assert.doesNotMatch(groupCard, />Group<\/span>/);
    const fallbackCard = renderCard({ ...detailedTask, creator_name: undefined, group_id: 'group_id', group_name: null });
    assert.match(fallbackCard, />alice<\/span>/);
    assert.match(fallbackCard, />group_id<\/span>/);
    const assignedTask = { ...detailedTask, assignee_id: 'bob', assignee_name: 'Bob Example' };
    assert.match(renderCard(assignedTask, 'assigned'), />Bob Example<\/span>/);
    assert.match(renderCard(assignedTask, 'mine'), />Alice Example<\/span>/);
    assert.match(renderCard({ ...assignedTask, assignee_name: null }, 'assigned'), />bob<\/span>/);
    const assignedGroup = { ...assignedTask, task_type: 'GROUP' as const, group_id: 'group_id', group_name: 'Example Group' };
    assert.match(renderCard(assignedGroup, 'assigned'), />Example Group<\/span>/);
    assert.match(renderCard(assignedGroup, 'mine'), />Example Group<\/span>/);
    const receivedTask = { ...detailedTask, creator_id: 'bob', assignee_id: visibilityWorkspace.activeUser.id };
    for (const status of ['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'PAUSED', 'BLOCKED', 'REOPENED'] as const) {
      assert.match(renderCard({ ...receivedTask, status }, 'mine'), /Task Complete/);
    }
    assert.doesNotMatch(renderCard({ ...receivedTask, status: 'SUBMITTED' }, 'mine'), /Task Complete/);
    const deadline = new Date(Date.now() + 86_400_000).toISOString();
    const deadlineMarkup = renderToStaticMarkup(createElement(TaskDeadline, {
      task: { ...detailedTask, completion_deadline: deadline, status: 'ACCEPTED' },
    }));
    assert.ok(deadlineMarkup.includes(formatTaskDeadline(deadline)));
    assert.match(deadlineMarkup, /Days:.*Hours:.*Min:.*Sec/);
    const reviewMarkup = renderToStaticMarkup(createElement(TaskDeadline, {
      task: { ...detailedTask, completion_deadline: deadline, status: 'SUBMITTED' },
    }));
    assert.match(reviewMarkup, /Days:.*Hours:.*Min:.*Sec/);
    const overdueNow = Date.now();
    const overdueReview = getTaskDeadlineDisplay({
      ...detailedTask, completion_deadline: new Date(overdueNow - 60_000).toISOString(), status: 'SUBMITTED',
    }, overdueNow);
    assert.match(overdueReview.remaining || '', /Overdue.*Days:.*Hours:.*Min:.*Sec/);
    assert.equal(
      visibilityWorkspace.tasks.find((task) => task.id === 'workspace_path')?.transfer_path?.[0]?.to_user_id,
      'alice'
    );
    db.transaction(() => {
      db.prepare(`DELETE FROM task_steps WHERE id = 'workspace_step'`).run();
      db.prepare(`DELETE FROM task_activity_feed WHERE id = 'workspace_activity'`).run();
      db.prepare(`DELETE FROM task_transfer_path WHERE id = 'workspace_path_step'`).run();
      db.prepare(`DELETE FROM task_followers WHERE task_id = 'workspace_followed'`).run();
      db.prepare(`DELETE FROM tasks WHERE id LIKE 'workspace_%'`).run();
      db.prepare(`DELETE FROM group_members WHERE group_id = 'workspace_group_id'`).run();
      db.prepare(`DELETE FROM groups WHERE id = 'workspace_group_id'`).run();
    })();
    db.prepare(
      `INSERT INTO tasks (
         id, org_id, title, task_type, visibility, status, task_priority,
         creator_id, assignee_id, is_fixed_assignment, created_at, updated_at
       ) VALUES (?, ?, 'Cross-user transfer test', 'INDIVIDUAL', 'PRIVATE', 'ACCEPTED', 'MEDIUM',
         'alice', 'bob', 1, ?, ?)`
    ).run(transferTaskId, aliceOrg.org_id, transferCreatedAt, transferCreatedAt);
    const transferResponse = await request(`/tasks/${transferTaskId}/transfer`, {
      method: 'POST',
      headers: { cookie: bobCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ targetUserId: 'charlie', note: 'Handing this over for coverage.' }),
    });
    assert.equal(
      transferResponse.status,
      200,
      'The current holder must transfer directly without creator approval.'
    );
    const handoff = db.prepare(`SELECT status, assignee_id, pending_transfer_to_id FROM tasks WHERE id = ?`).get(transferTaskId);
    assert.deepEqual(handoff, { status: 'IN_PROGRESS', assignee_id: 'charlie', pending_transfer_to_id: null });
    assert.equal((await request(`/tasks/${transferTaskId}/accept`, {
      method: 'POST', headers: { cookie: charlieCookie, 'content-type': 'application/json' }, body: '{}',
    })).status, 410);
    const nextTransfer = await request(`/tasks/${transferTaskId}/transfer`, {
      method: 'POST', headers: { cookie: charlieCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ targetUserId: 'dana', note: 'Passing to the next holder.' }),
    });
    assert.equal(nextTransfer.status, 200);
    assert.deepEqual(db.prepare(`SELECT action_type, from_user_id, to_user_id FROM task_transfer_path WHERE task_id = ? ORDER BY step_index`).all(transferTaskId), [
      { action_type: 'TRANSFER_ACCEPTED', from_user_id: 'bob', to_user_id: 'charlie' },
      { action_type: 'TRANSFER_ACCEPTED', from_user_id: 'charlie', to_user_id: 'dana' },
    ]);

    const getWorkspace = (cookie: string, spoofedUserId?: string) =>
      request('/workspace', {
        headers: {
          cookie,
          ...(spoofedUserId ? { 'x-user-id': spoofedUserId } : {}),
        },
      });

    const aliceWorkspace = await getWorkspace(aliceCookie, 'bob');
    const aliceData = (await aliceWorkspace.json()) as { activeUser: { id: string } };
    assert.equal(aliceData.activeUser.id, 'alice', 'A client-supplied user ID must not change session identity.');
    const restoredProfile = await request('/app-profile', { headers: { cookie: aliceCookie } });
    const restoredData = (await restoredProfile.json()) as {
      profile: { id: string } | null;
    };
    assert.equal(restoredData.profile?.id, 'alice', 'A valid browser session must restore after reload.');

    const bobWorkspace = await getWorkspace(bobCookie, 'alice');
    const bobData = (await bobWorkspace.json()) as { activeUser: { id: string } };
    assert.equal(bobData.activeUser.id, 'bob', 'Concurrent users must receive separate workspaces.');

    const secondAliceLogin = await request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'alice', password: 'a-secure-password' }),
    });
    assert.equal(secondAliceLogin.status, 200);
    const secondAliceCookie = cookieFrom(secondAliceLogin);
    assert.notEqual(aliceCookie, secondAliceCookie, 'Each login must rotate to a fresh session token.');

    const logoutAlice = await request('/auth/logout', {
      method: 'POST',
      headers: { cookie: aliceCookie },
    });
    assert.equal(logoutAlice.status, 200);
    assert.match(logoutAlice.headers.get('set-cookie') || '', /Max-Age=0/);
    assert.equal((await getWorkspace(aliceCookie)).status, 401, 'Logout must revoke only that session.');
    assert.equal((await getWorkspace(secondAliceCookie)).status, 200, 'Another login session must remain active.');
    assert.equal((await getWorkspace(bobCookie)).status, 200, 'Logging out Alice must not affect Bob.');

    const recovery = await request('/auth/recover', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' }),
    });
    assert.equal(recovery.status, 200);
    assert.ok(mailedRecoveryCode, 'Password reset must deliver a verification code to the registered email.');
    const recoveryConfirmation = await request('/auth/recover', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        code: mailedRecoveryCode,
        new_password: 'a-new-secure-password',
      }),
    });
    assert.equal(recoveryConfirmation.status, 200);
    assert.equal(
      (await getWorkspace(secondAliceCookie)).status,
      401,
      'Password reset must revoke all sessions for that account.'
    );
    assert.equal((await getWorkspace(bobCookie)).status, 200);

    const aliceRelogin = await request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'alice', password: 'a-new-secure-password' }),
    });
    assert.equal(aliceRelogin.status, 200, 'The changed password must authenticate successfully.');

    const activeAliceCookie = cookieFrom(aliceRelogin);
    db.prepare(`INSERT INTO groups (id, org_id, name, leader_id, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run('lifecycle_group', aliceOrg.org_id, 'Lifecycle group', 'alice', transferCreatedAt);
    for (const id of ['alice', 'bob', 'charlie', 'dana']) {
      db.prepare(`INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)`)
        .run('lifecycle_group', id, transferCreatedAt);
    }
    const groupRequest = (path: string, cookie: string, method: string, body: object) =>
      request(path, {
        method,
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const createGroupTask = async (title: string) => {
      const response = await groupRequest('/tasks', activeAliceCookie, 'POST', {
        title, task_type: 'GROUP', group_id: 'lifecycle_group',
        base_points: 100, completion_duration_minutes: 60,
      });
      assert.equal(response.status, 201);
      return (await response.json() as { id: string }).id;
    };
    const groupStatus = (id: string, cookie: string, status: string) =>
      groupRequest(`/tasks/${id}/status`, cookie, 'PATCH', { status });
    const review = (id: string, cookie: string, decision: string) =>
      groupRequest(`/tasks/${id}/submission-review`, cookie, 'POST', { decision });
    assert.equal((await groupRequest('/tasks', activeAliceCookie, 'POST', {
      title: 'Self assignment', task_type: 'INDIVIDUAL', assignee_id: 'alice',
    })).status, 400);
    const groupTask = await createGroupTask('Group lifecycle test');
    db.prepare(`INSERT INTO task_followers (task_id, user_id) VALUES (?, ?)`).run(groupTask, 'dana');
    assert.equal((await groupRequest(`/tasks/${groupTask}/accept`, bobCookie, 'POST', {})).status, 410);
    const activeGroup = db.prepare(`SELECT status, assignee_id, completion_deadline FROM tasks WHERE id = ?`)
      .get(groupTask) as { status: string; assignee_id: string | null; completion_deadline: string };
    assert.equal(activeGroup.status, 'IN_PROGRESS');
    assert.equal(activeGroup.assignee_id, null);
    assert.ok(Date.parse(activeGroup.completion_deadline) > Date.now());
    assert.equal((await groupStatus(groupTask, bobCookie, 'IN_PROGRESS')).status, 400);
    assert.equal((await groupRequest(`/tasks/${groupTask}/transfer`, bobCookie, 'POST', {
      targetUserId: 'dana', note: 'Group handoff',
    })).status, 403);
    assert.equal((await groupRequest(`/tasks/${groupTask}/reward`, activeAliceCookie, 'PATCH', { newPoints: 140 })).status, 200);
    const memberData = await (await getWorkspace(charlieCookie)).json() as {
      activeUser: UserProfile; tasks: TaskDTO[]; groups: GroupDTO[];
    };
    const memberTask = memberData.tasks.find((task) => task.id === groupTask);
    assert.ok(memberTask);
    const memberCard = renderToStaticMarkup(createElement(HorizontalTaskBox, {
      task: memberTask, activeUser: memberData.activeUser, groups: memberData.groups, api: new ApiClient(),
      maxPoints: 500, onSelectTask: () => {}, onOpenTaskChat: () => {}, onRefresh: async () => {}, onToast: () => {},
    }));
    assert.match(memberCard, /Task Complete/);
    assert.doesNotMatch(memberCard, />Start<\/button>|>Accept<\/button>|Transfer this task|>Message<\/span>/);
    const memberDashboard = renderToStaticMarkup(createElement(MarketplaceAndTasksView, {
      tasks: [memberTask], groups: memberData.groups, activeUser: memberData.activeUser,
      reducedMotion: false, blinkingEnabled: false, recentlyRewardedTaskIds: {}, api: new ApiClient(),
      onSelectTask: () => {}, onOpenTaskChat: () => {}, onOpenCreator: () => {}, onOpenProfile: () => {},
      onRefresh: async () => {}, onToast: () => {},
    }));
    const mySection = memberDashboard.slice(memberDashboard.indexOf('<hr'));
    assert.match(mySection, /Group lifecycle test/);
    assert.match(mySection, /Task Complete/);
    assert.ok(memberTask.group_name && mySection.includes(memberTask.group_name));
    const creatorDashboard = renderToStaticMarkup(createElement(MarketplaceAndTasksView, {
      tasks: [memberTask], groups: memberData.groups, activeUser: visibilityWorkspace.activeUser,
      reducedMotion: false, blinkingEnabled: false, recentlyRewardedTaskIds: {}, api: new ApiClient(),
      onSelectTask: () => {}, onOpenTaskChat: () => {}, onOpenCreator: () => {}, onOpenProfile: () => {},
      onRefresh: async () => {}, onToast: () => {},
    }));
    assert.match(creatorDashboard.slice(0, creatorDashboard.indexOf('<hr')), /Group lifecycle test/);
    assert.doesNotMatch(creatorDashboard.slice(creatorDashboard.indexOf('<hr')), /Group lifecycle test/);
    const noteResponse = await groupRequest('/notes', danaCookie, 'POST', {
      target_type: 'GROUP_TASK', target_id: groupTask, task_id: groupTask,
      note_type: 'GENERAL', visibility: 'SHARED', title: '', body: 'Group task note',
    });
    assert.equal(noteResponse.status, 201);
    const noteId = (await noteResponse.json() as { id: string }).id;
    const groupNotes = await (await request(`/notes?taskId=${groupTask}`, { headers: { cookie: charlieCookie } }))
      .json() as { notes: Array<{ id: string; author_name: string; body: string; is_read: boolean }> };
    const savedNote = groupNotes.notes.find((note) => note.id === noteId);
    assert.ok(savedNote);
    assert.equal(savedNote.author_name, 'Dana Example');
    assert.equal(savedNote.body, 'Group task note');
    assert.equal(savedNote.is_read, false);
    assert.equal((await groupRequest(`/notes/${noteId}/read`, charlieCookie, 'POST', {})).status, 200);
    const readNotes = await (await request(`/notes?taskId=${groupTask}`, { headers: { cookie: charlieCookie } }))
      .json() as { notes: Array<{ id: string; is_read: boolean }> };
    assert.equal(readNotes.notes.find((note) => note.id === noteId)?.is_read, true);
    const noteHistory = await (await request(`/activity-feed?taskId=${groupTask}`, { headers: { cookie: activeAliceCookie } }))
      .json() as { feed: Array<{ event_type: string; actor_name: string; details: { noteId?: string } }> };
    assert.ok(noteHistory.feed.some((event) => event.event_type === 'NOTE_CREATED' &&
      event.actor_name === 'Dana Example' && event.details.noteId === noteId));
    assert.ok(broadcasts.some((event) => event.event === 'notification:new' &&
      event.payload.eventType === 'NOTE_CREATED' && event.payload.taskId === groupTask &&
      event.userIds.includes('charlie')));
    const privateNoteResponse = await groupRequest('/notes', danaCookie, 'POST', {
      target_type: 'GROUP_TASK', target_id: groupTask, task_id: groupTask,
      note_type: 'PRIVATE', visibility: 'PRIVATE', title: '', body: 'Private task note',
    });
    assert.equal(privateNoteResponse.status, 201);
    const privateNoteId = (await privateNoteResponse.json() as { id: string }).id;
    const creatorNotes = await (await request(`/notes?taskId=${groupTask}`, { headers: { cookie: activeAliceCookie } }))
      .json() as { notes: Array<{ id: string }> };
    assert.ok(!creatorNotes.notes.some((note) => note.id === privateNoteId));
    const creatorFeed = await (await request(`/activity-feed?taskId=${groupTask}`, { headers: { cookie: activeAliceCookie } }))
      .json() as { feed: Array<{ details: { noteId?: string } }> };
    assert.ok(!creatorFeed.feed.some((event) => event.details.noteId === privateNoteId));
    const creatorTasksWithHistory = await (await request('/tasks', { headers: { cookie: activeAliceCookie } }))
      .json() as { tasks: TaskDTO[] };
    assert.ok(!creatorTasksWithHistory.tasks.find((task) => task.id === groupTask)?.activity_log
      ?.some((event) => event.details.noteId === privateNoteId));
    const batchReadPath = `/tasks/${groupTask}/notes/read`;
    assert.equal((await request(batchReadPath, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ noteIds: [noteId] }),
    })).status, 401);
    assert.equal((await groupRequest('/tasks/workspace_hidden/notes/read', activeAliceCookie, 'POST', { noteIds: [noteId] })).status, 404);
    assert.equal((await groupRequest(batchReadPath, activeAliceCookie, 'POST', { noteIds: [noteId, privateNoteId] })).status, 404);
    assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM task_note_acknowledgements WHERE note_id = ? AND user_id = 'alice'`)
      .get(noteId) as { count: number }).count, 0);
    assert.equal((await groupRequest(batchReadPath, charlieCookie, 'POST', { noteIds: [noteId, noteId] })).status, 400);
    assert.equal((await groupRequest(batchReadPath, danaCookie, 'POST', { noteIds: [privateNoteId] })).status, 200);
    assert.equal((await groupRequest(`/notes/${noteId}/ack`, charlieCookie, 'POST', {})).status, 200);
    const acknowledgement = db.prepare(`SELECT read_at, acknowledged_at FROM task_note_acknowledgements WHERE note_id = ? AND user_id = 'charlie'`)
      .get(noteId) as { read_at: string; acknowledged_at: string };
    assert.equal((await groupRequest(batchReadPath, charlieCookie, 'POST', { noteIds: [noteId] })).status, 200);
    assert.deepEqual(db.prepare(`SELECT read_at, acknowledged_at FROM task_note_acknowledgements WHERE note_id = ? AND user_id = 'charlie'`)
      .get(noteId), acknowledgement);

    const benchmarkNoteIds = Array.from({ length: 100 }, (_, index) => `batch_benchmark_note_${index}`);
    const insertNote = db.prepare(
      `INSERT INTO task_notes (id, org_id, target_type, target_id, task_id, author_id, note_type, visibility, title, body, created_at, updated_at)
       VALUES (?, ?, 'GROUP_TASK', ?, ?, 'dana', 'GENERAL', 'SHARED', 'Benchmark', 'Benchmark', ?, ?)`
    );
    db.transaction(() => {
      for (const id of benchmarkNoteIds) insertNote.run(id, aliceOrg.org_id, groupTask, groupTask, transferCreatedAt, transferCreatedAt);
    })();
    const singleResponses = await Promise.all(benchmarkNoteIds.map((id) =>
      groupRequest(`/notes/${id}/read`, charlieCookie, 'POST', {})
    ));
    assert.ok(singleResponses.every((response) => response.status === 200));
    db.prepare(
      `DELETE FROM task_note_acknowledgements WHERE user_id = ? AND note_id IN (SELECT value FROM json_each(?))`
    ).run('charlie', JSON.stringify(benchmarkNoteIds));
    assert.equal((await groupRequest(batchReadPath, charlieCookie, 'POST', { noteIds: benchmarkNoteIds })).status, 200);
    assert.equal((db.prepare(
      `SELECT COUNT(*) AS count FROM task_note_acknowledgements
       WHERE user_id = ? AND read_at IS NOT NULL AND note_id IN (SELECT value FROM json_each(?))`
    ).get('charlie', JSON.stringify(benchmarkNoteIds)) as { count: number }).count, benchmarkNoteIds.length);
    db.prepare(`UPDATE users SET points_balance = 1000 WHERE id = 'alice'`).run();
    const balanceBefore = (db.prepare(`SELECT points_balance FROM users WHERE id = 'charlie'`).get() as { points_balance: number }).points_balance;
    assert.equal((await groupStatus(groupTask, danaCookie, 'SUBMITTED')).status, 200);
    assert.equal((await review(groupTask, charlieCookie, 'ACCEPT')).status, 403);
    assert.equal((await review(groupTask, activeAliceCookie, 'ACCEPT')).status, 400);
    assert.equal((await groupRequest(`/tasks/${groupTask}/submission-review`, activeAliceCookie, 'POST', {
      decision: 'ACCEPT', rewards: [{ userId: 'charlie', points: 140 }],
    })).status, 200);
    assert.equal((db.prepare(`SELECT points_balance FROM users WHERE id = 'charlie'`).get() as { points_balance: number }).points_balance, balanceBefore + 140);
    assert.equal((db.prepare(`SELECT completed_by_id FROM tasks WHERE id = ?`).get(groupTask) as { completed_by_id: string }).completed_by_id, 'dana');
    assert.equal((await review(groupTask, activeAliceCookie, 'ACCEPT')).status, 409);
    const finishedTasks = await (await request('/tasks', { headers: { cookie: activeAliceCookie } })).json() as { tasks: TaskDTO[] };
    const finishedTask = finishedTasks.tasks.find((task) => task.id === groupTask);
    assert.ok(finishedTask);
    assert.ok(buildTaskTimeline(finishedTask).some((entry) => entry.label === 'Task Completed'));
    const timelineTime = '2026-01-01T00:00:00.000Z';
    const feedItem = (id: string, event_type: string): ActivityFeedItemDTO => ({
      id, event_type, org_id: 'org', task_id: groupTask, group_id: null, actor_id: null,
      priority: 'P3_NORMAL', summary: id, details: {}, visibility: 'SHARED', created_at: timelineTime,
    });
    const pathItem = (id: string, action_type: TaskTransferStepDTO['action_type'], created_at: string): TaskTransferStepDTO => ({
      id, task_id: groupTask, step_index: 0, action_type, from_user_id: 'alice', to_user_id: 'bob', created_at,
    });
    const timeline = buildTaskTimeline({
      ...finishedTask,
      activity_log: [feedItem('created', 'TASK_CREATED'), feedItem('accepted', 'TASK_ACCEPTED'), feedItem('completed', 'TASK_COMPLETED')],
      transfer_path: [
        pathItem('created', 'CREATED', timelineTime),
        pathItem('accept-near', 'ACCEPTED', '2026-01-01T00:00:02.499Z'),
        pathItem('accept-edge', 'ACCEPTED', '2026-01-01T00:00:02.500Z'),
        pathItem('complete-near', 'COMPLETED', timelineTime),
        pathItem('complete-invalid', 'COMPLETED', 'invalid'),
        pathItem('transfer', 'TRANSFER_ACCEPTED', timelineTime),
      ],
    });
    assert.deepEqual(new Set(timeline.map((entry) => entry.id)), new Set([
      'feed_created', 'feed_accepted', 'feed_completed', 'path_accept-edge', 'path_complete-invalid', 'path_transfer',
    ]));

    const transferTimeline = buildTaskTimeline({
      ...finishedTask,
      activity_log: [
        { ...feedItem('before-near', 'TASK_TRANSFERRED'), created_at: '2025-12-31T23:59:57.501Z' },
        { ...feedItem('before-edge', 'TASK_TRANSFERRED'), created_at: '2025-12-31T23:59:57.500Z' },
        { ...feedItem('after-near', 'TASK_TRANSFERRED'), created_at: '2026-01-01T00:00:02.499Z' },
        { ...feedItem('after-edge', 'TASK_TRANSFERRED'), created_at: '2026-01-01T00:00:02.500Z' },
        { ...feedItem('wrong-type', 'TASK_TRANSFERRED'), created_at: '2026-01-01T00:00:10.000Z' },
        { ...feedItem('accepted-near', 'TASK_TRANSFER_ACCEPTED'), created_at: '2026-01-01T00:00:07.501Z' },
        { ...feedItem('accepted-edge', 'TASK_TRANSFER_ACCEPTED'), created_at: '2026-01-01T00:00:12.500Z' },
        { ...feedItem('invalid', 'TASK_TRANSFERRED'), created_at: 'invalid' },
      ],
      transfer_path: [
        pathItem('accepted', 'TRANSFER_ACCEPTED', '2026-01-01T00:00:10.000Z'),
        pathItem('requested-invalid', 'TRANSFER_REQUESTED', 'invalid'),
        pathItem('requested', 'TRANSFER_REQUESTED', timelineTime),
      ],
    });
    assert.deepEqual(
      new Set(transferTimeline.filter((entry) => entry.id.startsWith('feed_')).map((entry) => entry.id)),
      new Set(['feed_before-edge', 'feed_after-edge', 'feed_wrong-type', 'feed_accepted-edge', 'feed_invalid'])
    );

    const individual = await groupRequest('/tasks', activeAliceCookie, 'POST', {
      title: 'Individual review', task_type: 'INDIVIDUAL', assignee_id: 'bob', base_points: 30,
    });
    assert.equal(individual.status, 201);
    const individualId = (await individual.json() as { id: string }).id;
    const directMessage = { scope_type: 'INDIVIDUAL', recipient_id: 'alice', body: 'Task discussion' };
    assert.equal((await groupRequest('/messages', bobCookie, 'POST', directMessage)).status, 403);
    db.prepare(`INSERT INTO user_connections (id, org_id, requester_id, target_id, status, created_at, updated_at)
       VALUES ('lifecycle_connection', ?, 'alice', 'bob', 'ACCEPTED', ?, ?)`)
      .run(aliceOrg.org_id, transferCreatedAt, transferCreatedAt);
    assert.equal((await groupRequest('/messages', bobCookie, 'POST', directMessage)).status, 201);
    assert.equal((await groupStatus(individualId, bobCookie, 'SUBMITTED')).status, 200);
    assert.equal((await review(individualId, activeAliceCookie, 'ACCEPT')).status, 200);

  } finally {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    db.close();
    globalThis.fetch = originalFetch;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousResendApiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousResendApiKey;
    if (previousResendFromEmail === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = previousResendFromEmail;
  }
}
