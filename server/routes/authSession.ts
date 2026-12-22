import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import { clearSessionCookie, findSession, readSessionToken } from '../auth/sessions.ts';
import { withAuth } from './requestHandlers.ts';

export function registerAuthSessionRoutes(router: Router, context: ApiContext): void {
  const { db, toLoginProfile } = context;

  router.get('/app-profile', (req, res) => {
    const user = withAuth(db, req);
    const initialized = Boolean(
      db.prepare('SELECT 1 FROM users WHERE password_hash IS NOT NULL LIMIT 1').get()
    );
    return res.json({
      initialized,
      profile: user ? toLoginProfile(user) : null,
    });
  });

  router.post('/auth/logout', (req, res) => {
    const token = readSessionToken(req.headers.cookie);
    const session = findSession(db, token);
    if (session) {
      db.prepare('DELETE FROM app_sessions WHERE token_hash = ?').run(session.tokenHash);
    }
    clearSessionCookie(res);
    return res.json({
      ok: true,
      initialized: Boolean(db.prepare('SELECT 1 FROM users WHERE password_hash IS NOT NULL LIMIT 1').get()),
    });
  });
}

