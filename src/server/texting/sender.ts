// The only code that hands a message to Twilio. Every rule is checked again right before sending.
import type { FlyerDoc } from '../../shared/flyer.ts';
import { findLeftover } from '../../shared/template.ts';
import type { Config } from '../config.ts';
import { getContact, isSuppressed, optOut, suppress } from '../contacts.ts';
import { audit, type DB, transaction } from '../db.ts';
import { drawFlyer, prepareFlyer } from '../render.ts';
import { languageFor } from '../settings.ts';
import type { SecretBox } from '../secrets.ts';
import { fetchPublic, publicName, publish } from './public-media.ts';
import { expireHandouts, type Handout, MIN_SECONDS_BETWEEN } from './phone.ts';
import { credentials, read, telnyxCredentials, textingSettings, write } from './settings.ts';
import type { Carrier } from './carrier.ts';
import { Telnyx } from './telnyx.ts';
import { type RemoteMessage, Twilio, TwilioError } from './twilio.ts';
import { isOpen, nextOpen } from './window.ts';
import { msg } from '../../shared/i18n/core.ts';

/** A campaign delayed longer than this by an outage waits for the owner's say-so. */
export const MISSED_AFTER_MS = 60 * 60 * 1000;
export const RECHECK_MS = 10 * 60 * 1000;
/** Replies and confirmations are pointless, or confusing, if very late. */
const SHORT_LIVED_MS = 24 * 3600 * 1000;
const FIRST_LOOKBACK_MS = 30 * 24 * 3600 * 1000;
const OVERLAP_MS = 24 * 3600 * 1000;

export interface TextingContext {
  db: DB;
  config: Config;
  box: SecretBox;
  /** Handles one incoming message; wired up by the inbound module to avoid a circular import. */
  receive: (ctx: TextingContext, message: IncomingText) => Promise<void>;
  clock: () => number;
  /** With a Cloudflare Worker: puts a picture where Twilio can fetch it before the text is sent. */
  publishPicture?: (name: string, data: Uint8Array, type: string, keepDays?: number) => Promise<void>;
  /** Set by the sender: what an iPhone running the shortcut is given to send. */
  handOut?: (max: number, attachPictures?: boolean) => Promise<HandOut>;
}

/** What the shortcut is given: texts with words only, and texts that carry a picture to attach. */
export interface HandOut {
  texts: Handout[];
  pictures: Handout[];
  waitSeconds: number;
  reason: string;
}

export interface IncomingText {
  sid: string;
  from: string;
  body: string;
  at: number;
  pictures: number;
  mediaUrls?: string[];
  optOutType?: string;
  /** The Cloudflare Worker already answered this STOP or HELP while the computer was off, so it is not answered twice. */
  workerReplied?: 'stop' | 'help';
}

/** Real texting is on. Never true for a workspace whose policy keeps texting off, whatever its data says. */
export const isLive = (db: DB) => db.policy.texting && read(db, 'live', false);

/** The Twilio account, whichever carrier is in use. Only for setting up Twilio. */
export function twilioClient(ctx: TextingContext): Twilio | null {
  const found = credentials(ctx.db, ctx.box);
  return found && new Twilio(found, ctx.config.twilioApi);
}

/** Whoever carries the texts: Twilio or Telnyx. An iPhone is not a carrier and has no client. */
export function client(ctx: TextingContext): Carrier | null {
  const via = textingSettings(ctx.db).sendVia;
  if (via === 'phone') return null;
  if (via === 'telnyx') {
    const found = telnyxCredentials(ctx.db, ctx.box);
    return found && new Telnyx(found, ctx.config.telnyxApi);
  }
  const found = credentials(ctx.db, ctx.box);
  return found && new Twilio(found, ctx.config.twilioApi);
}

type Row = Record<string, any>;

const setStatus = (db: DB, id: number, status: string, reason = '') =>
  db.prepare('UPDATE outbox SET status = ?, reason = ? WHERE id = ?').run(status, reason, id);

export function holdRun(db: DB, runId: number, state: 'paused' | 'held', note: string): void {
  db.prepare("UPDATE runs SET state = ?, note = ? WHERE id = ? AND state IN ('scheduled','sending','paused','held')")
    .run(state, note, runId);
}

