// The social part of the API. Connecting and switching on need a passkey session, never a token.
import { openStored } from '../vault/storage.ts';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Context, Hono } from 'hono';
import { msg } from '../../shared/i18n/core.ts';
import type { SocialDraft } from '../../shared/social.ts';
import type { Scope } from '../auth.ts';
import type { Config } from '../config.ts';
import type { DB } from '../db.ts';
import { flyerImage, getFlyer } from '../flyers.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { addSocialMedia, deleteSocialMedia, getSocialMedia, listSocialMedia, mediaDir } from './media.ts';
import { cancelOutside, outsideFile, outsidePosts, prepareEdit } from './outside.ts';
import { editVideo, setAllKids, waitingVideos } from './youtube-edit.ts';
import { missedPosts, recentDowntime, rescheduleAllMissed, rescheduleMissed } from './missed.ts';
import { applyMove, refreshMove, startFinish, startPreview } from './move.ts';
import * as posts from './posts.ts';
import { checkInstagram, directAccounts, directToken, disconnectInstagram, disconnectMeta, finishInstagramLogin, finishLogin, markReconnect, metaClient, saveInstagramApp, saveMetaApp, startInstagramLogin, startLogin } from './meta-accounts.ts';
import { connectHaven, disconnectHaven, refreshHaven } from './haven-accounts.ts';
import { disconnectTiktok, finishTiktokLogin, saveTiktokApp, startTiktokLogin } from './tiktok-accounts.ts';
import { disconnectYoutube, finishYoutubeLogin, saveYoutubeApp, startYoutubeLogin } from './youtube-accounts.ts';
import { NETWORKS, disconnectNetwork, finishNetworkLogin, saveNetworkApp, setPinterestBoard, startNetworkLogin } from './network-accounts.ts';
import { connectBluesky, disconnectBluesky } from './bluesky-accounts.ts';
import { disconnectX, finishXLogin, saveXApp, startXLogin } from './x-accounts.ts';
import { connect, disconnect, refreshAccounts, setAutoFill, setSlotLimit, setSocialLive, smartpost, socialStatus, write } from './settings.ts';
import { approveRelease, cancelRelease, chooseAccount, getRelease, listReleases, markLive, saveRelease } from './releases.ts';
import { SocialError } from './smartpost.ts';

/**
 * Where to go after coming back from another site's sign-in. Not a redirect: a browser holds back a "strict" sign-in cookie for a
 * whole redirect chain that started on another site, so the person would land signed out. A page of our own that moves on by
 * itself is a fresh, same-site navigation, so they stay signed in.
 */
