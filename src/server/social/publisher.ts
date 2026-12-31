// The only code that creates posts in SmartPost, and the one that follows up on them.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { msg } from '../../shared/i18n/core.ts';
import { type DestinationResult, placeOf } from '../../shared/social.ts';
import type { Config } from '../config.ts';
import { audit, type DB } from '../db.ts';
import type { SecretBox } from '../secrets.ts';
import { getSocialMedia, mediaDir } from './media.ts';
import { plainPath, releasePlain } from '../vault/storage.ts';
import { fillDirect, fillNext, finishChange, getPost, remoteBody, smartpostDrafts } from './posts.ts';
import { checkPost } from './rules.ts';
import { accounts, autoFill, refreshAccounts, slotLimit, smartpost, socialIsLive, write } from './settings.ts';
import { DirectPublisher } from './direct.ts';
import { noteBeat, noteStart, notifyMissed } from './missed.ts';
import { runReleases } from './releases.ts';
import { type RemotePost, type SmartPost, SocialError } from './smartpost.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MAX_TRIES = 6;
/** The free plan allows ten requests a minute. */
const PACE_MS = 7000;
const PRACTICE_PACE_MS = 200;
const REFRESH_ACCOUNTS_MS = 12 * HOUR;
/** How often drafts are looked at for room, when they are scheduled by themselves. */
const FILL_EVERY_MS = 30 * MINUTE;

/** What SmartPost is holding: each account in a post counts, until it has gone out or failed. */
const held = (posts: RemotePost[]) => posts.reduce((sum, p) => sum + (p.destinations ?? []).filter((d) => d.status !== 'published' && d.status !== 'failed').length, 0);

export interface SocialContext {
  db: DB;
  config: Config;
  box: SecretBox;
  clock: () => number;
  /** With a Cloudflare Worker: puts a picture where Instagram can fetch it. */
  publishPicture?: (name: string, data: Uint8Array, type: string, keepDays?: number) => Promise<void>;
  /** Waiting for something to finish, such as X processing a video. Tests make it instant. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Hosted edition with a send queue: scheduled posts are published by the send worker, and only by it, so that a post can never go out
   * twice. This process then publishes nothing itself; it still follows up on what SmartPost holds and tells the owner about missed posts.
   */
  sendsElsewhere?: boolean;
}

type Row = Record<string, any>;

const RELEASES_EVERY_MS = 5 * 60_000;

export class Publisher {
  ctx: SocialContext;
  direct: DirectPublisher;
  #busy = false;
  #last = 0;
  #filled = 0;
  #directFilled = 0;
  #released = 0;

  constructor(ctx: SocialContext) {
    this.ctx = ctx;
    this.direct = new DirectPublisher(ctx);
    noteStart(ctx.db, ctx.clock());
    // An interrupted upload made no post, so it is safe to start over. An interrupted create may have.
    ctx.db.prepare(`UPDATE social_posts SET state = 'queued' WHERE workspace_id = ${ctx.db.workspace} AND state = 'uploading' AND source = 'smartpost'`).run();
    ctx.db.prepare(`UPDATE social_posts SET state = 'unknown', note = ? WHERE workspace_id = ${ctx.db.workspace} AND state = 'sending' AND source = 'smartpost'`)
      .run(msg('Shoutfetti stopped while sending this. Check SmartPost.'));
  }

  /** Whether a pass is in progress, so a lock can wait for it before the database is closed. */
  get busy(): boolean {
    return this.#busy;
  }

