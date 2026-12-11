// Sending texts from the owner's own iPhone, so they come from her real number.
//
// Apple lets no program send a text for you, but its Shortcuts app can, once the person has run it.
// So the iPhone runs a Shoutfetti shortcut that asks this app what to send, sends each one itself, and
// says how it went. The shortcut also runs whenever a text arrives, to pass on replies and STOPs.
//
// Every rule is still checked here, again at the moment a text is handed over (the sender does that).
// What happens after a text is with the phone is not seen: a text the phone never reports on is
// marked "unknown" and is never sent again.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import type { PhoneStatus } from '../../shared/texting.ts';
import { audit, type DB } from '../db.ts';
import { normalizePhone } from '../normalize.ts';
import { keywordOf } from './keywords.ts';
import { noteRun, wakeStatus } from './phone-wake.ts';
import { checkRunHealth } from './sender.ts';
import { read, write } from './settings.ts';
import type { IncomingText, TextingContext } from './sender.ts';

/** Texts the phone takes in one go. A shortcut that is stopped part way loses only these. Run it again for more. */
export const HANDOUT_MAX = 30;
/** A text the phone took and never reported on is treated as maybe sent. */
export const REPORT_WITHIN_MS = 30 * 60 * 1000;
/** The phone is slower and more careful than Twilio: never closer than this. */
export const MIN_SECONDS_BETWEEN = 5;

export interface Handout {
  id: number;
  to: string;
  body: string;
  /** Where the phone fetches the picture to attach, with its key. Not a link in the message. */
  picture?: string;
}

interface Saved {
  keyHash: string;
  pairedAt: number;
  lastSeen: number;
  heardAt: number;
  /** Which keywords the phone's message automations have passed on (lower case): the proof each one is set up. */
  heardWords?: string[];
}

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const saved = (db: DB) => read<Saved | null>(db, 'phone', null);

/** Makes a new key for the phone, replacing any old one. The key is shown once and never stored. */
export function pairPhone(db: DB, actor: string): string {
  const key = `sfp_${randomBytes(24).toString('base64url')}`;
  write(db, 'phone', { keyHash: hash(key), pairedAt: Date.now(), lastSeen: 0, heardAt: 0 } satisfies Saved);
  audit(db, actor, 'phone.pair');
  return key;
}

/** The fingerprint of the phone's key, which the Cloudflare Worker uses to know the phone. The key itself is never kept. */
export const phoneKeyHash = (db: DB): string | null => saved(db)?.keyHash ?? null;

export function unpairPhone(db: DB, actor: string): void {
  db.prepare("DELETE FROM texting WHERE key = 'phone'").run();
  audit(db, actor, 'phone.unpair');
}