function finishRuns(db: DB): void {
  db.exec(`UPDATE runs SET state = 'done', note = '' WHERE kind = 'live' AND cloud = '' AND state IN ('scheduled','sending')
    AND NOT EXISTS (SELECT 1 FROM outbox WHERE run_id = runs.id AND status IN ('queued','sending'))`);
}

/** Pauses a campaign when many sends fail or many people opt out. */
export function checkRunHealth(db: DB, runId: number): void {
  const recent = db.prepare(
    `SELECT status FROM outbox WHERE run_id = ? AND status IN ('sent','delivered','undelivered','failed')
      ORDER BY attempted_at DESC, id DESC LIMIT 10`,
  ).all(runId);
  if (recent.filter((r) => r.status === 'failed' || r.status === 'undelivered').length >= 5) {
    holdRun(db, runId, 'paused', msg('Paused: many recent messages failed. Check why before continuing.'));
    return;
  }
  const counts = db.prepare(
    `SELECT count(*) AS sent,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM suppressions s WHERE s.workspace_id = ${db.workspace} AND s.channel = 'sms' AND s.address = o.to_phone)) AS left_list
     FROM outbox o WHERE run_id = ? AND status IN ('sent','delivered','undelivered')`,
  ).get(runId)!;
  const limit = Math.max(3, Math.ceil(Number(counts.sent) * 0.05));
  if (Number(counts.left_list) >= limit && !db.prepare('SELECT 1 FROM texting WHERE key = ?').get(`optouts-ok-${runId}`)) {
    holdRun(db, runId, 'paused', msg('Paused: {left_list} people opted out after this message.', { left_list: Number(counts.left_list) }));
    write(db, `optouts-ok-${runId}`, true);
  }
}

const DELIVERY_PROBLEMS: Record<number, string> = {
  30003: msg('The phone could not be reached'), 30005: msg('The number is unknown'), 30006: msg('A landline, or a carrier that cannot get texts'),
  30007: msg('Filtered as unwanted by Twilio or a carrier'), 21610: msg('They have opted out at Twilio'),
};

/** Applies what Twilio reports about a message, whether by webhook or by asking. */
export function applyDelivery(db: DB, sid: string, status: string, errorCode: number | null): void {
  const row = db.prepare('SELECT id, run_id, contact_id, to_phone, status FROM outbox WHERE sid = ?').get(sid);
  if (!row) return;
  const next = status === 'delivered' ? 'delivered'
    : status === 'undelivered' ? 'undelivered' : status === 'failed' ? 'failed' : null;
  // Reports can arrive out of order; a final one is never replaced by an earlier stage.
  if (next && row.status === 'sent') {
    const reason = errorCode ? msg('{value} (error {errorCode})', { value: DELIVERY_PROBLEMS[errorCode] ?? msg('Delivery problem'), errorCode: errorCode }) : '';
    setStatus(db, Number(row.id), next, reason);
  }
  if (errorCode === 21610) recordCarrierBlock(db, row.to_phone as string);
  if (errorCode === 30006 && row.contact_id) {
    db.prepare(`UPDATE contacts SET sms_status = 'undeliverable' WHERE workspace_id = ${db.workspace} AND id = ? AND sms_status = 'opted_in' AND phone = ?`)
      .run(row.contact_id as number, row.to_phone as string);
  }
  if (next && row.run_id) checkRunHealth(db, Number(row.run_id));
}

export function recordCarrierBlock(db: DB, phone: string): void {
  transaction(db, () => {
    suppress(db, 'sms', phone);
    for (const c of db.prepare(`SELECT id FROM contacts WHERE workspace_id = ${db.workspace} AND phone = ?`).all(phone)) {
      optOut(db, Number(c.id), 'sms', msg('Twilio reports they opted out (21610)'), 'twilio');
    }
  });
}

