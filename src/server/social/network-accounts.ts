// LinkedIn, Pinterest and Threads accounts (BETA). Each network has the owner's own developer app (client ID and secret), a sign-in
// that returns to this computer once, and one or more accounts. Tokens are sealed; nothing here ever shows one.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import { DIRECT_BASE, type SocialAccount } from '../../shared/social.ts';
import { type Config, redirectFor } from '../config.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { accountsOf, holdPostsFor, pickAccount, updateAccount, upsertAccount } from './multi.ts';
import { LinkedIn, NETWORK_NAMES, type NetworkKey, Pinterest, Threads, type Tokens } from './networks.ts';
import { read, write, isProvided } from './settings.ts';
import { SocialError } from './smartpost.ts';

interface App { clientId: string; sealedSecret: string; /** LinkedIn: also ask to manage the pages the person administers. */ pages: boolean }
interface Account {
  id: number; remoteId: string; name: string;
  /** What the network needs besides the sign-in: a LinkedIn page's number, a Pinterest board. */
  extra: Record<string, string>;
  sealedAccess: string; sealedRefresh: string; expiresAt: number; needsReactivation: boolean;
}
interface Identity { remoteId: string; name: string; extra?: Record<string, string> }

export const NETWORKS: NetworkKey[] = ['linkedin', 'pinterest', 'threads'];
const INDEX: Record<NetworkKey, number> = { linkedin: 7, pinterest: 8, threads: 9 };
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const RENEW_BEFORE_MS = 5 * 60 * 1000;

const app = (db: DB, key: NetworkKey) => read<App | null>(db, `${key}App`, null);
export const networkAccounts = (db: DB, key: NetworkKey) => accountsOf<Account>(db, `${key}Account`);
export const networkRedirect = (config: Config, key: NetworkKey) => redirectFor(config, key, `/api/social/${key}/callback`);

export const networkAsAccounts = (db: DB): SocialAccount[] => NETWORKS.flatMap((key) =>
  networkAccounts(db, key).map((a): SocialAccount => ({
    id: a.id, source: key, name: a.name, accountType: NETWORK_NAMES[key], platform: key, canPublish: !a.needsReactivation, needsReactivation: a.needsReactivation, beta: true,
  })));

export function networkStatus(db: DB, config: Config, key: NetworkKey) {
  const saved = app(db, key);
  const list = networkAccounts(db, key);
  return {
    appSaved: Boolean(saved), shared: isProvided(`${key}App`), clientId: saved?.clientId ?? '', pages: Boolean(saved?.pages), connected: list.length > 0,
    accounts: list.map((a) => ({ id: a.id, name: a.name, kind: a.extra.kind ?? '', board: a.extra.board ?? '', boards: key === 'pinterest' ? (JSON.parse(a.extra.boards || '[]') as Array<{ id: string; name: string }>) : [] })),
    redirectUri: networkRedirect(config, key), problem: read(db, `${key}Problem`, ''),
  };
}

