// X connected straight to X, with the owner's own X developer app. The sign-in is OAuth 2.0 with PKCE.
// X bills each post to the developer account, so the owner is told so, and nothing posts that was not approved.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import { DIRECT_BASE, type SocialAccount } from '../../shared/social.ts';
import { type Config, redirectFor } from '../config.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { accountsOf, holdPostsFor, pickAccount, updateAccount, upsertAccount } from './multi.ts';
import { read, write, isProvided } from './settings.ts';
import { SocialError } from './smartpost.ts';
import { pkce, X, type XTokens } from './x.ts';

interface App {
  clientId: string;
  sealedSecret: string;
}

interface Account {
  id: number;
  userId: string;
  username: string;
  sealedAccess: string;
  sealedRefresh: string;
  expiresAt: number;
  needsReactivation: boolean;
}

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
/** A token this close to ending is renewed first, so a post never starts with one that stops in the middle. */
const RENEW_BEFORE_MS = 5 * 60 * 1000;

export const xClient = (config: Config): X => (config.xApi === 'https://api.x.com' ? new X() : new X(config.xApi, config.xApi));
export const xRedirectUri = (config: Config) => redirectFor(config, 'x', '/api/social/x/callback');

const app = (db: DB) => read<App | null>(db, 'xApp', null);
export const xAccounts = (db: DB) => accountsOf<Account>(db, 'xAccount');
/** One account by id, or the first. */
export const xAccount = (db: DB, id?: number) => pickAccount(xAccounts(db), id);

/** What the rest of the app sees: never a token. */
export const xAsAccounts = (db: DB): SocialAccount[] =>
  xAccounts(db).map((a) => ({ id: a.id, source: 'x', name: `@${a.username}`, accountType: 'X', platform: 'x', canPublish: !a.needsReactivation, needsReactivation: a.needsReactivation }));

export function xStatus(db: DB, config: Config) {
  const saved = app(db);
  const list = xAccounts(db);
  const account = list[0];
  return {
    appSaved: Boolean(saved), shared: isProvided('xApp'), clientId: saved?.clientId ?? '', connected: list.length > 0, username: account?.username ?? '',
    accounts: list.map((a) => ({ id: a.id, name: `@${a.username}` })),
    redirectUri: xRedirectUri(config), problem: read(db, 'xProblem', ''),
  };
}

export function saveXApp(db: DB, box: SecretBox, input: { clientId?: string; clientSecret?: string }, actor: string): void {
  const clientId = String(input.clientId ?? '').trim();
  const secret = String(input.clientSecret ?? '').trim();
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(clientId)) throw new UserError(msg('Paste the OAuth 2.0 Client ID from the X developer portal.'));
  if (secret && !/^[A-Za-z0-9_-]{10,200}$/.test(secret)) throw new UserError(msg('Paste the OAuth 2.0 Client Secret from the X developer portal.'));
  const before = app(db);
  // A blank secret keeps the saved one, but never for a different app.
  const sealedSecret = secret ? box.seal(secret) : before?.clientId === clientId ? before.sealedSecret : '';
  if (!sealedSecret) throw new UserError(msg('Enter the Client Secret.'));
  write(db, 'xApp', { clientId, sealedSecret } satisfies App);
  audit(db, actor, 'social.x.app');
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function startXLogin(db: DB, config: Config, at: number): string {
  const saved = app(db);
  if (!saved) throw new UserError(msg('Enter your X app’s details first.'), 409);
  const state = randomBytes(32).toString('base64url');
  const { verifier, challenge } = pkce();
  write(db, 'xState', { state, verifier, at });
  return xClient(config).authorizeUrl(saved.clientId, xRedirectUri(config), state, challenge);
}

/** Only accepted with the state from a login this app started a moment ago, once. */
export async function finishXLogin(db: DB, box: SecretBox, config: Config, code: string, state: string, at: number, actor: string): Promise<string> {
  const pending = read<{ state: string; verifier: string; at: number } | null>(db, 'xState', null);
  db.prepare("DELETE FROM social WHERE key = 'xState'").run();
  if (!pending || !state || !same(pending.state, state) || at - pending.at > LOGIN_WINDOW_MS) {
    throw new UserError(msg('That sign-in link is too old or was not started here. Start again from Social.'), 400);
  }
  const saved = app(db);
  if (!saved) throw new UserError(msg('Enter your X app’s details first.'), 409);
  if (!/^[\x21-\x7e]{4,1000}$/.test(code)) throw new UserError(msg('X did not send a sign-in code.'), 400);
  const x = xClient(config);
  let me: { id: string; username: string };
  try {
    const tokens = await x.token(saved.clientId, box.open(saved.sealedSecret), {
      grant_type: 'authorization_code', code, redirect_uri: xRedirectUri(config), code_verifier: pending.verifier,
    }, at);
    me = await x.me(tokens.access);
    upsertAccount<Account>(db, 'xAccount', {
      id: DIRECT_BASE * 2 + Number(BigInt(me.id.replace(/\D/g, '') || '0') % 900_000_000_000n), userId: me.id, username: me.username,
      sealedAccess: box.seal(tokens.access), sealedRefresh: box.seal(tokens.refresh), expiresAt: tokens.expiresAt, needsReactivation: false,
    } satisfies Account);
  } catch (error) {
    throw error instanceof SocialError ? new UserError(error.message, 409) : error;
  }
  write(db, 'xProblem', '');
  audit(db, actor, 'social.x.connect');
  return me.username;
}

/**
 * A working access token. Renewing gives a new refresh token and ends the old one, so the new one is saved before anything
 * else happens. Throws a SocialError of the 'auth' kind when X no longer accepts the sign-in.
 */
export async function xToken(db: DB, box: SecretBox, config: Config, at: number, accountId?: number): Promise<{ token: string; userId: string; username: string }> {
  const account = xAccount(db, accountId);
  const saved = app(db);
  if (!account || !saved) throw new SocialError(msg('This account is no longer connected.'), 'rejected');
  if (account.expiresAt - at > RENEW_BEFORE_MS) return { token: box.open(account.sealedAccess), userId: account.userId, username: account.username };
  const tokens: XTokens = await xClient(config).token(saved.clientId, box.open(saved.sealedSecret), {
    grant_type: 'refresh_token', refresh_token: box.open(account.sealedRefresh),
  }, at);
  updateAccount<Account>(db, 'xAccount', account.id, (a) => ({ ...a, sealedAccess: box.seal(tokens.access), sealedRefresh: box.seal(tokens.refresh), expiresAt: tokens.expiresAt }));
  return { token: tokens.access, userId: account.userId, username: account.username };
}

export function markXReconnect(db: DB, accountId?: number): void {
  const account = xAccount(db, accountId);
  if (account && !account.needsReactivation) {
    updateAccount<Account>(db, 'xAccount', account.id, (a) => ({ ...a, needsReactivation: true }));
    write(db, 'xProblem', msg('X no longer accepts this sign-in. Connect X again.'));
  }
}

/** One account when `accountId` is given (the app's keys stay), otherwise everything about X. */
export function disconnectX(db: DB, actor: string, accountId?: number): void {
  const all = xAccounts(db);
  const gone = accountId === undefined ? all.map((a) => a.id) : all.filter((a) => a.id === accountId).map((a) => a.id);
  if (accountId === undefined) db.prepare("DELETE FROM social WHERE key IN ('xApp','xAccount','xAccounts','xState','xProblem')").run();
  else write(db, 'xAccounts', all.filter((a) => a.id !== accountId));
  holdPostsFor(db, gone, msg('X was disconnected.'));
  audit(db, actor, 'social.x.disconnect');
}
