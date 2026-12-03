// TikTok connected straight to TikTok, with the owner's own TikTok developer app.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import { DIRECT_BASE, type SocialAccount } from '../../shared/social.ts';
import type { Config } from '../config.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { read, write } from './settings.ts';
import { SocialError } from './smartpost.ts';
import { TikTok } from './tiktok.ts';

interface App {
  clientKey: string;
  sealedSecret: string;
  /** Which kinds of posting the app was approved for: the scopes asked for at sign-in. */
  direct: boolean;
  drafts: boolean;
}

interface Account {
  id: number;
  openId: string;
  name: string;
  sealedAccess: string;
  sealedRefresh: string;
  expiresAt: number;
  scope: string;
  needsReactivation: boolean;
}

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const RENEW_BEFORE_MS = 10 * 60 * 1000;

export const tiktokClient = (config: Config): TikTok =>
  config.tiktokApi === 'https://open.tiktokapis.com' ? new TikTok() : new TikTok(config.tiktokApi, config.tiktokApi);
export const tiktokRedirectUri = (config: Config) => `${config.origin}/api/social/tiktok/callback`;

const app = (db: DB) => read<App | null>(db, 'tiktokApp', null);
export const tiktokAccount = (db: DB) => read<Account | null>(db, 'tiktokAccount', null);

export const tiktokAsAccounts = (db: DB): SocialAccount[] => {
  const a = tiktokAccount(db);
  return a ? [{ id: a.id, source: 'tiktok', name: a.name, accountType: 'TikTok', platform: 'tiktok', canPublish: !a.needsReactivation, needsReactivation: a.needsReactivation }] : [];
};

export function tiktokStatus(db: DB, config: Config) {
  const saved = app(db);
  const account = tiktokAccount(db);
  return {
    appSaved: Boolean(saved), clientKey: saved?.clientKey ?? '', direct: saved?.direct ?? false, drafts: saved?.drafts ?? true,
    connected: Boolean(account), name: account?.name ?? '', redirectUri: tiktokRedirectUri(config), problem: read(db, 'tiktokProblem', ''),
    /** What the sign-in was actually given, which may be less than was asked for. */
    canDirect: Boolean(account?.scope.includes('video.publish')), canDraft: Boolean(account?.scope.includes('video.upload')),
  };
}

export function saveTiktokApp(db: DB, box: SecretBox, input: { clientKey?: string; clientSecret?: string; direct?: unknown; drafts?: unknown }, actor: string): void {
  const clientKey = String(input.clientKey ?? '').trim();
  const secret = String(input.clientSecret ?? '').trim();
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(clientKey)) throw new UserError(msg('Paste the Client key from the TikTok developer portal.'));
  if (secret && !/^[A-Za-z0-9_-]{8,200}$/.test(secret)) throw new UserError(msg('Paste the Client secret from the TikTok developer portal.'));
  const direct = Boolean(input.direct);
  const drafts = input.drafts === undefined ? true : Boolean(input.drafts);
  if (!direct && !drafts) throw new UserError(msg('Choose at least one way to post.'));
  const before = app(db);
  const sealedSecret = secret ? box.seal(secret) : before?.clientKey === clientKey ? before.sealedSecret : '';
  if (!sealedSecret) throw new UserError(msg('Enter the Client Secret.'));
  write(db, 'tiktokApp', { clientKey, sealedSecret, direct, drafts } satisfies App);
  audit(db, actor, 'social.tiktok.app');
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function startTiktokLogin(db: DB, config: Config, at: number): string {
  const saved = app(db);
  if (!saved) throw new UserError(msg('Enter your TikTok app’s details first.'), 409);
  const state = randomBytes(32).toString('base64url');
  write(db, 'tiktokState', { state, at });
  const scopes = ['user.info.basic', ...(saved.direct ? ['video.publish'] : []), ...(saved.drafts ? ['video.upload'] : [])];
  return tiktokClient(config).authorizeUrl(saved.clientKey, tiktokRedirectUri(config), state, scopes);
}

