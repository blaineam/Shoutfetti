// Sending from the Cloudflare Worker, as this computer sees it (the Worker's half is edge/sender.ts
// for texts and edge/mailer.ts for email).
//
// When the owner has switched it on, an approved send is not sent from here. It is handed to the
// Worker, which sends it on its own schedule, so this computer may sleep. This class:
//   - gives the Worker the Twilio sign-in, or the mail server's, and the sending rules, whenever they change;
//   - hands over each approved batch, after checking every person again (consent, stop list,
//     placeholders: the same check the computer's own sender makes right before sending);
//   - collects what the Worker did and applies it to History, exactly as if it had sent;
//   - passes along pause, resume and cancel, and takes people off a waiting batch when they
//     opt out or change here.
// Everything is safe to repeat: a restart or a lost answer only means doing a step again.
import { createHash } from 'node:crypto';
import { audit, type DB, transaction } from '../db.ts';
import { emailRowBlocker, buildOutgoing } from '../email/sender.ts';
import type { EmailContext } from '../email/context.ts';
import { checkRun } from '../email/events.ts';
import { emailSettings, isLocalHost, read as mailRead, serverLogin, write as mailWrite } from '../email/settings.ts';
import { emailSimulated } from '../email/status.ts';
import { UserError } from '../normalize.ts';
import { tr } from '../i18n.ts';
import { getSettings, languageFor } from '../settings.ts';
import { markSeen, phoneKeyHash } from '../texting/phone.ts';
import { noteWake, setWorkerWakes, wakeConfig } from '../texting/phone-wake.ts';
import { credentials, read, saveTextingSettings, textingSettings, write } from '../texting/settings.ts';
import { applyDelivery, blocker, pictureUrls, recordCarrierBlock, type TextingContext } from '../texting/sender.ts';
import { EDGE_PHONE, EDGE_SENDS, PHONE_LOOSE_BASE } from '../../shared/edge-version.ts';
import { MAILBOX } from '../../shared/email.ts';
import { msg } from '../../shared/i18n/core.ts';
import type { EdgeSync } from './sync.ts';

type Row = Record<string, any>;

const CHUNK = 25;
const MAIL_CHUNK = 10;
const COLLECT_EVERY_MS = 15_000;
const SCREEN_EVERY_MS = 60_000;
const SETUP_EVERY_MS = 30_000;
const DAY_MS = 24 * 3600 * 1000;
/** Pictures cannot be kept longer than the Worker allows, so a picture send is handed over inside this. */
const PICTURE_WINDOW_DAYS = 24;
/** The Worker's clock and this one may differ a little, so the stop list is only cleared up to a bit before the last read. */
const CLOCK_MARGIN_MS = 30_000;

type Table = 'outbox' | 'email_outbox';
const tableFor = (kind: unknown): Table => (kind === 'email' ? 'email_outbox' : 'outbox');

export class CloudSender {
  readonly #ctx: TextingContext;
  readonly #mail: EmailContext | null;
  readonly #edge: EdgeSync;
  readonly #clock: () => number;
  #busy = false;
  #soft = '';
  #softMail = '';
  #lastLogged = '';
  #setupAt = 0;
  #collectAt = 0;
  #screenAt = 0;
  /** Pictures already on the Worker, by hash and how long they were asked to be kept. */
  #uploaded = new Set<string>();

  constructor(ctx: TextingContext, edge: EdgeSync, clock: () => number = () => Date.now(), mail: EmailContext | null = null) {
    this.#ctx = ctx;
    this.#edge = edge;
    this.#clock = clock;
    this.#mail = mail;
  }

