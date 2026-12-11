// Repeating sends: a message that goes out again on its own, every month or week, or around a
// holiday or a date each year. The owner chose that these send without asking, so the care is in
// what happens around it: each time is a fresh, ordinary send that checks consent, the stop list
// and sending hours exactly as any other, a time that was missed is skipped rather than sent late
// (a sale may be over), it can be given an end date, and every time is written down.
import { type Rule, nextDue, parseRule, upcoming } from '../shared/schedule.ts';
import { msg } from '../shared/i18n/core.ts';
import { audit, type DB, now as isoNow } from './db.ts';
import { getCampaign, planSend, saveCampaign } from './campaigns.ts';
import { UserError } from './normalize.ts';
import { startSend } from './texting/campaign-send.ts';
import { textingSettings } from './texting/settings.ts';

/** A time that was missed by more than this is skipped, not sent: an offer may have ended. */
export const LATE_AFTER_MS = 36 * 3600 * 1000;
const UPCOMING_SHOWN = 6;

export interface ScheduleRun {
  at: number;
  dueAt: number;
  state: 'sending' | 'sent' | 'skipped';
  note: string;
  queued: number;
}

export interface Schedule {
  id: number;
  campaignId: number;
  campaignName: string;
  channel: 'sms' | 'email';
  name: string;
  rule: Rule;
  birthdays: '' | 'this' | 'next';
  endsAt: number;
  enabled: boolean;
  nextAt: number;
  upcoming: number[];
  history: ScheduleRun[];
}

type Row = Record<string, any>;

/** The business's own time zone: the first one chosen for sending hours. */
export const zoneOf = (db: DB): string => textingSettings(db).timeZones[0] ?? 'America/New_York';

function toSchedule(db: DB, r: Row): Schedule {
  const rule = JSON.parse(String(r.rule)) as Rule;
  const campaign = db.prepare(`SELECT name, channel FROM campaigns WHERE workspace_id = ${db.workspace} AND id = ?`).get(r.campaign_id);
  const history = db.prepare('SELECT due_at, at, state, note, queued FROM schedule_runs WHERE schedule_id = ? ORDER BY due_at DESC LIMIT 5').all(r.id)
    .map((h) => ({ dueAt: Number(h.due_at), at: Number(h.at), state: h.state as ScheduleRun['state'], note: String(h.note), queued: Number(h.queued) }));
  const enabled = Boolean(r.enabled);
  const ends = Number(r.ends_at) || Infinity;
  return {
    id: Number(r.id), campaignId: Number(r.campaign_id), campaignName: String(campaign?.name ?? ''), channel: campaign?.channel === 'email' ? 'email' : 'sms',
    name: String(r.name), rule, birthdays: (r.birthdays || '') as Schedule['birthdays'], endsAt: Number(r.ends_at), enabled, nextAt: Number(r.next_at),
    upcoming: enabled ? [Number(r.next_at), ...upcoming(rule, Number(r.next_at), zoneOf(db), UPCOMING_SHOWN - 1, ends)].filter((t) => t <= ends).slice(0, UPCOMING_SHOWN) : [],
    history,
  };
}

export function listSchedules(db: DB, _at: number): Schedule[] {
  return db.prepare(`SELECT * FROM schedules WHERE workspace_id = ${db.workspace} ORDER BY enabled DESC, next_at, id`).all().map((r) => toSchedule(db, r));
}

export function getSchedule(db: DB, id: number, _at: number): Schedule {
  const row = db.prepare(`SELECT * FROM schedules WHERE id = ? AND workspace_id = ${db.workspace}`).get(id);
  if (!row) throw new UserError(msg('That repeating send no longer exists.'), 404);
  return toSchedule(db, row);
}

export interface ScheduleInput {
  campaignId?: unknown;
  name?: unknown;
  rule?: unknown;
  birthdays?: unknown;
  endsAt?: unknown;
  enabled?: unknown;
}