export async function finishTiktokLogin(db: DB, box: SecretBox, config: Config, code: string, state: string, at: number, actor: string): Promise<string> {
  const pending = read<{ state: string; at: number } | null>(db, 'tiktokState', null);
  db.prepare("DELETE FROM social WHERE key = 'tiktokState'").run();
  if (!pending || !state || !same(pending.state, state) || at - pending.at > LOGIN_WINDOW_MS) {
    throw new UserError(msg('That sign-in link is too old or was not started here. Start again from Social.'), 400);
  }
  const saved = app(db);
  if (!saved) throw new UserError(msg('Enter your TikTok app’s details first.'), 409);
  if (!/^[\x21-\x7e]{4,2000}$/.test(code)) throw new UserError(msg('TikTok did not send a sign-in code.'), 400);
  const tiktok = tiktokClient(config);
  try {
    const tokens = await tiktok.token(saved.clientKey, box.open(saved.sealedSecret), { grant_type: 'authorization_code', code, redirect_uri: tiktokRedirectUri(config) }, at);
    const me = await tiktok.me(tokens.access);
    const digest = createHash('sha256').update(me.openId).digest();
    write(db, 'tiktokAccount', {
      id: DIRECT_BASE * 4 + Number(digest.readUIntBE(0, 6) % 900_000_000_000), openId: me.openId, name: me.name,
      sealedAccess: box.seal(tokens.access), sealedRefresh: box.seal(tokens.refresh), expiresAt: tokens.expiresAt, scope: tokens.scope, needsReactivation: false,
    } satisfies Account);
  } catch (error) {
    throw error instanceof SocialError ? new UserError(error.message, 409) : error;
  }
  write(db, 'tiktokProblem', '');
  audit(db, actor, 'social.tiktok.connect');
  return tiktokAccount(db)!.name;
}

/** A working access token. Renewing gives a new refresh token, which is saved before anything else happens. */
export async function tiktokToken(db: DB, box: SecretBox, config: Config, at: number): Promise<string> {
  const account = tiktokAccount(db);
  const saved = app(db);
  if (!account || !saved) throw new SocialError(msg('This account is no longer connected.'), 'rejected');
  if (account.expiresAt - at > RENEW_BEFORE_MS) return box.open(account.sealedAccess);
  const tokens = await tiktokClient(config).token(saved.clientKey, box.open(saved.sealedSecret), { grant_type: 'refresh_token', refresh_token: box.open(account.sealedRefresh) }, at);
  write(db, 'tiktokAccount', { ...account, sealedAccess: box.seal(tokens.access), sealedRefresh: box.seal(tokens.refresh), expiresAt: tokens.expiresAt, scope: tokens.scope || account.scope });
  return tokens.access;
}

export function markTiktokReconnect(db: DB): void {
  const account = tiktokAccount(db);
  if (account && !account.needsReactivation) {
    write(db, 'tiktokAccount', { ...account, needsReactivation: true });
    write(db, 'tiktokProblem', msg('TikTok no longer accepts this sign-in. Connect TikTok again.'));
  }
}

export function disconnectTiktok(db: DB, actor: string): void {
  const id = tiktokAccount(db)?.id;
  db.prepare("DELETE FROM social WHERE key IN ('tiktokApp','tiktokAccount','tiktokState','tiktokProblem')").run();
  if (id) {
    for (const post of db.prepare("SELECT id, destinations FROM social_posts WHERE source = 'direct' AND state IN ('queued','uploading')").all()) {
      if ((JSON.parse(String(post.destinations)) as Array<{ accountId: number }>).some((d) => d.accountId === id)) {
        db.prepare("UPDATE social_posts SET state = 'held', note = ? WHERE id = ?").run(msg('TikTok was disconnected.'), post.id as number);
      }
    }
  }
  audit(db, actor, 'social.tiktok.disconnect');
}
