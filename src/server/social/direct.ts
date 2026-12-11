// Posting straight to Facebook Pages and Instagram, without SmartPost. Shoutfetti does the publishing.
//
// Each account in a post has its own row, so one can succeed while another fails. Anything that cannot
// safely be repeated (asking Facebook to post, asking Instagram to publish) is recorded as "publishing"
// BEFORE the request, and a row left like that is never tried again: it becomes a failure that says to check.
//
// Facebook can hold a post for its time itself, so a Facebook post made at least 20 minutes ahead goes out even if this
// computer is off. Instagram cannot: Shoutfetti makes the post ready a few minutes before, and publishes at the time.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { msg } from '../../shared/i18n/core.ts';
import type { DestinationResult, SocialMedia } from '../../shared/social.ts';
import type { Config } from '../config.ts';
import type { DB } from '../db.ts';
import type { SecretBox } from '../secrets.ts';
import { audit } from '../db.ts';
import { UserError } from '../normalize.ts';
import { fetchPublic, publicMediaUrl, publicName, publish } from '../texting/public-media.ts';
import { accountToken, directToken, instagramClient, markReconnect, metaClient } from './meta-accounts.ts';
import { blueskyClient, blueskySession, markBlueskyReconnect } from './bluesky-accounts.ts';
import { forBluesky } from './bluesky.ts';
import { markNetworkReconnect, networkToken } from './network-accounts.ts';
import { LinkedIn, type NetworkKey, Pinterest, Threads } from './networks.ts';
import { SHARED_OF_PLATFORM, sharedClient } from '../managed/shared-client.ts';
import { X_LINK_UNITS } from '../managed/usage.ts';
import { markXReconnect, xClient, xToken } from './x-accounts.ts';
import { havenFor, markHavenReconnect } from './haven-accounts.ts';
import { markTiktokReconnect, tiktokClient, tiktokToken } from './tiktok-accounts.ts';
import { markYoutubeReconnect, noteYoutubeAudit, youtubeClient, youtubeToken } from './youtube-accounts.ts';
import type { Meta } from './meta.ts';
import { gifToMp4 } from './convert.ts';
import { getSocialMedia, mediaDir } from './media.ts';
import { plainPath } from '../vault/storage.ts';
import { getPost } from './posts.ts';
import { checkPost } from './rules.ts';
import { accounts, socialIsLive, write } from './settings.ts';
import { SocialError } from './smartpost.ts';
import type { SocialContext } from './publisher.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Facebook holds a post for its time only when it is at least this far ahead, and at most 29 days. */
const FACEBOOK_HOLDS_FROM = 20 * MINUTE;
const FACEBOOK_HOLDS_UNTIL = 29 * DAY;
/** Instagram's pictures are made ready this long before the time. */
const INSTAGRAM_PREPARES = 10 * MINUTE;
/** A post whose time went by while Shoutfetti was off is not published late. */
const TOO_LATE = 25 * MINUTE;
const MAX_TRIES = 4;
/** Instagram takes pictures up to 8 MB. */
const MAX_INSTAGRAM_PICTURE = 8 * 1024 * 1024;

type Row = Record<string, any>;
type Dest = {
  accountId: number; caption?: string; isStory?: boolean;
  youTubeTitle?: string; youTubeCategory?: number | null; youTubeMadeForKids?: boolean | null; youTubeShort?: boolean;
  tikTokMode?: 'draft' | 'direct'; tikTokVisibility?: string; tikTokComments?: boolean; tikTokDuet?: boolean; tikTokStitch?: boolean; tikTokOwnBrand?: boolean;
};

/** When each account's part of a post needs working on. Instagram is made ready just before; Facebook holds it itself when it can; the rest are sent at their time. */
export function dueFor(platform: string, destination: { isStory?: boolean }, scheduledAt: number, now: number): number {
  const lead = scheduledAt - now;
  const due = platform === 'instagram' ? scheduledAt - INSTAGRAM_PREPARES
    : platform === 'facebook' && !destination.isStory && lead >= FACEBOOK_HOLDS_FROM && lead <= FACEBOOK_HOLDS_UNTIL ? now
    : platform === 'facebook' && !destination.isStory && lead > FACEBOOK_HOLDS_UNTIL ? scheduledAt - 28 * DAY : scheduledAt;
  return Math.max(due, 0);
}

/** The reason kept on a post or an account whose time went by, so it can be found and moved. */
export const MISSED_LIKE = 'Its time passed%';

