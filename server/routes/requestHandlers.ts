import { Response, Request, NextFunction } from 'express';
import Database from 'better-sqlite3';
import { hashSessionToken, readSessionToken } from '../auth/sessions.ts';

interface AuthenticatedUser {
  id: string;
  user_code: string;
  mobile_id: string;
  org_id: string;
  name: string;
  email: string;
  role: 'LEADER' | 'MEMBER' | 'VERIFIER';
  avatar_initials: string;
  points_balance: number;
  skills_json: string;
  created_at: string;
}

const requestUsers = new WeakMap<Request, AuthenticatedUser | null>();

// Consolidated authentication & context validation
export const withAuth = (db: Database.Database, req: Request): AuthenticatedUser | null => {
  if (requestUsers.has(req)) return requestUsers.get(req) ?? null;
  const token = readSessionToken(req.headers.cookie);
  const user = token
    ? db.prepare(
      `SELECT u.id, u.user_code, u.mobile_id, u.org_id, u.name, u.email, u.role, u.avatar_initials,
              u.points_balance, u.skills_json, u.created_at
       FROM app_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
    ).get(hashSessionToken(token), new Date().toISOString()) as AuthenticatedUser | undefined
    : undefined;
  const result = user ?? null;
  requestUsers.set(req, result);
  return result;
};

export const handleAsyncRoute = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    void Promise.resolve().then(() => fn(req, res)).catch(next);
  };

// Unified response formatter
export const respond = (res: Response, data?: unknown, status = 200) =>
  res.status(status).json(data ?? { ok: true });

// Batch error handler for common patterns
export const badRequest = (res: Response, msg = 'Bad request') => res.status(400).json({ error: msg });
export const notFound = (res: Response, msg = 'Not found') => res.status(404).json({ error: msg });
export const forbidden = (res: Response, msg = 'Forbidden') => res.status(403).json({ error: msg });
export const conflict = (res: Response, msg = 'Conflict') => res.status(409).json({ error: msg });

