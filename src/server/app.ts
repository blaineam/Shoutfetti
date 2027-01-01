import { readFile } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import * as auth from './auth.ts';
import { createBackup, listBackups } from './backup.ts';
import { readKeystore } from './vault/keystore.ts';
import { applyBulk, BULK_KINDS, type BulkKind, exportContacts, previewBulk, resultsCsv, templateCsv } from './bulk.ts';
import * as campaigns from './campaigns.ts';
import * as schedules from './schedules.ts';
import { HOLIDAYS, holidayOn, parseRule, upcoming as upcomingTimes } from '../shared/schedule.ts';
import { PRF_SALT } from './vault/keystore.ts';
import type { Config } from './config.ts';
import { consentHistory, createContact, deleteContact, editContact, getContact, listContacts, setConsent } from './contacts.ts';
import type { DB } from './db.ts';
import { flyerTemplates } from './flyer-templates.ts';
import * as flyers from './flyers.ts';
import { joinQrSvg, joinTextLink, makeSignupSigns } from './texting/signup-sign.ts';
import { buildLabels, getLabelDefaults, labelsPdf, sampleLabel, saveLabelDefaults } from './labels.ts';
import { labelThemes } from './flyer-templates.ts';
import { MESSAGES, PAPER, SHEETS } from '../shared/labels.ts';
import { listFonts } from './fonts.ts';
import { addFont, addPhoto, deleteMedia, listMedia, MAX_PHOTO_BYTES, photoThumbnail } from './media.ts';
import { normalizePhone, UserError } from './normalize.ts';
import { isFormat, type SizeName } from '../shared/flyer.ts';
import { getSettings, languageFor, saveSettings } from './settings.ts';
import type { SecretBox } from './secrets.ts';
import type { Controls } from './runtime.ts';
import { migrationRoutes } from './migration-routes.ts';
import { type SocialRouteHelpers, socialRoutes } from './social/routes.ts';
import { emailRunMessages, resolveUnknownEmail, testEmail } from './email/campaign.ts';
import type { EmailContext } from './email/context.ts';
import { listNotices, reviewEmailHold } from './email/events.ts';
import { previewEmail } from './email/preview.ts';
import { publicMailServersOnly } from './email/public-host.ts';
import { emailIsLive } from './email/sender.ts';
import { saveEmailSettings, saveServer } from './email/settings.ts';
import { emailStatus, makeEmailContext, markNoticesRead, setEmailLive, testMailConnection } from './email/status.ts';
import * as send from './texting/campaign-send.ts';
import { inboxPicture, listInbox, markRead, reviewHold } from './texting/inbox.ts';
import { receive } from './texting/inbound.ts';
import { createLink, deleteLink, listLinks, rememberOrigin, shortenText } from './links.ts';
import { linkRoutes } from './links-routes.ts';
import * as chat from './chat/chat.ts';
import { chatRoutes, limiter } from './chat/routes.ts';
import { newsletterSignup } from './newsletter.ts';
import { pairPhone, unpairPhone } from './texting/phone.ts';
import { PhoneWaker, saveWakeAddress } from './texting/phone-wake.ts';
import { phoneRoutes } from './texting/phone-routes.ts';
import { publicRoutes } from './texting/public.ts';
import { isLive, type TextingContext } from './texting/sender.ts';
import { saveCredentials, saveTelnyx, saveTextingSettings, textingSettings, businessNumber } from './texting/settings.ts';
import { connectWebhook, findNumbers, webhookState } from './texting/connect.ts';
import { addressStatus, saveWizard, wizardState } from './wizard.ts';
import { makeContext, setLive, testConnection, textingStatus } from './texting/status.ts';
import { msg } from '../shared/i18n/core.ts';

type Identity = { kind: 'session'; actor: string; token: string } | { kind: 'token'; actor: string; scopes: auth.Scope[] };
type Env = { Variables: { who: Identity | null } };

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const cutoff = Date.now() - windowMs;
    if (hits.size > 5000) hits.clear();
    const recent = (hits.get(key) ?? []).filter((t) => t > cutoff);
    recent.push(Date.now());
    hits.set(key, recent);
    if (recent.length > limit) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
  };
}