/** True for the key made by pairPhone. Constant-time, so the key cannot be guessed from timing. */
export function validKey(db: DB, key: string): boolean {
  const found = saved(db);
  if (!found || !/^sfp_[A-Za-z0-9_-]{20,}$/.test(key)) return false;
  const a = Buffer.from(hash(key), 'hex');
  const b = Buffer.from(found.keyHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

const touch = (db: DB, field: 'lastSeen' | 'heardAt', at: number) => {
  const found = saved(db);
  if (found) write(db, 'phone', { ...found, [field]: at });
};

export function phoneStatus(db: DB, address: string): PhoneStatus {
  const found = saved(db);
  const count = (status: string) =>
    Number(db.prepare("SELECT count(*) AS n FROM outbox WHERE status = ? AND (kind != 'campaign' OR run_id IN (SELECT id FROM runs WHERE state IN ('scheduled','sending')))").get(status)!.n);
  return {
    paired: Boolean(found), lastSeen: found?.lastSeen ?? 0, heardAt: found?.heardAt ?? 0, heardWords: found?.heardWords ?? [],
    waiting: count('queued'), withPhone: count('sending'), address, wake: wakeStatus(db),
  };
}

/** What still stands between the owner and sending from the phone. */
export function phoneBlockers(db: DB, address: string): string[] {
  const found = saved(db);
  const out: string[] = [];
  if (!found) out.push(msg('Connect your iPhone.'));
  else if (!found.lastSeen) out.push(msg('Run the Shoutfetti shortcut on your iPhone once, so Shoutfetti knows it can reach it.'));
  else if (!found.heardAt) out.push(msg('Have someone text your number the word HELP, and check it shows in the Inbox here. That proves replies and STOPs will reach Shoutfetti.'));
  if (!address.startsWith('https://')) out.push(msg('Set up the public https address (your tunnel) so your iPhone can reach Shoutfetti.'));
  return out;
}

/** A phone that has gone quiet stops being trusted to catch STOPs. */
export const LISTENING_STALE_MS = 3 * 24 * 3600 * 1000;

/** Marks what the phone was given and never reported on, so it is never sent twice. */
export function expireHandouts(db: DB, now: number): void {
  const stale = db.prepare("SELECT id, run_id FROM outbox WHERE status = 'sending' AND attempted_at < ?").all(now - REPORT_WITHIN_MS);
  for (const row of stale) {
    db.prepare("UPDATE outbox SET status = 'unknown', reason = ? WHERE id = ?")
      .run(msg('Your iPhone took this and never said whether it was sent. It may or may not have been.'), row.id as number);
    if (row.run_id) {
      db.prepare("UPDATE runs SET state = 'paused', note = ? WHERE id = ? AND state IN ('scheduled','sending')")
        .run(msg('Paused: your iPhone did not say how a text went. Check it before continuing.'), row.run_id as number);
    }
  }
  if (stale.length) audit(db, 'phone', 'phone.unreported', `${stale.length} text(s)`);
}

export interface Report {
  id: number;
  ok: boolean;
  error?: string;
}

/** What the phone says about texts it took. Anything it was not given is ignored. */
export function applyReports(db: DB, reports: unknown): number {
  if (!Array.isArray(reports)) return 0;
  let applied = 0;
  for (const raw of reports.slice(0, 100)) {
    const id = Number((raw as Report)?.id);
    if (!Number.isInteger(id)) continue;
    const row = db.prepare("SELECT run_id FROM outbox WHERE id = ? AND status = 'sending'").get(id);
    if (!row) continue;
    const ok = (raw as Report).ok === true;
    const why = String((raw as Report).error ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 200);
    db.prepare('UPDATE outbox SET status = ?, sid = ?, reason = ? WHERE id = ?')
      .run(ok ? 'sent' : 'failed', ok ? `phone-${id}` : null, ok ? '' : why || msg('Your iPhone could not send it.'), id);
    if (row.run_id) checkRunHealth(db, Number(row.run_id));
    applied++;
  }
  return applied;
}

/** A reply or STOP the phone heard. Handled exactly like one from Twilio. */
export async function hearReply(ctx: TextingContext, input: { from?: unknown; body?: unknown; replied?: unknown }): Promise<boolean> {
  const from = normalizePhone(String(input.from ?? ''));
  const body = String(input.body ?? '').slice(0, 2000);
  // iMessages from an Apple ID email address cannot be matched to a customer's number, and a reply
  // with no sender proves nothing: only a real number counts as the phone hearing a reply.
  if (!from || !body) return false;
  // Sending to your own number (a test) makes Messages show the text as one that arrived, and the shortcut passes it on. It is
  // our own words coming back, not a reply: it is not shown in the inbox, and it is not proof that replies are heard.
  const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
  const mine = squash(body);
  const echoed = ctx.db.prepare("SELECT body FROM outbox WHERE to_phone = ? AND attempted_at > ? AND status IN ('sending','sent','unknown')")
    .all(from, ctx.clock() - 15 * 60_000).some((row) => mine === squash(String(row.body)) || mine.startsWith(squash(String(row.body))));
  if (echoed) return false;
  touch(ctx.db, 'heardAt', ctx.clock());
  const word = keywordOf(body);
  const now = saved(ctx.db);
  if (word && now && !(now.heardWords ?? []).includes(word)) write(ctx.db, 'phone', { ...now, heardWords: [...(now.heardWords ?? []), word] });
  // The iPhone's message automations fire on any text that merely contains a word like YES or STOP, so a friend's "yes, see you at
  // five" arrives here too. A message from someone who is not a customer, and is not a keyword on its own, is none of Shoutfetti's
  // business: it is not stored, shown or forwarded. (It still proves the automation reaches Shoutfetti, which is counted above.)
  const known = ctx.db.prepare(
    `SELECT 1 FROM contacts WHERE workspace_id = ${ctx.db.workspace} AND phone = ? UNION SELECT 1 FROM suppressions WHERE workspace_id = ${ctx.db.workspace} AND channel = 'sms' AND address = ?
     UNION SELECT 1 FROM outbox WHERE to_phone = ? LIMIT 1`,
  ).get(from, from, from);
  if (!known && !keywordOf(body)) return true;
  const at = ctx.clock();
  const message: IncomingText = {
    sid: `phone-${hash(`${from}|${body}|${Math.floor(at / 60_000)}`).slice(0, 24)}`, from, body, at, pictures: 0,
    ...(input.replied === 'stop' || input.replied === 'help' ? { workerReplied: input.replied } : {}),
  };
  await ctx.receive(ctx, message);
  return true;
}

export const markSeen = (db: DB, at: number) => {
  touch(db, 'lastSeen', at);
  noteRun(db, at);
};
