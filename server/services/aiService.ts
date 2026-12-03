import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import Database from 'better-sqlite3';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function gatherUserOperationalSnapshot(db: Database.Database, userId: string, orgId: string) {
  const user = db.prepare('SELECT id, name, role, points_balance, skills_json FROM users WHERE id = ? AND org_id = ?').get(userId, orgId);

  const myTasks = db
    .prepare(
      `SELECT id, title, task_type, status, task_priority, current_points, base_points, completion_deadline, acceptance_deadline, creator_id, assignee_id
       FROM tasks
       WHERE org_id = ?
         AND (assignee_id = ? OR creator_id = ? OR verifier_id = ? OR approver_id = ? OR pending_transfer_to_id = ?)
       ORDER BY current_points DESC`
    )
    .all(orgId, userId, userId, userId, userId, userId);

  const unreadNotifications = db
    .prepare(
      `SELECT n.id, n.event_type, n.category, n.priority, n.title, n.body, n.task_id, n.created_at, nr.is_read, nr.is_acknowledged
       FROM notification_recipients nr
       JOIN notifications n ON n.id = nr.notification_id
       WHERE nr.user_id = ? AND nr.org_id = ? AND nr.is_archived = 0
       ORDER BY n.created_at DESC LIMIT 30`
    )
    .all(userId, orgId);

  const unreadNotes = db
    .prepare(
      `SELECT tn.id, tn.title, tn.body, tn.note_type, tn.task_id, tn.requires_ack, u.name AS author_name, tn.created_at
       FROM task_notes tn
       JOIN users u ON u.id = tn.author_id
       LEFT JOIN task_note_acknowledgements tna ON tna.note_id = tn.id AND tna.user_id = ?
       LEFT JOIN tasks t ON t.id = tn.task_id
       WHERE tn.org_id = ?
         AND (tn.visibility = 'SHARED' OR tn.author_id = ? OR tn.assigned_to_id = ?)
         AND (t.id IS NULL OR t.visibility != 'PRIVATE' OR t.creator_id = ? OR t.assignee_id = ? OR t.verifier_id = ? OR t.approver_id = ?)
         AND tna.read_at IS NULL
       ORDER BY tn.created_at DESC LIMIT 20`
    )
    .all(userId, orgId, userId, userId, userId, userId, userId, userId);

  const rewardChangesToday = db
    .prepare(
      `SELECT taf.summary, taf.details_json, taf.created_at, u.name AS actor_name, t.title AS task_title
       FROM task_activity_feed taf
       LEFT JOIN users u ON u.id = taf.actor_id
       LEFT JOIN tasks t ON t.id = taf.task_id
       WHERE taf.org_id = ?
         AND taf.event_type IN ('POINTS_INCREASED','POINTS_DECREASED','BONUS_ADDED','PENALTY_APPLIED','POINTS_CREDITED')
         AND datetime(taf.created_at) >= datetime('now', '-24 hours')
       ORDER BY taf.created_at DESC LIMIT 20`
    )
    .all(orgId);

  const groupApprovals = db
    .prepare(
      `SELECT t.id, t.title, t.status, t.current_points, g.name AS group_name
       FROM tasks t
       JOIN groups g ON g.id = t.group_id
       WHERE t.org_id = ? AND t.status = 'SUBMITTED'`
    )
    .all(orgId);

  return {
    now: new Date().toISOString(),
    user,
    tasks: myTasks,
    unreadNotifications,
    unreadNotes,
    rewardChangesToday,
    groupApprovals,
  };
}

export async function askNotificationIntelligence(
  db: Database.Database,
  userId: string,
  orgId: string,
  question: string
): Promise<{ answer: string; snapshotStats: Record<string, number> }> {
  const snapshot = gatherUserOperationalSnapshot(db, userId, orgId);
  const ai = getAiClient();

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `User question: "${question}"\n\nLive Authorized Application Data (JSON):\n${JSON.stringify(snapshot, null, 2)}`,
    config: {
      systemInstruction:
        'You are the GoForGrow Notification Intelligence Engine. Answer the user accurately and concisely using ONLY the supplied live application data. Highlight specific task titles, point values, deadlines, creators, and unread counts. Format with clean short bullet points and no speculation.',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  return {
    answer: response.text || 'No operational insights returned.',
    snapshotStats: {
      tasksCount: snapshot.tasks.length,
      notificationsCount: snapshot.unreadNotifications.length,
      unreadNotesCount: snapshot.unreadNotes.length,
      rewardChangesCount: snapshot.rewardChangesToday.length,
      groupApprovalsCount: snapshot.groupApprovals.length,
    },
  };
}

export async function summarizeNotificationsAndRecommendations(
  db: Database.Database,
  userId: string,
  orgId: string
): Promise<{
  dailySummary: string;
  topRecommendations: string[];
  followUpDraft: string;
  escalationAdvice: string;
}> {
  const snapshot = gatherUserOperationalSnapshot(db, userId, orgId);
  const ai = getAiClient();

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Analyze this operational snapshot and produce:
1. A crisp 2-sentence daily activity summary.
2. Up to 3 specific individual or group task recommendations with point values.
3. One ready-to-send polite follow-up message for a blocked, expiring, or pending task.
4. Concrete escalation or reward adjustment advice if any task is urgent/overdue.

Snapshot JSON:\n${JSON.stringify(snapshot)}`,
    config: {
      systemInstruction:
        'Return valid JSON with keys: dailySummary (string), topRecommendations (string[]), followUpDraft (string), escalationAdvice (string). Base every item strictly on the provided snapshot.',
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const parsed = JSON.parse(response.text || '{}') as {
    dailySummary?: string;
    topRecommendations?: string[];
    followUpDraft?: string;
    escalationAdvice?: string;
  };

  return {
    dailySummary: parsed.dailySummary || 'All systems monitored.',
    topRecommendations: Array.isArray(parsed.topRecommendations) ? parsed.topRecommendations : [],
    followUpDraft: parsed.followUpDraft || 'Checking in on current task status and blockers.',
    escalationAdvice: parsed.escalationAdvice || 'No immediate escalation needed.',
  };
}
