// Sending from the Cloudflare Worker, as this computer sees it (the Worker's half is edge/sender.ts).
//
// When the owner has switched it on, an approved text send is not sent from here. It is handed
// to the Worker, which sends it on its own schedule, so this computer may sleep. This class:
//   - gives the Worker the Twilio sign-in and the sending rules, whenever they change;
//   - hands over each approved batch, after checking every person again (consent, stop list,
//     placeholders: the same check the computer's own sender makes right before sending);
//   - collects what the Worker did and applies it to History, exactly as if it had sent;
//   - passes along pause, resume and cancel, and takes people off a waiting batch when they
//     opt out or change here.
// Everything is safe to repeat: a restart or a lost answer only means doing a step again.
import { audit, type DB, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import { credentials, read, textingSettings, write } from '../texting/settings.ts';
import { applyDelivery, blocker, pictureUrls, recordCarrierBlock, type TextingContext } from '../texting/sender.ts';
import { EDGE_VERSION } from '../../shared/edge-version.ts';
import { msg } from '../../shared/i18n/core.ts';
import type { EdgeSync } from './sync.ts';

type Row = Record<string, any>;

const CHUNK = 25;
const COLLECT_EVERY_MS = 15_000;
const SCREEN_EVERY_MS = 60_000;
const SETUP_EVERY_MS = 30_000;
const DAY_MS = 24 * 3600 * 1000;
/** Pictures cannot be kept longer than the Worker allows, so a picture send is handed over inside this. */
const PICTURE_WINDOW_DAYS = 24;
/** The Worker's clock and this one may differ a little, so the stop list is only cleared up to a bit before the last read. */
const CLOCK_MARGIN_MS = 30_000;

export class CloudSender {
  readonly #ctx: TextingContext;
  readonly #edge: EdgeSync;
  readonly #clock: () => number;
  #busy = false;
  #soft = '';
  #lastLogged = '';
  #setupAt = 0;
  #collectAt = 0;
  #screenAt = 0;

  constructor(ctx: TextingContext, edge: EdgeSync, clock: () => number = () => Date.now()) {
    this.#ctx = ctx;
    this.#edge = edge;
    this.#clock = clock;
  }

  get #db(): DB {
    return this.#ctx.db;
  }

  /** The Worker is there and is new enough to send. */
  #available(): boolean {
    return this.#edge.enabled && (this.#edge.workerVersion() ?? 0) >= EDGE_VERSION;
  }

  /** Kept in the database, so the status page needs nothing but the database to show it. */
  #publish(available: boolean, problem: string): void {
    if (read(this.#db, 'cloudAvailable', false) !== available) write(this.#db, 'cloudAvailable', available);
    if (read(this.#db, 'cloudProblem', '') !== problem) write(this.#db, 'cloudProblem', problem);
  }

  /** Called every second. Paces itself and never overlaps itself. */
  async tick(): Promise<void> {
    if (this.#busy || !this.#edge.enabled) return;
    this.#busy = true;
    try {
      this.#soft = '';
      await this.#work();
      this.#publish(this.#available(), this.#soft);
    } catch (error) {
      const problem = (error as Error).message;
      this.#publish(this.#available(), problem);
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
    if (!this.#available()) {
      write(this.#db, 'cloudReady', false);
      if (textingSettings(this.#db).cloudSending) {
        this.#soft = msg('Update the Cloudflare Worker (run npm run setup) before it can send.');
      }
      return;
    }
    if (now - this.#setupAt >= SETUP_EVERY_MS) {
      this.#setupAt = now;
      await this.#syncSetup();
    }
    // A run still going, or one whose last pause, resume or cancel has not been told to the Worker yet.
    const active = Number(this.#db.prepare(
      "SELECT count(*) AS n FROM runs WHERE cloud != '' AND (state IN ('scheduled','sending','paused','held') OR (state != cloud_pushed AND cloud_cursor > 0))",
    ).get()!.n);
    if (!active) return;
    if (read(this.#db, 'cloudReady', false)) await this.#handOver();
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

  /** What the Worker needs to send. Compared by value, so it is only sent again when it changes. */
  #setupBody(): { accountSid: string; authToken: string; sender: string; origin: string; rules: Record<string, unknown> } | null {
    const found = credentials(this.#db, this.#ctx.box);
    if (!found) return null;
    const s = textingSettings(this.#db);
    return {
      accountSid: found.accountSid, authToken: found.authToken, sender: found.sender, origin: this.#ctx.config.publicOrigin,
      rules: { timeZones: s.timeZones, startHour: s.startHour, endHour: s.endHour, dailyCap: s.dailyCap, secondsBetween: s.secondsBetween },
    };
  }

  async #syncSetup(): Promise<void> {
    const db = this.#db;
    const want = textingSettings(db).cloudSending;
    const sent = read<string>(db, 'cloudSetupHash', '');
    if (!want) {
      if (!sent) return;
      await this.#edge.api('/_edge/sender', { method: 'DELETE' });
      write(db, 'cloudSetupHash', '');
      write(db, 'cloudReady', false);
      this.#takeBackUnstarted();
      audit(db, 'cloud', 'cloud.off');
      return;
    }
    const body = this.#setupBody();
    if (!body) {
      write(db, 'cloudReady', false);
      this.#soft = msg('Enter your Twilio account details first.');
      return;
    }
    const hash = JSON.stringify(body);
    if (hash === sent) {
      write(db, 'cloudReady', true);
      return;
    }
    await this.#edge.api('/_edge/sender/setup', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: hash });
    write(db, 'cloudSetupHash', hash);
    write(db, 'cloudReady', true);
    audit(db, 'cloud', 'cloud.setup');
  }

  /** Runs that were waiting to be handed over are sent from here instead, once the owner switches it off. */
  #takeBackUnstarted(): void {
    this.#db.prepare("UPDATE runs SET cloud = '', cloud_cursor = 0 WHERE cloud = 'pending' AND cloud_cursor = 0").run();
  }

  // ---- 2. Handing over an approved batch --------------------------------------------------

  async #handOver(): Promise<void> {
    const db = this.#db;
    // Only once the Worker's queue has been read to the end, so every STOP is already applied here.
    if (!this.#edge.fresh()) return;
    const run = db.prepare("SELECT * FROM runs WHERE kind = 'live' AND cloud = 'pending' AND state = 'scheduled' ORDER BY id LIMIT 1").get();
    if (!run) return;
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
          db.prepare("UPDATE runs SET note = ? WHERE id = ?")
            .run(msg('Will be handed to the Cloudflare Worker closer to its time. This computer needs to be on then.'), run.id as number);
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
          ref: Number(run.id), nextAt: Number(run.next_at), waveSize: Number(run.wave_size), waveGapMinutes: Number(run.wave_gap_minutes),
          knownThrough: this.#edge.drainedAt() - CLOCK_MARGIN_MS, sends,
        }),
      });
    }
    db.prepare('UPDATE runs SET cloud_cursor = ? WHERE id = ?').run(cursor, run.id as number);
  }

  async #commit(run: Row): Promise<void> {
    const db = this.#db;
    const staged = Number(db.prepare("SELECT count(*) AS n FROM outbox WHERE run_id = ? AND status = 'queued'").get(run.id as number)!.n);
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
    const rows = db.prepare(
      "SELECT o.* FROM outbox o JOIN runs r ON r.id = o.run_id WHERE r.cloud = 'active' AND r.state IN ('scheduled','sending','paused','held') AND o.status = 'queued' ORDER BY o.id LIMIT 500",
    ).all();
    const dropped = new Map<string, number[]>();
    for (const row of rows) {
      const why = blocker(db, row, now);
      if (!why) continue;
      db.prepare("UPDATE outbox SET status = 'skipped', reason = ? WHERE id = ? AND status = 'queued'").run(why, row.id as number);
      const key = `${row.run_id}\u0000${why}`;
      dropped.set(key, [...(dropped.get(key) ?? []), Number(row.id)]);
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
    transaction(this.#db, () => {
      for (const send of found.sends) this.#applySend(send);
      for (const batch of found.batches) this.#applyBatch(batch);
    });
    await this.#edge.api('/_edge/sender/ack', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sends: found.sends.map((s) => s.id), batches: found.batches.map((b) => b.ref) }),
    });
  }

  #applySend(send: { batch: number; ref: number; status: string; sid: string | null; errorCode: number | null; reason: string; attemptedAt: number | null }): void {
    const db = this.#db;
    const row = db.prepare('SELECT id, status, to_phone FROM outbox WHERE id = ? AND run_id = ?').get(send.ref, send.batch);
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
        db.prepare('UPDATE outbox SET status = ?, reason = ? WHERE id = ? AND status = ?').run(send.status, send.reason, row.id as number, 'queued');
      } else if (send.status === 'unknown') {
        db.prepare("UPDATE outbox SET status = 'unknown', reason = ?, attempted_at = ? WHERE id = ?").run(send.reason, send.attemptedAt, row.id as number);
      } else if (send.status === 'queued' && send.reason) {
        db.prepare("UPDATE outbox SET reason = ? WHERE id = ? AND status = 'queued'").run(send.reason, row.id as number);
      }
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
export function refuseCloudRetry(db: DB, outboxId: number): void {
  const row = db.prepare("SELECT 1 FROM outbox o JOIN runs r ON r.id = o.run_id WHERE o.id = ? AND r.cloud != ''").get(outboxId);
  if (row) throw new UserError(msg('This one was sent from the Cloudflare Worker. Check Twilio, then mark it sent or leave it out.'), 409);
}
