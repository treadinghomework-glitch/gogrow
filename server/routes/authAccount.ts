import type { Router } from 'express';
import type { ApiContext } from './apiContext.ts';
import crypto from 'crypto';
import { clearSessionCookie, createSession, getSessionFromRequest, setSessionCookie } from '../auth/sessions.ts';
import { withAuth, respond, badRequest, notFound, handleAsyncRoute } from './requestHandlers.ts';

export function registerAuthAccountRoutes(router: Router, context: ApiContext): void {
  const { db, hashProfilePassword, verifyProfilePassword, toLoginProfile } = context;

  router.delete('/account', (req, res) => {
    const user = withAuth(db, req);
    if (!user) return notFound(res, 'Profile not found or signed out.');

    const password = String(req.body?.password || '');
    const confirmation = String(req.body?.confirmation || '');
    if (confirmation !== 'DELETE' || !password || password.length > 128) {
      return badRequest(res, 'Confirm deletion and enter your password.');
    }

    const account = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id) as
      | { password_hash: string | null }
      | undefined;
    if (!account || !verifyProfilePassword(password, account.password_hash)) {
      return res.status(401).json({ error: 'The password is incorrect.' });
    }

    const groupIds = (
      db.prepare('SELECT id FROM groups WHERE leader_id = ?').all(user.id) as Array<{ id: string }>
    ).map((group) => group.id);
    const groupClause = groupIds.length ? groupIds.map(() => '?').join(', ') : 'NULL';
    const taskIds = (
      db.prepare(
        `SELECT id FROM tasks
         WHERE creator_id = ? OR assignee_id = ? OR pending_transfer_from_id = ? OR pending_transfer_to_id = ?
            OR group_id IN (${groupClause})`
      ).all(user.id, user.id, user.id, user.id, ...groupIds) as Array<{ id: string }>
    ).map((task) => task.id);
    const taskClause = taskIds.length ? taskIds.map(() => '?').join(', ') : 'NULL';

    db.transaction(() => {
      db.prepare(
        `DELETE FROM notifications
         WHERE task_id IN (${taskClause})
            OR group_id IN (${groupClause})
            OR creator_id = ?
            OR system_event_id IN (
              SELECT id FROM system_events
              WHERE actor_id = ?
                 OR (entity_type = 'TASK' AND entity_id IN (${taskClause}))
                 OR (entity_type = 'GROUP' AND entity_id IN (${groupClause}))
            )
            OR id IN (
              SELECT recipient.notification_id
              FROM notification_recipients recipient
              WHERE recipient.user_id = ?
                AND NOT EXISTS (
                  SELECT 1 FROM notification_recipients other
                  WHERE other.notification_id = recipient.notification_id
                    AND other.user_id != recipient.user_id
                )
            )`
      ).run(
        ...taskIds,
        ...groupIds,
        user.id,
        user.id,
        ...taskIds,
        ...groupIds,
        user.id
      );
      db.prepare(
        `DELETE FROM system_events
         WHERE actor_id = ?
            OR (entity_type = 'TASK' AND entity_id IN (${taskClause}))
            OR (entity_type = 'GROUP' AND entity_id IN (${groupClause}))`
      ).run(user.id, ...taskIds, ...groupIds);

      db.prepare('DELETE FROM messages WHERE sender_id = ? OR recipient_id = ?').run(user.id, user.id);
      if (groupIds.length) {
        db.prepare(`DELETE FROM messages WHERE scope_type = 'GROUP' AND scope_id IN (${groupClause})`).run(...groupIds);
      }
      db.prepare('DELETE FROM cash_reward_requests WHERE requester_id = ? OR recipient_id = ?').run(user.id, user.id);
      db.prepare('DELETE FROM notification_delivery_logs WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM notification_read_receipts WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM notification_acknowledgements WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM notification_actions WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM notification_snoozes WHERE user_id = ?').run(user.id);

      db.prepare('DELETE FROM task_note_versions WHERE edited_by = ?').run(user.id);
      db.prepare('DELETE FROM task_note_acknowledgements WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM task_notes WHERE author_id = ?').run(user.id);
      db.prepare('UPDATE task_notes SET assigned_to_id = NULL WHERE assigned_to_id = ?').run(user.id);
      db.prepare('DELETE FROM task_comments WHERE author_id = ? OR recipient_id = ?').run(user.id, user.id);
      db.prepare('DELETE FROM task_modify_requests WHERE requester_id = ?').run(user.id);
      db.prepare(
        `UPDATE task_modify_requests
         SET proposed_assignee_id = CASE WHEN proposed_assignee_id = ? THEN NULL ELSE proposed_assignee_id END,
             responded_by = CASE WHEN responded_by = ? THEN NULL ELSE responded_by END`
      ).run(user.id, user.id);
      db.prepare(`UPDATE points_ledger SET task_id = NULL WHERE task_id IN (${taskClause}) AND user_id != ?`).run(
        ...taskIds,
        user.id
      );
      db.prepare('DELETE FROM points_ledger WHERE user_id = ?').run(user.id);
      db.prepare('UPDATE points_ledger SET actor_id = NULL WHERE actor_id = ?').run(user.id);
      db.prepare('UPDATE notification_priorities SET updated_by = NULL WHERE updated_by = ?').run(user.id);
      db.prepare('DELETE FROM task_activity_feed WHERE actor_id = ?').run(user.id);
      db.prepare(
        `UPDATE task_transfer_path
         SET from_user_id = CASE WHEN from_user_id = ? THEN NULL ELSE from_user_id END,
             to_user_id = CASE WHEN to_user_id = ? THEN NULL ELSE to_user_id END,
             note = CASE WHEN from_user_id = ? OR to_user_id = ? THEN 'Account deleted' ELSE note END
         WHERE from_user_id = ? OR to_user_id = ?`
      ).run(user.id, user.id, user.id, user.id, user.id, user.id);
      db.prepare(
        `UPDATE tasks
         SET assignee_id = CASE WHEN assignee_id = ? THEN NULL ELSE assignee_id END,
             pending_transfer_from_id = CASE WHEN pending_transfer_from_id = ? THEN NULL ELSE pending_transfer_from_id END,
             pending_transfer_to_id = CASE WHEN pending_transfer_to_id = ? THEN NULL ELSE pending_transfer_to_id END,
             completed_by_id = CASE WHEN completed_by_id = ? THEN NULL ELSE completed_by_id END,
             verifier_id = CASE WHEN verifier_id = ? THEN NULL ELSE verifier_id END,
             approver_id = CASE WHEN approver_id = ? THEN NULL ELSE approver_id END
         WHERE assignee_id = ? OR pending_transfer_from_id = ? OR pending_transfer_to_id = ?
            OR completed_by_id = ? OR verifier_id = ? OR approver_id = ?`
      ).run(user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id);
      db.prepare('UPDATE task_steps SET assignee_id = NULL WHERE assignee_id = ?').run(user.id);
      db.prepare('UPDATE task_subtasks SET assignee_id = NULL WHERE assignee_id = ?').run(user.id);
      db.prepare(`DELETE FROM tasks WHERE id IN (${taskClause})`).run(...taskIds);
      if (groupIds.length) {
        db.prepare(`DELETE FROM groups WHERE id IN (${groupClause})`).run(...groupIds);
      }
      db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    })();

    clearSessionCookie(res);
    return res.json({
      ok: true,
      initialized: Boolean(db.prepare('SELECT 1 FROM users WHERE password_hash IS NOT NULL LIMIT 1').get()),
    });
  });

  router.post('/auth/login', (req, res) => {
    const identifier = String(req.body?.identifier || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!identifier || !password || password.length > 128) {
      return badRequest(res, 'Enter your User ID, mobile number, or email and password.');
    }

    const attemptKey = crypto.createHash('sha256').update(identifier).digest('hex');
    const now = new Date();
    const windowMs = 15 * 60 * 1000;
    db.prepare('DELETE FROM failed_login_attempts WHERE window_started_at <= ?').run(
      new Date(now.getTime() - windowMs).toISOString()
    );
    const previousAttempts = db
      .prepare('SELECT attempts, window_started_at FROM failed_login_attempts WHERE attempt_key = ?')
      .get(attemptKey) as { attempts: number; window_started_at: string } | undefined;
    const inWindow =
      previousAttempts && Date.parse(previousAttempts.window_started_at) > now.getTime() - windowMs;
    if (inWindow && previousAttempts.attempts >= 5) {
      return res.status(429).json({ error: 'Too many sign-in attempts. Try again in 15 minutes.' });
    }

    const matches = db
      .prepare(
        `SELECT id, user_code, mobile_id, org_id, name, email, role, avatar_initials, points_balance, skills_json, password_hash
         FROM users
         WHERE LOWER(user_code) = ? OR LOWER(id) = ? OR LOWER(email) = ? OR LOWER(mobile_id) = ?
         LIMIT 2`
      )
      .all(identifier, identifier, identifier, identifier) as Array<{
      id: string;
      user_code: string | null;
      mobile_id: string;
      org_id: string;
      name: string;
      email: string;
      role: 'LEADER' | 'MEMBER' | 'VERIFIER';
      avatar_initials: string;
      points_balance: number;
      skills_json: string;
      password_hash: string | null;
    }>;
    if (matches.length !== 1 || !verifyProfilePassword(password, matches[0]?.password_hash || null)) {
      const windowStartedAt = inWindow ? previousAttempts.window_started_at : now.toISOString();
      const attempts = inWindow ? previousAttempts.attempts + 1 : 1;
      db.prepare(
        `INSERT INTO failed_login_attempts (attempt_key, attempts, window_started_at)
         VALUES (?, ?, ?)
         ON CONFLICT(attempt_key) DO UPDATE SET
           attempts = excluded.attempts,
           window_started_at = excluded.window_started_at`
      ).run(attemptKey, attempts, windowStartedAt);
      return res.status(401).json({ error: 'The login details are incorrect. Please try again or recover access.' });
    }

    const user = matches[0];
    db.prepare('DELETE FROM failed_login_attempts WHERE attempt_key = ?').run(attemptKey);
    const previousSession = getSessionFromRequest(db, req);
    if (previousSession) {
      db.prepare('DELETE FROM web_push_subscriptions WHERE session_hash = ?').run(previousSession.tokenHash);
    }
    setSessionCookie(res, createSession(db, user.id));
    return respond(res, { profile: toLoginProfile(user) });
  });

  router.post('/auth/recover', handleAsyncRoute(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.new_password || '');
    if (!email || email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return badRequest(res, 'Enter the registered email address.');
    }

    const emailApiKey = process.env.RESEND_API_KEY?.trim();
    const emailFrom = process.env.RESEND_FROM_EMAIL?.trim();
    if (!emailApiKey || !emailFrom) {
      return res.status(503).json({
        error: 'Secure password recovery is not configured. Contact the GoForGrow administrator.',
      });
    }

    if (!code) {
      const account = db
        .prepare('SELECT id, email FROM users WHERE LOWER(email) = ? LIMIT 1')
        .get(email) as { id: string; email: string } | undefined;
      const genericResponse = {
        ok: true,
        message: 'If that email belongs to an account, a verification code has been sent.',
      };
      if (!account) return respond(res, genericResponse);

      const now = new Date();
      const nowIso = now.toISOString();
      const resetWindowMs = 15 * 60 * 1000;
      const current = db
        .prepare(
          'SELECT request_count, window_started_at FROM password_reset_tokens WHERE user_id = ?'
        )
        .get(account.id) as { request_count: number; window_started_at: string } | undefined;
      const sameWindow =
        current && Date.parse(current.window_started_at) > now.getTime() - resetWindowMs;
      const requestCount = sameWindow ? current.request_count : 0;
      if (requestCount >= 3) return respond(res, genericResponse);

      const verificationCode = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
      const codeHash = crypto
        .createHmac('sha256', emailApiKey)
        .update(`${account.id}:${verificationCode}`)
        .digest('hex');
      const windowStartedAt = sameWindow ? current.window_started_at : nowIso;
      const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
      db.prepare(
        `INSERT INTO password_reset_tokens
           (user_id, code_hash, created_at, expires_at, attempts, request_count, window_started_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           code_hash = excluded.code_hash,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at,
           attempts = 0,
           request_count = excluded.request_count,
           window_started_at = excluded.window_started_at`
      ).run(account.id, codeHash, nowIso, expiresAt, requestCount + 1, windowStartedAt);

      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${emailApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: emailFrom,
            to: [account.email],
            subject: 'GoForGrow password reset code',
            text: `Your GoForGrow password reset code is ${verificationCode}. It expires in 15 minutes. If you did not request this, ignore this email.`,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          console.error(`Password recovery email provider returned HTTP ${response.status}.`);
          db.prepare(
            'UPDATE password_reset_tokens SET code_hash = NULL, expires_at = NULL WHERE user_id = ?'
          ).run(account.id);
          return res.status(503).json({ error: 'Unable to send a verification email right now. Try again later.' });
        }
      } catch (error) {
        console.error('Password recovery email delivery failed:', error);
        db.prepare(
          'UPDATE password_reset_tokens SET code_hash = NULL, expires_at = NULL WHERE user_id = ?'
        ).run(account.id);
        return res.status(503).json({ error: 'Unable to send a verification email right now. Try again later.' });
      }

      return respond(res, genericResponse);
    }

    if (!/^\d{6}$/.test(code) || newPassword.length < 8 || newPassword.length > 128) {
      return badRequest(res, 'A new password must be between 8 and 128 characters.');
    }

    const account = db
      .prepare('SELECT id, user_code FROM users WHERE LOWER(email) = ? LIMIT 1')
      .get(email) as { id: string; user_code: string | null } | undefined;
    const reset = account
      ? (db
          .prepare(
            'SELECT code_hash, expires_at, attempts FROM password_reset_tokens WHERE user_id = ?'
          )
          .get(account.id) as
          | { code_hash: string | null; expires_at: string | null; attempts: number }
          | undefined)
      : undefined;
    if (
      !account ||
      !reset?.code_hash ||
      !reset.expires_at ||
      Date.parse(reset.expires_at) <= Date.now() ||
      reset.attempts >= 5
    ) {
      return badRequest(res, 'The verification code is invalid or expired.');
    }

    const submittedHash = crypto
      .createHmac('sha256', emailApiKey)
      .update(`${account.id}:${code}`)
      .digest();
    const expectedHash = Buffer.from(reset.code_hash, 'hex');
    db.prepare('UPDATE password_reset_tokens SET attempts = attempts + 1 WHERE user_id = ?').run(account.id);
    if (submittedHash.length !== expectedHash.length || !crypto.timingSafeEqual(submittedHash, expectedHash)) {
      if (reset.attempts + 1 >= 5) {
        db.prepare(
          'UPDATE password_reset_tokens SET code_hash = NULL, expires_at = NULL WHERE user_id = ?'
        ).run(account.id);
      }
      return badRequest(res, 'The verification code is invalid or expired.');
    }

    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
        hashProfilePassword(newPassword),
        account.id
      );
      db.prepare('DELETE FROM app_sessions WHERE user_id = ?').run(account.id);
      db.prepare(
        'UPDATE password_reset_tokens SET code_hash = NULL, expires_at = NULL, attempts = 0 WHERE user_id = ?'
      ).run(account.id);
    })();

    return res.json({
      user_id: account.user_code || account.id,
      password_reset: true,
    });
  }));

  router.post('/app-profile', (req, res) => {
    const { name, user_id, mobile_id, email, password } = req.body as {
      name?: string;
      user_id?: string;
      mobile_id?: string;
      email?: string;
      password?: string;
      role?: 'LEADER' | 'MEMBER' | 'VERIFIER';
    };

    const cleanName = String(name || '').trim();
    const cleanUserId = String(user_id || '').trim().replace(/^@+/, '').toLowerCase();
    const cleanMobileId = String(mobile_id || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');

    if (!cleanName || cleanName.length < 2 || cleanName.length > 80) {
      return badRequest(res, 'Name must be between 2 and 80 characters.');
    }
    if (!/^[a-z0-9_-]{3,32}$/.test(cleanUserId)) {
      return res.status(400).json({
        error: 'User ID must be 3-32 characters using letters, numbers, underscore (_) or hyphen (-).',
      });
    }
    if (!cleanMobileId || cleanMobileId.length < 3 || cleanMobileId.length > 40) {
      return badRequest(res, 'Mobile ID must be between 3 and 40 characters.');
    }
    if (!cleanEmail || cleanEmail.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return badRequest(res, 'A valid Mail ID is required.');
    }
    if (cleanPassword.length < 8 || cleanPassword.length > 128) {
      return badRequest(res, 'Password must be between 8 and 128 characters.');
    }

    // Every profile holder has equal power across the software (task creators hold creator-specific controls)
    const validRole: 'MEMBER' = 'MEMBER';

    const takenUserId = db
      .prepare(`SELECT id FROM users WHERE LOWER(id) = ? OR LOWER(user_code) = ?`)
      .get(cleanUserId, cleanUserId) as { id: string } | undefined;

    if (takenUserId) {
      return res.status(409).json({
        error: `User ID "${cleanUserId}" is already taken. Please choose a different User ID.`,
      });
    }

    const takenEmail = db
      .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
      .get(cleanEmail) as { id: string } | undefined;

    if (takenEmail) {
      return res.status(409).json({
        error: `Mail ID "${cleanEmail}" is already registered. Please use a different Mail ID.`,
      });
    }

    const orgRow = db.prepare('SELECT id FROM organizations LIMIT 1').get() as
      | { id: string }
      | undefined;
    const orgId = orgRow?.id || 'org_alpha';

    const parts = cleanName.split(/\s+/).filter(Boolean);
    const initials =
      parts.length >= 2
        ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
        : cleanName.slice(0, 2).toUpperCase();

    const now = new Date().toISOString();

    let sessionToken = '';
    try {
      sessionToken = db.transaction(() => {
        db.prepare(
          `INSERT INTO users (id, user_code, mobile_id, org_id, name, email, password_hash, role, avatar_initials, points_balance, skills_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?)`
        ).run(
          cleanUserId,
          cleanUserId,
          cleanMobileId,
          orgId,
          cleanName,
          cleanEmail,
          hashProfilePassword(cleanPassword),
          validRole,
          initials,
          now
        );

        db.prepare(
          `INSERT INTO notification_preferences (user_id, org_id, updated_at) VALUES (?, ?, ?)`
        ).run(cleanUserId, orgId, now);

        db.prepare(
          `INSERT INTO user_unread_counters (user_id, org_id, total_unread, critical_unread, urgent_unread, unread_notes, updated_at)
           VALUES (?, ?, 0, 0, 0, 0, ?)`
        ).run(cleanUserId, orgId, now);

        db.prepare(
          `INSERT INTO notification_device_tokens (id, user_id, org_id, platform, token, device_label, is_active, is_online, last_seen_at, created_at)
           VALUES (?, ?, ?, 'ANDROID_FCM', ?, ?, 1, 1, ?, ?)`
        ).run(
          `tok_${cleanUserId}_mobile`,
          cleanUserId,
          orgId,
          `fcm-${cleanUserId}-${cleanMobileId}`,
          `${cleanName} (${cleanMobileId})`,
          now,
          now
        );

        return createSession(db, cleanUserId);
      })();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        return res.status(409).json({
          error: 'User ID or Mail ID is already taken.',
        });
      }
      throw err;
    }

    const previousSession = getSessionFromRequest(db, req);
    if (previousSession) {
      db.prepare('DELETE FROM web_push_subscriptions WHERE session_hash = ?').run(previousSession.tokenHash);
    }
    setSessionCookie(res, sessionToken);
    return res.status(201).json({
      initialized: true,
      profile: {
        id: cleanUserId,
        user_code: cleanUserId,
        mobile_id: cleanMobileId,
        org_id: orgId,
        name: cleanName,
        email: cleanEmail,
        role: validRole,
        avatar_initials: initials,
        points_balance: 0,
        skills: [],
      },
    });
  });
}

