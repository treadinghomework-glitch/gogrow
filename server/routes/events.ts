import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { listRegisteredEvents, registerCustomNotificationEvent } from '../engine/eventRegistry.ts';
import { runBackgroundTick } from '../engine/scheduler.ts';
import { withAuth, respond, badRequest } from './requestHandlers.ts';

export function registerEventsRoutes(router: Router, context: ApiContext): void {
  const { db, broadcaster } = context;

  router.get('/events/registry', (_req, res) => {
    respond(res, { events: listRegisteredEvents(db) });
  });

  router.post('/events/register', (req, res) => {
    const user = withAuth(db, req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required to register custom notification events' });
    }
    const { event_type, category, title_template, body_template, default_priority, is_mandatory } = req.body;
    if (!event_type || !title_template || !body_template) {
      return badRequest(res, 'event_type, title_template, and body_template are required');
    }
    const def = registerCustomNotificationEvent(db, {
      event_type,
      category: category || 'SYSTEM_ALERTS',
      title_template,
      body_template,
      default_priority: default_priority || 'P3_NORMAL',
      is_mandatory: Boolean(is_mandatory),
    });
    respond(res, { event: def }, 201);
  });

  router.post('/worker/tick', (_req, res) => {
    const result = runBackgroundTick(db, broadcaster);
    respond(res, result);
  });
}

