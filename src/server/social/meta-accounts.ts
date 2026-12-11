// Facebook Pages and Instagram accounts connected straight to Meta, with the owner's own Meta app.
// A Meta app in development mode needs no review from Meta, and can act for the people who have a role on it.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import { DIRECT_BASE, type SocialAccount } from '../../shared/social.ts';
import { type Config, redirectFor } from '../config.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { Meta } from './meta.ts';
import { read, write, isProvided } from './settings.ts';
import { SocialError } from './smartpost.ts';

interface App {
  appId: string;
  sealedSecret: string;
}

export interface DirectAccount {
  id: number;
  name: string;
  platform: 'facebook' | 'instagram';
  pageId: string;
  /** For Instagram: the Instagram account's own number. */
  igId: string;
  sealedToken: string;
  needsReactivation: boolean;
  /** Set for an Instagram account signed in to directly, with no Facebook Page. Its token lasts 60 days and is refreshed. */
  login?: 'instagram';
  expiresAt?: number;
}

const LOGIN_WINDOW_MS = 10 * 60 * 1000;

export const metaClient = (config: Config): Meta =>
  config.metaApi === 'https://graph.facebook.com' ? new Meta() : new Meta(config.metaApi, config.metaApi, config.metaApi);

/** Instagram Login uses another host for everything: its sign-in page, its codes and its tokens. */
export const instagramClient = (config: Config): Meta =>
  config.metaApi === 'https://graph.facebook.com'
    ? new Meta('https://graph.instagram.com', 'https://graph.instagram.com', 'https://rupload.facebook.com')
    : new Meta(config.metaApi, config.metaApi, config.metaApi, config.metaApi, config.metaApi);

/** The address Meta sends people back to. It must be listed in the Meta app's settings. */
export const redirectUri = (config: Config) => redirectFor(config, 'meta', '/api/social/meta/callback');
export const instagramRedirectUri = (config: Config) => redirectFor(config, 'instagram', '/api/social/instagram/callback');

const app = (db: DB) => read<App | null>(db, 'metaApp', null);
const instagramApp = (db: DB) => read<App | null>(db, 'metaIgApp', null);
export const directAccounts = (db: DB) => read<DirectAccount[]>(db, 'metaAccounts', []);

/** What the rest of the app sees: never the token. */
export const directAsAccounts = (db: DB): SocialAccount[] =>
  directAccounts(db).map((a) => ({
    id: a.id, source: 'meta', name: a.name, accountType: a.platform === 'instagram' ? 'Instagram' : 'Facebook', platform: a.platform,
    canPublish: !a.needsReactivation, needsReactivation: a.needsReactivation,
  }));

export function metaStatus(db: DB, config: Config) {
  const saved = app(db);
  const igSaved = instagramApp(db);
  return {
    appSaved: Boolean(saved), shared: isProvided('metaApp'), appId: saved?.appId ?? '', connected: directAccounts(db).filter((a) => a.login !== 'instagram').length, redirectUri: redirectUri(config),
    problem: read(db, 'metaProblem', ''),
    instagram: {
      appSaved: Boolean(igSaved), shared: isProvided('metaIgApp'), appId: igSaved?.appId ?? '', connected: directAccounts(db).filter((a) => a.login === 'instagram').length,
      redirectUri: instagramRedirectUri(config), problem: read(db, 'metaIgProblem', ''),
    },
  };
}

/** A number for an account that is the same each time it is connected, so waiting drafts stay valid. */
const accountNumber = (platform: 'facebook' | 'instagram', remote: string): number =>
  DIRECT_BASE + (platform === 'instagram' ? 500_000_000_000 : 0) + Number(BigInt(remote.replace(/\D/g, '') || '0') % 400_000_000_000n);

export function saveMetaApp(db: DB, box: SecretBox, input: { appId?: string; appSecret?: string }, actor: string): void {
  const appId = String(input.appId ?? '').trim();
  const secret = String(input.appSecret ?? '').trim();
  if (!/^\d{8,20}$/.test(appId)) throw new UserError(msg('The App ID is a number of 8 to 20 digits.'));
  if (secret && !/^[0-9a-f]{32}$/i.test(secret)) throw new UserError(msg('The App Secret is 32 letters and numbers.'));
  const before = app(db);
  // A blank secret keeps the saved one, but never for a different app.
  const sealedSecret = secret ? box.seal(secret) : before?.appId === appId ? before.sealedSecret : '';
  if (!sealedSecret) throw new UserError(msg('Enter the App Secret.'));
  write(db, 'metaApp', { appId, sealedSecret } satisfies App);
  audit(db, actor, 'social.meta.app');
}

