import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type Database from 'better-sqlite3';

export const SESSION_COOKIE_NAME = 'goforgrow_session';
export const SESSION_MAX_AGE_SECONDS = 14 * 24 * 60 * 60;

export interface AuthenticatedSession {
  userId: string;
  tokenHash: string;
}

export function readSessionToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const prefix = `${SESSION_COOKIE_NAME}=`;
  const cookie = cookieHeader.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  if (!cookie) return null;
  const token = cookie.slice(prefix.length);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function findSession(db: Database.Database, token: string | null): AuthenticatedSession | null {
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const row = db
    .prepare('SELECT user_id FROM app_sessions WHERE token_hash = ? AND expires_at > ?')
    .get(tokenHash, new Date().toISOString()) as { user_id: string } | undefined;
  return row ? { userId: row.user_id, tokenHash } : null;
}

export function getSessionFromRequest(db: Database.Database, req: Request): AuthenticatedSession | null {
  return findSession(db, readSessionToken(req.headers.cookie));
}

export function isSessionHashValid(db: Database.Database, tokenHash: string): boolean {
  return Boolean(
    db
      .prepare('SELECT 1 FROM app_sessions WHERE token_hash = ? AND expires_at > ?')
      .get(tokenHash, new Date().toISOString())
  );
}

export function createSession(db: Database.Database, userId: string): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + SESSION_MAX_AGE_SECONDS * 1000);
  db.prepare('DELETE FROM app_sessions WHERE expires_at <= ?').run(createdAt.toISOString());
  db.prepare(
    'INSERT INTO app_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash, userId, createdAt.toISOString(), expiresAt.toISOString());
  return token;
}

export function setSessionCookie(res: Response, token: string): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`
  );
}

export function clearSessionCookie(res: Response): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`
  );
}