  async tick(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      noteBeat(this.ctx.db, this.ctx.clock());
      // Posting straight to the networks never waits on SmartPost: its slow answers, limits and errors stay on its own side.
      await Promise.all([
        (this.ctx.sendsElsewhere ? Promise.resolve() : this.direct.tick()).then(() => notifyMissed({ db: this.ctx.db, box: this.ctx.box, clock: this.ctx.clock })).catch(() => 0),
        this.#smartpost().catch((error) => write(this.ctx.db, 'problem', (error as Error).message)),
        this.#releases().catch((error) => console.error(`RELEASE CAMPAIGNS: ${(error as Error).stack}`)),
      ]);
    } finally {
      releasePlain();
      this.#busy = false;
    }
  }

  /** Approved campaigns whose version has reached its stores. */
  async #releases(): Promise<void> {
    const at = this.ctx.clock();
    if (at - this.#released < RELEASES_EVERY_MS) return;
    this.#released = at;
    await runReleases(this.ctx.db, at);
  }

  /** Whether SmartPost has anything to do. A person with their own accounts and nothing routed through SmartPost makes no call to it. */
  #smartpostNeeded(now: number): boolean {
    const { db } = this.ctx;
    if (!accounts(db).some((a) => placeOf(a) === 'direct')) return true;
    if (db.prepare(`SELECT 1 FROM social_posts WHERE workspace_id = ${db.workspace} AND source = 'smartpost' AND (state IN ('queued','uploading','sending','unknown') OR (state = 'scheduled' AND remote_ids != '[]')) LIMIT 1`).get()) return true;
    return autoFill(db) && slotLimit(db) > 0 && smartpostDrafts(db, now).length > 0;
  }

  async #smartpost(): Promise<void> {
    const { db, clock } = this.ctx;
    const now = clock();
    // Drafts that go straight to the person's own accounts need no room anywhere.
    if (socialIsLive(db) && autoFill(db) && now - this.#directFilled >= FILL_EVERY_MS) {
      this.#directFilled = now;
      fillDirect(db, 'auto-schedule', now);
    }
    if (!this.#smartpostNeeded(now)) return;
    await this.#work();
  }

  async #work(): Promise<void> {
    const { db, box, config, clock } = this.ctx;
    const now = clock();
    if (now - this.#last < (config.socialSimulated ? PRACTICE_PACE_MS : PACE_MS)) return;
    let client: SmartPost | null;
    try {
      client = smartpost(db, box, config);
    } catch (error) {
      write(db, 'problem', (error as Error).message);
      return;
    }
    if (!client) return;
    if (socialIsLive(db) && !this.ctx.sendsElsewhere) {
      const queued = db.prepare(`SELECT * FROM social_posts WHERE workspace_id = ${db.workspace} AND state = 'queued' AND source = 'smartpost' AND not_before <= ? ORDER BY scheduled_at, id LIMIT 1`).get(now);
      if (queued) {
        this.#last = now;
        await this.#send(client, queued);
        return;
      }
    }
    if (socialIsLive(db) && autoFill(db) && slotLimit(db) && now - this.#filled >= FILL_EVERY_MS && await this.#fill(client)) return;
    // Following up only reads, so it carries on even with posting switched off.
    const due = db.prepare(
      `SELECT * FROM social_posts WHERE workspace_id = ${db.workspace} AND state = 'scheduled' AND remote_ids != '[]' AND check_at <= ? ORDER BY check_at LIMIT 1`,
    ).get(now);
    if (due) {
      this.#last = now;
      await this.#follow(client, due);
    }
  }

  /**
   * With "schedule drafts as room opens" on, moves the earliest drafts that fit into the queue. Only when nothing is already
   * waiting, so the order stays earliest first. They are then sent like any scheduled post. True when something was queued.
   */
  async #fill(client: SmartPost): Promise<boolean> {
    const { db, clock } = this.ctx;
    this.#filled = clock();
    if (db.prepare(`SELECT 1 FROM social_posts WHERE workspace_id = ${db.workspace} AND state IN ('queued','uploading','sending')`).get()) return false;
    let room: number;
    try {
      room = slotLimit(db) - held(await client.scheduled());
    } catch {
      this.#filled = clock() - FILL_EVERY_MS + 15 * MINUTE; // only a look: try again in 15 minutes
      return false;
    }
    let added = 0;
    for (let i = 0; i < 25 && room > 0; i++) {
      const used = fillNext(db, 'auto-schedule', clock(), room);
      if (!used) break;
      room -= used;
      added++;
    }
    if (added) audit(db, 'auto-schedule', 'social.autofill', `${added} posts`);
    return added > 0;
  }

  #set(id: number, state: string, note = '', extra: Record<string, string | number> = {}): void {
    const columns = Object.keys(extra);
    this.ctx.db.prepare(`UPDATE social_posts SET state = ?, note = ?${columns.map((c) => `, ${c} = ?`).join('')} WHERE workspace_id = ${this.ctx.db.workspace} AND id = ?`)
      .run(state, note, ...Object.values(extra), id);
  }

  async #send(client: SmartPost, row: Row): Promise<void> {
    const { db, config, clock } = this.ctx;
    const id = Number(row.id);
    const post = getPost(db, id);
    const draft = { content: post.content, media: post.media, destinations: post.destinations, scheduledAt: post.scheduledAt };
    const replaces = post.replaces;
    if (post.scheduledAt < clock() + MINUTE) {
      this.#set(id, 'held', msg('Its time passed before it could be sent to SmartPost. Choose a new time.'));
      return;
    }
    let files;
    try {
      files = post.media.map((each) => getSocialMedia(db, each));
    } catch (error) {
      this.#set(id, 'failed', (error as Error).message);
      return;
    }
    if (files.some((f) => !existsSync(join(mediaDir(config.dataDir), f.file)))) {
      this.#set(id, 'failed', msg('This file is missing. Add it again.'));
      return;
    }
    // Checked again now; only the "5 minutes ahead" rule is relaxed for something already approved.
    const problems = checkPost({ ...draft, scheduledAt: clock() + 10 * MINUTE }, accounts(db), files, clock()).problems;
    if (problems.length) {
      this.#set(id, 'failed', problems.map((p) => p.message).join('; '));
      return;
    }
    this.#set(id, 'uploading');
    // A change takes the place of a post SmartPost already holds, so it needs no more room.
    if (!replaces && !(await this.#hasRoom(client, id, post.destinations.length))) return;
    const references: string[] = [];
    try {
      for (const file of files) {
        references.push(await client.upload({ path: plainPath(join(mediaDir(config.dataDir), file.file)), name: file.name, mime: file.mime, size: file.size }));
      }
    } catch (error) {
      // No post exists yet, so trying again cannot duplicate anything.
      this.#retryLater(row, error as SocialError, true);
      return;
    }
    // Looked at last, after the uploads: the original may have gone out or been removed.
    if (replaces && !(await this.#canReplace(client, row, replaces))) return;
    // It may have been cancelled, switched off or overtaken while uploading.
    if (db.prepare(`SELECT state FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(id)?.state !== 'uploading') return;
    if (!socialIsLive(db)) {
      this.#set(id, 'held', msg('Posting was switched off.'));
      return;
    }
    this.#set(id, 'sending', '', { references_: JSON.stringify(references) });
    if (replaces) {
      await this.#replace(client, row, replaces, remoteBody(draft, references), post.scheduledAt);
      return;
    }
    try {
      const ids = await client.create(remoteBody(draft, references));
      this.#scheduled(id, ids, post.scheduledAt);
    } catch (error) {
      const problem = error instanceof SocialError ? error : new SocialError(msg('Unexpected problem'), 'unknown');
      if (problem.outcome !== 'unknown') {
        this.#retryLater(row, problem, false);
        return;
      }
      // SmartPost's advice: look at the list before trying anything again.
      try {
        const matches = (await client.scheduled()).filter((p) => samePost(p, draft.content, draft.scheduledAt, draft.destinations.map((d) => d.accountId)));
        if (matches.length) {
          this.#scheduled(id, matches.map((m) => m.id), post.scheduledAt);
          return;
        }
      } catch {
        // Cannot tell: leave it for a person.
      }
      this.#set(id, 'unknown', msg('{reason} It may or may not be in SmartPost.', { reason: problem.message }));
      audit(db, 'publisher', 'social.unknown', `id ${id}`);
    }
  }

  async #canReplace(client: SmartPost, row: Row, remote: number): Promise<boolean> {
    let original: RemotePost;
    try {
      original = await client.get(remote);
    } catch (error) {
      if ((error as SocialError).status === 404) {
        if (this.ctx.db.prepare(`SELECT state FROM social_posts WHERE workspace_id = ${this.ctx.db.workspace} AND id = ?`).get(Number(row.id))?.state === 'uploading') {
          this.#set(Number(row.id), 'failed', msg('The original is no longer in SmartPost, so nothing was changed.'));
        }
      } else this.#retryLater(row, error as SocialError, true);
      return false;
    }
    if ((original.destinations ?? []).every((d) => d.status === 'scheduled')) return true;
    this.#set(Number(row.id), 'failed', msg('SmartPost has started publishing the original, so nothing was changed.'));
    return false;
  }

  /** Never creates a post: if the change cannot be made, the original is left as it was. */
  async #replace(client: SmartPost, row: Row, remote: number, body: Record<string, unknown>, scheduledAt: number): Promise<void> {
    const id = Number(row.id);
    try {
      const ids = await client.replace(remote, body);
      this.#scheduled(id, ids, scheduledAt);
      finishChange(this.ctx.db, id, remote, ids);
    } catch (error) {
      const problem = error instanceof SocialError ? error : new SocialError(msg('Unexpected problem'), 'unknown');
      if (problem.outcome !== 'unknown') {
        this.#retryLater(row, problem, false);
        return;
      }
      this.#set(id, 'unknown', msg('{reason} SmartPost may or may not have made the change.', { reason: problem.message }));
      audit(this.ctx.db, 'publisher', 'social.unknown', `id ${id}`);
    }
  }

  /**
   * SmartPost holds a limited number of posts, one for each account in a post. When the person has
   * said how many, this waits for room, so a long plan goes over as earlier posts are published.
   */
  async #hasRoom(client: SmartPost, id: number, needed: number): Promise<boolean> {
    const { db, clock } = this.ctx;
    const limit = slotLimit(db);
    if (!limit) return true;
    let used: number;
    try {
      used = held(await client.scheduled());
    } catch (error) {
      // Only a look: nothing was sent, so it does not count as a failed try.
      if (db.prepare(`SELECT state FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(id)?.state !== 'uploading') return false;
      const problem = error as SocialError;
      if (!socialIsLive(db)) this.#set(id, 'held', msg('Posting was switched off.'));
      else this.#set(id, 'queued', problem.message, { not_before: clock() + Math.max(15 * MINUTE, problem.retryAfterMs ?? 0) });
      return false;
    }
    // It may have been cancelled or switched off while looking.
    if (db.prepare(`SELECT state FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(id)?.state !== 'uploading') return false;
    if (used + needed <= limit) return true;
    const note = msg('Waiting for room in SmartPost: it is holding {used} of {limit} posts.', { used, limit });
    this.#set(id, 'queued', note);
    // Everything waits together, so a later, smaller post cannot keep taking an earlier one's place.
    db.prepare(`UPDATE social_posts SET note = ?, not_before = ? WHERE workspace_id = ${db.workspace} AND state = 'queued'`).run(note, clock() + HOUR);
    return false;
  }

  #scheduled(id: number, ids: number[], scheduledAt: number): void {
    // A first look soon, to catch media that fails processing.
    this.#set(id, 'scheduled', '', { remote_ids: JSON.stringify(ids), check_at: Math.min(this.ctx.clock() + 3 * MINUTE, scheduledAt + 3 * MINUTE) });
    write(this.ctx.db, 'problem', '');
  }

  #retryLater(row: Row, error: SocialError, uploading: boolean): void {
    const id = Number(row.id);
    const { db, clock } = this.ctx;
    // Switched off or held while this was in progress: it must not go back in the queue.
    const state = db.prepare(`SELECT state FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(id)?.state;
    if (state !== 'uploading' && state !== 'sending') return;
    if (error.outcome !== 'rejected' && !socialIsLive(db)) {
      this.#set(id, 'held', msg('Posting was switched off.'));
      return;
    }
    if (error.outcome === 'auth') {
      this.#set(id, 'queued', error.message, { not_before: clock() + 15 * MINUTE });
      write(db, 'problem', error.message);
      return;
    }
    if (error.outcome === 'rejected') {
      this.#set(id, 'failed', error.message);
      return;
    }
    const tries = Number(row.tries) + 1;
    if (tries >= MAX_TRIES && error.status !== 429) {
      this.#set(id, uploading ? 'failed' : 'held', msg('Gave up after {tries} tries. {message}', { tries, message: error.message }), { tries });
      return;
    }
    const wait = error.status === 429 ? error.retryAfterMs : Math.min(30, 2 ** tries) * MINUTE;
    this.#set(id, 'queued', error.message, { tries, not_before: clock() + wait });
  }

  async #follow(client: SmartPost, row: Row): Promise<void> {
    const { db, box, config, clock } = this.ctx;
    const id = Number(row.id);
    const now = clock();
    const ids: number[] = JSON.parse(row.remote_ids);
    const later = (at: number) => db.prepare(`UPDATE social_posts SET check_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(at, id);
    let found: RemotePost[];
    try {
      found = [];
      for (const remote of ids) found.push(await client.get(remote));
      const age = db.prepare("SELECT value FROM social WHERE key = 'accountsAt'").get();
      if (!age || now - Number(age.value) > REFRESH_ACCOUNTS_MS) {
        const again = smartpost(db, box, config);
        if (again) await refreshAccounts(db, again, now).catch(() => {});
      }
    } catch (error) {
      if ((error as SocialError).status === 404) {
        this.#set(id, 'cancelled', msg('It is no longer in SmartPost.'));
        return;
      }
      write(db, 'problem', (error as Error).message);
      later(now + Math.max(15 * MINUTE, (error as SocialError).retryAfterMs ?? 0));
      return;
    }
    write(db, 'problem', '');
    const destinations: DestinationResult[] = found.flatMap((p) => p.destinations ?? []).map((d) => ({
      accountId: Number(d.connectedAccountId), status: String(d.status),
      url: /^https:\/\//.test(d.publishedUrl ?? '') ? String(d.publishedUrl) : '',
      error: String(d.error ?? d.errorCode ?? '').slice(0, 300),
    }));
    const processing = found.flatMap((p) => p.mediaProcessing ?? []).map((m) => String(m.status));
    db.prepare(`UPDATE social_posts SET results = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(JSON.stringify({ destinations, processing }), id);
    const failed = destinations.filter((d) => d.status === 'failed');
    const published = destinations.filter((d) => d.status === 'published');
    if (processing.includes('failed')) {
      this.#set(id, 'failed', msg('SmartPost could not process the picture or video.'));
    } else if (destinations.length && failed.length + published.length === destinations.length) {
      const state = !failed.length ? 'published' : published.length ? 'partial' : 'failed';
      this.#set(id, state, failed.length ? msg('Check the accounts that failed, and their connection in SmartPost.') : '');
    } else {
      // Check rarely before its time, often just after, and give up following after two days.
      const since = now - Number(row.scheduled_at);
      if (since > 48 * HOUR) this.#set(id, 'unknown', msg('SmartPost never reported that this was published. Check SmartPost.'));
      else later(since < 0 ? (processing.includes('pending') ? now + 5 * MINUTE : Number(row.scheduled_at) + 3 * MINUTE) : since < HOUR ? now + 10 * MINUTE : now + 3 * HOUR);
    }
  }
}

const samePost = (remote: RemotePost, content: string, at: number, accountIds: number[]) =>
  (remote.content ?? '') === content && Math.abs(Date.parse(remote.postTime ?? '') - at) < MINUTE &&
  accountIds.every((a) => remote.destinations?.some((d) => Number(d.connectedAccountId) === a));
