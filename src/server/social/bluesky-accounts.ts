// Bluesky accounts connected straight to Bluesky with an app password (made in Bluesky's own settings; never the main password).
import { createHash } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import { DIRECT_BASE, type SocialAccount } from '../../shared/social.ts';
import type { Config } from '../config.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { Bluesky, type BlueskySession } from './bluesky.ts';
import { accountsOf, holdPostsFor, pickAccount, updateAccount, upsertAccount } from './multi.ts';
import { read, write } from './settings.ts';
import { SocialError } from './smartpost.ts';

interface Account { id: number; did: string; handle: string; sealedPassword: string; needsReactivation: boolean }

export const blueskyClient = (config: Config): Bluesky => new Bluesky(config.blueskyApi);
export const blueskyAccounts = (db: DB) => accountsOf<Account>(db, 'blueskyAccount');
export const blueskyAccount = (db: DB, id?: number) => pickAccount(blueskyAccounts(db), id);

export const blueskyAsAccounts = (db: DB): SocialAccount[] =>
  blueskyAccounts(db).map((a) => ({ id: a.id, source: 'bluesky', name: `@${a.handle}`, accountType: 'Bluesky', platform: 'bluesky', canPublish: !a.needsReactivation, needsReactivation: a.needsReactivation }));

export const blueskyStatus = (db: DB) => ({
  connected: blueskyAccounts(db).length > 0,
  accounts: blueskyAccounts(db).map((a) => ({ id: a.id, name: `@${a.handle}` })),
  problem: read(db, 'blueskyProblem', ''),
});

/** Signs in once to be sure the handle and app password work, then keeps the password sealed. */
export async function connectBluesky(db: DB, box: SecretBox, config: Config, input: { handle?: string; appPassword?: string }, actor: string): Promise<string> {
  const handle = String(input.handle ?? '').trim().replace(/^@/, '').toLowerCase();
  const password = String(input.appPassword ?? '').trim();
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(handle)) throw new UserError(msg('Enter your Bluesky handle, such as name.bsky.social.'));
  if (!/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i.test(password)) throw new UserError(msg('Enter an app password from Bluesky’s settings. It looks like abcd-efgh-ijkl-mnop.'));
  let session: BlueskySession;
  try {
    session = await blueskyClient(config).login(handle, password);
  } catch (error) {
    throw error instanceof SocialError ? new UserError(error.message, 409) : error;
  }
  const id = DIRECT_BASE * 6 + Number(createHash('sha256').update(session.did).digest().readUIntBE(0, 6) % 900_000_000_000);
  upsertAccount<Account>(db, 'blueskyAccount', { id, did: session.did, handle: session.handle, sealedPassword: box.seal(password), needsReactivation: false });
  write(db, 'blueskyProblem', '');
  audit(db, actor, 'social.bluesky.connect');
  return session.handle;
}

/** A fresh sign-in for one post. Throws a SocialError of the 'auth' kind when Bluesky no longer accepts the password. */
export async function blueskySession(db: DB, box: SecretBox, config: Config, accountId?: number): Promise<BlueskySession> {
  const account = blueskyAccount(db, accountId);
  if (!account) throw new SocialError(msg('This account is no longer connected.'), 'rejected');
  return blueskyClient(config).login(account.handle, box.open(account.sealedPassword));
}

export function markBlueskyReconnect(db: DB, accountId?: number): void {
  const account = blueskyAccount(db, accountId);
  if (account && !account.needsReactivation) {
    updateAccount<Account>(db, 'blueskyAccount', account.id, (a) => ({ ...a, needsReactivation: true }));
    write(db, 'blueskyProblem', msg('Bluesky no longer accepts this sign-in. Connect Bluesky again with a new app password.'));
  }
}

export function disconnectBluesky(db: DB, actor: string, accountId?: number): void {
  const all = blueskyAccounts(db);
  const gone = accountId === undefined ? all.map((a) => a.id) : all.filter((a) => a.id === accountId).map((a) => a.id);
  if (accountId === undefined) db.prepare("DELETE FROM social WHERE key IN ('blueskyAccount','blueskyAccounts','blueskyProblem')").run();
  else write(db, 'blueskyAccounts', all.filter((a) => a.id !== accountId));
  holdPostsFor(db, gone, msg('Bluesky was disconnected.'));
  audit(db, actor, 'social.bluesky.disconnect');
}
