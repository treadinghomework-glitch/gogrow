import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { askNotificationIntelligence, summarizeNotificationsAndRecommendations } from '../services/aiService.ts';
import { withAuth, respond, badRequest, notFound } from './requestHandlers.ts';

export function registerAiRoutes(router: Router, context: ApiContext): void {
  const { db } = context;

  router.post('/ai/ask', async (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    const { question } = req.body as { question: string };
    if (!question?.trim()) return badRequest(res, 'Question is required');
    try {
      const result = await askNotificationIntelligence(db, user.id, user.org_id, question.trim());
      respond(res, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI query failed';
      res.status(500).json({ error: msg });
    }
  });

  router.post('/ai/summarize', async (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'User not found');
    try {
      const result = await summarizeNotificationsAndRecommendations(db, user.id, user.org_id);
      respond(res, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI summary failed';
      res.status(500).json({ error: msg });
    }
  });
}

