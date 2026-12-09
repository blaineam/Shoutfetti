// YouTube connected straight to Google, with the owner's own Google Cloud app. The sign-in is OAuth 2.0 with PKCE.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import { DIRECT_BASE, type SocialAccount } from '../../shared/social.ts';
import type { Config } from '../config.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { read, write } from './settings.ts';
import { SocialError } from './smartpost.ts';
import { pkce } from './x.ts';
import { YouTube } from './youtube.ts';

interface App {
  clientId: string;
  sealedSecret: string;
}

interface Account {
  id: number;
  channelId: string;
  title: string;
  sealedAccess: string;
  sealedRefresh: string;
  expiresAt: number;
  needsReactivation: boolean;
}

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const RENEW_BEFORE_MS = 5 * 60 * 1000;

export const youtubeClient = (config: Config): YouTube =>
  config.googleApi === 'https://www.googleapis.com' ? new YouTube() : new YouTube(config.googleApi, config.googleApi, config.googleApi);
export const youtubeRedirectUri = (config: Config) => `${config.origin}/api/social/youtube/callback`;

const app = (db: DB) => read<App | null>(db, 'youtubeApp', null);
/** Off unless the owner turns it on: asking Google for the wider permission that lets a waiting video be taken back. */
export const youtubeTakeBack = (db: DB) => read<boolean>(db, 'youtubeTakeBack', false);
/**
 * What has been seen of Google's audit of the owner's project. Unaudited projects have every upload kept private,
 * so a video that goes public at its time shows the project is audited. Nothing is assumed before then.
 */
export const youtubeAudit = (db: DB) => read<'unknown' | 'passed' | 'private'>(db, 'youtubeAudit', 'unknown');
export function noteYoutubeAudit(db: DB, seen: 'passed' | 'private'): void {
  const before = youtubeAudit(db);
  // One video held private later does not undo a project that has been seen to publish.
  if (before !== seen && !(before === 'passed' && seen === 'private')) write(db, 'youtubeAudit', seen);
}
export const youtubeAccount = (db: DB) => read<Account | null>(db, 'youtubeAccount', null);

export const youtubeAsAccounts = (db: DB): SocialAccount[] => {
  const a = youtubeAccount(db);
  return a ? [{ id: a.id, source: 'youtube', name: a.title, accountType: 'YouTube', platform: 'youtube', canPublish: !a.needsReactivation, needsReactivation: a.needsReactivation, audited: youtubeAudit(db) === 'passed' }] : [];
};

export function youtubeStatus(db: DB, config: Config) {
  const saved = app(db);
  const account = youtubeAccount(db);
  return {
    appSaved: Boolean(saved), clientId: saved?.clientId ?? '', connected: Boolean(account), channel: account?.title ?? '',
    redirectUri: youtubeRedirectUri(config), problem: read(db, 'youtubeProblem', ''), takeBack: youtubeTakeBack(db), audited: youtubeAudit(db) === 'passed',
  };
}

export function setYoutubeTakeBack(db: DB, on: boolean, actor: string): void {
  write(db, 'youtubeTakeBack', Boolean(on));
  audit(db, actor, on ? 'social.youtube.takeback.on' : 'social.youtube.takeback.off');
}