const backTo = (c: Context<any>, back: string) => {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="0;url=${back}"><title>Shoutfetti</title></head><body><p><a href="${back}">${msg('Continue to Shoutfetti')}</a></p></body></html>`);
};

export interface SocialRouteHelpers {
  need: (c: Context<any>, scope: Scope) => { actor: string };
  needSession: (c: Context<any>) => { actor: string };
  body: <T>(c: Context<any>) => Promise<T>;
  clock: () => number;
  /** Hosted edition with a send queue: scheduled posts are sealed for the send worker, and are taken back before they are changed. */
  queue?: { takeBack(postId: number): void; takeBackAll(): Promise<void>; soon(): void } | null;
}

/** Changes that can touch many scheduled posts at once. */
const MANY = new Set(['/api/social/live', '/api/social/move/apply', '/api/social/move/finish', '/api/social/missed/reschedule-all', '/api/social/apply', '/api/social/token', '/api/social/drafts/bulk']);
const ONE = /^\/api\/social\/(?:posts|missed)\/(\d{1,15})(?:\/|$)/;

export function socialRoutes(app: Hono<any>, db: DB, config: Config, box: SecretBox, h: SocialRouteHelpers): void {
  const { need, needSession, body, clock } = h;
  const id = (c: Context<any>) => Number(c.req.param('id'));
  const client = () => smartpost(db, box, config);
  const status = () => socialStatus(db, config);

  const queue = h.queue;
  if (queue) {
    // A sealed post is taken back before its customer changes, moves or cancels it, so the send worker cannot send the old version
    // meanwhile. If it is going out at this very moment, the change is refused and nothing has been altered.
    app.use('/api/social/*', async (c, next) => {
      if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
      try {
        need(c, 'read');
      } catch {
        return next(); // not signed in: the route says so itself, and nothing is taken back for a stranger
      }
      const one = ONE.exec(c.req.path);
      if (one) queue.takeBack(Number(one[1]));
      else if (MANY.has(c.req.path)) await queue.takeBackAll();
      try {
        await next();
      } finally {
        queue.soon();
      }
    });
  }

  app.get('/api/social', (c) => {
    need(c, 'read');
    return c.json(status());
  });
  app.put('/api/social/token', async (c) => {
    const who = needSession(c);
    const input = await body<{ token?: string }>(c);
    await connect(db, box, config, String(input.token ?? ''), who.actor, clock());
    return c.json(status());
  });
  app.delete('/api/social/token', (c) => {
    disconnect(db, needSession(c).actor);
    return c.json(status());
  });
  app.post('/api/social/live', async (c) => {
    const who = needSession(c);
    const input = await body<{ on?: boolean }>(c);
    setSocialLive(db, input.on === true, who.actor);
    return c.json(status());
  });
  app.put('/api/social/auto-fill', async (c) => {
    const who = need(c, 'send');
    setAutoFill(db, (await body<{ on?: boolean }>(c)).on, who.actor);
    return c.json(status());
  });
  app.put('/api/social/limit', async (c) => {
    const who = need(c, 'send');
    setSlotLimit(db, (await body<{ limit?: number }>(c)).limit, who.actor);
    return c.json(status());
  });
  app.post('/api/social/accounts/refresh', async (c) => {
    need(c, 'edit');
    const connected = client();
    if (!connected) throw new UserError(msg('Connect SmartPost first.'), 409);
    await refreshAccounts(db, connected, clock());
    return c.json(status());
  });

  // Facebook and Instagram, connected straight to Meta with the owner's own Meta app.
  app.put('/api/social/meta/app', async (c) => {
    const who = needSession(c);
    saveMetaApp(db, box, await body(c), who.actor);
    return c.json(status());
  });
  app.post('/api/social/meta/login', (c) => {
    needSession(c);
    return c.json({ url: startLogin(db, config, clock()) });
  });
  // Meta sends the person's browser back here. Their sign-in cookie is not sent on a return from another site,
  // so this is protected by the single-use state made when the login started, not by the cookie.
  app.get('/api/social/meta/callback', async (c) => {
    const back = `${config.origin}/#/social/connection`;
    if (c.req.query('error')) {
      write(db, 'metaProblem', msg('Facebook did not give permission, so nothing was connected.'));
      return backTo(c, back);
    }
    try {
      await finishLogin(db, box, config, String(c.req.query('code') ?? ''), String(c.req.query('state') ?? ''), clock(), 'meta');
    } catch (error) {
      write(db, 'metaProblem', (error as Error).message);
    }
    return backTo(c, back);
  });
  app.post('/api/social/meta/check', async (c) => {
    need(c, 'edit');
    const meta = metaClient(config);
    for (const account of directAccounts(db)) {
      const found = directToken(db, box, account.id);
      if (!found || account.platform !== 'facebook') continue;
      try {
        await meta.checkPage(account.pageId, found.token);
      } catch (error) {
        if ((error as SocialError).outcome === 'auth') markReconnect(db, account.id);
      }
    }
    return c.json(status());
  });
  app.delete('/api/social/meta', (c) => {
    disconnectMeta(db, needSession(c).actor);
    return c.json(status());
  });

  // Instagram, signed in to directly with an Instagram app of the owner's own. No Facebook Page is needed.
  app.put('/api/social/instagram/app', async (c) => {
    const who = needSession(c);
    saveInstagramApp(db, box, await body(c), who.actor);
    return c.json(status());
  });
  app.post('/api/social/instagram/login', (c) => {
    needSession(c);
    return c.json({ url: startInstagramLogin(db, config, clock()) });
  });
  // Like the Facebook way back: protected by the single-use state, because no sign-in cookie comes with it.
  app.get('/api/social/instagram/callback', async (c) => {
    const back = `${config.origin}/#/social/connection`;
    if (c.req.query('error')) {
      write(db, 'metaIgProblem', msg('Instagram did not give permission, so nothing was connected.'));
      return backTo(c, back);
    }
    try {
      await finishInstagramLogin(db, box, config, String(c.req.query('code') ?? ''), String(c.req.query('state') ?? ''), clock(), 'instagram');
    } catch (error) {
      write(db, 'metaIgProblem', (error as Error).message);
    }
    return backTo(c, back);
  });
  app.post('/api/social/instagram/check', async (c) => {
    need(c, 'edit');
    await checkInstagram(db, box, config, clock());
    return c.json(status());
  });
  app.delete('/api/social/instagram', (c) => {
    disconnectInstagram(db, needSession(c).actor);
    return c.json(status());
  });

  // X, connected straight to X with the owner's own X developer app. Each post is billed by X.
  app.put('/api/social/x/app', async (c) => {
    const who = needSession(c);
    saveXApp(db, box, await body(c), who.actor);
    return c.json(status());
  });
  app.post('/api/social/x/login', (c) => {
    needSession(c);
    return c.json({ url: startXLogin(db, config, clock()) });
  });
  // Protected by the single-use state made when the login started, since the sign-in cookie is not sent on a return from another site.
  app.get('/api/social/x/callback', async (c) => {
    const back = `${config.origin}/#/social/connection`;
    if (c.req.query('error')) {
      write(db, 'xProblem', msg('X did not give permission, so nothing was connected.'));
      return backTo(c, back);
    }
    try {
      await finishXLogin(db, box, config, String(c.req.query('code') ?? ''), String(c.req.query('state') ?? ''), clock(), 'x');
    } catch (error) {
      write(db, 'xProblem', (error as Error).message);
    }
    return backTo(c, back);
  });
  app.delete('/api/social/x', (c) => {
    disconnectX(db, needSession(c).actor, Number(c.req.query('account')) || undefined);
    return c.json(status());
  });

  // LinkedIn, Pinterest and Threads (beta): the owner's own developer app, then a sign-in that returns here once.
  for (const key of NETWORKS) {
    app.put(`/api/social/${key}/app`, async (c) => {
      saveNetworkApp(db, box, key, await body(c), needSession(c).actor);
      return c.json(status());
    });
    app.post(`/api/social/${key}/login`, (c) => {
      needSession(c);
      return c.json({ url: startNetworkLogin(db, config, key, clock()) });
    });
    // Protected by the single-use state made when the login started, since the sign-in cookie is not sent on a return from another site.
    app.get(`/api/social/${key}/callback`, async (c) => {
      const back = `${config.origin}/#/social/connection`;
      if (c.req.query('error')) {
        write(db, `${key}Problem`, msg('Permission was not given, so nothing was connected.'));
        return backTo(c, back);
      }
      try {
        await finishNetworkLogin(db, box, config, key, String(c.req.query('code') ?? ''), String(c.req.query('state') ?? ''), clock(), key);
      } catch (error) {
        write(db, `${key}Problem`, (error as Error).message);
      }
      return backTo(c, back);
    });
    app.delete(`/api/social/${key}`, (c) => {
      disconnectNetwork(db, key, needSession(c).actor, Number(c.req.query('account')) || undefined);
      return c.json(status());
    });
  }
  app.put('/api/social/pinterest/board', async (c) => {
    const input = await body<{ account?: number; board?: string }>(c);
    setPinterestBoard(db, Number(input.account), String(input.board ?? ''), needSession(c).actor);
    return c.json(status());
  });

  // Bluesky, connected with an app password.
  app.put('/api/social/bluesky', async (c) => {
    const who = needSession(c);
    await connectBluesky(db, box, config, await body(c), who.actor);
    return c.json(status());
  });
  app.delete('/api/social/bluesky', (c) => {
    disconnectBluesky(db, needSession(c).actor, Number(c.req.query('account')) || undefined);
    return c.json(status());
  });

  // YouTube, connected straight to Google with the owner's own Google Cloud app.
  app.put('/api/social/youtube/app', async (c) => {
    const who = needSession(c);
    saveYoutubeApp(db, box, await body(c), who.actor);
    return c.json(status());
  });
  app.post('/api/social/youtube/login', (c) => {
    needSession(c);
    return c.json({ url: startYoutubeLogin(db, config, clock()) });
  });
  // Protected by the single-use state made when the login started, since the sign-in cookie is not sent on a return from another site.
  app.get('/api/social/youtube/callback', async (c) => {
    const back = `${config.origin}/#/social/connection`;
    if (c.req.query('error')) {
      write(db, 'youtubeProblem', msg('Google did not give permission, so nothing was connected.'));
      return backTo(c, back);
    }
    try {
      await finishYoutubeLogin(db, box, config, String(c.req.query('code') ?? ''), String(c.req.query('state') ?? ''), clock(), 'youtube');
    } catch (error) {
      write(db, 'youtubeProblem', (error as Error).message);
    }
    return backTo(c, back);
  });
  app.delete('/api/social/youtube', (c) => {
    disconnectYoutube(db, needSession(c).actor, Number(c.req.query('account')) || undefined);
    return c.json(status());
  });

  // TikTok, connected straight to TikTok with the owner's own TikTok developer app.
  app.put('/api/social/tiktok/app', async (c) => {
    const who = needSession(c);
    saveTiktokApp(db, box, await body(c), who.actor);
    return c.json(status());
  });
  app.post('/api/social/tiktok/login', (c) => {
    needSession(c);
    return c.json({ url: startTiktokLogin(db, config, clock()) });
  });
  // Protected by the single-use state made when the login started, since the sign-in cookie is not sent on a return from another site.
  app.get('/api/social/tiktok/callback', async (c) => {
    const back = `${config.origin}/#/social/connection`;
    if (c.req.query('error')) {
      write(db, 'tiktokProblem', msg('TikTok did not give permission, so nothing was connected.'));
      return backTo(c, back);
    }
    try {
      await finishTiktokLogin(db, box, config, String(c.req.query('code') ?? ''), String(c.req.query('state') ?? ''), clock(), 'tiktok');
    } catch (error) {
      write(db, 'tiktokProblem', (error as Error).message);
    }
    return backTo(c, back);
  });
  app.delete('/api/social/tiktok', (c) => {
    disconnectTiktok(db, needSession(c).actor, Number(c.req.query('account')) || undefined);
    return c.json(status());
  });

  // Haven circles, reached through the owner's own Haven agent (docs/HAVEN-AGENT.md).
  app.put('/api/social/haven/agent', async (c) => {
    const who = needSession(c);
    await connectHaven(db, box, await body(c), who.actor);
    return c.json(status());
  });
  app.post('/api/social/haven/refresh', async (c) => {
    needSession(c);
    await refreshHaven(db, box);
    return c.json(status());
  });
  app.delete('/api/social/haven', (c) => {
    disconnectHaven(db, needSession(c).actor);
    return c.json(status());
  });

  app.get('/api/social/media', (c) => {
    need(c, 'read');
    return c.json(listSocialMedia(db));
  });
  // The file is the whole request body, written to disk as it arrives.
  app.post('/api/social/media', async (c) => {
    const who = need(c, 'edit');
    if (!c.req.raw.body) throw new UserError(msg('The request was empty.'));
    const source = Readable.fromWeb(c.req.raw.body as Parameters<typeof Readable.fromWeb>[0]);
    return c.json(await addSocialMedia(db, config.dataDir, c.req.query('name') ?? '', source, who.actor), 201);
  });
  app.post('/api/social/media/from-flyer', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ flyerId?: number }>(c);
    const flyer = getFlyer(db, Number(input.flyerId));
    // A public post has no recipient, so every field shows its fallback.
    const image = await flyerImage(db, flyer.doc, null, 'share');
    return c.json(await addSocialMedia(db, config.dataDir, `${flyer.name}.jpg`, Readable.from([image]), who.actor), 201);
  });
  app.delete('/api/social/media/:id', (c) => {
    deleteSocialMedia(db, config.dataDir, id(c), need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  // Ranges are needed for video to play, in Safari especially.
  app.get('/api/social/media/:id/file', (c) => {
    need(c, 'read');
    const media = getSocialMedia(db, id(c));
    const path = join(mediaDir(config.dataDir), media.file);
    let stored: ReturnType<typeof openStored>;
    try {
      stored = openStored(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new UserError(msg('This file is missing. Add it again.'), 404);
      throw error;
    }
    const size = stored.size;
    const headers: Record<string, string> = { 'Content-Type': media.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store' };
    const range = c.req.header('range')?.match(/^bytes=(\d*)-(\d*)$/);
    let start = 0;
    let end = size - 1;
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
      if (start > end || start >= size) return c.body(null, 416, { 'Content-Range': `bytes */${size}` });
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = String(end - start + 1);
    return c.body(Readable.toWeb(stored.stream(start, end)) as ReadableStream, headers['Content-Range'] ? 206 : 200, headers);
  });

  app.get('/api/social/posts', (c) => {
    need(c, 'read');
    return c.json(posts.listPosts(db, Number(c.req.query('from')) || 0, Number(c.req.query('to')) || Number.MAX_SAFE_INTEGER));
  });
  app.get('/api/social/outside', async (c) => {
    need(c, 'read');
    return c.json(await outsidePosts(db, box, config, clock(), c.req.query('refresh') === '1'));
  });
  app.get('/api/social/outside/:id/media/:n', async (c) => {
    need(c, 'read');
    const file = await outsideFile(db, box, config, id(c), Number(c.req.param('n')), c.req.header('range'));
    return c.body(file.body as ReadableStream, file.status, file.headers);
  });
  app.post('/api/social/outside/:id/edit', async (c) => {
    const who = need(c, 'edit');
    return c.json(await prepareEdit(db, box, config, id(c), who.actor));
  });
  app.delete('/api/social/outside/:id', async (c) => {
    const who = need(c, 'send');
    await cancelOutside(db, box, config, id(c), who.actor);
    return c.json({ ok: true });
  });
  app.post('/api/social/posts/:id/own-accounts', (c) => {
    const who = need(c, 'send');
    return c.json(posts.sendThroughOwn(db, id(c), who.actor, clock()));
  });
  app.post('/api/social/posts/:id/retry', (c) => c.json(posts.retryFailed(db, id(c), need(c, 'send').actor, clock())));
  app.get('/api/social/youtube/waiting', (c) => {
    need(c, 'read');
    return c.json(waitingVideos(db));
  });
  app.put('/api/social/posts/:id/youtube/:account', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ title?: string; madeForKids?: boolean }>(c);
    return c.json(editVideo(db, id(c), Number(c.req.param('account')), input, who.actor));
  });
  app.post('/api/social/youtube/kids', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ madeForKids?: boolean }>(c);
    return c.json(setAllKids(db, input.madeForKids, who.actor));
  });
  // Release campaigns: made by a pipeline with a token that can edit, approved by a person (or a token that may send).
  app.get('/api/social/releases', (c) => {
    need(c, 'read');
    return c.json(listReleases(db, clock()));
  });
  app.post('/api/social/releases', async (c) => {
    const who = need(c, 'edit');
    return c.json(saveRelease(db, await body(c), who.actor, clock()), 201);
  });
  app.get('/api/social/releases/:id', (c) => {
    need(c, 'read');
    return c.json(getRelease(db, id(c), clock()));
  });
  app.put('/api/social/releases/:id/account', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ network?: string; accountId?: number }>(c);
    return c.json(chooseAccount(db, id(c), String(input.network ?? ''), Number(input.accountId), who.actor, clock()));
  });
  app.post('/api/social/releases/:id/approve', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ digest?: string }>(c);
    return c.json(approveRelease(db, id(c), String(input.digest ?? ''), who.actor, clock()));
  });
  app.post('/api/social/releases/:id/live', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ platform?: string }>(c);
    return c.json(markLive(db, id(c), String(input.platform ?? ''), who.actor, clock()));
  });
  app.delete('/api/social/releases/:id', (c) => c.json(cancelRelease(db, id(c), need(c, 'edit').actor, clock())));
  app.get('/api/social/downtime', (c) => {
    need(c, 'read');
    return c.json(recentDowntime(db, clock()));
  });
  app.get('/api/social/missed', (c) => {
    need(c, 'read');
    return c.json(missedPosts(db, clock()));
  });
  app.post('/api/social/missed/reschedule-all', (c) => {
    const who = need(c, 'send');
    rescheduleAllMissed(db, who.actor, clock());
    return c.json(missedPosts(db, clock()));
  });
  app.post('/api/social/missed/:id/reschedule', (c) => {
    const who = need(c, 'send');
    return c.json(rescheduleMissed(db, id(c), who.actor, clock()));
  });
  app.get('/api/social/move', (c) => {
    need(c, 'read');
    return c.json(refreshMove(db));
  });
  app.post('/api/social/move/preview', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ madeForKids?: boolean; accountMap?: Record<string, number> }>(c);
    return c.json(startPreview(db, box, config, { madeForKids: input.madeForKids === true, accountMap: input.accountMap ?? {} }, who.actor, clock()));
  });
  app.post('/api/social/move/apply', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ digest?: string }>(c);
    return c.json(applyMove(db, String(input.digest ?? ''), who.actor, clock()));
  });
  app.post('/api/social/move/finish', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ cancel?: boolean }>(c);
    if (input.cancel !== true) throw new UserError(msg('Say that the originals in SmartPost may be cancelled.'));
    return c.json(startFinish(db, box, config, who.actor));
  });
  app.post('/api/social/posts/:id/unschedule', (c) => c.json(posts.unschedule(db, id(c), need(c, 'send').actor)));
  app.post('/api/social/check', async (c) => {
    need(c, 'read');
    return c.json(posts.check(db, posts.cleanDraft(await body(c)), clock()));
  });
  app.post('/api/social/drafts', async (c) => {
    const who = need(c, 'edit');
    return c.json(posts.saveDraft(db, await body(c), who.actor), 201);
  });
  app.put('/api/social/drafts/:id', async (c) => {
    const who = need(c, 'edit');
    return c.json(posts.saveDraft(db, await body(c), who.actor, id(c)));
  });
  app.post('/api/social/drafts/bulk', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ posts?: Array<Partial<SocialDraft> & { row?: number }>; apply?: boolean }>(c);
    const rows = (Array.isArray(input.posts) ? input.posts : []).map((p, i) => ({ row: Number(p.row) || i + 1, draft: posts.cleanDraft(p) }));
    return c.json({ rows: posts.saveDrafts(db, rows, who.actor, clock(), input.apply === true) });
  });
  app.post('/api/social/plan-drafts', async (c) => {
    const who = need(c, 'send');
    return c.json(posts.planDrafts(db, who.actor, clock()));
  });
  app.post('/api/social/plan', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ posts?: Array<Partial<SocialDraft> & { row?: number }> }>(c);
    const rows = (Array.isArray(input.posts) ? input.posts : []).map((p, i) => ({ row: Number(p.row) || i + 1, draft: posts.cleanDraft(p) }));
    return c.json(posts.planPosts(db, rows, who.actor, clock()));
  });
  app.post('/api/social/apply', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ planId?: string; draftId?: number }>(c);
    return c.json({ rows: posts.applyPosts(db, String(input.planId), who.actor, clock(), Number(input.draftId) || undefined) });
  });
  app.delete('/api/social/posts/:id', async (c) => {
    // Throwing away a draft sends nothing; cancelling anything else does.
    const draft = posts.getPost(db, id(c)).state === 'draft';
    const who = need(c, draft ? 'edit' : 'send');
    await posts.cancelPost(db, id(c), client(), who.actor, { box, config });
    return c.json({ ok: true });
  });
  app.put('/api/social/posts/:id/time', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ scheduledAt?: number }>(c);
    return c.json(await posts.reschedule(db, id(c), Number(input.scheduledAt) || 0, client(), who.actor, clock(), { box, config }));
  });
  app.post('/api/social/posts/:id/resolve', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ action: 'found' | 'retry' | 'drop' }>(c);
    posts.resolvePost(db, id(c), input.action, who.actor);
    return c.json({ ok: true });
  });
}
