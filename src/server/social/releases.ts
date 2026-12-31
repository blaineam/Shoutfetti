// Release campaigns: the posts for one version of an app. A person says yes once to all of it, and each post then waits until its
// platforms really have the version. The yes covers exactly what was shown: change a word, a file or an account and it is asked again.
import { msg } from '../../shared/i18n/core.ts';
import { atLocal } from '../../shared/schedule.ts';
import { type Destination, type Platform, PLATFORMS, placeOf, type ReleaseCampaign, type ReleaseGate, type ReleasePart, type ReleasePost, type SocialAccount, type SocialDraft } from '../../shared/social.ts';
import { audit, type DB, now, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import { digestOf } from '../plans.ts';
import { check, cleanDraft, scheduleCopy } from './posts.ts';
import { accounts, socialIsLive } from './settings.ts';
import { atLeast, cleanGate, type Fetcher, storeVersion } from './stores.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How often the stores are asked. */
export const LOOK_EVERY = 30 * MINUTE;
/** After this long a release is no longer news, so a post that has found no room is let go. */
const STALE = 45 * DAY;
/** The least time from any other post on the same account. */
const CLEAR = 2 * HOUR;
/** Something is waiting for a store this long: stop asking about it. */
const GIVE_UP = 90 * DAY;

type Body = Pick<ReleaseCampaign, 'gates' | 'hours' | 'timeZone' | 'gapHours' | 'posts'>;
type Row = Record<string, any>;

const text = (value: unknown, max: number) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const whole = (value: unknown, fallback: number, least: number, most: number, what: string): number => {
  const n = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!Number.isInteger(n) || n < least || n > most) throw new UserError(what);
  return n;
};

/** The one account of a network, or none when there is a choice to make. Accounts connected directly come first. */
function accountFor(known: SocialAccount[], network: string, wanted: unknown): number {
  const all = known.filter((a) => a.platform === network && a.canPublish);
  if (wanted) return all.find((a) => a.id === Number(wanted) || a.name.replace(/^@/, '').toLowerCase() === String(wanted).replace(/^@/, '').toLowerCase())?.id ?? 0;
  const direct = all.filter((a) => placeOf(a) === 'direct');
  const best = direct.length ? direct : all;
  return best.length === 1 ? best[0]!.id : 0;
}

/** Every account of a network, for a campaign that says "all". One connected in two ways counts once, the direct way first. */
function everyAccount(known: SocialAccount[], network: string): number[] {
  const all = known.filter((a) => a.platform === network && a.canPublish).sort((a, b) => Number(placeOf(b) === 'direct') - Number(placeOf(a) === 'direct'));
  const names = new Set<string>();
  return all.filter((a) => !names.has(a.name.toLowerCase()) && names.add(a.name.toLowerCase())).map((a) => a.id).sort((a, b) => a - b);
}