/** Why this message must not go out now, or ''. Shared with the hand-over to the Cloudflare Worker. */
export function blocker(db: DB, row: Row, now: number): string {
  if (!row.to_phone) return msg('There is no number to send this to');
  if (findLeftover(row.body)) return msg('Contains something that looks like a placeholder');
  const suppressed = isSuppressed(db, 'sms', row.to_phone);
  if (row.kind === 'campaign') {
    if (!row.contact_id) return msg('The contact was deleted');
    const c = getContact(db, row.contact_id);
    if (c.phone !== row.to_phone) return msg('Their phone number changed');
    if (suppressed || c.smsStatus === 'opted_out') return msg('Opted out');
    if (c.smsStatus !== 'opted_in') return msg('No longer opted in to texts');
    if (db.prepare(`SELECT 1 FROM contacts WHERE workspace_id = ${db.workspace} AND id = ? AND sms_hold != ''`).get(c.id)) {
      return msg('On hold: their message may be asking you to stop');
    }
    return '';
  }
  if (now - Number(row.queued_at) > SHORT_LIVED_MS) return msg('Too old to send');
  if (row.kind === 'stop_reply') return '';
  if (row.kind === 'confirm') {
    // Someone rejoining is still on the stop list until their YES. A STOP after this was queued wins.
    const since = db.prepare(`SELECT at FROM suppressions WHERE workspace_id = ${db.workspace} AND channel = 'sms' AND address = ?`).get(row.to_phone);
    return since && Date.parse(since.at as string) >= Number(row.queued_at) ? msg('Opted out') : '';
  }
  return suppressed ? msg('That number has opted out') : '';
}

/** The picture addresses for one message, drawing its flyer first. `keepDays` is for a send handed to the Worker well ahead of time. */
export async function pictureUrls(ctx: TextingContext, row: Row, run: Row | undefined, keepDays?: number): Promise<string[]> {
  const { db, config, clock } = ctx;
  let tokens: string[] = JSON.parse(row.attachments);
  if (run?.flyer_doc) {
    const doc = JSON.parse(run.flyer_doc) as FlyerDoc;
    const own = row.contact_id ? getContact(db, row.contact_id).language : '';
    const prepared = prepareFlyer(db, doc, JSON.parse(row.flyer_values), languageFor(db, own));
    if (prepared.problems.length) throw new Error(`Flyer: ${prepared.problems.map((p) => p.message).join('; ')}`);
    tokens = [publish(db, await drawFlyer(db, doc, prepared, 'mms'), 'image/jpeg', clock())];
  }
  const names = tokens.map((t) => publicName(db, t)).filter((n) => n !== null);
  // With a Cloudflare Worker, Twilio fetches pictures from there, so they go there first.
  if (ctx.publishPicture) {
    for (const name of names) {
      const found = fetchPublic(db, name, clock());
      if (found) await ctx.publishPicture(name, found.data, found.type, keepDays);
    }
  }
  return names.map((name) => `${config.publicOrigin}/m/${name}`);
}

export class Sender {
  ctx: TextingContext;
  #busy = false;
  #lastSend = 0;
  #attachPictures = false;
  #checkedAt = 0;

  constructor(ctx: TextingContext) {
    this.ctx = ctx;
    ctx.handOut = (max, attach) => this.handOut(max, attach);
    // Anything caught mid-send by a crash may already be with the carrier.
    ctx.db.exec(`UPDATE runs SET state = 'paused', note = 'Paused: Shoutfetti stopped in the middle of a send. Check it before continuing.'
      WHERE state IN ('scheduled','sending') AND id IN (SELECT run_id FROM outbox WHERE status = 'sending');
      UPDATE outbox SET status = 'unknown', reason = 'Shoutfetti stopped while sending this' WHERE status = 'sending';`);
  }

  /** Forces a fresh look for missed messages before anything else is sent. */
  recheck(): void {
    this.#checkedAt = 0;
  }