export function saveNetworkApp(db: DB, box: SecretBox, key: NetworkKey, input: { clientId?: string; clientSecret?: string; pages?: boolean }, actor: string): void {
  const clientId = String(input.clientId ?? '').trim();
  const secret = String(input.clientSecret ?? '').trim();
  const name = NETWORK_NAMES[key];
  if (!/^[A-Za-z0-9_.-]{4,100}$/.test(clientId)) throw new UserError(msg('Paste the client ID from the {network} developer portal.', { network: name }));
  if (secret && !/^[\x21-\x7e]{4,200}$/.test(secret)) throw new UserError(msg('Paste the client secret from the {network} developer portal.', { network: name }));
  const before = app(db, key);
  const sealedSecret = secret ? box.seal(secret) : before?.clientId === clientId ? before.sealedSecret : '';
  if (!sealedSecret) throw new UserError(msg('Enter the client secret.'));
  write(db, `${key}App`, { clientId, sealedSecret, pages: key === 'linkedin' && Boolean(input.pages) } satisfies App);
  audit(db, actor, `social.${key}.app`);
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function startNetworkLogin(db: DB, config: Config, key: NetworkKey, at: number): string {
  const saved = app(db, key);
  if (!saved) throw new UserError(msg('Enter your app’s details first.'), 409);
  const state = randomBytes(32).toString('base64url');
  write(db, `${key}State`, { state, at });
  const redirect = networkRedirect(config, key);
  if (key === 'linkedin') return new LinkedIn(config).authorizeUrl(saved.clientId, redirect, state, saved.pages);
  if (key === 'pinterest') return new Pinterest(config).authorizeUrl(saved.clientId, redirect, state);
  return new Threads(config).authorizeUrl(saved.clientId, redirect, state);
}

/** Exchanges the code for tokens, and finds who signed in (and, for LinkedIn, their pages; for Pinterest, their boards). */
async function signIn(key: NetworkKey, config: Config, saved: App, secret: string, code: string, at: number): Promise<{ tokens: Tokens; who: Identity[] }> {
  const redirect = networkRedirect(config, key);
  if (key === 'linkedin') {
    const li = new LinkedIn(config);
    const tokens = await li.token(saved.clientId, secret, { grant_type: 'authorization_code', code, redirect_uri: redirect }, at);
    const me = await li.me(tokens.access);
    const who: Identity[] = [{ remoteId: `urn:li:person:${me.id}`, name: me.name, extra: { kind: 'profile' } }];
    if (saved.pages) for (const p of await li.pages(tokens.access).catch(() => [])) who.push({ remoteId: `urn:li:organization:${p.id}`, name: p.name, extra: { kind: 'page' } });
    return { tokens, who };
  }
  if (key === 'pinterest') {
    const pin = new Pinterest(config);
    const tokens = await pin.token(saved.clientId, secret, { grant_type: 'authorization_code', code, redirect_uri: redirect }, at);
    const me = await pin.me(tokens.access);
    const boards = await pin.boards(tokens.access).catch(() => []);
    return { tokens, who: [{ remoteId: me.id, name: `@${me.name}`, extra: { boards: JSON.stringify(boards), board: boards[0]?.id ?? '' } }] };
  }
  const th = new Threads(config);
  const tokens = await th.token(saved.clientId, secret, code, redirect, at);
  const me = await th.me(tokens.access);
  return { tokens, who: [{ remoteId: me.id, name: me.name }] };
}

const idFor = (key: NetworkKey, remoteId: string) => DIRECT_BASE * INDEX[key] + Number(createHash('sha256').update(remoteId).digest().readUIntBE(0, 6) % 900_000_000_000);

/** Only accepted with the state from a login started a moment ago, once. Returns the names now connected. */
export async function finishNetworkLogin(db: DB, box: SecretBox, config: Config, key: NetworkKey, code: string, state: string, at: number, actor: string): Promise<string[]> {
  const pending = read<{ state: string; at: number } | null>(db, `${key}State`, null);
  db.prepare('DELETE FROM social WHERE key = ?').run(`${key}State`);
  if (!pending || !state || !same(pending.state, state) || at - pending.at > LOGIN_WINDOW_MS) {
    throw new UserError(msg('That sign-in link is too old or was not started here. Start again from Social.'), 400);
  }
  const saved = app(db, key);
  if (!saved) throw new UserError(msg('Enter your app’s details first.'), 409);
  if (!/^[\x21-\x7e]{4,2000}$/.test(code)) throw new UserError(msg('{network} did not send a sign-in code.', { network: NETWORK_NAMES[key] }), 400);
  let found: Awaited<ReturnType<typeof signIn>>;
  try {
    found = await signIn(key, config, saved, box.open(saved.sealedSecret), code, at);
  } catch (error) {
    throw error instanceof SocialError ? new UserError(error.message, 409) : error;
  }
  for (const who of found.who) {
    const id = idFor(key, who.remoteId);
    const old = networkAccounts(db, key).find((a) => a.id === id);
    // Signing in again keeps the board already chosen.
    const extra = { ...(who.extra ?? {}), ...(old?.extra.board && who.extra?.boards ? { board: old.extra.board } : {}) };
    upsertAccount<Account>(db, `${key}Account`, {
      id, remoteId: who.remoteId, name: who.name, extra,
      sealedAccess: box.seal(found.tokens.access), sealedRefresh: box.seal(found.tokens.refresh), expiresAt: found.tokens.expiresAt, needsReactivation: false,
    });
  }
  write(db, `${key}Problem`, '');
  audit(db, actor, `social.${key}.connect`);
  return found.who.map((w) => w.name);
}

/** A working access token and the account it belongs to. Throws a SocialError of the 'auth' kind when the network no longer accepts the sign-in. */
export async function networkToken(db: DB, box: SecretBox, config: Config, key: NetworkKey, accountId: number, at: number): Promise<{ token: string; account: Account }> {
  const account = pickAccount(networkAccounts(db, key), accountId);
  const saved = app(db, key);
  if (!account || !saved) throw new SocialError(msg('This account is no longer connected.'), 'rejected');
  if (account.expiresAt - at > RENEW_BEFORE_MS) return { token: box.open(account.sealedAccess), account };
  let tokens: Tokens;
  const name = NETWORK_NAMES[key];
  const refresh = account.sealedRefresh ? box.open(account.sealedRefresh) : '';
  if (key === 'threads') tokens = await new Threads(config).renew(box.open(account.sealedAccess), at);
  else if (!refresh) throw new SocialError(msg('{network} no longer accepts this sign-in. Connect {network} again.', { network: name }), 'auth');
  else if (key === 'linkedin') tokens = await new LinkedIn(config).token(saved.clientId, box.open(saved.sealedSecret), { grant_type: 'refresh_token', refresh_token: refresh }, at);
  else tokens = await new Pinterest(config).token(saved.clientId, box.open(saved.sealedSecret), { grant_type: 'refresh_token', refresh_token: refresh }, at);
  const next = { ...account, sealedAccess: box.seal(tokens.access), sealedRefresh: tokens.refresh ? box.seal(tokens.refresh) : account.sealedRefresh, expiresAt: tokens.expiresAt };
  updateAccount<Account>(db, `${key}Account`, account.id, () => next);
  return { token: tokens.access, account: next };
}

export function markNetworkReconnect(db: DB, key: NetworkKey, accountId: number): void {
  const account = pickAccount(networkAccounts(db, key), accountId);
  if (account && !account.needsReactivation) {
    updateAccount<Account>(db, `${key}Account`, account.id, (a) => ({ ...a, needsReactivation: true }));
    write(db, `${key}Problem`, msg('{network} no longer accepts this sign-in. Connect {network} again.', { network: NETWORK_NAMES[key] }));
  }
}

/** Pinterest pins go to one board per account. */
export function setPinterestBoard(db: DB, accountId: number, board: string, actor: string): void {
  const account = pickAccount(networkAccounts(db, 'pinterest'), accountId);
  if (!account || !(JSON.parse(account.extra.boards || '[]') as Array<{ id: string }>).some((b) => b.id === board)) throw new UserError(msg('Choose one of your Pinterest boards.'), 400);
  updateAccount<Account>(db, 'pinterestAccount', account.id, (a) => ({ ...a, extra: { ...a.extra, board } }));
  audit(db, actor, 'social.pinterest.board');
}

export function disconnectNetwork(db: DB, key: NetworkKey, actor: string, accountId?: number): void {
  const all = networkAccounts(db, key);
  const gone = accountId === undefined ? all.map((a) => a.id) : all.filter((a) => a.id === accountId).map((a) => a.id);
  if (accountId === undefined) db.prepare('DELETE FROM social WHERE key IN (?,?,?,?,?)').run(`${key}App`, `${key}Account`, `${key}Accounts`, `${key}State`, `${key}Problem`);
  else write(db, `${key}Accounts`, all.filter((a) => a.id !== accountId));
  holdPostsFor(db, gone, msg('{network} was disconnected.', { network: NETWORK_NAMES[key] }));
  audit(db, actor, `social.${key}.disconnect`);
}