export function createApp(
  db: DB, config: Config, box: SecretBox, texting: TextingContext = makeContext(db, config, box, receive),
  email: EmailContext = makeEmailContext(db, config, box), socialClock: () => number = () => Date.now(), vault?: Controls, sendQueue: SocialRouteHelpers['queue'] = null,
) {
  const app = new Hono<Env>();
  const secure = config.origin.startsWith('https:');
  const cookie = secure ? '__Host-shoutfetti' : 'shoutfetti';
  const allowedHosts = new Set([new URL(config.origin).host, new URL(config.publicOrigin).host, `localhost:${config.port}`, `127.0.0.1:${config.port}`]);
  const limit = rateLimiter(30, 60_000);
  const waker = new PhoneWaker({ db, box, clock: texting.clock });

  app.onError((error, c) => {
    if (error instanceof UserError) return c.json({ error: error.message }, error.status as ContentfulStatusCode);
    if (error instanceof SyntaxError) return c.json({ error: msg('The request was not valid JSON.') }, 400);
    console.error(error.stack);
    return c.json({ error: msg('Something went wrong on the server.') }, 500);
  });

  app.use('*', async (c, next) => {
    // Refusing unexpected host names defeats DNS rebinding.
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!allowedHosts.has(host)) return c.text(msg('Unknown host. Check SHOUTFETTI_ORIGIN.'), 421);
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    if (secure) c.header('Strict-Transport-Security', 'max-age=31536000');
    if (c.res.headers.has('Content-Security-Policy')) return;
    c.header('Content-Security-Policy',
      "default-src 'self'; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    c.header('Referrer-Policy', 'no-referrer');
  });

  const limitBody = (megabytes: number) =>
    bodyLimit({ maxSize: megabytes * 1024 * 1024, onError: (c) => c.json({ error: msg('That file is too large ({megabytes} MB limit).', { megabytes: megabytes }) }, 413) });
  const ordinaryLimit = limitBody(5);
  // Only uploads may be bigger. Social videos are not held in memory: they are limited as they are saved.
  app.use('/api/*', (c, next) => {
    if ((c.req.path === '/api/social/media' || c.req.path === '/api/migration/upload') && c.req.method === 'POST') return next();
    // One piece of a move file sent in pieces: each is limited as it is written (32 MB), never held in memory.
    if (c.req.method === 'PUT' && /^\/api\/migration\/upload\/[A-Za-z0-9_-]+$/.test(c.req.path)) return next();
    return (c.req.path === '/api/media' ? limitBody(MAX_PHOTO_BYTES / 1024 / 1024) : ordinaryLimit)(c, next);
  });

  // Signing in is open to anyone, and what it takes is small.
  app.use('/api/auth/*', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: msg('That message is too long.') }, 413) }));

  // Reachable without signing in; each route there protects itself.
  rememberOrigin(db, config.publicOrigin);
  app.route('/', linkRoutes(db));
  app.route('/', phoneRoutes(texting));
  app.route('/', chatRoutes(db, email, (c) => c.req.header('cf-connecting-ip') ?? 'direct'));
  app.route('/', publicRoutes(texting, email, config, (c) => c.req.header('cf-connecting-ip') ?? 'direct'));

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const bearer = c.req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (bearer) {
      const token = auth.checkToken(db, bearer);
      if (!token) throw new UserError(msg('That token is not valid, or it has expired.'), 401);
      c.set('who', { kind: 'token', ...token });
    } else {
      // A browser request that changes anything must come from this site's own pages.
      if (c.req.method !== 'GET' && c.req.header('origin') !== config.origin) {
        throw new UserError(msg('This request came from another address.'), 403);
      }
      const session = getCookie(c, cookie);
      c.set('who', session && auth.sessionValid(db, session) ? { kind: 'session', actor: 'web', token: session } : null);
    }
    await next();
  });

  const need = (c: Context<Env>, scope: auth.Scope): Identity => {
    const who = c.get('who');
    if (!who) throw new UserError(msg('Sign in first.'), 401);
    if (who.kind === 'token' && !who.scopes.includes(scope)) {
      throw new UserError(msg('This token does not have the "{scope}" permission.', { scope: scope }), 403);
    }
    return who;
  };
  const needSession = (c: Context<Env>) => {
    const who = c.get('who');
    if (who?.kind !== 'session') throw new UserError(msg('Sign in with your passkey to do that.'), 401);
    return who;
  };
  const body = async <T>(c: Context<Env>): Promise<T> => {
    const value = await c.req.json();
    if (!value || typeof value !== 'object') throw new UserError(msg('The request was empty.'));
    return value as T;
  };
  const id = (c: Context<Env>) => Number(c.req.param('id'));
  const client = (c: Context<Env>) => c.req.header('cf-connecting-ip') ?? 'direct';
  const startSession = (c: Context<Env>, passkeyId: string) => {
    const { token, maxAge } = auth.createSession(db, passkeyId);
    setCookie(c, cookie, token, { httpOnly: true, sameSite: 'Strict', secure, path: '/', maxAge });
  };
  const csv = (c: Context<Env>, name: string, text: string) => {
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${name}"`);
    return c.body(text);
  };

  // Sign-in
  app.get('/api/auth/status', (c) => c.json({ setupNeeded: !auth.hasPasskey(db), signedIn: c.get('who')?.kind === 'session', hosted: vault?.hosted === true }));
  app.post('/api/auth/register/options', async (c) => {
    limit(client(c));
    const input = await body<{ code?: string }>(c);
    return c.json(await auth.registrationOptions(db, config, c.get('who')?.kind === 'session', input.code ?? ''));
  });
  app.post('/api/auth/register/verify', async (c) => {
    limit(client(c));
    const signedIn = c.get('who')?.kind === 'session';
    const result = await auth.register(db, config, signedIn, await body(c));
    if (!signedIn) startSession(c, result.credentialId);
    return c.json({ recoveryCodes: result.recoveryCodes });
  });
  app.post('/api/auth/login/options', async (c) => {
    limit(client(c));
    return c.json(await auth.loginOptions(db, config));
  });
  app.post('/api/auth/login/verify', async (c) => {
    limit(client(c));
    const { credentialId } = await auth.login(db, config, await body(c));
    startSession(c, credentialId);
    return c.json({ ok: true });
  });
  app.post('/api/auth/logout', (c) => {
    const session = getCookie(c, cookie);
    if (session) auth.endSession(db, session);
    deleteCookie(c, cookie, { path: '/', secure });
    return c.json({ ok: true });
  });

  // Security settings: a passkey session only, never a token
  app.get('/api/security', (c) => {
    needSession(c);
    return c.json({ ...auth.securityOverview(db), backups: listBackups(config.backupDir), dataDir: config.dataDir, backupDir: config.backupDir, vault: vault?.status() ?? null });
  });
  // The vault: how the data is protected. Changing anything needs a passkey session and, for the keys, the passphrase as well.
  app.get('/api/vault', (c) => {
    needSession(c);
    return c.json(vault ? vault.status() : null);
  });
  app.post('/api/vault/protect', async (c) => {
    needSession(c);
    if (!vault) throw new UserError(msg('Encryption is not available here.'), 404);
    return c.json(await vault.protect((await body<{ passphrase?: string }>(c)).passphrase ?? ''));
  });
  app.post('/api/vault/lock', async (c) => {
    needSession(c);
    if (!vault) throw new UserError(msg('Encryption is not available here.'), 404);
    // Answered first, because locking ends the session this request belongs to.
    setTimeout(() => void vault.lock(), 50);
    return c.json({ ok: true });
  });
  app.post('/api/vault/change-passphrase', async (c) => {
    needSession(c);
    const input = await body<{ current?: string; next?: string }>(c);
    await vault?.changePassphrase(input.current ?? '', input.next ?? '');
    return c.json({ ok: true });
  });
  app.post('/api/vault/recovery', async (c) => {
    needSession(c);
    return c.json({ recoveryKey: await vault?.newRecovery((await body<{ passphrase?: string }>(c)).passphrase ?? '') });
  });
  app.post('/api/vault/keyfile', async (c) => {
    needSession(c);
    return c.json({ keyfile: await vault?.addKeyfile((await body<{ passphrase?: string }>(c)).passphrase ?? '') });
  });
  app.delete('/api/vault/keyfile', async (c) => {
    needSession(c);
    await vault?.removeKeyfile((await body<{ passphrase?: string }>(c)).passphrase ?? '');
    return c.json({ ok: true });
  });
  // A passkey that can unlock the data. The browser derives a secret from the passkey (WebAuthn PRF) and sends it here over the
  // signed-in session; it wraps the key and is then forgotten.
  app.get('/api/vault/passkey-salt', (c) => {
    needSession(c);
    return c.json({ salt: PRF_SALT.toString('base64url') });
  });
  app.post('/api/vault/passkey', async (c) => {
    const who = needSession(c);
    const input = await body<{ credentialId?: string; prf?: string }>(c);
    const prf = Buffer.from(String(input.prf ?? ''), 'base64url');
    if (prf.length !== 32) throw new UserError(msg('This passkey cannot unlock your data. Use your passphrase instead.'));
    if (!db.prepare('SELECT 1 FROM passkeys WHERE id = ?').get(String(input.credentialId))) throw new UserError(msg('That passkey is not registered here.'), 404);
    vault?.addPasskey(String(input.credentialId), prf);
    void who;
    return c.json({ ok: true });
  });
  app.delete('/api/vault/passkey/:id', (c) => {
    needSession(c);
    vault?.removePasskey(c.req.param('id'));
    return c.json({ ok: true });
  });
  app.post('/api/vault/autolock', async (c) => {
    needSession(c);
    vault?.setAutolock(Number((await body<{ minutes?: number }>(c)).minutes) || 0);
    return c.json({ ok: true });
  });
  app.delete('/api/passkeys/:id', (c) => {
    needSession(c);
    auth.removePasskey(db, c.req.param('id'));
    vault?.removePasskey(c.req.param('id'));
    return c.json({ ok: true });
  });
  app.post('/api/sessions/revoke-others', (c) => {
    auth.endOtherSessions(db, needSession(c).token);
    return c.json({ ok: true });
  });
  app.post('/api/recovery-codes', (c) => {
    needSession(c);
    return c.json({ recoveryCodes: auth.newRecoveryCodes(db) });
  });
  app.post('/api/tokens', async (c) => {
    needSession(c);
    return c.json(auth.createToken(db, await body(c)));
  });
  app.delete('/api/tokens/:id', (c) => {
    needSession(c);
    auth.revokeToken(db, id(c));
    return c.json({ ok: true });
  });
  app.post('/api/backups', (c) => {
    needSession(c);
    return c.json({ name: basename(createBackup(db, config.dataDir, config.backupDir, vault && vault.status().encrypted ? readKeystore(config.dataDir) : null)) });
  });

  // Live chat, for the owner. Visitors reach it through chat/routes.ts.
  const chatNumbers = () => ({ unread: chat.unreadCount(db), away: chat.isAway(db), inHours: chat.inHours(db), online: chat.isOnline(db), version: chat.changeVersion(db) });
  const present = (c: Context<Env>) => {
    // Only a signed-in window counts as the owner being there, never a script holding a token.
    if (c.get('who')?.kind === 'session') chat.ownerSeen(db);
  };
  app.get('/api/chat/status', (c) => {
    need(c, 'read');
    present(c);
    return c.json(chatNumbers());
  });
  app.get('/api/chat', (c) => {
    need(c, 'read');
    present(c);
    return c.json({
      ...chatNumbers(), sites: chat.listSites(db), conversations: chat.listConversations(db), blocks: chat.listBlocks(db),
      canned: chat.listCanned(db), hours: chat.getHours(db), address: config.publicOrigin, liveReplies: !config.edge, limits: chat.LIMITS,
    });
  });
  // Waits until something changes, so the screen shows a visitor's message at once without asking every second.
  app.get('/api/chat/wait', async (c) => {
    need(c, 'read');
    present(c);
    const seconds = Math.min(25, Math.max(0, Number(c.req.query('wait')) || 0));
    await chat.waitForChange(db, Number(c.req.query('since')) || 0, seconds * 1000);
    present(c);
    return c.json(chatNumbers());
  });
  app.put('/api/chat/away', async (c) => {
    const who = need(c, 'edit');
    chat.setAway(db, (await body<{ away: boolean }>(c)).away === true, who.actor);
    return c.json(chatNumbers());
  });
  app.post('/api/chat/sites', async (c) => c.json(chat.createSite(db, await body(c), need(c, 'edit').actor), 201));
  app.put('/api/chat/sites/:id', async (c) => c.json(chat.editSite(db, id(c), await body(c), need(c, 'edit').actor)));
  app.delete('/api/chat/sites/:id', (c) => {
    chat.deleteSite(db, id(c), need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  app.put('/api/chat/hours', async (c) => c.json(chat.setHours(db, await body(c), need(c, 'edit').actor)));
  app.post('/api/chat/canned', async (c) => c.json(chat.addCanned(db, await body(c), need(c, 'edit').actor), 201));
  app.delete('/api/chat/canned', (c) => c.json(chat.removeCanned(db, c.req.query('title') ?? '', need(c, 'edit').actor)));
  app.post('/api/chat/blocks', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ kind: string; value: string }>(c);
    chat.addBlock(db, input.kind, input.value, who.actor);
    return c.json({ ok: true }, 201);
  });
  app.delete('/api/chat/blocks', (c) => {
    chat.removeBlock(db, c.req.query('kind') ?? '', c.req.query('value') ?? '', need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  app.get('/api/chat/conversations/:id', (c) => {
    need(c, 'read');
    present(c);
    return c.json(chat.openConversation(db, id(c), Number(c.req.query('after')) || 0));
  });
  app.post('/api/chat/conversations/:id/reply', async (c) => {
    need(c, 'edit');
    return c.json(chat.ownerReplies(db, id(c), (await body<{ body: string }>(c)).body), 201);
  });
  app.post('/api/chat/conversations/:id/status', async (c) => {
    const who = need(c, 'edit');
    chat.setConversationStatus(db, id(c), (await body<{ status: string }>(c)).status === 'closed' ? 'closed' : 'open', who.actor);
    return c.json({ ok: true });
  });
  app.post('/api/chat/conversations/:id/contact', (c) => c.json({ contactId: chat.saveAsContact(db, id(c), need(c, 'edit').actor) }, 201));
  app.post('/api/chat/conversations/:id/block', (c) => {
    chat.blockVisitor(db, id(c), need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  app.delete('/api/chat/conversations/:id', (c) => {
    chat.deleteConversation(db, id(c), need(c, 'edit').actor);
    return c.json({ ok: true });
  });

  // The public sign-up API for a website's own program (Lightpost's edge Worker). A token with the "signup" permission is enough.
  const signupLimit = limiter(120, 60_000);
  app.post('/api/public/newsletter', async (c) => {
    const who = need(c, 'signup');
    signupLimit(who.actor);
    newsletterSignup(email, await body(c), who.actor);
    return c.json({ ok: true });
  });

  // Settings
  app.get('/api/settings', (c) => {
    need(c, 'read');
    return c.json(getSettings(db));
  });
  app.put('/api/settings', async (c) => {
    const who = needSession(c);
    return c.json(saveSettings(db, await body(c), who.actor));
  });

  // Contacts and consent
  app.get('/api/contacts', (c) => {
    need(c, 'read');
    return c.json(listContacts(db));
  });
  app.get('/api/contacts/:id', (c) => {
    need(c, 'read');
    return c.json({ contact: getContact(db, id(c)), history: consentHistory(db, id(c)) });
  });
  app.post('/api/contacts', async (c) => {
    const who = need(c, 'edit');
    return c.json(createContact(db, await body(c), who.actor), 201);
  });
  app.put('/api/contacts/:id', async (c) => {
    const who = need(c, 'edit');
    return c.json(editContact(db, id(c), await body(c), who.actor));
  });
  app.delete('/api/contacts/:id', (c) => {
    deleteContact(db, id(c), need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  app.post('/api/contacts/:id/consent', async (c) => {
    const who = need(c, 'edit');
    const input = await body<Parameters<typeof setConsent>[2]>(c);
    if (who.kind === 'token' && input.status !== 'opted_out') {
      throw new UserError(msg('A token can only opt people out.'), 403);
    }
    return c.json(setConsent(db, id(c), input, who.actor));
  });
  app.get('/api/export/contacts.csv', (c) => csv(c, 'contacts.csv', exportContacts(db, need(c, 'read').actor)));

  // Bulk actions
  const bulkKind = (c: Context<Env>) => {
    const kind = c.req.param('kind') as BulkKind;
    if (!BULK_KINDS.includes(kind)) throw new UserError(msg('Unknown bulk action.'), 404);
    return kind;
  };
  app.get('/api/bulk/:kind/template.csv', (c) => {
    need(c, 'read');
    return csv(c, `${bulkKind(c)}-template.csv`, templateCsv(db, bulkKind(c)));
  });
  app.post('/api/bulk/:kind/preview', async (c) => {
    const who = need(c, 'edit');
    return c.json(previewBulk(db, bulkKind(c), await body(c), who.actor));
  });
  app.post('/api/bulk/:kind/apply', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ planId: string }>(c);
    const result = applyBulk(db, bulkKind(c), String(input.planId), who.actor);
    return c.json({ ...result, csv: resultsCsv(result.rows) });
  });

  // Flyers
  const jpeg = (c: Context<Env>, image: Buffer, downloadName?: string) => {
    c.header('Content-Type', 'image/jpeg');
    if (downloadName) c.header('Content-Disposition', `attachment; filename="${downloadName}"`);
    return c.body(new Uint8Array(image));
  };
  const templateOptions = (c: Context<Env>) => {
    const format = c.req.query('format') ?? 'portrait';
    if (!isFormat(format)) throw new UserError(msg('Unknown size.'), 400);
    return { format, frame: c.req.query('frame') === '1' };
  };
  const contactParam = (c: Context<Env>) => {
    const phone = c.req.query('phone');
    if (phone) return flyers.contactIdByPhone(db, normalizePhone(phone) ?? '');
    return Number(c.req.query('contactId')) || null;
  };
  app.get('/api/fonts', (c) => {
    need(c, 'read');
    return c.json(listFonts(db));
  });
  app.get('/api/media', (c) => {
    need(c, 'read');
    return c.json(listMedia(db));
  });
  app.post('/api/media', async (c) => {
    const who = need(c, 'edit');
    const kind = c.req.query('kind');
    const name = c.req.query('name') ?? '';
    const data = new Uint8Array(await c.req.arrayBuffer());
    if (kind === 'photo') return c.json(await addPhoto(db, name, data, who.actor), 201);
    if (kind === 'font') return c.json(addFont(db, name, data, who.actor), 201);
    throw new UserError(msg('Upload a photo or a font.'));
  });
  app.get('/api/media/:id/thumbnail.jpg', async (c) => {
    need(c, 'read');
    return jpeg(c, await photoThumbnail(db, id(c)));
  });
  app.delete('/api/media/:id', (c) => {
    deleteMedia(db, id(c), need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  app.put('/api/style-kit', async (c) => {
    const who = need(c, 'edit');
    return c.json(flyers.saveStyleKit(db, await body(c), who.actor));
  });
  app.get('/api/flyer-templates', (c) => {
    need(c, 'read');
    return c.json(flyerTemplates(getSettings(db).styleKit, languageFor(db), templateOptions(c)));
  });
  app.get('/api/flyer-templates/:key/image.jpg', async (c) => {
    need(c, 'read');
    const template = flyerTemplates(getSettings(db).styleKit, languageFor(db), templateOptions(c)).find((t) => t.key === c.req.param('key'));
    if (!template) throw new UserError(msg('Unknown template.'), 404);
    // Frames have a see-through middle, so they are shown as PNG.
    if (template.doc.background.transparent) {
      c.header('Content-Type', 'image/png');
      return c.body(new Uint8Array(await flyers.flyerPng(db, template.doc, null, 'preview')));
    }
    return jpeg(c, await flyers.flyerImage(db, template.doc, null, 'preview'));
  });
  app.get('/api/flyers', (c) => {
    need(c, 'read');
    return c.json(flyers.listFlyers(db));
  });
  app.get('/api/flyers/:id', (c) => {
    need(c, 'read');
    return c.json(flyers.getFlyer(db, id(c)));
  });
  app.post('/api/flyers', async (c) => {
    const who = need(c, 'edit');
    return c.json(flyers.saveFlyer(db, await body(c), who.actor), 201);
  });
  app.put('/api/flyers/:id', async (c) => {
    const who = need(c, 'edit');
    return c.json(flyers.saveFlyer(db, await body(c), who.actor, id(c)));
  });
  app.delete('/api/flyers/:id', (c) => {
    flyers.deleteFlyer(db, id(c), need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  // Changes nothing, but draws unsaved work, so it is a POST.
  app.post('/api/flyer-preview', async (c) => {
    need(c, 'read');
    const input = await body<{ doc: unknown; contactId?: number | null }>(c);
    return c.json(await flyers.previewDoc(db, input.doc, Number(input.contactId) || null));
  });
  app.get('/api/flyers/:id/image.png', async (c) => {
    need(c, 'read');
    const flyer = flyers.getFlyer(db, id(c));
    const size = (c.req.query('size') ?? 'preview') as SizeName;
    const image = await flyers.flyerPng(db, flyer.doc, contactParam(c), size);
    return c.body(new Uint8Array(image), 200, {
      'Content-Type': 'image/png', 'Cache-Control': 'private, no-store',
      ...(c.req.query('download') ? { 'Content-Disposition': `attachment; filename="flyer-${flyer.id}-${size}.png"` } : {}),
    });
  });
  app.get('/api/flyers/:id/image.png', async (c) => {
    need(c, 'read');
    const flyer = flyers.getFlyer(db, id(c));
    const size = (c.req.query('size') ?? 'preview') as SizeName;
    const image = await flyers.flyerPng(db, flyer.doc, contactParam(c), size);
    return c.body(new Uint8Array(image), 200, {
      'Content-Type': 'image/png', 'Cache-Control': 'private, no-store',
      ...(c.req.query('download') ? { 'Content-Disposition': `attachment; filename="flyer-${flyer.id}-${size}.png"` } : {}),
    });
  });
  app.get('/api/flyers/:id/image.jpg', async (c) => {
    need(c, 'read');
    const flyer = flyers.getFlyer(db, id(c));
    const size = (c.req.query('size') ?? 'preview') as SizeName;
    const image = await flyers.flyerImage(db, flyer.doc, contactParam(c), size);
    return jpeg(c, image, c.req.query('download') ? `flyer-${flyer.id}-${size}.jpg` : undefined);
  });

  // Address labels
  app.get('/api/labels', (c) => {
    need(c, 'read');
    return c.json({
      sheets: SHEETS, papers: PAPER, messages: MESSAGES, defaults: getLabelDefaults(db),
      themes: labelThemes().map(({ key, name, category }) => ({ key, name, category })),
    });
  });
  app.put('/api/labels/settings', async (c) => {
    const who = need(c, 'edit');
    return c.json(saveLabelDefaults(db, await body(c), who.actor));
  });
  app.get('/api/labels/themes/:key/sample.jpg', async (c) => {
    need(c, 'read');
    return jpeg(c, await sampleLabel(db, c.req.param('key'), c.req.query('sheet') ?? '5160'));
  });
  app.post('/api/labels/preview', async (c) => {
    need(c, 'read');
    const built = await buildLabels(db, await body(c), { pdf: false });
    return c.json(built.preview);
  });
  app.post('/api/labels/pdf', async (c) => {
    const who = need(c, 'read');
    const { pdf, preview } = await labelsPdf(db, await body(c), who.actor);
    return c.body(new Uint8Array(pdf), 200, {
      'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'X-Labels': String(preview.labels),
      'Content-Disposition': 'attachment; filename="labels.pdf"',
    });
  });

  // Messages and practice sends
  app.get('/api/campaigns', (c) => {
    need(c, 'read');
    return c.json(campaigns.listCampaigns(db));
  });
  app.post('/api/campaigns', async (c) => {
    const who = need(c, 'edit');
    return c.json(campaigns.saveCampaign(db, await body(c), who.actor), 201);
  });
  app.put('/api/campaigns/:id', async (c) => {
    const who = need(c, 'edit');
    return c.json(campaigns.saveCampaign(db, await body(c), who.actor, id(c)));
  });
  app.delete('/api/campaigns/:id', (c) => {
    campaigns.deleteCampaign(db, id(c), need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  // Repeating sends. They send without asking, so changing them needs a signed-in person, not a token.
  app.get('/api/schedules', (c) => {
    need(c, 'read');
    const at = texting.clock();
    const year = new Date(at).getUTCFullYear();
    const holidays = HOLIDAYS.map((h) => {
      const date = [year, year + 1].map((y) => holidayOn(h.key, y)!).find((d) => Date.UTC(d.year, d.month - 1, d.day) + 86_400_000 > at)!;
      return { key: h.key, name: h.name, ...date };
    });
    return c.json({ schedules: schedules.listSchedules(db, at), zone: schedules.zoneOf(db), holidays, warning: schedules.frequencyWarning(db) });
  });
  app.post('/api/schedules/preview', async (c) => {
    need(c, 'read');
    const parsed = parseRule((await body<{ rule?: unknown }>(c)).rule);
    if ('error' in parsed) throw new UserError(parsed.error);
    return c.json({ times: upcomingTimes(parsed.rule, texting.clock(), schedules.zoneOf(db), 6) });
  });
  app.post('/api/schedules', async (c) => {
    const who = needSession(c);
    return c.json(schedules.saveSchedule(db, await body(c), who.actor, texting.clock()), 201);
  });
  app.put('/api/schedules/:id', async (c) => {
    const who = needSession(c);
    return c.json(schedules.saveSchedule(db, await body(c), who.actor, texting.clock(), id(c)));
  });
  app.delete('/api/schedules/:id', (c) => {
    schedules.deleteSchedule(db, id(c), needSession(c).actor, texting.clock());
    return c.json({ ok: true });
  });
  app.post('/api/schedules/:id/skip', (c) => c.json(schedules.skipNext(db, id(c), needSession(c).actor, texting.clock())));
  // Changes nothing, but previews unsaved drafts, so it is a POST.
  app.post('/api/preview', async (c) => {
    need(c, 'read');
    return c.json(campaigns.previewCampaign(db, campaigns.cleanDraft(db, await body(c))));
  });
  app.post('/api/campaigns/:id/plan', (c) => c.json(campaigns.planSend(db, id(c), need(c, 'send').actor)));
  app.post('/api/campaigns/:id/practice-send', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ planId: string }>(c);
    return c.json(campaigns.practiceSend(db, id(c), String(input.planId), who.actor));
  });
  app.get('/api/runs', (c) => {
    need(c, 'read');
    return c.json(campaigns.listRuns(db));
  });
  app.get('/api/runs/:id', (c) => {
    need(c, 'read');
    const kind = db.prepare('SELECT kind FROM runs WHERE id = ?').get(id(c))?.kind;
    return c.json(kind === 'live' ? send.liveRunMessages(db, id(c)) : kind === 'email' ? emailRunMessages(db, id(c)) : campaigns.runMessages(db, id(c)));
  });

  // Short links: made by someone who may edit, followed by anyone.
  app.get('/api/links', (c) => {
    need(c, 'read');
    return c.json(listLinks(db));
  });
  app.post('/api/links', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ url?: unknown; label?: unknown }>(c);
    return c.json(createLink(db, input.url, input.label, who.actor), 201);
  });
  app.delete('/api/links/:code', (c) => {
    deleteLink(db, c.req.param('code'), need(c, 'edit').actor);
    return c.json({ ok: true });
  });
  // For the box where words are written: the same words with their long links made short.
  app.post('/api/links/shorten', async (c) => {
    need(c, 'edit');
    return c.json(shortenText(db, String((await body<{ text?: unknown }>(c)).text ?? '').slice(0, 20_000)));
  });

  // Texting: setting it up needs a passkey session, never a token.
  // A workspace whose policy keeps texting off (the operator's kill switch in the managed edition) cannot change any texting setting.
  app.use('/api/texting/*', async (c, next) => {
    if (!db.policy.texting && c.req.method !== 'GET') throw new UserError(msg('Texting was switched off for this workspace by the service operator. Contact them to ask why.'), 403);
    await next();
  });
  app.get('/api/texting', (c) => {
    need(c, 'read');
    return c.json(textingStatus(db, config));
  });
  app.put('/api/texting/settings', async (c) => {
    const who = needSession(c);
    const input = await body<Partial<import('../shared/texting.ts').TextingSettings>>(c);
    // Who carries the texts cannot change under a send in progress.
    if (input.sendVia !== undefined && input.sendVia !== textingSettings(db).sendVia && isLive(db)) {
      throw new UserError(msg('Switch real texting off before changing how texts are sent.'), 409);
    }
    saveTextingSettings(db, input, who.actor);
    return c.json(textingStatus(db, config));
  });
  app.put('/api/texting/credentials', async (c) => {
    const who = needSession(c);
    const input = await body(c);
    // Changing the account or number always switches real texting off first.
    if (isLive(db)) setLive(db, config, false, false, who.actor);
    saveCredentials(db, box, input as Parameters<typeof saveCredentials>[2], who.actor);
    return c.json(textingStatus(db, config));
  });
  app.put('/api/texting/telnyx', async (c) => {
    const who = needSession(c);
    // Changing the account or number always switches real texting off first.
    if (isLive(db)) setLive(db, config, false, false, who.actor);
    saveTelnyx(db, box, await body(c), who.actor);
    return c.json(textingStatus(db, config));
  });
  // These use the account sign-in, so they need a passkey session like the rest of setup.
  app.post('/api/texting/numbers', async (c) => {
    needSession(c);
    return c.json(await findNumbers(texting, await body(c)));
  });
  app.get('/api/texting/webhook', async (c) => {
    needSession(c);
    return c.json(await webhookState(texting));
  });
  app.post('/api/texting/webhook', async (c) => {
    const who = needSession(c);
    const input = await body<{ replacing?: unknown }>(c);
    return c.json(await connectWebhook(texting, input.replacing, who.actor));
  });
  app.get('/api/wizard', (c) => {
    needSession(c);
    return c.json(wizardState(db));
  });
  app.put('/api/wizard', async (c) => {
    const who = needSession(c);
    return c.json(saveWizard(db, await body(c), who.actor));
  });
  app.get('/api/address', async (c) => {
    need(c, 'read');
    return c.json(await addressStatus(config, c.req.query('check') === '1'));
  });
  // The owner's iPhone. The key is shown once, here, and only a fingerprint of it is kept.
  app.post('/api/texting/phone/pair', (c) => {
    const who = needSession(c);
    if (isLive(db)) setLive(db, config, false, false, who.actor);
    const key = pairPhone(db, who.actor);
    return c.json({ key, address: config.publicOrigin, setup: `${config.publicOrigin}|${key}`, status: textingStatus(db, config) });
  });
  // The email that wakes the iPhone when texts are waiting. Only ever sent to this address.
  app.put('/api/texting/phone/wake', async (c) => {
    const who = needSession(c);
    saveWakeAddress(db, (await c.req.json().catch(() => ({})) as { address?: unknown }).address, who.actor);
    return c.json(textingStatus(db, config));
  });
  app.post('/api/texting/phone/wake/test', async (c) => {
    needSession(c);
    await waker.wake(0);
    return c.json(textingStatus(db, config));
  });
  app.delete('/api/texting/phone', (c) => {
    const who = needSession(c);
    if (isLive(db)) setLive(db, config, false, false, who.actor);
    unpairPhone(db, who.actor);
    return c.json(textingStatus(db, config));
  });
  app.post('/api/texting/test-connection', async (c) => {
    await testConnection(texting, needSession(c).actor);
    return c.json(textingStatus(db, config));
  });
  app.post('/api/texting/live', async (c) => {
    const who = needSession(c);
    const input = await body<{ on?: boolean; carrierApproved?: boolean }>(c);
    setLive(db, config, input.on === true, input.carrierApproved === true, who.actor);
    return c.json(textingStatus(db, config));
  });
  app.get('/api/texting/join-qr.svg', async (c) => {
    need(c, 'read');
    c.header('Content-Type', 'image/svg+xml');
    const number = businessNumber(db);
    // "text": the phone opens its messages with the number and JOIN already filled in.
    const data = c.req.query('kind') === 'text' && number ? joinTextLink(number) : `${config.publicOrigin}/join`;
    return c.body(await joinQrSvg(data));
  });
  app.post('/api/texting/signup-signs', async (c) => {
    const who = need(c, 'edit');
    return c.json(await makeSignupSigns(db, config, who.actor), 201);
  });
  app.get('/api/inbox', (c) => {
    need(c, 'read');
    return c.json(listInbox(db));
  });
  app.post('/api/inbox/read', (c) => {
    need(c, 'edit');
    markRead(db);
    return c.json({ ok: true });
  });
  app.get('/api/inbox/pictures/:id', (c) => {
    need(c, 'read');
    const picture = inboxPicture(db, id(c));
    c.header('Content-Type', picture.type);
    return c.body(new Uint8Array(picture.data));
  });
  app.post('/api/contacts/:id/hold', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ decision: 'opt_out' | 'keep' }>(c);
    // A token may opt someone out, but only a person at the app may clear a hold.
    if (who.kind === 'token' && input.decision !== 'opt_out') throw new UserError(msg('A token can only opt people out.'), 403);
    reviewHold(db, id(c), input.decision, who.actor);
    return c.json({ ok: true });
  });
  app.post('/api/campaigns/:id/send', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ planId: string; sendAt?: number; waveSize?: number; waveGapMinutes?: number }>(c);
    return c.json(send.startSend(db, id(c), String(input.planId), input, who.actor, texting.clock()));
  });
  app.post('/api/campaigns/:id/test', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ contactId?: number }>(c);
    if (campaigns.getCampaign(db, id(c)).channel === 'email') {
      return c.json(testEmail(db, id(c), Number(input.contactId) || null, who.actor, email.clock()));
    }
    await send.testSend(db, id(c), Number(input.contactId) || null, who.actor, texting.clock());
    return c.json({ ok: true });
  });
  app.post('/api/runs/:id/:action', (c) => {
    const who = need(c, 'send');
    const action = c.req.param('action');
    if (action !== 'pause' && action !== 'resume' && action !== 'cancel') throw new UserError(msg('Not found.'), 404);
    send.controlRun(db, id(c), action, who.actor, texting.clock());
    return c.json({ ok: true });
  });
  app.post('/api/outbox/:id/resolve', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ action: 'sent' | 'retry' | 'drop' }>(c);
    send.resolveUnknown(db, id(c), input.action, who.actor, texting.clock());
    return c.json({ ok: true });
  });

  // Email: setting it up needs a passkey session, never a token.
  app.get('/api/email', (c) => {
    need(c, 'read');
    return c.json(emailStatus(db, config));
  });
  app.put('/api/email/settings', async (c) => {
    const who = needSession(c);
    saveEmailSettings(db, await body(c), who.actor);
    return c.json(emailStatus(db, config));
  });
  app.put('/api/email/server/:which', async (c) => {
    const who = needSession(c);
    const which = c.req.param('which');
    if (which !== 'smtp' && which !== 'imap') throw new UserError(msg('Not found.'), 404);
    const input = await body(c);
    // Changing a server always switches real email off first.
    if (emailIsLive(db)) setEmailLive(db, config, false, false, who.actor);
    saveServer(db, box, which, input as Parameters<typeof saveServer>[3], who.actor, { publicOnly: publicMailServersOnly() });
    return c.json(emailStatus(db, config));
  });
  app.post('/api/email/test-connection', async (c) => {
    await testMailConnection(email, needSession(c).actor);
    return c.json(emailStatus(db, config));
  });
  app.post('/api/email/live', async (c) => {
    const who = needSession(c);
    const input = await body<{ on?: boolean; ready?: boolean }>(c);
    setEmailLive(db, config, input.on === true, input.ready === true, who.actor, email.clock());
    return c.json(emailStatus(db, config));
  });
  app.get('/api/email/notices', (c) => {
    need(c, 'read');
    return c.json(listNotices(db));
  });
  app.post('/api/email/notices/read', (c) => {
    need(c, 'edit');
    markNoticesRead(db);
    return c.json({ ok: true });
  });
  app.post('/api/contacts/:id/email-hold', async (c) => {
    const who = need(c, 'edit');
    const input = await body<{ decision: 'opt_out' | 'keep' }>(c);
    if (who.kind === 'token' && input.decision !== 'opt_out') throw new UserError(msg('A token can only opt people out.'), 403);
    reviewEmailHold(db, id(c), input.decision, who.actor);
    return c.json({ ok: true });
  });
  app.post('/api/email-outbox/:id/resolve', async (c) => {
    const who = need(c, 'send');
    const input = await body<{ action: 'sent' | 'retry' | 'drop' }>(c);
    resolveUnknownEmail(db, id(c), input.action, who.actor, email.clock());
    return c.json({ ok: true });
  });
  // Shows the email exactly as it would be built, with the picture included in the page.
  app.post('/api/email-preview', async (c) => {
    need(c, 'read');
    const input = await body<{ contactId?: number; scheme?: string }>(c);
    return c.json(await previewEmail(db, config, campaigns.cleanDraft(db, { ...input, channel: 'email' } as never),
      Number(input.contactId), input.scheme === 'dark' ? 'dark' : input.scheme === 'light' ? 'light' : undefined));
  });

  socialRoutes(app, db, config, box, { need, needSession, body, clock: socialClock, queue: sendQueue });
  migrationRoutes(app, db, config, box, {
    needSession, body, clock: socialClock,
    // A fresh instance has nobody signed in yet; its first-time setup code is what lets a move start there.
    needSessionOrSetupCode: (c) => {
      const who = c.get('who');
      if (who?.kind === 'session') return who.actor;
      if (auth.isSetupCode(db, c.req.header('x-setup-code') ?? '')) return 'setup code';
      throw new UserError(msg('Sign in with your passkey to do that.'), 401);
    },
  });

  app.all('/api/*', (c) => c.json({ error: msg('Not found.') }, 404));

  // Browsers ask for this by name, whatever a page says. The app's own icon answers.
  app.get('/favicon.ico', (c) => c.redirect('/icon.svg', 301));

  // The web app
  app.get('*', async (c) => {
    const root = resolve(config.webDir);
    let file = resolve(join(root, c.req.path));
    if (!file.startsWith(root + sep) || !extname(file)) file = join(root, 'index.html');
    try {
      const data = await readFile(file);
      c.header('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
      c.header('Cache-Control', file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      return c.body(new Uint8Array(data));
    } catch {
      return c.text(extname(c.req.path) ? msg('Not found') : msg('The web app is not built yet. Run: npm run build'), 404);
    }
  });

  return app;
}