  /**
   * Reads recent incoming messages from Twilio and applies any that were missed, such as STOP
   * while this computer was off. Nothing is sent until this has succeeded recently.
   */
  async catchUp(twilio: Carrier): Promise<void> {
    const { db, clock } = this.ctx;
    const started = clock();
    const last = read<number | null>(db, 'checkedThrough', null);
    const since = last ? last - OVERLAP_MS : started - FIRST_LOOKBACK_MS;
    // Telnyx cannot list old messages: it blocks anyone who texted STOP, and retries what it could not deliver.
    const incoming = twilio.history
      ? (await twilio.list({ To: twilio.number }, since)).filter((m) => m.direction === 'inbound').sort((a, b) => a.at - b.at)
      : [];
    for (const m of incoming) {
      await this.ctx.receive(this.ctx, { sid: m.sid, from: m.from, body: m.body, at: m.at, pictures: m.pictures });
    }
    await this.#resolveUnknown(twilio);
    write(db, 'checkedThrough', started);
    this.#checkedAt = started;
  }

  /** Settles uncertain sends only when Twilio clearly has them. Otherwise a person decides. */
  async #resolveUnknown(twilio: Carrier): Promise<void> {
    const { db } = this.ctx;
    if (!twilio.history) return;
    const rows = db.prepare("SELECT id, to_phone, body, attempted_at, queued_at FROM outbox WHERE status = 'unknown' LIMIT 20").all();
    for (const row of rows) {
      const from = Number(row.attempted_at ?? row.queued_at) - 5 * 60 * 1000;
      const matches: RemoteMessage[] = (await twilio.list({ To: row.to_phone as string }, from)).filter(
        (m) => m.direction.startsWith('outbound') && m.body === row.body &&
          !db.prepare('SELECT 1 FROM outbox WHERE sid = ?').get(m.sid),
      );
      if (matches.length !== 1) continue;
      db.prepare("UPDATE outbox SET status = 'sent', sid = ?, reason = '' WHERE id = ?").run(matches[0]!.sid, row.id as number);
      applyDelivery(db, matches[0]!.sid, matches[0]!.status, matches[0]!.errorCode);
    }
  }

  /** Called every second or so. Sends at most one message. */
  async tick(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await this.#work();
    } finally {
      this.#busy = false;
    }
  }

  async #work(): Promise<void> {
    const { db, clock } = this.ctx;
    if (!isLive(db)) return;
    const now = clock();
    if (textingSettings(db).sendVia === 'phone') {
      // Nothing is pushed to an iPhone: it comes and asks. Here we only look after what it has taken.
      write(db, 'heartbeat', now);
      write(db, 'problem', '');
      expireHandouts(db, now);
      finishRuns(db);
      return;
    }
    let twilio: Carrier | null;
    try {
      twilio = client(this.ctx);
      if (!twilio) return;
      if (now - this.#checkedAt >= RECHECK_MS) await this.catchUp(twilio);
    } catch (error) {
      write(db, 'problem', msg('Nothing is being sent. {message}', { message: (error as Error).message }));
      this.#checkedAt = 0;
      return;
    }
    write(db, 'problem', '');
    this.#holdMissed(now);
    write(db, 'heartbeat', now);

    // A replaced setting or a restart in the meantime may have switched texting off.
    if (!isLive(db)) return;
    const settings = textingSettings(db);
    if (now - this.#lastSend < settings.secondsBetween * 1000) return;

    const reply = db.prepare(
      "SELECT * FROM outbox WHERE kind != 'campaign' AND status = 'queued' AND not_before <= ? ORDER BY id LIMIT 1",
    ).get(now);
    if (reply) {
      await this.#deliver(twilio, reply);
      return;
    }
    await this.#campaignStep(twilio, now);
    finishRuns(db);
  }

  #holdMissed(now: number): void {
    const heartbeat = read<number | null>(this.ctx.db, 'heartbeat', null);
    if (heartbeat !== null && now - heartbeat <= MISSED_AFTER_MS) return;
    this.ctx.db.prepare(
      `UPDATE runs SET state = 'held', note = 'Missed its time while Shoutfetti was off or offline. Send it now, or cancel.'
        WHERE kind = 'live' AND cloud = '' AND state IN ('scheduled','sending') AND next_at < ?`,
    ).run(now - MISSED_AFTER_MS);
  }

  /** 'again' means a text was settled without being sent, so the next one may be tried now. */
  async #campaignStep(twilio: Carrier | null, now: number, out?: Handout[]): Promise<'handed' | 'again' | 'idle'> {
    const { db } = this.ctx;
    const run = db.prepare(
      "SELECT * FROM runs WHERE kind = 'live' AND cloud = '' AND state IN ('scheduled','sending') AND next_at <= ? ORDER BY next_at, id LIMIT 1",
    ).get(now);
    if (!run) return 'idle';
    const settings = textingSettings(db);
    const later = (at: number, note: string) =>
      db.prepare('UPDATE runs SET next_at = ?, note = ? WHERE id = ?').run(at, note, run.id as number);
    if (!isOpen(settings, now)) {
      later(nextOpen(settings, now) ?? now + 3600 * 1000, msg('Waiting for sending hours.'));
      return 'idle';
    }
    const today = Number(db.prepare('SELECT count(*) AS n FROM outbox WHERE attempted_at > ?').get(now - 24 * 3600 * 1000)!.n);
    if (today >= settings.dailyCap) {
      later(now + 15 * 60 * 1000, msg('Waiting: today’s sending limit is reached.'));
      return 'idle';
    }
    const row = db.prepare("SELECT * FROM outbox WHERE run_id = ? AND status = 'queued' AND not_before <= ? ORDER BY id LIMIT 1")
      .get(run.id as number, now);
    if (!row) {
      later(now + 30_000, '');
      return 'idle';
    }
    db.prepare("UPDATE runs SET state = 'sending', note = '' WHERE id = ?").run(run.id as number);
    const attempted = await this.#deliver(twilio, row, run, out);
    if (!attempted) return 'again';
    const inWave = Number(run.wave_sent) + 1;
    const waveDone = Number(run.wave_size) > 0 && inWave >= Number(run.wave_size);
    db.prepare("UPDATE runs SET wave_sent = ?, next_at = ?, note = CASE WHEN state = 'sending' THEN ? ELSE note END WHERE id = ?")
      .run(waveDone ? 0 : inWave, waveDone ? this.ctx.clock() + Number(run.wave_gap_minutes) * 60_000 : this.ctx.clock(),
        waveDone ? msg('Waiting for the next wave.') : '', run.id as number);
    return 'handed';
  }

  /**
   * What an iPhone running the shortcut should send now: replies first, then the next campaign texts,
   * under the same hours, daily limit and waves as any send. Each is checked again as it is handed over.
   * Texts that must wait for the next wave or sending hours simply are not given yet.
   */
  /** `attachPictures`: the shortcut says it can fetch and attach a picture. An older one is given the picture as a link in the words. */
  async handOut(max: number, attachPictures = false): Promise<HandOut> {
    this.#attachPictures = attachPictures;
    const { db, clock } = this.ctx;
    const settings = textingSettings(db);
    const waitSeconds = Math.max(settings.secondsBetween, MIN_SECONDS_BETWEEN);
    if (settings.sendVia !== 'phone') return { texts: [], pictures: [], waitSeconds, reason: msg('Texts are not being sent from an iPhone.') };
    if (!isLive(db)) return { texts: [], pictures: [], waitSeconds, reason: msg('Texting is switched off.') };
    // With the Cloudflare Worker giving texts to the phone, nothing is given from here: the phone talks to the Worker.
    if (settings.cloudSending && read(db, 'cloudReady', false)) return { texts: [], pictures: [], waitSeconds, reason: msg('Your Cloudflare Worker gives texts to your iPhone.') };
    const out: Handout[] = [];
    write(db, 'heartbeat', clock());
    expireHandouts(db, clock());
    // Settling a text without sending it makes progress too, so this is bounded rather than trusted to end.
    for (let tries = 0; out.length < max && tries < max * 4 + 10; tries++) {
      const now = clock();
      const reply = db.prepare(
        "SELECT * FROM outbox WHERE kind != 'campaign' AND status = 'queued' AND not_before <= ? ORDER BY id LIMIT 1",
      ).get(now);
      if (reply) {
        await this.#deliver(null, reply, undefined, out);
        continue;
      }
      if (await this.#campaignStep(null, now, out) === 'idle') break;
    }
    finishRuns(db);
    return { texts: out.filter((x) => !x.picture), pictures: out.filter((x) => x.picture), waitSeconds, reason: '' };
  }

  #picture(row: Row, run: Row | undefined): Promise<string[]> {
    return pictureUrls(this.ctx, row, run);
  }

  /** Returns true if Twilio was contacted. */
  async #deliver(twilio: Carrier | null, row: Row, run?: Row, out?: Handout[]): Promise<boolean> {
    const { db, config, clock } = this.ctx;
    const id = Number(row.id);
    let mediaUrls: string[];
    try {
      mediaUrls = await this.#picture(row, run);
    } catch (error) {
      setStatus(db, id, 'failed', (error as Error).message);
      return false;
    }
    // No waiting between this check and marking it as sending, so a STOP cannot slip in between.
    const now = clock();
    const current = db.prepare('SELECT * FROM outbox WHERE id = ?').get(id);
    if (!current || current.status !== 'queued' || !isLive(db)) return false;
    if (run && db.prepare('SELECT state FROM runs WHERE id = ?').get(run.id as number)?.state !== 'sending') return false;
    const blocked = blocker(db, current, now);
    if (blocked) {
      setStatus(db, id, row.kind === 'campaign' ? 'skipped' : 'cancelled', blocked);
      return false;
    }
    db.prepare("UPDATE outbox SET status = 'sending', attempted_at = ? WHERE id = ?").run(now, id);
    this.#lastSend = now;
    if (out) {
      // An iPhone sends it: the first picture is fetched by the phone, with its key, and attached, so nothing needs a public
      // address and the person gets a picture, not a link. Any more go as links.
      if (!this.#attachPictures) {
        out.push({ id, to: row.to_phone, body: [row.body, ...mediaUrls].join('\n') });
        return true;
      }
      const [first, ...more] = mediaUrls;
      out.push({
        id, to: row.to_phone, body: [row.body, ...more].join('\n'),
        picture: first ? `${config.publicOrigin}/hooks/phone/picture/${first.slice(first.lastIndexOf('/') + 1)}` : undefined,
      });
      return true;
    }
    try {
      const sid = await twilio!.send({
        to: row.to_phone, body: row.body, mediaUrls,
        statusCallback: `${config.publicOrigin}${textingSettings(db).sendVia === 'telnyx' ? '/hooks/telnyx' : '/hooks/twilio/status'}`,
      });
      db.prepare("UPDATE outbox SET status = 'sent', sid = ?, reason = '' WHERE id = ?").run(sid, id);
    } catch (error) {
      this.#failed(row, error instanceof TwilioError ? error : new TwilioError(msg('Unexpected problem'), 'unknown'), clock());
    }
    if (row.run_id) checkRunHealth(db, Number(row.run_id));
    return true;
  }

  #failed(row: Row, error: TwilioError, now: number): void {
    const { db } = this.ctx;
    const id = Number(row.id);
    if (error.outcome === 'busy') {
      db.prepare("UPDATE outbox SET status = 'queued', not_before = ?, reason = ? WHERE id = ?").run(now + 60_000, error.message, id);
    } else if (error.outcome === 'auth') {
      setStatus(db, id, 'queued', error.message);
      if (row.run_id) holdRun(db, Number(row.run_id), 'paused', error.message);
      db.prepare("UPDATE outbox SET not_before = ? WHERE id = ?").run(now + 15 * 60_000, id);
    } else if (error.outcome === 'rejected') {
      setStatus(db, id, 'failed', error.message);
      if (error.code === 21610 || (error.code === 40300 && textingSettings(db).sendVia === 'telnyx')) recordCarrierBlock(db, row.to_phone);
    } else {
      setStatus(db, id, 'unknown', msg('{message} It may or may not have been sent.', { message: error.message }));
      if (row.run_id) holdRun(db, Number(row.run_id), 'paused', msg('Paused: a send had no clear answer. Check it before continuing.'));
      // Confirm the connection works before sending anything else.
      this.#checkedAt = 0;
      audit(db, 'sender', 'send.unknown', `outbox ${id}`);
    }
  }
}