/** Where to send the person to sign in with Facebook. The state ties the way back to this request. */
export function startLogin(db: DB, config: Config, at: number): string {
  const saved = app(db);
  if (!saved) throw new UserError(msg('Enter your Meta app’s details first.'), 409);
  const state = randomBytes(32).toString('base64url');
  write(db, 'metaState', { state, at });
  return metaClient(config).loginUrl(saved.appId, redirectUri(config), state);
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Meta sends the person back with a code. It is only accepted with the state from a sign-in this app started
 * a moment ago, once, so a stranger cannot make this app save somebody else's accounts.
 */
export async function finishLogin(db: DB, box: SecretBox, config: Config, code: string, state: string, at: number, actor: string): Promise<number> {
  const pending = read<{ state: string; at: number } | null>(db, 'metaState', null);
  db.prepare("DELETE FROM social WHERE key = 'metaState'").run();
  if (!pending || !state || !same(pending.state, state) || at - pending.at > LOGIN_WINDOW_MS) {
    throw new UserError(msg('That sign-in link is too old or was not started here. Start again from Social.'), 400);
  }
  const saved = app(db);
  if (!saved) throw new UserError(msg('Enter your Meta app’s details first.'), 409);
  if (!/^[\x21-\x7e]{4,1000}$/.test(code)) throw new UserError(msg('Meta did not send a sign-in code.'), 400);
  const meta = metaClient(config);
  let pages;
  try {
    pages = await meta.pages(await meta.signIn(saved.appId, box.open(saved.sealedSecret), redirectUri(config), code));
  } catch (error) {
    throw error instanceof SocialError ? new UserError(error.message, 409) : error;
  }
  const found: DirectAccount[] = [];
  for (const page of pages) {
    found.push({ id: accountNumber('facebook', page.id), name: page.name, platform: 'facebook', pageId: page.id, igId: '', sealedToken: box.seal(page.token), needsReactivation: false });
    if (page.instagram) {
      found.push({
        id: accountNumber('instagram', page.instagram.id), name: `@${page.instagram.username}`, platform: 'instagram', pageId: page.id,
        igId: page.instagram.id, sealedToken: box.seal(page.token), needsReactivation: false,
      });
    }
  }
  if (!found.length) throw new UserError(msg('Meta did not list any Facebook Pages you manage. Allow the Pages when Facebook asks.'), 409);
  // An Instagram account signed in to directly stays as it is, and is not listed twice.
  const direct = directAccounts(db).filter((a) => a.login === 'instagram');
  const own = new Set(direct.map((a) => a.id));
  write(db, 'metaAccounts', [...found.filter((a) => !own.has(a.id)), ...direct]);
  write(db, 'metaProblem', '');
  audit(db, actor, 'social.meta.connect', `${found.length} accounts`);
  return found.length;
}

/** The token for one account, only for the moment it is used. */
export function directToken(db: DB, box: SecretBox, accountId: number): { account: DirectAccount; token: string } | null {
  const account = directAccounts(db).find((a) => a.id === accountId);
  return account ? { account, token: box.open(account.sealedToken) } : null;
}

export function markReconnect(db: DB, accountId: number): void {
  const all = directAccounts(db);
  const found = all.find((a) => a.id === accountId);
  if (found && !found.needsReactivation) {
    found.needsReactivation = true;
    write(db, 'metaAccounts', all);
    write(db, found.login === 'instagram' ? 'metaIgProblem' : 'metaProblem', msg('Meta no longer accepts this sign-in. Connect Facebook and Instagram again.'));
  }
}

// ---- Instagram, signed in to directly: no Facebook Page needed ---------------------------------------

export function saveInstagramApp(db: DB, box: SecretBox, input: { appId?: string; appSecret?: string }, actor: string): void {
  const appId = String(input.appId ?? '').trim();
  const secret = String(input.appSecret ?? '').trim();
  if (!/^\d{8,20}$/.test(appId)) throw new UserError(msg('The App ID is a number of 8 to 20 digits.'));
  if (secret && !/^[0-9a-f]{32}$/i.test(secret)) throw new UserError(msg('The App Secret is 32 letters and numbers.'));
  const before = instagramApp(db);
  const sealedSecret = secret ? box.seal(secret) : before?.appId === appId ? before.sealedSecret : '';
  if (!sealedSecret) throw new UserError(msg('Enter the App Secret.'));
  write(db, 'metaIgApp', { appId, sealedSecret } satisfies App);
  audit(db, actor, 'social.instagram.app');
}

export function startInstagramLogin(db: DB, config: Config, at: number): string {
  const saved = instagramApp(db);
  if (!saved) throw new UserError(msg('Enter your Instagram app’s details first.'), 409);
  const state = randomBytes(32).toString('base64url');
  write(db, 'metaIgState', { state, at });
  return instagramClient(config).instagramLoginUrl(saved.appId, instagramRedirectUri(config), state);
}

/** The way back from Instagram: accepted only with the state from a sign-in started a moment ago, once. */
export async function finishInstagramLogin(db: DB, box: SecretBox, config: Config, code: string, state: string, at: number, actor: string): Promise<number> {
  const pending = read<{ state: string; at: number } | null>(db, 'metaIgState', null);
  db.prepare("DELETE FROM social WHERE key = 'metaIgState'").run();
  if (!pending || !state || !same(pending.state, state) || at - pending.at > LOGIN_WINDOW_MS) {
    throw new UserError(msg('That sign-in link is too old or was not started here. Start again from Social.'), 400);
  }
  const saved = instagramApp(db);
  if (!saved) throw new UserError(msg('Enter your Instagram app’s details first.'), 409);
  // Instagram ends the code with "#_", which is not part of it.
  const clean = code.replace(/#_$/, '');
  if (!/^[\x21-\x7e]{4,1000}$/.test(clean)) throw new UserError(msg('Meta did not send a sign-in code.'), 400);
  let account;
  try {
    account = await instagramClient(config).instagramSignIn(saved.appId, box.open(saved.sealedSecret), instagramRedirectUri(config), clean, at);
  } catch (error) {
    throw error instanceof SocialError ? new UserError(error.message, 409) : error;
  }
  const id = accountNumber('instagram', account.id);
  const mine: DirectAccount = {
    id, name: `@${account.username}`, platform: 'instagram', pageId: '', igId: account.id,
    sealedToken: box.seal(account.token), needsReactivation: false, login: 'instagram', expiresAt: account.expiresAt,
  };
  // The same Instagram account found through a Facebook Page gives way to this one, and the others are kept.
  write(db, 'metaAccounts', [...directAccounts(db).filter((a) => a.id !== id), mine]);
  write(db, 'metaIgProblem', '');
  audit(db, actor, 'social.instagram.connect');
  return 1;
}

const REFRESH_AHEAD_MS = 14 * 86_400_000;

/**
 * The token for an account. An Instagram sign-in lasts 60 days, so one within two weeks of its end is
 * renewed first (Instagram only renews one that has not yet run out).
 */
export async function accountToken(db: DB, box: SecretBox, config: Config, accountId: number, now: number): Promise<{ account: DirectAccount; token: string } | null> {
  const found = directToken(db, box, accountId);
  if (!found || found.account.login !== 'instagram' || found.account.needsReactivation) return found;
  if (found.account.expiresAt && found.account.expiresAt - now > REFRESH_AHEAD_MS) return found;
  try {
    const fresh = await instagramClient(config).instagramRefresh(found.token, now);
    const all = directAccounts(db);
    const mine = all.find((a) => a.id === accountId)!;
    mine.sealedToken = box.seal(fresh.token);
    mine.expiresAt = fresh.expiresAt;
    write(db, 'metaAccounts', all);
    return { account: mine, token: fresh.token };
  } catch (error) {
    // Still valid for now: keep using it, and try again next time. Only a refusal means signing in again.
    if ((error as SocialError).outcome === 'auth' && (!found.account.expiresAt || found.account.expiresAt <= now)) markReconnect(db, accountId);
    return found;
  }
}

/** A look at every directly signed-in Instagram account: still accepted? Renews those that are near their end. */
export async function checkInstagram(db: DB, box: SecretBox, config: Config, now: number): Promise<void> {
  const client = instagramClient(config);
  for (const account of directAccounts(db)) {
    if (account.login !== 'instagram') continue;
    const found = await accountToken(db, box, config, account.id, now);
    if (!found || found.account.needsReactivation) continue;
    try {
      await client.instagramMe(found.token);
    } catch (error) {
      if ((error as SocialError).outcome === 'auth') markReconnect(db, account.id);
    }
  }
}

export function disconnectInstagram(db: DB, actor: string): void {
  const ids = new Set(directAccounts(db).filter((a) => a.login === 'instagram').map((a) => a.id));
  write(db, 'metaAccounts', directAccounts(db).filter((a) => a.login !== 'instagram'));
  db.prepare("DELETE FROM social WHERE key IN ('metaIgApp','metaIgState','metaIgProblem')").run();
  holdPostsFor(db, ids, msg('Instagram was disconnected.'));
  audit(db, actor, 'social.instagram.disconnect');
}

function holdPostsFor(db: DB, ids: Set<number>, note: string): void {
  if (!ids.size) return;
  for (const post of db.prepare(`SELECT id, destinations FROM social_posts WHERE workspace_id = ${db.workspace} AND source = 'direct' AND state IN ('queued','uploading')`).all()) {
    if ((JSON.parse(String(post.destinations)) as Array<{ accountId: number }>).some((d) => ids.has(d.accountId))) {
      db.prepare(`UPDATE social_posts SET state = 'held', note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(note, post.id as number);
    }
  }
}

export function disconnectMeta(db: DB, actor: string): void {
  const ids = new Set(directAccounts(db).filter((a) => a.login !== 'instagram').map((a) => a.id));
  // An Instagram account signed in to directly does not depend on the Facebook login, so it stays.
  write(db, 'metaAccounts', directAccounts(db).filter((a) => a.login === 'instagram'));
  db.prepare("DELETE FROM social WHERE key IN ('metaApp','metaState','metaProblem')").run();
  // Anything waiting here for those accounts is held. What Facebook already holds for its own time stays there.
  holdPostsFor(db, ids, msg('Facebook and Instagram were disconnected.'));
  audit(db, actor, 'social.meta.disconnect');
}
