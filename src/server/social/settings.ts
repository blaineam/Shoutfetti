import { msg } from '../../shared/i18n/core.ts';
import { platformOf, type SocialAccount, type SocialStatus } from '../../shared/social.ts';
import type { Config } from '../config.ts';
import { audit, type DB, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { storageUsed } from './media.ts';
import { SmartPost, SocialError } from './smartpost.ts';

/** Hosted edition: the service's own developer apps, by the settings key an app would be saved under. Customers cannot save their own. */
const provided = new Map<string, unknown>();
export function provideApps(apps: Record<string, unknown>): void {
  provided.clear();
  for (const [key, value] of Object.entries(apps)) provided.set(key, value);
}
export const isProvided = (key: string) => provided.has(key);

export function read<T>(db: DB, key: string, fallback: T): T {
  if (provided.has(key)) return provided.get(key) as T;
  const row = db.prepare('SELECT value FROM social WHERE key = ?').get(key);
  return row ? (JSON.parse(row.value as string) as T) : fallback;
}

export function write(db: DB, key: string, value: unknown): void {
  if (provided.has(key)) throw new UserError(msg('This service provides the developer app for this network. Press Connect instead.'), 409);
  db.prepare('INSERT INTO social (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

/** For a new or removed token: the old list of SmartPost's posts belongs to other accounts. */
const forgetOutsidePosts = (db: DB) =>
  void db.prepare("DELETE FROM social WHERE key IN ('outside','outsideTried','outsideProblem','outsideWait')").run();

export const socialIsLive = (db: DB) => read(db, 'live', false);
import { directAsAccounts, directAccounts, metaStatus } from './meta-accounts.ts';
import { xAccount, xAsAccounts, xStatus } from './x-accounts.ts';
import { NETWORKS, networkAccounts, networkAsAccounts, networkStatus } from './network-accounts.ts';
import { blueskyAccounts, blueskyAsAccounts, blueskyStatus } from './bluesky-accounts.ts';
import { tiktokAccount, tiktokAsAccounts, tiktokStatus } from './tiktok-accounts.ts';
import { havenAsAccounts, havenCircles, havenStatus } from './haven-accounts.ts';
import { youtubeAccount, youtubeAsAccounts, youtubeStatus } from './youtube-accounts.ts';

/** Every account that can be posted to: SmartPost's, and any connected straight to Meta. */
export const accounts = (db: DB) => [...read<SocialAccount[]>(db, 'accounts', []).map((a) => ({ ...a, source: 'smartpost' as const })), ...directAsAccounts(db), ...xAsAccounts(db), ...youtubeAsAccounts(db), ...tiktokAsAccounts(db), ...havenAsAccounts(db), ...blueskyAsAccounts(db), ...networkAsAccounts(db)];
/** How many posts the SmartPost plan can hold at once. 0 means not set. */
export const slotLimit = (db: DB) => read(db, 'slotLimit', 0);

/** When on, drafts are scheduled by themselves, earliest first, as room opens in SmartPost. Off unless asked for. */
export const autoFill = (db: DB) => read(db, 'autoFill', false);

export function setAutoFill(db: DB, on: unknown, actor: string): void {
  if (on && !slotLimit(db)) throw new UserError(msg('Enter how many posts SmartPost can hold first, so Shoutfetti knows when there is room.'), 409);
  write(db, 'autoFill', Boolean(on));
  audit(db, actor, on ? 'social.autofill.on' : 'social.autofill.off');
}

export function setSlotLimit(db: DB, value: unknown, actor: string): void {
  const limit = Number(value || 0);
  if (!Number.isInteger(limit) || limit < 0 || limit > 100_000) throw new UserError(msg('Enter a whole number, or leave it empty.'));
  write(db, 'slotLimit', limit);
  if (!limit) write(db, 'autoFill', false); // without a number there is no way to tell when there is room
  // Anything waiting for room is looked at again straight away.
  db.prepare(`UPDATE social_posts SET not_before = 0 WHERE workspace_id = ${db.workspace} AND state = 'queued'`).run();
  audit(db, actor, 'social.slots', String(limit));
}

export function smartpost(db: DB, box: SecretBox, config: Config): SmartPost | null {
  const sealed = read(db, 'token', '');
  return sealed ? new SmartPost(box.open(sealed), config.smartpostApi) : null;
}

const asUserError = (error: unknown) => (error instanceof SocialError ? new UserError(error.message, 409) : error);

export async function refreshAccounts(db: DB, client: SmartPost, at: number): Promise<void> {
  try {
    const found = await client.accounts();
    write(db, 'accounts', found.map((a): SocialAccount => ({
      id: Number(a.id), name: String(a.name ?? a.accountType), accountType: String(a.accountType),
      platform: platformOf(String(a.accountType)), canPublish: Boolean(a.canPublish), needsReactivation: Boolean(a.needsReactivation),
    })));
    write(db, 'accountsAt', at);
    const usage = await client.usage();
    write(db, 'usage', { plan: String(usage.plan), used: Number(usage.requestsUsed), limit: Number(usage.requestsLimit), resetsAt: String(usage.resetsAt) });
  } catch (error) {
    throw asUserError(error);
  }
}

/** Saves a token only after SmartPost accepts it. */
export async function connect(db: DB, box: SecretBox, config: Config, token: string, actor: string, at: number): Promise<void> {
  const value = token.trim();
  if (!/^[\x21-\x7e]{8,500}$/.test(value)) throw new UserError(msg('Paste the API token from SmartPost.'));
  await refreshAccounts(db, new SmartPost(value, config.smartpostApi), at);
  transaction(db, () => {
    // A new token may belong to different accounts, so nothing carries on by itself.
    switchSocialOff(db, msg('The SmartPost token was changed.'));
    forgetOutsidePosts(db);
    write(db, 'token', box.seal(value));
    write(db, 'problem', '');
  });
  audit(db, actor, 'social.connect');
}

export function disconnect(db: DB, actor: string): void {
  setSocialLive(db, false, actor);
  db.prepare("DELETE FROM social WHERE key IN ('token','accounts','usage','accountsAt','slotLimit','autoFill')").run();
  forgetOutsidePosts(db);
  audit(db, actor, 'social.disconnect');
}

/** Nothing waiting may go out later without a fresh yes. */
export function switchSocialOff(db: DB, reason = msg('Posting was switched off.')): void {
  write(db, 'live', false);
  db.prepare(`UPDATE social_posts SET state = 'held', note = ? WHERE workspace_id = ${db.workspace} AND state IN ('queued','uploading')`).run(reason);
  db.prepare(`UPDATE social_releases SET state = 'waiting', approved_digest = '', note = ? WHERE workspace_id = ${db.workspace} AND state = 'approved'`).run(reason);
}

export function setSocialLive(db: DB, on: boolean, actor: string): void {
  if (on && !read(db, 'token', '') && !directAccounts(db).length && !xAccount(db) && !youtubeAccount(db) && !tiktokAccount(db) && !havenCircles(db).length && !blueskyAccounts(db).length && !NETWORKS.some((k) => networkAccounts(db, k).length)) throw new UserError(msg('Connect SmartPost, or Facebook and Instagram, first.'), 409);
  if (on) write(db, 'live', true);
  else transaction(db, () => switchSocialOff(db));
  audit(db, actor, on ? 'social.live.on' : 'social.live.off');
}

export function socialStatus(db: DB, config: Config): SocialStatus {
  return {
    connected: Boolean(read(db, 'token', '')), live: socialIsLive(db), simulated: config.socialSimulated,
    accounts: accounts(db), meta: metaStatus(db, config), x: xStatus(db, config), youtube: youtubeStatus(db, config), tiktok: tiktokStatus(db, config), haven: havenStatus(db), bluesky: blueskyStatus(db), networks: { linkedin: networkStatus(db, config, 'linkedin'), pinterest: networkStatus(db, config, 'pinterest'), threads: networkStatus(db, config, 'threads') }, usage: read<SocialStatus['usage']>(db, 'usage', null), problem: read(db, 'problem', '') || read(db, 'outsideProblem', ''),
    accountsAt: read<number | null>(db, 'accountsAt', null), storageBytes: storageUsed(db), slotLimit: slotLimit(db), autoFill: autoFill(db),
  };
}
