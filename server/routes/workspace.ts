import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { withAuth, respond, notFound } from './requestHandlers.ts';

export function registerWorkspaceRoutes(router: Router, context: ApiContext): void {
  const {
    db,
    loadBootstrapData,
    loadGroupsForUser,
    loadVisibleTasksForUser,
    loadNotificationsForUser,
    loadPreferencesForUser,
    loadWalletForUser,
    loadCashRewardRequestsForUser,
    loadConnectionsForUser,
    loadMessagesForUser,
  } = context;

  router.get('/bootstrap', (req, res) => {
    const activeUser = withAuth(db, req);
    if (!activeUser) return notFound(res, 'User not found');
    respond(res, loadBootstrapData(activeUser));
  });

  router.get('/workspace', (req, res) => {
    const activeUser = withAuth(db, req);
    if (!activeUser) return notFound(res, 'User not found');
    const tasks = loadVisibleTasksForUser(activeUser, req.query.includeActivity !== '0');
    const groups = loadGroupsForUser(activeUser);
    const notif = loadNotificationsForUser(activeUser);
    const boot = loadBootstrapData(activeUser, false);
    const preferences = loadPreferencesForUser(activeUser);
    const wallet = loadWalletForUser(activeUser);
    const cashRewardRequests = loadCashRewardRequestsForUser(activeUser);
    const connections = loadConnectionsForUser(activeUser);
    const messages = loadMessagesForUser(activeUser);
    res.json({
      activeUser: boot.activeUser,
      allUsers: boot.allUsers,
      counters: notif.counters || boot.counters,
      organization: boot.organization,
      tasks,
      groups,
      notifications: notif.notifications,
      preferences,
      balance: wallet.balance,
      ledger: wallet.ledger,
      cashRewardRequests,
      connections,
      messages,
    });
  });

  router.get('/workspace/alerts', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const notifications = loadNotificationsForUser(user);
    const taskAlerts = db.prepare(
      `SELECT n.task_id,
        COUNT(CASE WHEN nr.is_read = 0 AND nr.is_archived = 0 THEN 1 END) AS unread_cnt,
        COUNT(CASE WHEN nr.persistent_warning = 1 AND nr.is_acknowledged = 0 AND nr.is_archived = 0 THEN 1 END) AS crit_cnt
       FROM notification_recipients nr
       JOIN notifications n ON n.id = nr.notification_id
       WHERE nr.user_id = ? AND n.task_id IS NOT NULL
       GROUP BY n.task_id`
    ).all(user.id) as Array<{ task_id: string; unread_cnt: number; crit_cnt: number }>;
    res.json({
      notifications: notifications.notifications,
      counters: notifications.counters,
      groups: loadGroupsForUser(user),
      taskAlerts,
    });
  });
}