export function saveYoutubeApp(db: DB, box: SecretBox, input: { clientId?: string; clientSecret?: string }, actor: string): void {
  const clientId = String(input.clientId ?? '').trim();
  const secret = String(input.clientSecret ?? '').trim();
  if (!/^[A-Za-z0-9._-]{10,200}$/.test(clientId)) throw new UserError(msg('Paste the Client ID from Google Cloud.'));
  if (secret && !/^[A-Za-z0-9_-]{10,200}$/.test(secret)) throw new UserError(msg('Paste the Client secret from Google Cloud.'));
  const before = app(db);
  const sealedSecret = secret ? box.seal(secret) : before?.clientId === clientId ? before.sealedSecret : '';
  if (!sealedSecret) throw new UserError(msg('Enter the Client Secret.'));
  write(db, 'youtubeApp', { clientId, sealedSecret } satisfies App);
  audit(db, actor, 'social.youtube.app');
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function startYoutubeLogin(db: DB, config: Config, at: number): string {
  const saved = app(db);
  if (!saved) throw new UserError(msg('Enter your Google app’s details first.'), 409);
  const state = randomBytes(32).toString('base64url');
  const { verifier, challenge } = pkce();
  write(db, 'youtubeState', { state, verifier, at });
  return youtubeClient(config).authorizeUrl(saved.clientId, youtubeRedirectUri(config), state, challenge, youtubeTakeBack(db));
}

export async function finishYoutubeLogin(db: DB, box: SecretBox, config: Config, code: string, state: string, at: number, actor: string): Promise<string> {
  const pending = read<{ state: string; verifier: string; at: number } | null>(db, 'youtubeState', null);
  db.prepare("DELETE FROM social WHERE key = 'youtubeState'").run();
  if (!pending || !state || !same(pending.state, state) || at - pending.at > LOGIN_WINDOW_MS) {
    throw new UserError(msg('That sign-in link is too old or was not started here. Start again from Social.'), 400);
  }
  const saved = app(db);
  if (!saved) throw new UserError(msg('Enter your Google app’s details first.'), 409);
  if (!/^[\x21-\x7e]{4,1000}$/.test(code)) throw new UserError(msg('Google did not send a sign-in code.'), 400);
  const youtube = youtubeClient(config);
  try {
    const tokens = await youtube.token(saved.clientId, box.open(saved.sealedSecret), {
      grant_type: 'authorization_code', code, redirect_uri: youtubeRedirectUri(config), code_verifier: pending.verifier,
    }, at);
    const channel = await youtube.channel(tokens.access);
    write(db, 'youtubeAccount', {
      id: DIRECT_BASE * 3 + Number(BigInt(`0x${Buffer.from(channel.id).toString('hex').slice(0, 12)}`) % 900_000_000_000n), channelId: channel.id, title: channel.title,
      sealedAccess: box.seal(tokens.access), sealedRefresh: box.seal(tokens.refresh), expiresAt: tokens.expiresAt, needsReactivation: false,
    } satisfies Account);
  } catch (error) {
    throw error instanceof SocialError ? new UserError(error.message, 409) : error;
  }
  write(db, 'youtubeProblem', '');
  audit(db, actor, 'social.youtube.connect');
  return youtubeAccount(db)!.title;
}

/** A working access token, renewed first when it is about to end. Google keeps the refresh token working, so it is only replaced if a new one is sent. */
export async function youtubeToken(db: DB, box: SecretBox, config: Config, at: number): Promise<string> {
  const account = youtubeAccount(db);
  const saved = app(db);
  if (!account || !saved) throw new SocialError(msg('This account is no longer connected.'), 'rejected');
  if (account.expiresAt - at > RENEW_BEFORE_MS) return box.open(account.sealedAccess);
  const refresh = box.open(account.sealedRefresh);
  const tokens = await youtubeClient(config).token(saved.clientId, box.open(saved.sealedSecret), { grant_type: 'refresh_token', refresh_token: refresh }, at, refresh);
  write(db, 'youtubeAccount', { ...account, sealedAccess: box.seal(tokens.access), sealedRefresh: box.seal(tokens.refresh), expiresAt: tokens.expiresAt });
  return tokens.access;
}

export function markYoutubeReconnect(db: DB): void {
  const account = youtubeAccount(db);
  if (account && !account.needsReactivation) {
    write(db, 'youtubeAccount', { ...account, needsReactivation: true });
    write(db, 'youtubeProblem', msg('Google no longer accepts this sign-in. Connect YouTube again. If your Google app is still in Testing, its sign-in ends after 7 days.'));
  }
}

export function disconnectYoutube(db: DB, actor: string): void {
  const id = youtubeAccount(db)?.id;
  db.prepare("DELETE FROM social WHERE key IN ('youtubeApp','youtubeAccount','youtubeState','youtubeProblem')").run();
  if (id) {
    for (const post of db.prepare("SELECT id, destinations FROM social_posts WHERE source = 'direct' AND state IN ('queued','uploading')").all()) {
      if ((JSON.parse(String(post.destinations)) as Array<{ accountId: number }>).some((d) => d.accountId === id)) {
        db.prepare("UPDATE social_posts SET state = 'held', note = ? WHERE id = ?").run(msg('YouTube was disconnected.'), post.id as number);
      }
    }
  }
  audit(db, actor, 'social.youtube.disconnect');
}
