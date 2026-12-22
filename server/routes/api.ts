import express from 'express';
import type Database from 'better-sqlite3';
import type { RealtimeBroadcaster } from '../engine/notificationEngine.ts';
import { createApiContext } from './apiContext.ts';
import { registerAppInfoRoutes } from './appInfo.ts';
import { registerPushRoutes } from './push.ts';
import { registerWorkspaceRoutes } from './workspace.ts';
import { registerAuthSessionRoutes } from './authSession.ts';
import { registerAuthAccountRoutes } from './authAccount.ts';
import { registerUsersRoutes } from './users.ts';
import { registerConnectionsRoutes } from './connections.ts';
import { registerGroupsRoutes } from './groups.ts';
import { registerTaskCreationRoutes } from './taskCreation.ts';
import { registerTaskTransferRoutes } from './taskTransfer.ts';
import { registerTaskModificationRoutes } from './taskModification.ts';
import { registerTaskEditRoutes } from './taskEdit.ts';
import { registerTaskRewardRoutes } from './taskReward.ts';
import { registerTaskStatusRoutes } from './taskStatus.ts';
import { registerTaskReviewRoutes } from './taskReview.ts';
import { registerTaskScheduleRoutes } from './taskSchedule.ts';
import { registerCollaborationRoutes } from './collaboration.ts';
import { registerMessagesRoutes } from './messages.ts';
import { registerNotificationsRoutes } from './notifications.ts';
import { registerSettingsRoutes } from './settings.ts';
import { registerRewardsRoutes } from './rewards.ts';
import { registerActivityRoutes } from './activity.ts';
import { registerEventsRoutes } from './events.ts';
import { registerAiRoutes } from './ai.ts';
import { withAuth, respond, forbidden } from './requestHandlers.ts';

export function createApiRouter(db: Database.Database, broadcaster?: RealtimeBroadcaster): express.Router {
  const router = express.Router();

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.get('origin');
      if (origin) {
        const forwardedProtocol = req.get('x-forwarded-proto')?.split(',')[0].trim();
        const protocol = forwardedProtocol || req.protocol;
        try {
          if (new URL(origin).origin !== new URL(`${protocol}://${req.get('host')}`).origin) {
            return forbidden(res, 'Request origin is not allowed.');
          }
        } catch {
          return forbidden(res, 'Request origin is not allowed.');
        }
      } else if (req.get('sec-fetch-site') === 'cross-site') {
        return forbidden(res, 'Cross-site requests are not allowed.');
      }
    }

    const publicRoute =
      (req.method === 'GET' &&
        ['/health', '/app-version', '/installer/windows', '/app-profile', '/users/check'].includes(req.path)) ||
      (req.method === 'POST' &&
        ['/app-profile', '/auth/login', '/auth/recover'].includes(req.path));
    if (publicRoute) return next();
    if (!withAuth(db, req)) {
      return res.status(401).json({ error: 'Sign in to continue.' });
    }
    return next();
  });

  router.get('/health', (_req, res) => {
    db.prepare('SELECT 1').get();
    return respond(res, { status: 'ok' });
  });

  const context = createApiContext(db, broadcaster);
  registerWorkspaceRoutes(router, context);
  registerAppInfoRoutes(router);
  registerAuthSessionRoutes(router, context);
  registerPushRoutes(router, db);
  registerAuthAccountRoutes(router, context);
  registerUsersRoutes(router, context);
  registerConnectionsRoutes(router, context);
  registerGroupsRoutes(router, context);
  registerTaskCreationRoutes(router, context);
  registerTaskTransferRoutes(router, context);
  registerTaskModificationRoutes(router, context);
  registerTaskEditRoutes(router, context);
  registerTaskRewardRoutes(router, context);
  registerTaskStatusRoutes(router, context);
  registerTaskReviewRoutes(router, context);
  registerTaskScheduleRoutes(router, context);
  registerCollaborationRoutes(router, context);
  registerMessagesRoutes(router, context);
  registerNotificationsRoutes(router, context);
  registerSettingsRoutes(router, context);
  registerRewardsRoutes(router, context);
  registerActivityRoutes(router, context);
  registerEventsRoutes(router, context);
  registerAiRoutes(router, context);

  return router;
}