  get #db(): DB {
    return this.#ctx.db;
  }

  /** The Worker is there and is new enough to send. */
  #available(): boolean {
    return this.#edge.enabled && (this.#edge.workerVersion() ?? 0) >= (this.#phone() ? EDGE_PHONE : EDGE_SENDS);
  }

  /** Texts go out from the owner's own iPhone, so the Worker's job is to give them to it. */
  #phone(): boolean {
    return textingSettings(this.#db).sendVia === 'phone';
  }

  /** Kept in the database, so the status page needs nothing but the database to show it. */
  #publish(available: boolean, problem: string, mailProblem: string): void {
    const version = this.#edge.workerVersion();
    if (this.#edge.enabled && version !== null && read<number | null>(this.#db, 'workerVersion', null) !== version) write(this.#db, 'workerVersion', version);
    if (read(this.#db, 'cloudAvailable', false) !== available) write(this.#db, 'cloudAvailable', available);
    if (read(this.#db, 'cloudProblem', '') !== problem) write(this.#db, 'cloudProblem', problem);
    if (!this.#mail) return;
    if (mailRead(this.#db, 'cloudAvailable', false) !== available) mailWrite(this.#db, 'cloudAvailable', available);
    if (mailRead(this.#db, 'cloudProblem', '') !== mailProblem) mailWrite(this.#db, 'cloudProblem', mailProblem);
  }

  /** Called every second. Paces itself and never overlaps itself. */
  async tick(): Promise<void> {
    if (this.#busy || !this.#edge.enabled) return;
    this.#busy = true;
    try {
      this.#soft = '';
      this.#softMail = '';
      await this.#work();
      this.#publish(this.#available(), this.#soft, this.#softMail);
    } catch (error) {
      const problem = (error as Error).message;
      this.#publish(this.#available(), problem, problem);
      if (problem !== this.#lastLogged) console.error(`CLOUD SENDING: ${problem}`);
      this.#lastLogged = problem;
    } finally {
      this.#busy = false;
    }
  }

  async #work(): Promise<void> {
    const now = this.#clock();
    // The Worker says its version each time the queue is read.
    if (this.#edge.workerVersion() === null) return;
    // From the iPhone, the shortcut talks to the Worker, so it is on whenever there is a Worker that can do it.
    if (this.#phone() && this.#edge.enabled && !textingSettings(this.#db).cloudSending && (this.#edge.workerVersion() ?? 0) >= EDGE_PHONE) {
      saveTextingSettings(this.#db, { cloudSending: true }, 'cloud');
      audit(this.#db, 'cloud', 'cloud.phone.auto');
    }
    if (!this.#available()) {
      write(this.#db, 'cloudReady', false);
      if (this.#mail) mailWrite(this.#db, 'cloudReady', false);
      const update = msg('Update the Cloudflare Worker (run npm run setup) before it can send.');
      if (textingSettings(this.#db).cloudSending) this.#soft = update;
      if (this.#mail && emailSettings(this.#db).cloudSending) this.#softMail = update;
      return;
    }
    if (now - this.#setupAt >= SETUP_EVERY_MS) {
      this.#setupAt = now;
      await this.#syncSetup();
      await this.#syncMailSetup();
    }
    // A run still going, or one whose last pause, resume or cancel has not been told to the Worker yet.
    const active = Number(this.#db.prepare(
      "SELECT count(*) AS n FROM runs WHERE cloud != '' AND (state IN ('scheduled','sending','paused','held') OR (state != cloud_pushed AND cloud_cursor > 0))",
    ).get()!.n);
    const phone = this.#phone() && read(this.#db, 'cloudReady', false);
    if (phone) await this.#phoneSteps(now);
    // From the phone there may be replies and results to take even with no campaign running.
    if (!active && !phone) return;
    await this.#handOver();
    await this.#pushControls();
    if (now - this.#screenAt >= SCREEN_EVERY_MS) {
      this.#screenAt = now;
      await this.#screenWaiting();
    }
    if (now - this.#collectAt >= COLLECT_EVERY_MS) {
      this.#collectAt = now;
      await this.#collect();
    }
  }

  // ---- 1. The Worker's sign-in and rules --------------------------------------------------

  /** What the Worker needs to send texts. Compared by value, so it is only sent again when it changes. */
  #setupBody(): { accountSid: string; authToken: string; sender: string; origin: string; rules: Record<string, unknown> } | null {
    const found = credentials(this.#db, this.#ctx.box);
    if (!found) return null;
    const s = textingSettings(this.#db);
    return {
      accountSid: found.accountSid, authToken: found.authToken, sender: found.sender, origin: this.#ctx.config.publicOrigin,
      rules: { timeZones: s.timeZones, startHour: s.startHour, endHour: s.endHour, dailyCap: s.dailyCap, secondsBetween: s.secondsBetween },
    };
  }

  /** What the Worker needs to give texts to the iPhone: the fingerprint of its key, the rules, and the two answers it gives by itself. */
  #phoneSetupBody(): Record<string, unknown> | null {
    const keyHash = phoneKeyHash(this.#db);
    if (!keyHash) return null;
    const s = textingSettings(this.#db);
    const language = languageFor(this.#db);
    const business = getSettings(this.#db).businessName;
    const contact = s.directNumber || s.contactEmail;
    const wake = wakeConfig(this.#db);
    return {
      keyHash, origin: this.#ctx.config.publicOrigin, ...(wake ? { wake } : {}),
      rules: { timeZones: s.timeZones, startHour: s.startHour, endHour: s.endHour, dailyCap: s.dailyCap, secondsBetween: s.secondsBetween },
      stopReply: tr(language, '{business}: You are unsubscribed and will get no more messages. Text JOIN to rejoin.', { business }),
      helpReply: tr(language, '{business}: For help, contact {contact}. Msg & data rates may apply. Reply STOP to cancel.', { business, contact }),
    };
  }

  async #syncSetup(): Promise<void> {
    const db = this.#db;
    const phone = this.#phone();
    const want = textingSettings(db).cloudSending;
    const sent = read<string>(db, 'cloudSetupHash', '');
    const before = read<string>(db, 'cloudSetupMode', 'twilio');
    // Changing between Twilio and the phone: what the Worker holds for the other way is taken away first.
    if (sent && before !== (phone ? 'phone' : 'twilio')) {
      await this.#edge.api(before === 'phone' ? '/_edge/phone' : '/_edge/sender', { method: 'DELETE' });
      write(db, 'cloudSetupHash', '');
      write(db, 'cloudReady', false);
      this.#takeBackUnstarted('live');
      return;
    }
    if (!want) {
      if (!sent) return;
      await this.#edge.api(phone ? '/_edge/phone' : '/_edge/sender', { method: 'DELETE' });
      write(db, 'cloudSetupHash', '');
      write(db, 'cloudReady', false);
      this.#takeBackUnstarted('live');
      audit(db, 'cloud', 'cloud.off');
      return;
    }
    const body = phone ? this.#phoneSetupBody() : this.#setupBody();
    if (!body) {
      // An iPhone that was disconnected is forgotten by the Worker too, so its old key stops working there.
      if (sent) {
        await this.#edge.api(phone ? '/_edge/phone' : '/_edge/sender', { method: 'DELETE' });
        write(db, 'cloudSetupHash', '');
      }
      write(db, 'cloudReady', false);
      this.#soft = phone ? msg('Connect your iPhone first.') : msg('Enter your Twilio account details first.');
      return;
    }
    const hash = JSON.stringify(body);
    if (hash === sent) {
      write(db, 'cloudReady', true);
      return;
    }
    await this.#edge.api(phone ? '/_edge/phone/setup' : '/_edge/sender/setup', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: hash });
    write(db, 'cloudSetupHash', hash);
    write(db, 'cloudSetupMode', phone ? 'phone' : 'twilio');
    write(db, 'cloudReady', true);
    audit(db, 'cloud', 'cloud.setup');
  }

  /** The same for email: the mail server's sign-in and the rules for pace and daily limit. */
  async #syncMailSetup(): Promise<void> {
    const mail = this.#mail;
    if (!mail) return;
    const db = this.#db;
    const settings = emailSettings(db);
    const sent = mailRead<string>(db, 'cloudSetupHash', '');
    if (!settings.cloudSending) {
      if (!sent) return;
      await this.#edge.api('/_edge/mailer', { method: 'DELETE' });
      mailWrite(db, 'cloudSetupHash', '');
      mailWrite(db, 'cloudReady', false);
      this.#takeBackUnstarted('email');
      audit(db, 'cloud', 'cloud.mail.off');
      return;
    }
    const smtp = serverLogin(db, mail.box, 'smtp');
    if (!smtp) {
      mailWrite(db, 'cloudReady', false);
      this.#softMail = msg('Enter your mail server details first.');
      return;
    }
    // Cloudflare does not allow connections to port 25, and a sign-in must never cross the internet in the clear.
    if (smtp.port === 25 || (smtp.security === 'none' && !emailSimulated(db) && !isLocalHost(smtp.host))) {
      mailWrite(db, 'cloudReady', false);
      this.#softMail = msg('Cloudflare cannot use port 25 or a connection without encryption. Use port 587 with STARTTLS, or port 465 with TLS.');
      return;
    }
    if (!settings.fromAddress) {
      mailWrite(db, 'cloudReady', false);
      this.#softMail = msg('Add the name and address your email comes from, under Inbox > Email setup.');
      return;
    }
    const body = JSON.stringify({
      server: { host: smtp.host, port: smtp.port, security: smtp.security, username: smtp.username, password: smtp.password },
      ehlo: settings.fromAddress.split('@')[1], rules: { dailyCap: settings.dailyCap, secondsBetween: settings.secondsBetween },
    });
    if (body === sent) {
      mailWrite(db, 'cloudReady', true);
      return;
    }
    await this.#edge.api('/_edge/mailer/setup', { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
    mailWrite(db, 'cloudSetupHash', body);
    mailWrite(db, 'cloudReady', true);
    audit(db, 'cloud', 'cloud.mail.setup');
  }

  /** Runs that were waiting to be handed over are sent from here instead, once the owner switches it off. */
  #takeBackUnstarted(kind: 'live' | 'email'): void {
    this.#db.prepare("UPDATE runs SET cloud = '', cloud_cursor = 0 WHERE kind = ? AND cloud = 'pending' AND cloud_cursor = 0").run(kind);
  }

  // ---- 2. Handing over an approved batch --------------------------------------------------

  async #handOver(): Promise<void> {
    const db = this.#db;
    // Only once the Worker's queue has been read to the end, so every STOP and unsubscribe is already applied here.
    if (!this.#edge.fresh()) return;
    const textReady = read(db, 'cloudReady', false);
    const mailReady = this.#mail !== null && mailRead(db, 'cloudReady', false);
    if (!textReady && !mailReady) return;
    const run = db.prepare(
      `SELECT * FROM runs WHERE cloud = 'pending' AND state = 'scheduled' AND ((kind = 'live' AND ?) OR (kind = 'email' AND ?)) ORDER BY id LIMIT 1`,
    ).get(textReady ? 1 : 0, mailReady ? 1 : 0);
    if (!run) return;
    if (run.kind === 'email') await this.#handOverEmail(run);
    else await this.#handOverText(run);
  }

  async #handOverText(run: Row): Promise<void> {
    const db = this.#db;
    const now = this.#clock();
    const rows = db.prepare("SELECT * FROM outbox WHERE run_id = ? AND kind = 'campaign' AND status = 'queued' AND id > ? ORDER BY id LIMIT ?")
      .all(run.id as number, run.cloud_cursor as number, CHUNK);
    if (rows.length === 0) {
      await this.#commit(run);
      return;
    }
    const keepDays = Math.min(28, Math.max(1, Math.ceil((Number(run.next_at) - now) / DAY_MS) + 4));
    const sends: Array<{ ref: number; to: string; body: string; media: string[] }> = [];
    let cursor = Number(run.cloud_cursor);
    for (const row of rows) {
      cursor = Number(row.id);
      const blocked = blocker(db, row, now);
      if (blocked) {
        db.prepare("UPDATE outbox SET status = 'skipped', reason = ? WHERE id = ?").run(blocked, row.id as number);
        continue;
      }
      let media: string[] = [];
      const hasPictures = Boolean(run.flyer_doc) || (JSON.parse(row.attachments as string) as unknown[]).length > 0;
      if (hasPictures) {
        if (Number(run.next_at) - now > PICTURE_WINDOW_DAYS * DAY_MS) {
          this.#waitCloser(run);
          return;
        }
        try {
          media = await pictureUrls(this.#ctx, row, run, keepDays);
        } catch (error) {
          db.prepare("UPDATE outbox SET status = 'failed', reason = ? WHERE id = ?").run((error as Error).message, row.id as number);
          continue;
        }
      }
      sends.push({ ref: Number(row.id), to: row.to_phone as string, body: row.body as string, media });
    }
    if (sends.length) {
      await this.#edge.api('/_edge/sender/batch', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(this.#phone() ? { channel: 'phone' } : {}),
          ref: Number(run.id), nextAt: Number(run.next_at), waveSize: Number(run.wave_size), waveGapMinutes: Number(run.wave_gap_minutes),
          knownThrough: this.#edge.drainedAt() - CLOCK_MARGIN_MS, sends,
        }),
      });
    }
    db.prepare('UPDATE runs SET cloud_cursor = ? WHERE id = ?').run(cursor, run.id as number);
  }

  // ---- The iPhone: replies and tests, and when it last came ---------------------------------

  #phoneAt = 0;
  #looseAt = 0;

  /** Everything the Worker needs from here for the phone that is not part of a campaign run. */
  async #phoneSteps(now: number): Promise<void> {
    if (now - this.#phoneAt >= 10_000) {
      this.#phoneAt = now;
      // When the phone last came, so "your iPhone last checked in" is true even though it talks to the Worker.
      const status = await (await this.#edge.api('/_edge/phone/status')).json() as { seen?: number; wakeReady?: boolean; wakeAt?: number };
      // The Worker wakes the phone itself when it can; what it did is noted here so the setup check can tell the phone answered.
      setWorkerWakes(this.#db, Boolean(status.wakeReady));
      if (Number(status.wakeAt) > 0) noteWake(this.#db, Number(status.wakeAt));
      if (Number(status.seen) > 0) markSeen(this.#db, Number(status.seen));
    }
    if (now - this.#looseAt >= 3_000) {
      this.#looseAt = now;
      await this.#handOverLoose();
    }
  }

  /**
   * A reply (STOP, HELP, a sign-up confirmation) or a test: one text, handed over as a batch of its own. Only once this computer has
   * read the Worker's queue, so every STOP is already applied. Safe to repeat: the Worker answers "already handed over" the second time.
   */
  async #handOverLoose(): Promise<void> {
    const db = this.#db;
    const now = this.#clock();
    if (!this.#edge.fresh()) return;
    const rows = db.prepare("SELECT * FROM outbox WHERE kind != 'campaign' AND run_id IS NULL AND status = 'queued' AND not_before <= ? ORDER BY id LIMIT 10").all(now);
    for (const row of rows) {
      const id = Number(row.id);
      const blocked = blocker(db, row, now);
      if (blocked) {
        db.prepare("UPDATE outbox SET status = 'cancelled', reason = ? WHERE id = ? AND status = 'queued'").run(blocked, id);
        continue;
      }
      let media: string[] = [];
      if ((JSON.parse(row.attachments as string) as unknown[]).length > 0) {
        try {
          media = await pictureUrls(this.#ctx, row, undefined, 4);
        } catch (error) {
          db.prepare("UPDATE outbox SET status = 'failed', reason = ? WHERE id = ?").run((error as Error).message, id);
          continue;
        }
      }
      try {
        await this.#edge.api('/_edge/sender/batch', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            channel: 'phone', ref: PHONE_LOOSE_BASE + id, nextAt: now, waveSize: 0, waveGapMinutes: 0,
            knownThrough: this.#edge.drainedAt() - CLOCK_MARGIN_MS, sends: [{ ref: id, to: row.to_phone as string, body: row.body as string, media }],
          }),
        });
      } catch (error) {
        // 409: handed over already, and this computer stopped before it noted that.
        if (!/answered 409/.test((error as Error).message)) throw error;
      }
      await this.#edge.api(`/_edge/sender/batch/${PHONE_LOOSE_BASE + id}/commit`, { method: 'POST' });
      db.prepare("UPDATE outbox SET status = 'sending', attempted_at = ? WHERE id = ? AND status = 'queued'").run(now, id);
    }
  }

  async #handOverEmail(run: Row): Promise<void> {
    const db = this.#db;
    const mail = this.#mail!;
    const now = this.#clock();
    const rows = db.prepare("SELECT * FROM email_outbox WHERE run_id = ? AND kind = 'campaign' AND status = 'queued' AND id > ? ORDER BY id LIMIT ?")
      .all(run.id as number, run.cloud_cursor as number, MAIL_CHUNK);
    if (rows.length === 0) {
      await this.#commit(run);
      return;
    }
    const keepDays = Math.min(28, Math.max(1, Math.ceil((Number(run.next_at) - now) / DAY_MS) + 4));
    const sends: Array<Record<string, unknown>> = [];
    let cursor = Number(run.cloud_cursor);
    const fail = (id: unknown, status: 'skipped' | 'failed', reason: string) =>
      db.prepare('UPDATE email_outbox SET status = ?, reason = ? WHERE id = ?').run(status, reason, id as number);
    for (const row of rows) {
      cursor = Number(row.id);
      const blocked = emailRowBlocker(db, row, now);
      if (blocked) {
        fail(row.id, 'skipped', blocked);
        continue;
      }
      if (!MAILBOX.test(String(row.to_email))) {
        fail(row.id, 'failed', msg('That email address cannot be used.'));
        continue;
      }
      if (run.flyer_doc && Number(run.next_at) - now > PICTURE_WINDOW_DAYS * DAY_MS) {
        this.#waitCloser(run);
        return;
      }
      let message;
      try {
        // The very same message the computer would send itself, with this person's own unsubscribe link.
        message = await buildOutgoing(mail, row, run);
      } catch (error) {
        fail(row.id, 'failed', (error as Error).message);
        continue;
      }
      let inline: { cid: string; hash: string } | undefined;
      if (message.inline) {
        const data = new Uint8Array(message.inline.data);
        const hash = createHash('sha256').update(data).digest('hex');
        await this.#uploadPicture(hash, data, keepDays);
        inline = { cid: message.inline.cid, hash };
      }
      // The token in this person's link, so a click on it can take them off the batch at once.
      const link = /<([^>]+)>/.exec(message.headers['List-Unsubscribe'] ?? '')?.[1] ?? '';
      const unsub = link ? new URL(link).pathname.split('/').pop() : undefined;
      sends.push({
        ref: Number(row.id), to: message.to, subject: message.subject, text: message.text, html: message.html,
        from: message.from, replyTo: message.replyTo, headers: message.headers, inline, unsub,
      });
    }
    if (sends.length) {
      await this.#edge.api('/_edge/sender/batch', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          channel: 'email', ref: Number(run.id), nextAt: Number(run.next_at), waveSize: Number(run.wave_size), waveGapMinutes: Number(run.wave_gap_minutes),
          knownThrough: this.#edge.drainedAt() - CLOCK_MARGIN_MS, sends,
        }),
      });
    }
    db.prepare('UPDATE runs SET cloud_cursor = ? WHERE id = ?').run(cursor, run.id as number);
  }

  async #uploadPicture(hash: string, data: Uint8Array, keepDays: number): Promise<void> {
    const key = `${hash}:${keepDays}`;
    if (this.#uploaded.has(key)) return;
    await this.#edge.api(`/_edge/sender/asset/${hash}`, {
      method: 'PUT', headers: { 'content-type': 'image/jpeg', ...(keepDays > 3 ? { 'x-keep-days': String(keepDays) } : {}) }, body: data as BodyInit,
    });
    if (this.#uploaded.size > 500) this.#uploaded.clear();
    this.#uploaded.add(key);
  }

  #waitCloser(run: Row): void {
    this.#db.prepare('UPDATE runs SET note = ? WHERE id = ?')
      .run(msg('Will be handed to the Cloudflare Worker closer to its time. This computer needs to be on then.'), run.id as number);
  }

  async #commit(run: Row): Promise<void> {
    const db = this.#db;
    const table = tableFor(run.kind);
    const staged = Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE run_id = ? AND status = 'queued'`).get(run.id as number)!.n);
    if (staged === 0) {
      // Everyone was skipped on the way: there is nothing to send.
      db.prepare("UPDATE runs SET state = 'done', note = '', cloud = '' WHERE id = ?").run(run.id as number);
      return;
    }
    await this.#edge.api(`/_edge/sender/batch/${run.id}/commit`, { method: 'POST' });
    db.prepare("UPDATE runs SET cloud = 'active', cloud_pushed = state, note = '' WHERE id = ?").run(run.id as number);
    audit(db, 'cloud', 'cloud.handover', `run ${run.id}, ${staged} messages`);
  }

  // ---- 3. Pause, resume and cancel --------------------------------------------------------

  async #pushControls(): Promise<void> {
    const db = this.#db;
    // Handed over (active), or staged on the Worker but not yet committed, and then paused or cancelled here.
    const runs = db.prepare(
      `SELECT id, state, next_at FROM runs WHERE state != cloud_pushed AND state IN ('paused','sending','cancelled')
         AND (cloud = 'active' OR (cloud = 'pending' AND cloud_cursor > 0 AND state = 'cancelled'))`,
    ).all();
    for (const run of runs) {
      const want = run.state === 'cancelled' ? 'cancelled' : run.state === 'paused' ? 'paused' : 'sending';
      await this.#edge.api(`/_edge/sender/batch/${run.id}/state`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: want, nextAt: Number(run.next_at) }),
      });
      db.prepare('UPDATE runs SET cloud_pushed = ? WHERE id = ?').run(run.state as string, run.id as number);
    }
  }

  // ---- 4. People who opt out or change while a batch waits --------------------------------

  async #screenWaiting(): Promise<void> {
    const db = this.#db;
    const now = this.#clock();
    const dropped = new Map<string, number[]>();
    for (const table of ['outbox', 'email_outbox'] as const) {
      const rows = db.prepare(
        `SELECT o.* FROM ${table} o JOIN runs r ON r.id = o.run_id WHERE r.cloud = 'active' AND r.state IN ('scheduled','sending','paused','held') AND o.status = 'queued' ORDER BY o.id LIMIT 500`,
      ).all();
      for (const row of rows) {
        const why = table === 'outbox' ? blocker(db, row, now) : emailRowBlocker(db, row, now);
        if (!why) continue;
        db.prepare(`UPDATE ${table} SET status = 'skipped', reason = ? WHERE id = ? AND status = 'queued'`).run(why, row.id as number);
        const key = `${row.run_id}\u0000${why}`;
        dropped.set(key, [...(dropped.get(key) ?? []), Number(row.id)]);
      }
    }
    for (const [key, refs] of dropped) {
      const [batch, reason] = key.split('\u0000');
      await this.#edge.api('/_edge/sender/skip', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ batch: Number(batch), refs, reason }),
      });
    }
  }

  // ---- 5. What the Worker did -------------------------------------------------------------

  async #collect(): Promise<void> {
    const found = await (await this.#edge.api('/_edge/sender/results')).json() as {
      batches: Array<{ ref: number; state: string; note: string; nextAt: number }>;
      sends: Array<{ id: number; batch: number; ref: number; status: string; sid: string | null; errorCode: number | null; reason: string; attemptedAt: number | null }>;
    };
    if (!found.sends.length && !found.batches.length) return;
    const emailRuns = new Set<number>();
    transaction(this.#db, () => {
      for (const send of found.sends) {
        const kind = this.#db.prepare('SELECT kind FROM runs WHERE id = ?').get(send.batch)?.kind;
        if (kind === 'email') {
          this.#applyMailSend(send);
          emailRuns.add(send.batch);
        } else {
          this.#applySend(send);
        }
      }
      for (const batch of found.batches) this.#applyBatch(batch);
      // The computer's own protections: many failures, or many unsubscribes, pause an email run.
      for (const id of emailRuns) checkRun(this.#db, id);
    });
    await this.#edge.api('/_edge/sender/ack', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sends: found.sends.map((s) => s.id), batches: found.batches.map((b) => b.ref) }),
    });
  }

  #applySend(send: { batch: number; ref: number; status: string; sid: string | null; errorCode: number | null; reason: string; attemptedAt: number | null }): void {
    const db = this.#db;
    // A reply or a test went as a batch of its own, numbered from PHONE_LOOSE_BASE, and has no run.
    const row = send.batch >= PHONE_LOOSE_BASE
      ? db.prepare('SELECT id, status, to_phone FROM outbox WHERE id = ? AND run_id IS NULL').get(send.ref)
      : db.prepare('SELECT id, status, to_phone FROM outbox WHERE id = ? AND run_id = ?').get(send.ref, send.batch);
    if (!row) return;
    const open = ['queued', 'sending', 'unknown'].includes(row.status as string);
    if (send.sid && open) {
      db.prepare("UPDATE outbox SET status = 'sent', sid = ?, reason = '', attempted_at = ? WHERE id = ?").run(send.sid, send.attemptedAt, row.id as number);
    }
    if (send.sid && ['delivered', 'undelivered', 'failed'].includes(send.status)) {
      applyDelivery(db, send.sid, send.status, send.errorCode);
    } else if (!send.sid && open) {
      if (send.status === 'failed') {
        db.prepare("UPDATE outbox SET status = 'failed', reason = ?, attempted_at = ? WHERE id = ?").run(send.reason, send.attemptedAt, row.id as number);
        if (send.errorCode === 21610) recordCarrierBlock(db, row.to_phone as string);
      } else if (send.status === 'skipped' || send.status === 'cancelled') {
        db.prepare("UPDATE outbox SET status = ?, reason = ? WHERE id = ? AND status IN ('queued','sending')").run(send.status, send.reason, row.id as number);
      } else if (send.status === 'unknown') {
        db.prepare("UPDATE outbox SET status = 'unknown', reason = ?, attempted_at = ? WHERE id = ?").run(send.reason, send.attemptedAt, row.id as number);
      } else if (send.status === 'queued' && send.reason) {
        db.prepare("UPDATE outbox SET reason = ? WHERE id = ? AND status = 'queued'").run(send.reason, row.id as number);
      }
    }
  }

  /** Email has no receipt number and no delivery report from the Worker: only what the mail server answered. */
  #applyMailSend(send: { batch: number; ref: number; status: string; reason: string; attemptedAt: number | null }): void {
    const db = this.#db;
    const row = db.prepare('SELECT id, status FROM email_outbox WHERE id = ? AND run_id = ?').get(send.ref, send.batch);
    if (!row) return;
    const open = ['queued', 'sending', 'unknown'].includes(row.status as string);
    if (!open) return;
    if (send.status === 'sent') {
      db.prepare("UPDATE email_outbox SET status = 'sent', reason = '', attempted_at = ? WHERE id = ?").run(send.attemptedAt, row.id as number);
    } else if (send.status === 'failed') {
      db.prepare("UPDATE email_outbox SET status = 'failed', reason = ?, attempted_at = ? WHERE id = ?").run(send.reason, send.attemptedAt, row.id as number);
    } else if (send.status === 'skipped' || send.status === 'cancelled') {
      db.prepare('UPDATE email_outbox SET status = ?, reason = ? WHERE id = ? AND status = ?').run(send.status, send.reason, row.id as number, 'queued');
    } else if (send.status === 'unknown') {
      db.prepare("UPDATE email_outbox SET status = 'unknown', reason = ?, attempted_at = ? WHERE id = ?").run(send.reason, send.attemptedAt, row.id as number);
    } else if (send.status === 'queued' && send.reason) {
      db.prepare("UPDATE email_outbox SET reason = ? WHERE id = ? AND status = 'queued'").run(send.reason, row.id as number);
    }
  }

  #applyBatch(batch: { ref: number; state: string; note: string; nextAt: number }): void {
    const db = this.#db;
    const run = db.prepare("SELECT id, state, cloud_pushed FROM runs WHERE id = ? AND cloud = 'active'").get(batch.ref);
    if (!run || ['done', 'cancelled'].includes(run.state as string)) return;
    // A pause, resume or cancel made here and not yet told to the Worker wins over what it last said.
    if (run.cloud_pushed !== run.state && batch.state !== 'done') return;
    const state = batch.state === 'staging' ? 'scheduled' : batch.state;
    if (!['scheduled', 'sending', 'paused', 'done', 'cancelled', 'held'].includes(state)) return;
    db.prepare('UPDATE runs SET state = ?, note = ?, next_at = ?, cloud_pushed = ? WHERE id = ?').run(state, batch.note, batch.nextAt, state, batch.ref);
  }
}

/** A message that was handed to the Worker cannot be retried from here: the Worker may already have sent it. */
export function refuseCloudRetry(db: DB, outboxId: number, table: Table = 'outbox'): void {
  const row = db.prepare(`SELECT 1 FROM ${table} o JOIN runs r ON r.id = o.run_id WHERE o.id = ? AND r.cloud != ''`).get(outboxId);
  if (row) {
    throw new UserError(
      table === 'email_outbox'
        ? msg('This one was sent from the Cloudflare Worker. Check your email provider, then mark it sent or leave it out.')
        : msg('This one was sent from the Cloudflare Worker. Check Twilio, then mark it sent or leave it out.'),
      409,
    );
  }
}
