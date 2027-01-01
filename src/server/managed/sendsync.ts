// Hosted edition, inside one unlocked workspace: keeps the send queue in step with what is scheduled.
//
// With a send queue, the workspace never publishes a scheduled post itself. Every post that is waiting or under way has ONE envelope in
// the queue, and the send worker is the only thing that publishes, whether the workspace is locked or not, so a post can never go out
// twice. This file makes the envelopes, takes them back when a post is changed, cancelled or put on hold, and reads the worker's answers.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { msg } from '../../shared/i18n/core.ts';
import type { Config } from '../config.ts';
import { type DB, type Row, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import { isOnOwnNetwork } from '../outbound.ts';
import { SecretBox } from '../secrets.ts';
import { isMediaFile, mediaPath } from '../social/media.ts';
import { finishChange } from '../social/posts.ts';
import { read, socialIsLive, write } from '../social/settings.ts';
import { encryptStreamTo } from '../vault/files.ts';
import { openStored } from '../vault/storage.ts';
import { ACTIVE, type Answer, applyAnswer, describeAccounts, describePost, type MediaPart, type PostPayload, rebox, type Standing, STANDING, STANDING_ID } from './sendpost.ts';
import { type Envelope, lineDir, newKeyPair, OFF_FILE, openEnvelope, seal, SendQueue, workerBeat } from './sendqueue.ts';

export interface QueueOptions {
  db: DB;
  box: SecretBox;
  config: Config;
  clock: () => number;
  /** This workspace's own folder in the send queue. */
  dir: string;
  /** The public half of the send key. This process can seal to it and can never open what it sealed. */
  sendKey: Buffer;
  workspace: number;
  /** The folder that holds every queue, where the worker leaves the time it last looked. */
  root: string;
  shared: Record<string, string> | null;
  /** The owner's access tokens may hand in campaigns while this is locked (sendline.ts): the worker is left the accounts, not just the posts. */
  standing?: boolean;
  /** For the token line itself: the workspace's folder, which its own lies inside. */
  home?: string;
}

/** The worker is counted as not running when it has not looked for this long. */
const WORKER_QUIET_MS = 5 * 60_000;
const FULL_EVERY_MS = 5000;
const DOWN = msg('The service that sends scheduled posts is not answering right now. Your posts are kept and go out when it is back.');

interface SealedRow { post_id: number; envelope: string; fingerprint: string; prints: string; box_key: string; seq: number }

export class QueueSync {
  readonly queue: SendQueue;
  readonly #o: QueueOptions;
  #running: Promise<void> | null = null;
  #lastFull = 0;
  /** The fingerprint of the accounts left for the token line, or that posting is off. */
  #left = '';

  constructor(o: QueueOptions) {
    this.#o = o;
    this.queue = new SendQueue(o.dir, o.home);
    // What went out while this workspace was locked is known before anything else looks at a post or a sign-in.
    this.importAnswers();
  }

  /** The pair for answers. The private half never leaves this workspace's encrypted database. */
  #pair(): { publicKey: string; privateKey: string } {
    const { db } = this.#o;
    const row = db.prepare("SELECT value FROM vault_secrets WHERE name = 'send.return'").get();
    if (row) return JSON.parse(String(row.value));
    const pair = newKeyPair();
    db.prepare("INSERT INTO vault_secrets (name, value) VALUES ('send.return', ?)").run(JSON.stringify(pair));
    return pair;
  }

  #rows(): SealedRow[] {
    return this.#o.db.prepare('SELECT * FROM send_sealed').all() as unknown as SealedRow[];
  }

  #apply(row: SealedRow, env: Envelope, privateKey: Buffer): void {
    const { db, box } = this.#o;
    let answer: Answer;
    try {
      answer = openEnvelope(privateKey, env) as Answer;
    } catch {
      return; // not for this workspace's key: ignored, and deleted by the caller
    }
    const prints = JSON.parse(row.prints) as Record<string, string>;
    const before = JSON.stringify(db.prepare('SELECT key, value FROM social').all());
    const applied = transaction(db, () => {
      const result = applyAnswer(db, box, row.post_id, answer, new SecretBox(Buffer.from(row.box_key, 'hex')), prints);
      db.prepare('UPDATE send_sealed SET seq = ? WHERE post_id = ?').run(env.dueAt, row.post_id);
      return result;
    });
    row.seq = env.dueAt;
    if (applied.replaced) finishChange(db, row.post_id, applied.replaced.remote, applied.replaced.ids);
    // A sign-in the worker renewed is now this workspace's own, so the fingerprints taken when sealing are taken again.
    if (before !== JSON.stringify(db.prepare('SELECT key, value FROM social').all())) {
      const described = describePost(db, box, row.post_id, this.#o.clock(), this.#more());
      if (described) {
        row.prints = JSON.stringify(described.prints);
        row.fingerprint = described.fingerprint;
        db.prepare('UPDATE send_sealed SET prints = ?, fingerprint = ? WHERE post_id = ?').run(row.prints, row.fingerprint, row.post_id);
      }
    }
  }

  #answersFor(rows: SealedRow[]): void {
    const byEnvelope = new Map(rows.map((r) => [r.envelope, r]));
    const privateKey = Buffer.from(this.#pair().privateKey, 'base64');
    for (const { file, env } of this.queue.answers()) {
      const row = byEnvelope.get(env.id);
      if (row && env.ws === this.#o.workspace && Number.isSafeInteger(env.dueAt) && env.dueAt > row.seq) this.#apply(row, env, privateKey);
      rmSync(file, { force: true });
    }
  }

  /** Reads what the worker has done since the last look. Quick, and safe to call at any time. */
  importAnswers(): void {
    const { db } = this.#o;
    let rows = this.#rows();
    if (!rows.length && !existsSync(this.queue.dir)) return;
    this.#answersFor(rows);
    // The worker could not work on an envelope at all (it says so with a short code, never with content).
    for (const receipt of this.queue.takeReceipts()) {
      const row = receipt.ok ? null : rows.find((r) => r.envelope === receipt.id);
      if (!row) continue;
      db.prepare(`UPDATE social_posts SET state = 'failed', note = ? WHERE workspace_id = ${db.workspace} AND id = ? AND state IN ('queued','scheduled')`).run(msg('Unexpected problem'), row.post_id);
    }
    // An envelope the worker has finished with is gone. Its last answer was written before it went, so one more look cannot miss it.
    const gone = rows.filter((r) => !this.queue.has(r.envelope) && !this.queue.busy(r.envelope));
    if (gone.length) {
      this.#answersFor(gone);
      for (const row of gone) db.prepare('DELETE FROM send_sealed WHERE post_id = ? AND envelope = ?').run(row.post_id, row.envelope);
    }
    rows = [];
  }

  /** Takes one row's envelope back. False when the worker is in the middle of it. */
  #drop(row: SealedRow): boolean {
    if (!this.queue.takeBack(row.envelope)) return false;
    // Whatever the worker finished before it was taken back counts.
    this.#answersFor([row]);
    this.#o.db.prepare('DELETE FROM send_sealed WHERE post_id = ?').run(row.post_id);
    return true;
  }

  /** Before a customer changes, moves or cancels a post: the worker must not send the old version meanwhile. */
  takeBack(postId: number): void {
    this.importAnswers();
    const row = this.#rows().find((r) => r.post_id === postId);
    if (row && !this.#drop(row)) throw new UserError(msg('It is being sent right now. Try again in a moment.'), 409);
    this.soon();
  }

  /** Before a change that can touch many posts at once (posting switched off, an account disconnected, posts moved). */
  async takeBackAll(): Promise<void> {
    this.importAnswers();
    for (const row of this.#rows()) {
      for (let waited = 0; this.queue.busy(row.envelope) && waited < 5000; waited += 100) await new Promise((r) => setTimeout(r, 100));
      if (!this.#drop(row)) throw new UserError(msg('It is being sent right now. Try again in a moment.'), 409);
    }
    this.soon();
  }

  /** Looks at everything again on the next tick, without waiting. */
  soon(): void {
    this.#lastFull = 0;
  }

  #more(): unknown {
    return [this.#o.shared, this.#o.config.publicOrigin];
  }

  async tick(): Promise<void> {
    if (this.#running) return this.#running;
    this.importAnswers();
    if (this.#o.clock() - this.#lastFull < FULL_EVERY_MS) return;
    this.#lastFull = this.#o.clock();
    this.#running = this.#sync().finally(() => { this.#running = null; });
    return this.#running;
  }

  /** Runs one whole look now, after any look already under way. For tests and for the moment a workspace is unlocked. */
  async sync(): Promise<void> {
    if (this.#running) await this.#running.catch(() => undefined);
    this.#lastFull = this.#o.clock();
    this.#running = this.#sync().finally(() => { this.#running = null; });
    return this.#running;
  }

  async #sync(): Promise<void> {
    const { db, box, clock } = this.#o;
    this.importAnswers();
    const live = socialIsLive(db);
    const active = db.prepare(`SELECT id FROM social_posts WHERE workspace_id = ${db.workspace} AND (state = 'queued' OR (source = 'direct' AND state = 'scheduled')) ORDER BY scheduled_at, id`).all().map((r) => Number(r.id));
    const wanted = new Set(live ? active : []);
    // Posting switched off, or a post no longer waiting: its envelope comes back. One the worker is in the middle of is looked at next time.
    for (const row of this.#rows()) if (!wanted.has(row.post_id)) this.#drop(row);
    if (live) {
      for (const id of active) {
        const row = this.#rows().find((r) => r.post_id === id);
        const described = describePost(db, box, id, clock(), this.#more());
        if (!described) continue;
        if (row && row.fingerprint === described.fingerprint) continue;
        if (row && !this.#drop(row)) continue;
        try {
          await this.#seal(id);
        } catch (error) {
          console.error(`SEND QUEUE: a post could not be queued: ${(error as Error).name}`);
        }
      }
    }
    this.#sweepMedia();
    this.#watchWorker();
    if (this.#o.home === undefined) this.#leave(live);
  }

  /**
   * What the token line needs to know from the open workspace: that posting is off, and otherwise which accounts there are now. So an
   * account that is disconnected here, or posting switched off here, counts there too. Written only when it changes.
   */
  #leave(live: boolean): void {
    const { db, box, sendKey, workspace, config, standing } = this.#o;
    const dir = this.queue.dir;
    const put = (name: string, text: string) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, `${name}.new`), text, { mode: 0o600 });
      renameSync(join(dir, `${name}.new`), join(dir, name));
    };
    if (!live) {
      if (this.#left !== 'off' && (standing || existsSync(lineDir(dir)))) put(OFF_FILE, '');
      rmSync(join(dir, STANDING), { force: true });
      this.#left = 'off';
      return;
    }
    if (this.#left === 'off' || !this.#left) rmSync(join(dir, OFF_FILE), { force: true });
    const all = standing ? describeAccounts(db, box, this.#more()) : null;
    const now = all?.fingerprint ?? 'none';
    if (this.#left === now && (!all || existsSync(join(dir, STANDING)))) return;
    if (all) {
      const boxKey = randomBytes(32);
      const payload: Standing = {
        v: 1, kind: 'accounts', social: Object.fromEntries(Object.entries(all.social).map(([key, value]) => [key, JSON.stringify(rebox(value, box, new SecretBox(boxKey)))])),
        boxKey: boxKey.toString('hex'),
        config: { origin: config.origin, publicOrigin: config.publicOrigin, ...(config.workspaceId === undefined ? {} : { workspaceId: config.workspaceId }) },
        shared: this.#o.shared,
      };
      put(STANDING, JSON.stringify(seal(sendKey, { ws: workspace, dueAt: 0, id: STANDING_ID }, payload)));
    } else rmSync(join(dir, STANDING), { force: true });
    this.#left = now;
  }

  async #seal(postId: number): Promise<void> {
    const { db, box, clock, sendKey, workspace, config } = this.#o;
    const first = describePost(db, box, postId, clock(), this.#more());
    if (!first || !ACTIVE(String(first.post.source), String(first.post.state))) return;
    const media: MediaPart[] = [];
    for (const row of first.mediaRows) media.push({ row, ...(await this.#blob(row)) });
    // Encrypting a large video takes a while, and the post may have been changed or cancelled meanwhile: then this is not the post to send.
    const d = describePost(db, box, postId, clock(), this.#more());
    if (!d || d.fingerprint !== first.fingerprint || !ACTIVE(String(d.post.source), String(d.post.state)) || !socialIsLive(db)) return;
    if (db.prepare('SELECT 1 FROM send_sealed WHERE post_id = ?').get(postId)) return;
    const boxKey = randomBytes(32);
    const envelopeBox = new SecretBox(boxKey);
    const payload: PostPayload = {
      v: 1, kind: 'post', post: d.post, direct: d.direct, media,
      social: Object.fromEntries(Object.entries(d.social).map(([key, value]) => [key, JSON.stringify(rebox(value, box, envelopeBox))])),
      boxKey: boxKey.toString('hex'), returnTo: this.#pair().publicKey,
      config: { origin: config.origin, publicOrigin: config.publicOrigin, ...(config.workspaceId === undefined ? {} : { workspaceId: config.workspaceId }) },
      shared: this.#o.shared, ...(isOnOwnNetwork() ? { ownNetwork: true as const } : {}),
    };
    const env = seal(sendKey, { ws: workspace, dueAt: d.dueAt }, payload);
    // The record first, the envelope second, with nothing in between: an envelope is never in the queue without this workspace knowing of it.
    db.prepare('INSERT OR REPLACE INTO send_sealed (post_id, envelope, fingerprint, prints, box_key, seq, sealed_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
      .run(postId, env.id, d.fingerprint, JSON.stringify(d.prints), boxKey.toString('hex'), clock());
    this.queue.add(env);
  }

  /** The file as the worker will read it: encrypted with a key of its own, which travels only inside envelopes. Made once for each file. */
  async #blob(media: Row): Promise<{ blob: string; key: string }> {
    const { db, config } = this.#o;
    const known = db.prepare('SELECT blob, key FROM send_media WHERE sha = ?').get(String(media.sha));
    if (known && existsSync(this.queue.mediaFile(String(known.blob)))) return { blob: String(known.blob), key: String(known.key) };
    if (!isMediaFile(media.file)) return { blob: '', key: '' };
    const source = mediaPath(config.dataDir, media.file);
    // A file that is missing here is missing there too, and the publisher says so on the post.
    if (!existsSync(source)) return { blob: '', key: '' };
    const blob = randomBytes(16).toString('hex');
    const key = randomBytes(32);
    await encryptStreamTo(openStored(source).stream(), this.queue.mediaFile(blob), key);
    db.prepare('INSERT OR REPLACE INTO send_media (sha, blob, key) VALUES (?, ?, ?)').run(String(media.sha), blob, key.toString('base64'));
    return { blob, key: key.toString('base64') };
  }

  /** A file stays in the queue only while a waiting post uses it. */
  #sweepMedia(): void {
    const { db } = this.#o;
    const used = new Set<string>();
    for (const row of this.#rows()) {
      const post = db.prepare(`SELECT media FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(row.post_id);
      for (const id of post ? (JSON.parse(String(post.media)) as number[]) : []) {
        const sha = db.prepare('SELECT sha FROM social_media WHERE id = ?').get(id)?.sha;
        if (sha) used.add(String(sha));
      }
    }
    const kept = new Set<string>();
    for (const row of db.prepare('SELECT sha, blob FROM send_media').all()) {
      if (used.has(String(row.sha))) kept.add(String(row.blob));
      else db.prepare('DELETE FROM send_media WHERE sha = ?').run(String(row.sha));
    }
    for (const name of this.queue.mediaNames()) if (!kept.has(name)) rmSync(this.queue.mediaFile(name), { force: true });
  }

  /** Says so, in the place problems are shown, when posts are waiting and the worker has stopped looking. Takes it back when it looks again. */
  #watchWorker(): void {
    const { db, clock, root } = this.#o;
    const oldest = Number(db.prepare('SELECT min(sealed_at) AS t FROM send_sealed').get()?.t ?? 0);
    const beat = workerBeat(root);
    const quiet = oldest > 0 && clock() - oldest > WORKER_QUIET_MS && (beat === null || clock() - beat > WORKER_QUIET_MS);
    const said = read(db, 'sendDown', false);
    if (quiet && !said && !read(db, 'problem', '')) {
      write(db, 'problem', DOWN);
      write(db, 'sendDown', true);
    } else if (!quiet && said) {
      if (read(db, 'problem', '') === DOWN) write(db, 'problem', '');
      write(db, 'sendDown', false);
    }
  }
}