export function saveSchedule(db: DB, input: ScheduleInput, actor: string, at: number, id?: number): Schedule {
  const parsed = parseRule(input.rule);
  if ('error' in parsed) throw new UserError(parsed.error);
  const campaignId = Number(input.campaignId);
  const campaign = getCampaign(db, campaignId);
  const birthdays = input.birthdays === 'this' || input.birthdays === 'next' ? input.birthdays : '';
  const endsAt = Number(input.endsAt) || 0;
  if (endsAt && endsAt <= at) throw new UserError(msg('The end date must be in the future.'));
  const name = String(input.name ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || campaign.name;
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
  const next = nextDue(parsed.rule, at, zoneOf(db));
  const values = [campaignId, name, JSON.stringify(parsed.rule), birthdays, endsAt, enabled ? 1 : 0, next, isoNow()];
  let saved = id;
  if (saved) {
    getSchedule(db, saved, at);
    db.prepare(`UPDATE schedules SET campaign_id = ?, name = ?, rule = ?, birthdays = ?, ends_at = ?, enabled = ?, next_at = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(...values, saved);
  } else {
    saved = Number(db.prepare(`INSERT INTO schedules (workspace_id, campaign_id, name, rule, birthdays, ends_at, enabled, next_at, created_at, updated_at) VALUES (${db.workspace},?,?,?,?,?,?,?,?,?)`)
      .run(...values, isoNow()).lastInsertRowid);
  }
  audit(db, actor, id ? 'schedule.edit' : 'schedule.create', `id ${saved}`);
  return getSchedule(db, saved, at);
}

export function deleteSchedule(db: DB, id: number, actor: string, at: number): void {
  getSchedule(db, id, at);
  db.prepare(`DELETE FROM schedules WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  audit(db, actor, 'schedule.delete', `id ${id}`);
}

/** Leaves out the next time, once, and carries on after it. */
export function skipNext(db: DB, id: number, actor: string, at: number): Schedule {
  const s = getSchedule(db, id, at);
  db.prepare("INSERT OR IGNORE INTO schedule_runs (schedule_id, due_at, at, state, note) VALUES (?, ?, ?, 'skipped', ?)").run(id, s.nextAt, at, msg('Skipped by you.'));
  db.prepare(`UPDATE schedules SET next_at = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(nextDue(s.rule, s.nextAt, zoneOf(db)), isoNow(), id);
  audit(db, actor, 'schedule.skip', `id ${id}`);
  return getSchedule(db, id, at);
}

/**
 * The sign-up page promises customers a number of texts a month. Repeating texts can add up to more,
 * and the owner is not there to notice, so say so. Returns '' when they fit.
 */
export function frequencyWarning(db: DB): string {
  const limit = textingSettings(db).messagesPerMonth;
  let perMonth = 0;
  for (const r of db.prepare(`SELECT s.rule FROM schedules s JOIN campaigns c ON c.id = s.campaign_id AND c.workspace_id = s.workspace_id WHERE s.workspace_id = ${db.workspace} AND s.enabled = 1 AND c.channel = 'sms'`).all()) {
    const rule = JSON.parse(String(r.rule)) as Rule;
    perMonth += rule.kind === 'weekly' ? 4.35 : rule.kind === 'monthly' ? 1 : 1 / 12;
  }
  const count = Math.ceil(perMonth - 1e-9);
  return count > limit ? msg('Your repeating texts could go out about {count} times a month, more than the {limit} your sign-up page promises. Lower it, or change the promise under Inbox > Texting setup.', { count, limit }) : '';
}

const dayLabel = (at: number, zone: string) => new Date(at).toLocaleDateString('en-CA', { timeZone: zone });
const monthOf = (at: number, zone: string) => Number(new Date(at).toLocaleDateString('en-CA', { timeZone: zone, month: 'numeric' }));

/**
 * Sends whatever has come due. Each time is recorded before anything is sent, so a restart in the
 * middle can lose one occurrence but can never send one twice. Never throws.
 */
export function runDue(db: DB, at: number, actor = 'schedule'): number {
  let started = 0;
  const due = db.prepare(`SELECT * FROM schedules WHERE workspace_id = ${db.workspace} AND enabled = 1 AND next_at <= ? ORDER BY next_at, id LIMIT 10`).all(at);
  const zone = zoneOf(db);
  for (const row of due) {
    const id = Number(row.id);
    const dueAt = Number(row.next_at);
    const rule = JSON.parse(String(row.rule)) as Rule;
    const ends = Number(row.ends_at);
    try {
      const following = nextDue(rule, at, zone);
      const note = (state: 'skipped' | 'sending', why: string) =>
        db.prepare('INSERT OR IGNORE INTO schedule_runs (schedule_id, due_at, at, state, note) VALUES (?, ?, ?, ?, ?)').run(id, dueAt, at, state, why);
      if (ends && dueAt > ends) {
        note('skipped', msg('It has reached its end date.'));
        db.prepare(`UPDATE schedules SET enabled = 0, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(isoNow(), id);
        continue;
      }
      if (at - dueAt > LATE_AFTER_MS) {
        note('skipped', msg('It was due {when}, and Shoutfetti was not running, so it was skipped.', { when: dayLabel(dueAt, zone) }));
        db.prepare(`UPDATE schedules SET next_at = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(following, isoNow(), id);
        continue;
      }
      // Recorded first: if the app stops after this line, this time is skipped, never sent twice.
      const claimed = Number(note('sending', '').changes);
      db.prepare(`UPDATE schedules SET next_at = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(following, isoNow(), id);
      if (!claimed) continue;
      const settle = (state: 'sent' | 'skipped', why: string, runId: number | null = null, queued = 0) =>
        db.prepare('UPDATE schedule_runs SET state = ?, note = ?, run_id = ?, queued = ? WHERE schedule_id = ? AND due_at = ?').run(state, why, runId, queued, id, dueAt);
      try {
        const template = getCampaign(db, Number(row.campaign_id));
        const month = row.birthdays === 'this' ? monthOf(dueAt, zone) : row.birthdays === 'next' ? (monthOf(dueAt, zone) % 12) + 1 : template.audience.birthdayMonth;
        const copy = saveCampaign(db, { ...template, name: `${row.name} · ${dayLabel(dueAt, zone)}`, audience: { ...template.audience, birthdayMonth: month } }, actor);
        db.prepare(`UPDATE campaigns SET schedule_id = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(id, copy.id);
        const plan = planSend(db, copy.id, actor);
        const result = startSend(db, copy.id, plan.planId, {}, actor, at);
        settle('sent', '', result.runId, result.queued);
        audit(db, actor, 'schedule.sent', `schedule ${id}, run ${result.runId}, ${result.queued} queued`);
        started++;
      } catch (error) {
        // Not live, nobody to send to, a footer missing: whatever it is, it is written down and the next time still comes.
        settle('skipped', (error as Error).message);
        audit(db, actor, 'schedule.skipped', `schedule ${id}: ${(error as Error).message}`.slice(0, 300));
      }
    } catch (error) {
      console.error(`SCHEDULE ${id}: ${(error as Error).stack ?? String(error)}`);
    }
  }
  return started;
}