/** Rebuilds a campaign from known fields only. */
function cleanBody(db: DB, input: Record<string, unknown>, version: string): Body {
  const known = accounts(db);
  const gates: Record<string, ReleaseGate> = {};
  for (const [name, gate] of Object.entries((input.gates ?? {}) as Record<string, unknown>).slice(0, 12)) {
    if (!/^[a-z][a-z0-9-]{1,20}$/.test(name)) throw new UserError(msg('A platform name is short and in small letters, like windows.'));
    gates[name] = cleanGate(gate, version);
  }
  const timeZone = text(input.timeZone, 60) || 'America/New_York';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw new UserError(msg('That time zone is not known.'));
  }
  const given = Array.isArray(input.hours) ? input.hours : [input.hour ?? 9];
  const hours = [...new Set(given.slice(0, 6).map((h) => whole(h, 9, 0, 23, msg('An hour is a whole number from 0 to 23.'))))].sort((a, b) => a - b);
  const list = Array.isArray(input.posts) ? input.posts : [];
  if (!list.length || list.length > 12) throw new UserError(msg('A campaign has 1 to 12 posts.'));
  const keys = new Set<string>();
  const posts = list.map((p: Record<string, unknown>): ReleasePost => {
    const key = text(p.key, 40);
    if (!/^[a-z0-9-]+$/.test(key) || keys.has(key)) throw new UserError(msg('Each post needs a short name of its own, in small letters.'));
    keys.add(key);
    const platforms = [...new Set((Array.isArray(p.platforms) ? p.platforms : []).map(String))];
    if (!platforms.length || platforms.some((x) => !Object.hasOwn(gates, x))) throw new UserError(msg('Each post must wait for at least one of the campaign’s platforms.'));
    const networks = new Set<string>();
    const parts = (Array.isArray(p.parts) ? p.parts : []).slice(0, 12).flatMap((part: Record<string, unknown>): ReleasePart[] => {
      const network = String(part.network ?? '');
      if (!Object.hasOwn(PLATFORMS, network) || network === 'other' || networks.has(network)) throw new UserError(msg('A post names each network once.'));
      networks.add(network);
      const media = [...new Set((Array.isArray(part.media) ? part.media : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, 10);
      const one = (accountId: number): ReleasePart => ({ network: network as Platform, text: text(part.text, 5000), media, accountId });
      const every = part.account === 'all' ? everyAccount(known, network) : [];
      return every.length ? every.map(one) : [one(accountFor(known, network, part.account === 'all' ? '' : part.accountId ?? part.account))];
    });
    if (!parts.length) throw new UserError(msg('A post names at least one network.'));
    return { key, name: text(p.name, 120) || key, platforms, afterDays: whole(p.afterDays, 0, 0, 60, msg('Days after the release is a whole number from 0 to 60.')), youTubeTitle: text(p.youTubeTitle, 100), madeForKids: typeof p.madeForKids === 'boolean' ? p.madeForKids : null,
      youTubeCategory: whole(p.youTubeCategory, 28, 1, 99, msg('A category or privacy number must be a whole number.')), parts };
  });
  return { gates, hours, timeZone, gapHours: whole(input.gapHours, 24, 1, 24 * 14, msg('The hours between posts is a whole number from 1 to 336.')), posts };
}

/** What will really be scheduled for a post: one draft for each set of files, since a post here has one set. */
function draftsOf(db: DB, post: ReleasePost, known: SocialAccount[], scheduledAt: number): SocialDraft[] {
  const tall = (part: ReleasePart) => Boolean(db.prepare('SELECT 1 FROM social_media WHERE id = ? AND height >= width').get(part.media[0] ?? 0));
  const groups = new Map<string, ReleasePart[]>();
  for (const part of post.parts) {
    const account = known.find((a) => a.id === part.accountId);
    const key = JSON.stringify([part.media, placeOf(account ?? {})]);
    groups.set(key, [...(groups.get(key) ?? []), part]);
  }
  return [...groups.values()].map((parts) => cleanDraft({
    content: parts[0]!.text, media: parts[0]!.media, scheduledAt,
    destinations: parts.map((part): Destination => ({
      accountId: part.accountId, caption: part.text === parts[0]!.text ? '' : part.text,
      ...(part.network === 'youtube' ? { youTubeTitle: post.youTubeTitle, youTubeShort: tall(part), youTubeMadeForKids: post.madeForKids, youTubeCategory: post.youTubeCategory } : {}),
      ...(part.network === 'tiktok' ? { tikTokMode: 'draft' as const } : {}),
    })),
  }));
}

const digestFor = (db: DB, app: string, version: string, body: Body): string => digestOf([
  app, version, body.gates, body.hours, body.timeZone, body.gapHours,
  body.posts.map((p) => [p.key, p.name, p.platforms, p.afterDays, p.youTubeTitle, p.madeForKids, p.youTubeCategory,
    p.parts.map((x) => [x.network, x.text, x.accountId, x.media.map((id) => db.prepare('SELECT sha FROM social_media WHERE id = ?').get(id)?.sha ?? `missing ${id}`)])]),
]);

function judge(db: DB, body: Body, made: ReleaseCampaign['made'], at: number) {
  const known = accounts(db);
  const problems = new Set<string>();
  const warnings = new Set<string>();
  for (const post of body.posts) {
    if (made[post.key]) continue;
    for (const part of post.parts) {
      if (part.accountId) continue;
      const count = known.filter((a) => a.platform === part.network && a.canPublish).length;
      problems.add(count ? msg('Choose which {network} account to use.', { network: PLATFORMS[part.network] }) : msg('No {network} account is connected.', { network: PLATFORMS[part.network] }));
    }
    for (const draft of draftsOf(db, post, known, at + DAY)) {
      const found = check(db, { ...draft, destinations: draft.destinations.filter((d) => d.accountId) }, at);
      if (draft.destinations.some((d) => d.accountId)) for (const p of found.problems) problems.add(p.message);
      for (const w of found.warnings) warnings.add(w.message);
    }
  }
  return { problems: [...problems], warnings: [...warnings] };
}

function fromRow(db: DB, r: Row, at: number): ReleaseCampaign {
  const body = JSON.parse(r.body) as Body;
  const made = JSON.parse(r.made) as ReleaseCampaign['made'];
  const open = r.state === 'waiting' || r.state === 'approved';
  const found = open ? judge(db, body, made, at) : { problems: [], warnings: [] };
  if (r.state === 'waiting') for (const old of olderOpen(db, { id: r.id, app: r.app, version: r.version })) found.warnings.push(msg('Your yes also stops what is left of version {version}.', { version: old.version }));
  return {
    id: r.id, app: r.app, version: r.version, state: r.state, ...body, digest: digestFor(db, r.app, r.version, body), live: JSON.parse(r.live), made, note: r.note, createdAt: r.created_at,
    ...found,
  };
}

export const listReleases = (db: DB, at: number): ReleaseCampaign[] =>
  db.prepare("SELECT * FROM social_releases WHERE workspace_id = ? ORDER BY CASE state WHEN 'waiting' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, id DESC LIMIT 100").all(db.workspace).map((r) => fromRow(db, r, at));

const rowOf = (db: DB, id: number): Row => {
  const row = db.prepare('SELECT * FROM social_releases WHERE id = ? AND workspace_id = ?').get(id, db.workspace);
  if (!row) throw new UserError(msg('That campaign no longer exists.'), 404);
  return row;
};
export const getRelease = (db: DB, id: number, at: number): ReleaseCampaign => fromRow(db, rowOf(db, id), at);

const save = (db: DB, id: number, fields: Record<string, string | number>) => {
  const names = Object.keys(fields);
  db.prepare(`UPDATE social_releases SET ${names.map((n) => `${n} = ?`).join(', ')}, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(...Object.values(fields), now(), id);
};

/** Saves a campaign, or replaces the one for the same version. It always waits for a yes; one that is exactly the same keeps the yes it had. */
export function saveRelease(db: DB, input: Record<string, unknown>, actor: string, at: number): ReleaseCampaign {
  const app = text(input.app, 60);
  const version = text(input.version, 30);
  if (!app) throw new UserError(msg('Which app is this for?'));
  if (!/^\d{1,5}(\.\d{1,6}){1,3}$/.test(version)) throw new UserError(msg('A version is numbers with dots, like 1.4.0.'));
  const body = cleanBody(db, input, version);
  const id = transaction(db, () => {
    const old = db.prepare("SELECT * FROM social_releases WHERE workspace_id = ? AND app = ? AND version = ? AND state IN ('waiting','approved')").get(db.workspace, app, version);
    if (!old) {
      return Number(db.prepare("INSERT INTO social_releases (workspace_id, app, version, state, body, actor, created_at, updated_at) VALUES (?, ?, ?, 'waiting', ?, ?, ?, ?)")
        .run(db.workspace, app, version, JSON.stringify(body), actor, now(), now()).lastInsertRowid);
    }
    const same = old.approved_digest === digestFor(db, app, version, body);
    save(db, Number(old.id), { body: JSON.stringify(body), ...(same ? {} : { state: 'waiting', approved_digest: '', note: old.state === 'approved' ? msg('Changed after your yes, so it needs a new one.') : '' }) });
    return Number(old.id);
  });
  audit(db, actor, 'social.release', `id ${id}`);
  return getRelease(db, id, at);
}

/** Chooses the account for a network, in every post of the campaign. It is part of what a yes covers. */
export function chooseAccount(db: DB, id: number, network: string, accountId: number, actor: string, at: number): ReleaseCampaign {
  const row = rowOf(db, id);
  if (row.state !== 'waiting') throw new UserError(msg('This campaign is no longer waiting for a yes.'), 409);
  if (!accounts(db).some((a) => a.id === accountId && a.platform === network)) throw new UserError(msg('That account is not connected.'), 409);
  const body = JSON.parse(row.body) as Body;
  // One account instead of every one: the network's other parts go.
  for (const post of body.posts) post.parts = post.parts.filter((x, i) => x.network !== network || post.parts.findIndex((y) => y.network === network) === i).map((x) => (x.network === network ? { ...x, accountId } : x));
  save(db, id, { body: JSON.stringify(body) });
  audit(db, actor, 'social.release.account', `id ${id}`);
  return getRelease(db, id, at);
}

/** Campaigns for an earlier version of the same app that still have posts to come. Their news is old once a newer one has its yes. */
const olderOpen = (db: DB, release: { id: number; app: string; version: string }): Array<{ id: number; version: string }> =>
  db.prepare("SELECT id, version FROM social_releases WHERE workspace_id = ? AND app = ? AND id != ? AND state IN ('waiting','approved')").all(db.workspace, release.app, release.id)
    .map((r) => ({ id: Number(r.id), version: String(r.version) })).filter((r) => !atLeast(r.version, release.version));

/** The one yes. `digest` is what the person was looking at, so a campaign that changed meanwhile is not approved unseen. */
export function approveRelease(db: DB, id: number, digest: string, actor: string, at: number): ReleaseCampaign {
  if (!socialIsLive(db)) throw new UserError(msg('Social posting is off. Connect an account and switch it on under Social first.'), 409);
  const release = getRelease(db, id, at);
  if (release.state !== 'waiting') throw new UserError(msg('This campaign is no longer waiting for a yes.'), 409);
  if (digest !== release.digest) throw new UserError(msg('This campaign changed while you were looking at it. Look at it again.'), 409);
  if (release.problems.length) throw new UserError(release.problems.join('; '), 409);
  transaction(db, () => {
    save(db, id, { state: 'approved', approved_digest: digest, note: '', check_at: 0 });
    for (const old of olderOpen(db, release)) save(db, old.id, { state: 'cancelled', note: msg('Replaced by version {version}.', { version: release.version }) });
  });
  audit(db, actor, 'social.release.approve', `id ${id}`);
  return getRelease(db, id, at);
}

/** Stops what has not been scheduled yet. Posts already on the calendar are cancelled there. */
export function cancelRelease(db: DB, id: number, actor: string, at: number): ReleaseCampaign {
  const row = rowOf(db, id);
  if (row.state === 'done' || row.state === 'cancelled') throw new UserError(msg('This campaign is already finished.'), 409);
  save(db, id, { state: 'cancelled', note: '' });
  audit(db, actor, 'social.release.cancel', `id ${id}`);
  return getRelease(db, id, at);
}

/** The release pipeline, or a person, says a platform has the version. It says nothing about the words: those still need the yes. */
export function markLive(db: DB, id: number, platform: string, actor: string, at: number): ReleaseCampaign {
  const row = rowOf(db, id);
  if (!Object.hasOwn((JSON.parse(row.body) as Body).gates, platform)) throw new UserError(msg('This campaign does not wait for that platform.'));
  const live = JSON.parse(row.live) as Record<string, number>;
  // Looked at on the next round, not at the next half hour.
  if (!live[platform]) save(db, id, { live: JSON.stringify({ ...live, [platform]: at }), check_at: 0 });
  audit(db, actor, 'social.release.live', `id ${id} ${platform}`);
  return getRelease(db, id, at);
}

const localDay = (at: number, zone: string) => {
  const [year, month, day] = new Date(at).toLocaleDateString('en-CA', { timeZone: zone }).split('-').map(Number);
  return { year: year!, month: month!, day: day! };
};

/** The next of the campaign's hours that is clear of every other app's campaign posts, and of any post on the same accounts. */
export function nextRoom(db: DB, release: Pick<ReleaseCampaign, 'hours' | 'timeZone' | 'gapHours'>, accountIds: number[], from: number, until: number): number {
  const taken = db.prepare('SELECT made FROM social_releases WHERE workspace_id = ?').all(db.workspace)
    .flatMap((r) => Object.values(JSON.parse(r.made as string) as ReleaseCampaign['made'])).filter((m) => m.postIds.length).map((m) => m.at);
  const mine = new Set(accountIds);
  const busy = db.prepare("SELECT scheduled_at, destinations FROM social_posts WHERE workspace_id = ? AND state NOT IN ('draft','failed','cancelled') AND scheduled_at BETWEEN ? AND ?").all(db.workspace, from - CLEAR, until + CLEAR)
    .filter((r) => (JSON.parse(r.destinations as string) as Destination[]).some((d) => mine.has(d.accountId))).map((r) => Number(r.scheduled_at));
  for (let day = from; day <= until + DAY; day += DAY) {
    for (const hour of release.hours) {
      const slot = atLocal(localDay(day, release.timeZone), hour, release.timeZone);
      if (slot < from || slot > until) continue;
      if (taken.some((t) => Math.abs(t - slot) < release.gapHours * HOUR) || busy.some((t) => Math.abs(t - slot) < CLEAR)) continue;
      return slot;
    }
  }
  return 0;
}

/**
 * Looks at the stores for every approved campaign, then puts each post whose platforms all have the version on the calendar.
 * First posts go before follow-ups, whichever app they are for, so a wave of releases does not leave an app unannounced.
 */
export async function runReleases(db: DB, at: number, fetcher?: Fetcher): Promise<number> {
  if (!socialIsLive(db)) return 0;
  const due = db.prepare("SELECT * FROM social_releases WHERE workspace_id = ? AND state = 'approved' AND check_at <= ? ORDER BY id").all(db.workspace, at);
  if (!due.length) return 0;
  const seen = new Map<string, Promise<string>>();
  for (const row of due) {
    const body = JSON.parse(row.body as string) as Body;
    const live = JSON.parse(row.live as string) as Record<string, number>;
    const made = JSON.parse(row.made as string) as ReleaseCampaign['made'];
    const wanted = new Set(body.posts.filter((p) => !made[p.key]).flatMap((p) => p.platforms));
    let note = '';
    for (const [name, gate] of Object.entries(body.gates)) {
      if (live[name] || !wanted.has(name) || gate.store === 'manual') continue;
      const key = JSON.stringify([gate.store, gate.id, gate.files, gate.mac, gate.free]);
      if (!seen.has(key)) seen.set(key, storeVersion(gate, fetcher));
      try {
        const version = await seen.get(key)!;
        if (version && atLeast(version, gate.minimum)) live[name] = at;
      } catch (error) {
        note = msg('{platform} could not be checked: {why}. It is tried again by itself.', { platform: name, why: (error as Error).message });
      }
    }
    // Someone may have changed or cancelled it while the stores were being read.
    db.prepare(`UPDATE social_releases SET live = ?, note = ?, check_at = ? WHERE workspace_id = ${db.workspace} AND id = ? AND state = 'approved' AND updated_at = ?`)
      .run(JSON.stringify(live), note, at + LOOK_EVERY, row.id!, row.updated_at!);
  }

  const known = accounts(db);
  const ready = db.prepare("SELECT * FROM social_releases WHERE workspace_id = ? AND state = 'approved'").all(db.workspace).flatMap((row) => {
    const body = JSON.parse(row.body as string) as Body;
    // The yes was for these words, files and accounts. If anything is different now, nothing goes out.
    if (row.approved_digest !== digestFor(db, String(row.app), String(row.version), body)) {
      save(db, Number(row.id), { state: 'waiting', approved_digest: '', note: msg('Changed after your yes, so it needs a new one.') });
      return [];
    }
    const live = JSON.parse(row.live as string) as Record<string, number>;
    const made = JSON.parse(row.made as string) as ReleaseCampaign['made'];
    return body.posts.filter((p) => !made[p.key] && p.platforms.every((x) => live[x])).map((post) => ({ row, body, post, since: Math.max(...post.platforms.map((x) => live[x]!)) + post.afterDays * DAY }));
  }).filter((x) => x.since <= at).sort((a, b) => a.post.afterDays - b.post.afterDays || a.since - b.since || Number(a.row.id) - Number(b.row.id));

  let count = 0;
  for (const { row, body, post, since } of ready) {
    const id = Number(row.id);
    const settle = (result: ReleaseCampaign['made'][string]) =>
      save(db, id, { made: JSON.stringify({ ...(JSON.parse(rowOf(db, id).made) as ReleaseCampaign['made']), [post.key]: result }) });
    const slot = nextRoom(db, body, post.parts.map((p) => p.accountId), at + 30 * MINUTE, since + STALE);
    if (!slot) {
      settle({ postIds: [], at: 0, note: msg('Left out: there was no room for it while the release was still news.') });
      continue;
    }
    try {
      // Together, so a stop half way can never leave a post that is on the calendar and also still waiting here.
      transaction(db, () => {
        const postIds = draftsOf(db, post, known, slot).map((draft) => scheduleCopy(db, draft, `release ${id}`, at, `release ${id}`));
        settle({ postIds, at: slot, note: '' });
      });
      count++;
    } catch (error) {
      // An account that needs connecting again can be put right, so it is tried again until the release is old news.
      save(db, id, { note: msg('Not scheduled yet: {why}', { why: (error as Error).message }) });
    }
  }
  for (const row of db.prepare("SELECT * FROM social_releases WHERE workspace_id = ? AND state = 'approved'").all(db.workspace)) {
    const left = (JSON.parse(row.body as string) as Body).posts.filter((p) => !(JSON.parse(row.made as string) as ReleaseCampaign['made'])[p.key]);
    if (!left.length) save(db, Number(row.id), { state: 'done' });
    else if (Date.parse(String(row.created_at)) < at - GIVE_UP) save(db, Number(row.id), { state: 'done', note: msg('Stopped waiting: a platform did not have the version after 90 days.') });
  }
  return count;
}
