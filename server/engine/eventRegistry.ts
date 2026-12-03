import Database from 'better-sqlite3';
import crypto from 'crypto';
import { PriorityLevel } from '../../src/shared/types.ts';

export interface EventDefinition {
  id: string;
  event_type: string;
  category: string;
  title_template: string;
  body_template: string;
  default_priority: PriorityLevel;
  is_mandatory: boolean;
  is_registered_custom: boolean;
}

export function getEventDefinition(db: Database.Database, eventType: string): EventDefinition | null {
  const row = db
    .prepare(
      `SELECT id, event_type, category, title_template, body_template, default_priority, is_mandatory, is_registered_custom
       FROM notification_events WHERE event_type = ?`
    )
    .get(eventType) as
    | {
        id: string;
        event_type: string;
        category: string;
        title_template: string;
        body_template: string;
        default_priority: PriorityLevel;
        is_mandatory: number;
        is_registered_custom: number;
      }
    | undefined;

  if (!row) return null;
  return {
    ...row,
    is_mandatory: row.is_mandatory === 1,
    is_registered_custom: row.is_registered_custom === 1,
  };
}

export function registerCustomNotificationEvent(
  db: Database.Database,
  params: {
    event_type: string;
    category: string;
    title_template: string;
    body_template: string;
    default_priority: PriorityLevel;
    is_mandatory?: boolean;
    schema_json?: Record<string, unknown>;
  }
): EventDefinition {
  const now = new Date().toISOString();
  const id = `evtdef_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO notification_events
     (id, event_type, category, title_template, body_template, default_priority, is_mandatory, is_registered_custom, schema_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(event_type) DO UPDATE SET
       category = excluded.category,
       title_template = excluded.title_template,
       body_template = excluded.body_template,
       default_priority = excluded.default_priority,
       is_mandatory = excluded.is_mandatory,
       schema_json = excluded.schema_json`
  ).run(
    id,
    params.event_type,
    params.category,
    params.title_template,
    params.body_template,
    params.default_priority,
    params.is_mandatory ? 1 : 0,
    JSON.stringify(params.schema_json ?? {}),
    now
  );

  for (const ch of ['IN_APP_WS', 'FCM_ANDROID', 'APNS_IOS', 'EMAIL']) {
    db.prepare(
      `INSERT OR REPLACE INTO notification_templates (id, event_type, channel, title_pattern, body_pattern, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      `tpl_${params.event_type.toLowerCase()}_${ch.toLowerCase()}`,
      params.event_type,
      ch,
      params.title_template,
      params.body_template,
      now
    );
  }

  return getEventDefinition(db, params.event_type)!;
}

export function listRegisteredEvents(db: Database.Database): EventDefinition[] {
  const rows = db
    .prepare(
      `SELECT id, event_type, category, title_template, body_template, default_priority, is_mandatory, is_registered_custom
       FROM notification_events ORDER BY is_registered_custom DESC, event_type ASC`
    )
    .all() as Array<{
    id: string;
    event_type: string;
    category: string;
    title_template: string;
    body_template: string;
    default_priority: PriorityLevel;
    is_mandatory: number;
    is_registered_custom: number;
  }>;
  return rows.map((r) => ({
    ...r,
    is_mandatory: r.is_mandatory === 1,
    is_registered_custom: r.is_registered_custom === 1,
  }));
}

export function interpolateTemplate(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const val = vars[key];
    return val === undefined || val === null ? '' : String(val);
  });
}