const wordsFor = (content: string, destination: Dest) => (destination.caption?.trim() ? destination.caption : content);

/** The post's own state, and what the screens show, from its accounts' rows. */
export function settlePost(db: DB, postId: number): void {
  const rows = db.prepare('SELECT * FROM social_direct WHERE post_id = ? ORDER BY rowid').all(postId);
  const shown = (state: string) => (state === 'published' ? 'published' : state === 'failed' ? 'failed' : state === 'publishing' ? 'sending' : 'scheduled');
  const destinations: DestinationResult[] = rows.map((r) => ({ accountId: Number(r.account_id), status: shown(String(r.state)), url: String(r.url), error: String(r.error) }));
  db.prepare(`UPDATE social_posts SET results = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(JSON.stringify({ destinations, processing: [] }), postId);
  if (!rows.length || rows.some((r) => ['pending', 'scheduled', 'ready', 'publishing'].includes(String(r.state)))) return;
  const failed = rows.filter((r) => r.state === 'failed').length;
  const state = !failed ? 'published' : failed === rows.length ? 'failed' : 'partial';
  db.prepare(`UPDATE social_posts SET state = ?, note = ? WHERE workspace_id = ${db.workspace} AND id = ? AND state = 'scheduled'`)
    .run(state, failed ? msg('Check the accounts that failed.') : '', postId);
}

export class DirectPublisher {
  ctx: SocialContext;
  meta: Meta;
  /** For an Instagram account signed in to directly, which is served from another host. */
  instagram: Meta;
  #busy = false;

  constructor(ctx: SocialContext) {
    this.ctx = ctx;
    this.meta = metaClient(ctx.config);
    this.instagram = instagramClient(ctx.config);
    // Asked, and no answer seen: it may be posted, so it is never asked again.
    const stuck = ctx.db.prepare("SELECT post_id, account_id FROM social_direct WHERE state = 'publishing'").all();
    for (const row of stuck) {
      ctx.db.prepare("UPDATE social_direct SET state = 'failed', error = ? WHERE post_id = ? AND account_id = ?")
        .run(msg('Shoutfetti stopped while sending this. Check the page itself: it may already be posted.'), row.post_id as number, row.account_id as number);
      this.#settle(Number(row.post_id));
    }
  }

  async tick(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await this.#work();
    } catch (error) {
      console.error(`DIRECT POSTING: ${(error as Error).stack ?? String(error)}`);
    } finally {
      this.#busy = false;
    }
  }

  async #work(): Promise<void> {
    const { db, clock } = this.ctx;
    if (!socialIsLive(db)) return;
    const now = clock();
    const queued = db.prepare(`SELECT * FROM social_posts WHERE workspace_id = ${db.workspace} AND source = 'direct' AND state = 'queued' AND not_before <= ? ORDER BY scheduled_at, id LIMIT 1`).get(now);
    if (queued) {
      this.#accept(queued);
      return;
    }
    const due = db.prepare(
      `SELECT d.*, p.scheduled_at, p.content, p.media, p.destinations FROM social_direct d JOIN social_posts p ON p.id = d.post_id
        WHERE p.workspace_id = ${db.workspace} AND p.source = 'direct' AND p.state = 'scheduled' AND d.state IN ('pending','scheduled','ready') AND d.due_at <= ? ORDER BY d.due_at LIMIT 1`,
    ).get(now);
    if (due) await this.#step(due);
  }

  #fail(post: number, account: number, why: string): void {
    this.ctx.db.prepare("UPDATE social_direct SET state = 'failed', error = ? WHERE post_id = ? AND account_id = ?").run(why.slice(0, 300), post, account);
    this.#settle(post);
  }

  /** Looks at a queued post once more, and gives each of its accounts a row to be worked on. */
  #accept(row: Row): void {
    const { db, config, clock } = this.ctx;
    const id = Number(row.id);
    const post = getPost(db, id);
    const hold = (state: 'held' | 'failed', note: string) => void db.prepare(`UPDATE social_posts SET state = ?, note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(state, note, id);
    if (post.scheduledAt < clock() + MINUTE) return hold('held', msg('Its time passed before it could be sent. Choose a new time.'));
    let files: Array<SocialMedia & { file: string }>;
    try {
      files = post.media.map((each) => getSocialMedia(db, each));
    } catch (error) {
      return hold('failed', (error as Error).message);
    }
    if (files.some((f) => !existsSync(join(mediaDir(config.dataDir), f.file)))) return hold('failed', msg('This file is missing. Add it again.'));
    // Checked again now; only the "far enough ahead" rules are relaxed for something already approved.
    const problems = checkPost({ content: post.content, media: post.media, destinations: post.destinations, scheduledAt: clock() + 20 * MINUTE }, accounts(db), files, clock()).problems;
    if (problems.length) return hold('failed', problems.map((p) => p.message).join('; '));
    for (const destination of post.destinations) {
      const account = accounts(db).find((a) => a.id === destination.accountId)!;
      const due = dueFor(account.platform, destination, post.scheduledAt, clock());
      db.prepare("INSERT OR IGNORE INTO social_direct (post_id, account_id, state, due_at) VALUES (?, ?, 'pending', ?)").run(id, destination.accountId, due);
    }
    db.prepare(`UPDATE social_posts SET state = 'scheduled', note = '', check_at = 0 WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
    this.#settle(id);
  }

  /** The post's own state, and what the screens show, from its accounts' rows. */
  #settle(postId: number): void {
    settlePost(this.ctx.db, postId);
  }

  async #step(row: Row): Promise<void> {
    const { db, box, config, clock } = this.ctx;
    const post = Number(row.post_id);
    const accountId = Number(row.account_id);
    const account = accounts(db).find((a) => a.id === accountId);
    if (!account) return this.#fail(post, accountId, msg('This account is no longer connected.'));
    if (account.needsReactivation) return this.#fail(post, accountId, msg('This account needs to be connected again under Social.'));
    const when = Number(row.scheduled_at);
    const now = clock();
    // Never publish something whose time was missed by a long way.
    if (row.state !== 'scheduled' && now - when > TOO_LATE) {
      return this.#fail(post, accountId, msg('Its time passed while Shoutfetti was not running, so it was not posted late.'));
    }
    // Through the service's own developer app (the hosted edition), a post uses a unit of that network's allowance first. A post with a link
    // costs X 13 times as much, so it uses 14 units. The service can say no (the plan's allowance, a limit for everyone, a switch).
    const through = sharedClient();
    const network = SHARED_OF_PLATFORM[account.platform];
    if (through && network && through.networks.includes(network) && row.state === 'scheduled') {
      try {
        await through.consume(network, network === 'x' && /https?:\/\//i.test(String(row.content)) ? X_LINK_UNITS : 1);
      } catch (error) {
        return this.#fail(post, accountId, error instanceof Error ? error.message : msg('This post was not approved.'));
      }
    }
    try {
      if (account.platform === 'x') {
        await this.#x(row, await xToken(db, box, config, now, accountId));
        return;
      }
      if (account.platform === 'linkedin' || account.platform === 'pinterest' || account.platform === 'threads') {
        await this.#network(row, account.platform, await networkToken(db, box, config, account.platform, accountId, now));
        return;
      }
      if (account.platform === 'bluesky') {
        await this.#bluesky(row, await blueskySession(db, box, config, accountId));
        return;
      }
      if (account.platform === 'youtube') {
        await this.#youtube(row, await youtubeToken(db, box, config, now, accountId));
        return;
      }
      if (account.platform === 'haven') {
        await this.#haven(row);
        return;
      }
      if (account.platform === 'tiktok') {
        await this.#tiktok(row, await tiktokToken(db, box, config, now, accountId));
        return;
      }
      const found = await accountToken(db, box, config, accountId, now);
      if (!found) return this.#fail(post, accountId, msg('This account is no longer connected.'));
      if (found.account.platform === 'facebook') await this.#facebook(row, found.account.pageId, found.token);
      else await this.#instagram(row, found.account.igId, found.token, found.account.login === 'instagram' ? this.instagram : this.meta);
    } catch (error) {
      this.#problem(row, error instanceof SocialError ? error : new SocialError(msg('Unexpected problem'), 'unknown'));
    }
  }

  /** What an error from Meta means for one account's post. */
  #problem(row: Row, error: SocialError): void {
    const { db, clock } = this.ctx;
    const post = Number(row.post_id);
    const accountId = Number(row.account_id);
    const current = db.prepare('SELECT state, tries FROM social_direct WHERE post_id = ? AND account_id = ?').get(post, accountId);
    if (!current || current.state === 'published' || current.state === 'failed') return;
    if (error.outcome === 'auth') {
      const platform = accounts(db).find((a) => a.id === accountId)?.platform;
      if (platform === 'x') markXReconnect(db, accountId);
      else if (platform === 'bluesky') markBlueskyReconnect(db, accountId);
      else if (platform === 'linkedin' || platform === 'pinterest' || platform === 'threads') markNetworkReconnect(db, platform, accountId);
      else if (platform === 'youtube') markYoutubeReconnect(db, accountId);
      else if (platform === 'tiktok') markTiktokReconnect(db, accountId);
      else if (platform === 'haven') markHavenReconnect(db);
      else markReconnect(db, accountId);
      return this.#fail(post, accountId, error.message);
    }
    if (error.outcome === 'rejected') return this.#fail(post, accountId, error.message);
    // Asked to post and no clear answer: it may be posted, so it is not asked again.
    if (current.state === 'publishing') {
      return this.#fail(post, accountId, msg('{reason} It may or may not have been posted. Check the page.', { reason: error.message }));
    }
    const tries = Number(current.tries) + 1;
    if (tries >= MAX_TRIES && error.outcome !== 'busy') return this.#fail(post, accountId, msg('Gave up after {tries} tries. {message}', { tries, message: error.message }));
    const wait = error.outcome === 'busy' ? Math.max(error.retryAfterMs, 5 * MINUTE) : Math.min(30, 2 ** tries) * MINUTE;
    db.prepare("UPDATE social_direct SET tries = ?, due_at = ?, error = '' WHERE post_id = ? AND account_id = ?").run(tries, clock() + wait, post, accountId);
    write(db, 'problem', error.message);
  }

  #set(row: Row, fields: Record<string, string | number>): void {
    const columns = Object.keys(fields);
    this.ctx.db.prepare(`UPDATE social_direct SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE post_id = ? AND account_id = ?`)
      .run(...Object.values(fields), Number(row.post_id), Number(row.account_id));
  }

  #files(row: Row) {
    return (JSON.parse(row.media) as number[]).map((id) => {
      const m = getSocialMedia(this.ctx.db, id);
      return { ...m, path: plainPath(join(mediaDir(this.ctx.config.dataDir), m.file)) };
    });
  }

  // ---- TikTok -----------------------------------------------------------------------------------

  async #tiktok(row: Row, token: string): Promise<void> {
    const { clock } = this.ctx;
    const tiktok = tiktokClient(this.ctx.config);
    const post = Number(row.post_id);
    const account = Number(row.account_id);
    if (row.state === 'scheduled') {
      const status = await tiktok.status(token, String(row.remote_id));
      if (status.state === 'PUBLISH_COMPLETE') {
        this.#set(row, { state: 'published' });
      } else if (status.state === 'SEND_TO_USER_INBOX') {
        this.#set(row, { state: 'published' });
        this.#settle(post);
        this.ctx.db.prepare(`UPDATE social_posts SET note = ? WHERE workspace_id = ${this.ctx.db.workspace} AND id = ? AND state = 'published'`).run(msg('Waiting in your TikTok drafts: open TikTok and tap the notification to post it.'), post);
        return;
      } else if (status.state === 'FAILED') {
        this.#set(row, { state: 'failed', error: status.reason ? msg('TikTok refused the video: {reason}', { reason: status.reason }) : msg('TikTok refused the video.') });
      } else if (clock() - Number(row.scheduled_at) > 40 * MINUTE) {
        this.#set(row, { state: 'failed', error: msg('TikTok did not finish with the video. Check TikTok.') });
      } else {
        this.#set(row, { due_at: clock() + 30_000 });
      }
      this.#settle(post);
      return;
    }
    const destination = (JSON.parse(row.destinations) as Dest[]).find((d) => d.accountId === account)!;
    const file = this.#files(row)[0]!;
    const mode = destination.tikTokMode === 'direct' ? 'direct' : 'draft';
    const title = wordsFor(String(row.content), destination).slice(0, 2200);
    const choice = String(destination.tikTokVisibility ?? '');
    if (mode === 'direct') {
      // TikTok says what this account may choose right now, and how long a video may be, so this never guesses.
      const info = await tiktok.creatorInfo(token);
      if (!info.visibilities.includes(choice)) return this.#fail(post, account, msg('TikTok does not offer that choice of who can watch for this account. Choose another.'));
      if (file.duration && file.duration > info.maxSeconds) return this.#fail(post, account, msg('This video is longer than TikTok allows this account to post.'));
    }
    const init = await tiktok.init(token, mode, file, {
      title, visibility: choice, comments: Boolean(destination.tikTokComments), duet: Boolean(destination.tikTokDuet),
      stitch: Boolean(destination.tikTokStitch), ownBrand: Boolean(destination.tikTokOwnBrand),
    });
    // TikTok posts as soon as the whole file has arrived, so from here this is never repeated.
    this.#set(row, { state: 'publishing', remote_id: init.publishId });
    try {
      await tiktok.upload(init, file);
    } catch (error) {
      // TikTok publishes only a whole file, so a broken upload posted nothing.
      return this.#fail(post, account, msg('The upload to TikTok did not finish, so nothing was posted. {reason}', { reason: (error as Error).message }));
    }
    this.#set(row, { state: 'scheduled', remote_id: init.publishId, container: mode, due_at: clock() + 15_000, tries: 0 });
    this.#settle(post);
  }

  // ---- YouTube ----------------------------------------------------------------------------------

  async #youtube(row: Row, token: string): Promise<void> {
    const { clock } = this.ctx;
    const youtube = youtubeClient(this.ctx.config);
    const when = Number(row.scheduled_at);
    if (row.state === 'scheduled') {
      const status = await youtube.status(token, String(row.remote_id));
      const short = (JSON.parse(row.destinations) as Dest[]).find((d) => d.accountId === Number(row.account_id))?.youTubeShort;
      if (status.privacy === 'public') {
        noteYoutubeAudit(this.ctx.db, 'passed');
        this.#set(row, { state: 'published', url: short ? `https://www.youtube.com/shorts/${row.remote_id}` : `https://youtu.be/${row.remote_id}` });
      } else if (status.upload === 'rejected' || status.upload === 'failed') {
        this.#set(row, { state: 'failed', error: (status.failure ? msg('YouTube refused the video: {reason}', { reason: status.failure }) : msg('YouTube refused the video.')) });
      } else if (status.upload === 'processed' || clock() - when > 30 * MINUTE) {
        // Sent as public, yet private once YouTube has handled it: the Google project has not been audited.
        noteYoutubeAudit(this.ctx.db, 'private');
        this.#set(row, { state: 'failed', error: msg('YouTube kept the video private. Videos from a Google project that has not been audited stay private. See the YouTube guide.') });
      } else {
        this.#set(row, { due_at: clock() + MINUTE });
      }
      this.#settle(Number(row.post_id));
      return;
    }
    const destination = (JSON.parse(row.destinations) as Dest[]).find((d) => d.accountId === Number(row.account_id))!;
    const file = this.#files(row)[0]!;
    let words = wordsFor(String(row.content), destination);
    if (destination.youTubeShort && !/#shorts\b/i.test(`${destination.youTubeTitle ?? ''} ${words}`)) words = `${words}\n\n#Shorts`.trim();
    // The place to send the video is kept as soon as it exists, so a stopped upload carries on and never starts a second video.
    let session = String(row.container);
    if (!session) {
      session = await youtube.startUpload(token, file, {
        title: String(destination.youTubeTitle ?? '').trim().slice(0, 100), description: words.slice(0, 5000),
        categoryId: String(destination.youTubeCategory ?? 22), madeForKids: destination.youTubeMadeForKids === true,
      });
      this.#set(row, { container: session });
    }
    const id = await youtube.upload(session, token, file);
    this.#set(row, { state: 'scheduled', remote_id: id, container: '', due_at: clock() + 30_000, tries: 0 });
    this.#settle(Number(row.post_id));
  }

  // ---- Haven ------------------------------------------------------------------------------------

  /**
   * The agent is given a key for this exact post and circle and returns the first result for it every time, so unlike the
   * others this is safe to ask again after an unclear answer. That is why the row is not marked "publishing".
   */
  async #haven(row: Row): Promise<void> {
    const { db, box } = this.ctx;
    const found = havenFor(db, box, Number(row.account_id));
    if (!found) return this.#fail(Number(row.post_id), Number(row.account_id), msg('This account is no longer connected.'));
    const destination = (JSON.parse(row.destinations) as Dest[]).find((d) => d.accountId === Number(row.account_id))!;
    const file = this.#files(row)[0];
    const id = await found.agent.post(found.circle.id, `shoutfetti-${row.post_id}-${row.account_id}`, {
      text: wordsFor(String(row.content), destination),
      file: file ? { path: file.path, name: file.name, mime: file.mime } : undefined,
    });
    this.#set(row, { state: 'published', remote_id: id });
    this.#settle(Number(row.post_id));
  }

  // ---- X ----------------------------------------------------------------------------------------

  async #x(row: Row, auth: { token: string; username: string }): Promise<void> {
    const x = xClient(this.ctx.config);
    const destination = (JSON.parse(row.destinations) as Dest[]).find((d) => d.accountId === Number(row.account_id))!;
    const words = wordsFor(String(row.content), destination);
    const ids: string[] = [];
    // Uploads are only files waiting at X, so doing them again after a crash does no harm.
    for (const file of this.#files(row)) {
      ids.push(file.kind === 'video' ? await x.uploadVideo(auth.token, file, this.ctx.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)))) : await x.uploadSmall(auth.token, file));
    }
    // From here the request may make a post, which X bills for, so it is never repeated.
    this.#set(row, { state: 'publishing' });
    const id = await x.post(auth.token, words, ids);
    this.#set(row, { state: 'published', remote_id: id, url: `https://x.com/${auth.username}/status/${id}` });
    this.#settle(Number(row.post_id));
  }

  // ---- LinkedIn, Pinterest, Threads (beta) -----------------------------------------------------

  /** Shown on the pin: its first line, kept short. */
  #pinTitle(words: string): string {
    const line = words.split('\n').find((l) => l.trim())?.trim() ?? '';
    return ([...line].length > 100 ? `${[...line].slice(0, 99).join('').trimEnd()}…` : line) || 'Pin';
  }

  async #network(row: Row, platform: NetworkKey, auth: Awaited<ReturnType<typeof networkToken>>): Promise<void> {
    const { config } = this.ctx;
    const destination = (JSON.parse(row.destinations) as Array<Dest & { pinterestUrl?: string }>).find((d) => d.accountId === Number(row.account_id))!;
    const words = wordsFor(String(row.content), destination);
    const sleep = this.ctx.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    const files = this.#files(row);
    let url: string;
    if (platform === 'linkedin') {
      const li = new LinkedIn(config);
      const media = files.length ? await li.upload(auth.token, auth.account.remoteId, files, sleep) : null;
      this.#set(row, { state: 'publishing' });
      const id = await li.post(auth.token, auth.account.remoteId, words, media);
      url = `https://www.linkedin.com/feed/update/${id}`;
    } else if (platform === 'pinterest') {
      if (!auth.account.extra.board) return this.#fail(Number(row.post_id), Number(row.account_id), msg('Choose a Pinterest board for this account under Social.'));
      this.#set(row, { state: 'publishing' });
      const id = await new Pinterest(config).pin(auth.token, { board: auth.account.extra.board, title: this.#pinTitle(words), description: words, link: destination.pinterestUrl?.trim() || undefined, files }, sleep);
      url = `https://www.pinterest.com/pin/${id}/`;
    } else {
      const th = new Threads(config);
      const media = [];
      for (const f of files) media.push({ kind: f.kind === 'video' ? 'video' as const : 'image' as const, url: await this.#publicUrl(f) });
      const container = await th.prepare(auth.account.remoteId, auth.token, words, media, sleep);
      this.#set(row, { state: 'publishing' });
      url = await th.publish(auth.account.remoteId, auth.token, container);
    }
    this.#set(row, { state: 'published', url });
    this.#settle(Number(row.post_id));
  }

  // ---- Bluesky ----------------------------------------------------------------------------------

  async #bluesky(row: Row, session: Awaited<ReturnType<typeof blueskySession>>): Promise<void> {
    const bluesky = blueskyClient(this.ctx.config);
    const destination = (JSON.parse(row.destinations) as Dest[]).find((d) => d.accountId === Number(row.account_id))!;
    const words = wordsFor(String(row.content), destination);
    // Pictures are only files waiting at Bluesky, so uploading them again after a crash does no harm.
    const blobs = [];
    for (const file of this.#files(row)) blobs.push(await bluesky.uploadPicture(session, await forBluesky(file.path)));
    // From here the request makes the post, so it is never repeated.
    this.#set(row, { state: 'publishing' });
    const url = await bluesky.post(session, words, blobs);
    this.#set(row, { state: 'published', url });
    this.#settle(Number(row.post_id));
  }

  // ---- Facebook ---------------------------------------------------------------------------------

  async #facebook(row: Row, pageId: string, token: string): Promise<void> {
    const { clock } = this.ctx;
    const when = Number(row.scheduled_at);
    if (row.state === 'scheduled') return this.#facebookCheck(row, token);
    const destination = (JSON.parse(row.destinations) as Dest[]).find((d) => d.accountId === Number(row.account_id))!;
    const words = wordsFor(String(row.content), destination);
    const files = this.#files(row);
    if (destination.isStory) return this.#facebookStory(row, pageId, token, files[0]!);
    const lead = when - clock();
    const hold = lead >= FACEBOOK_HOLDS_FROM && lead <= FACEBOOK_HOLDS_UNTIL ? when : 0;
    // Pictures go up first without being shown. A second look after a failure only makes more unshown pictures.
    const photos: string[] = [];
    // One picture is a post of its own and carries the words; several are uploaded now and attached to one post.
    if (files.length > 1) {
      for (const file of files) photos.push((await this.meta.facebookPhoto(pageId, token, file, { hidden: true })).id);
    }
    // From here the request may make a post, so it is never repeated.
    this.#set(row, { state: 'publishing' });
    let remote: string;
    if (files.length === 1 && files[0]!.kind === 'video') {
      remote = await this.meta.facebookVideo(pageId, token, files[0]!, { description: words, scheduledAt: hold || undefined });
    } else if (files.length === 1) {
      remote = (await this.meta.facebookPhoto(pageId, token, files[0]!, { caption: words, scheduledAt: hold || undefined })).postId;
    } else {
      remote = await this.meta.facebookFeed(pageId, token, { message: words, photoIds: photos, scheduledAt: hold || undefined });
    }
    if (hold) {
      this.#set(row, { state: 'scheduled', remote_id: remote, due_at: when + 2 * MINUTE, tries: 0 });
    } else {
      const link = await this.meta.facebookStatus(remote, token).catch(() => ({ published: true, url: '' }));
      this.#set(row, { state: 'published', remote_id: remote, url: link.url });
    }
    this.#settle(Number(row.post_id));
  }

  /** A Story is made at its time, and shows no words. A picture goes up unseen first, and a video is sent to Meta's own place for it. */
  async #facebookStory(row: Row, pageId: string, token: string, file: { path: string; name: string; mime: string; size: number; kind: string }): Promise<void> {
    let remote: string;
    if (file.kind === 'video') {
      const video = await this.meta.facebookVideoStory(pageId, token, file);
      this.#set(row, { state: 'publishing' });
      remote = await this.meta.facebookVideoStoryFinish(pageId, token, video);
    } else {
      const photo = await this.meta.facebookPhoto(pageId, token, file, { story: true });
      this.#set(row, { state: 'publishing' });
      remote = await this.meta.facebookPhotoStory(pageId, token, photo.id);
    }
    this.#set(row, { state: 'published', remote_id: remote });
    this.#settle(Number(row.post_id));
  }

  /** Facebook was given the post to hold. Afterwards, this only looks that it went out. */
  async #facebookCheck(row: Row, token: string): Promise<void> {
    const { clock } = this.ctx;
    const status = await this.meta.facebookStatus(String(row.remote_id), token);
    if (status.published) {
      this.#set(row, { state: 'published', url: status.url });
    } else if (clock() - Number(row.scheduled_at) > 30 * MINUTE) {
      this.#set(row, { state: 'failed', error: msg('Facebook did not post it at its time. Check the page, or schedule it again.') });
    } else {
      this.#set(row, { due_at: clock() + 5 * MINUTE });
    }
    this.#settle(Number(row.post_id));
  }

  // ---- Instagram --------------------------------------------------------------------------------

  /** A public address for a picture, which Instagram fetches itself. It expires after a few days. */
  async #pictureUrl(file: { path: string; mime: string; size: number }): Promise<string> {
    if (file.size > MAX_INSTAGRAM_PICTURE) throw new SocialError(msg('Instagram pictures can be 8 MB at most.'), 'rejected');
    return this.#publicUrl(file);
  }

  /** A public address the network can fetch the file from. */
  async #publicUrl(file: { path: string; mime: string }): Promise<string> {
    const { db, config, clock } = this.ctx;
    const token = publish(db, readFileSync(file.path), file.mime, clock());
    const name = publicName(db, token)!;
    const found = fetchPublic(db, name, clock());
    // With a Cloudflare Worker, Instagram fetches it from there, so it goes there first.
    if (this.ctx.publishPicture && found) await this.ctx.publishPicture(name, found.data, found.type, 3);
    return publicMediaUrl(config, name);
  }

  async #instagram(row: Row, igId: string, token: string, client: Meta): Promise<void> {
    const { clock } = this.ctx;
    const when = Number(row.scheduled_at);
    if (row.state === 'ready') return this.#instagramPublish(row, igId, token, client);
    const destination = (JSON.parse(row.destinations) as Dest[]).find((d) => d.accountId === Number(row.account_id))!;
    const words = wordsFor(String(row.content), destination);
    // Instagram takes no GIF, so each is made into a short video first.
    const files = this.#files(row).map((f) => (f.kind === 'gif' ? { ...f, ...gifToMp4(f.path), kind: 'video' as const } : f));
    let container: string;
    if (destination.isStory) {
      container = await client.instagramStory(igId, token, files[0]!.kind === 'video' ? files[0]! : { imageUrl: await this.#pictureUrl(files[0]!) });
    } else if (files[0]!.kind === 'video' && files.length === 1) {
      container = await client.instagramReel(igId, token, files[0]!, words);
    } else if (files.length === 1) {
      container = await client.instagramImage(igId, token, { imageUrl: await this.#pictureUrl(files[0]!), caption: words });
    } else {
      const children: string[] = [];
      for (const file of files) {
        children.push(file.kind === 'video'
          ? await client.instagramVideoItem(igId, token, file)
          : await client.instagramImage(igId, token, { imageUrl: await this.#pictureUrl(file), carouselItem: true }));
      }
      // A video in a carousel must be finished before the carousel is made. If it is not soon, this is tried again later.
      for (const [i, child] of children.entries()) {
        if (files[i]!.kind !== 'video') continue;
        let status = await client.instagramStatus(child, token);
        for (let tries = 0; status === 'working' && tries < 36; tries++) {
          await (this.ctx.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(5000);
          status = await client.instagramStatus(child, token);
        }
        if (status === 'failed') return this.#fail(Number(row.post_id), Number(row.account_id), msg('Instagram could not process the picture or video.'));
        if (status === 'working') throw new SocialError(msg('Instagram is still processing a video. Shoutfetti will try again.'), 'busy');
      }
      container = await client.instagramCarousel(igId, token, children, words);
    }
    // Ready is only a place waiting, so making it twice after a crash does no harm.
    this.#set(row, { state: 'ready', container, due_at: Math.max(when, clock()), tries: 0 });
    this.#settle(Number(row.post_id));
  }

  async #instagramPublish(row: Row, igId: string, token: string, client: Meta): Promise<void> {
    const { db, clock } = this.ctx;
    const container = String(row.container);
    const status = await client.instagramStatus(container, token);
    if (status === 'failed') return this.#fail(Number(row.post_id), Number(row.account_id), msg('Instagram could not process the picture or video.'));
    if (status === 'working') {
      // Videos take a while: look again soon.
      this.#set(row, { due_at: clock() + 30_000 });
      return;
    }
    if (!socialIsLive(db)) return;
    this.#set(row, { state: 'publishing' });
    const media = await client.instagramPublish(igId, token, container);
    const url = await client.instagramLink(media, token).catch(() => '');
    this.#set(row, { state: 'published', remote_id: media, url });
    this.#settle(Number(row.post_id));
  }
}

/**
 * Takes a direct post back from Facebook (where it may be held) before it is cancelled or moved.
 * Returns normally when nothing remains out there; throws when something could not be removed.
 */
export async function withdraw(db: DB, box: SecretBox, config: Config, postId: number): Promise<void> {
  const meta = metaClient(config);
  for (const row of db.prepare("SELECT * FROM social_direct WHERE post_id = ? AND state IN ('scheduled','publishing')").all(postId)) {
    if (row.state === 'publishing') throw new UserError(msg('It is being sent right now. Try again in a moment.'), 409);
    const account = accounts(db).find((a) => a.id === Number(row.account_id));
    if (account?.platform === 'youtube') throw new UserError(msg('This video is already on YouTube. Change or delete it in YouTube Studio.'), 409);
    const found = directToken(db, box, Number(row.account_id));
    if (!found) continue;
    try {
      await meta.facebookDelete(String(row.remote_id), found.token);
    } catch (error) {
      // Already gone is as good as removed.
      if ((error as SocialError).status !== 404 && (error as SocialError).status !== 400) throw new UserError((error as Error).message, 409);
    }
  }
  db.prepare('DELETE FROM social_direct WHERE post_id = ?').run(postId);
  audit(db, 'social', 'social.direct.withdraw', `id ${postId}`);
}
