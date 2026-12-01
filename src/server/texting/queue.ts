// Adding to the outbox. Nothing here sends; the sender decides at the moment of sending.
import type { DB } from '../db.ts';

export interface QueuedText {
  kind: 'confirm' | 'reply' | 'stop_reply' | 'forward' | 'test';
  to: string;
  body: string;
  contactId?: number | null;
  /** Public picture tokens. */
  attachments?: string[];
  topic?: string;
}

export function enqueue(db: DB, text: QueuedText, at: number): number {
  return Number(
    db.prepare(
      `INSERT INTO outbox (kind, contact_id, to_phone, body, attachments, status, queued_at, topic)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
    ).run(text.kind, text.contactId ?? null, text.to, text.body.slice(0, 1550), JSON.stringify(text.attachments ?? []), at, text.topic ?? '')
      .lastInsertRowid,
  );
}
