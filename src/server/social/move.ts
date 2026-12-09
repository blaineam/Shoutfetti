// Moves everything SmartPost is holding into Shoutfetti's own direct accounts, so SmartPost is no longer needed.
//
// Three separate steps, each of which can be repeated safely:
//   1. preview: reads what SmartPost holds, copies the files, picks the matching direct account for each post and checks it.
//      Nothing is scheduled or cancelled.
//   2. apply: schedules each ready post here. What was previewed is what is scheduled (the digest must match).
//   3. finish: cancels the originals in SmartPost, and only those whose copy is confirmed. This cannot be undone.
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { msg } from '../../shared/i18n/core.ts';
import { type Destination, type MovePlan, type MoveRow, type Platform, placeOf, type SocialAccount, type SocialDraft, type SocialMedia } from '../../shared/social.ts';
import type { Config } from '../config.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import { digestOf } from '../plans.ts';
import type { SecretBox } from '../secrets.ts';
import { getSocialMedia, addSocialMedia } from './media.ts';
import { cancelOutside, outsideFile, outsideItem, outsidePosts } from './outside.ts';
import { cancelPost, check, getPost, scheduleCopy } from './posts.ts';
import { accounts, read, smartpost, write } from './settings.ts';
import { WORKSPACE } from '../contacts.ts';

/** Instagram takes pictures up to 8 MB. */
const INSTAGRAM_PICTURE = 8 * 1024 * 1024;

export interface MoveOptions {
  /** YouTube's made-for-kids answer for every video. SmartPost does not report one. */
  madeForKids?: boolean;
  /** SmartPost account number to direct account number, when the match is not clear by itself. */
  accountMap?: Record<string, number>;
}

const EMPTY: MovePlan = { phase: 'none', done: 0, total: 0, createdAt: 0, digest: '', problem: '', notes: [], skipped: 0, rows: [] };
const running = new WeakMap<DB, Promise<void>>();

export function movePlan(db: DB): MovePlan {
  const plan = read<MovePlan>(db, 'move', EMPTY);
  // A restart in the middle leaves a busy phase behind with nothing running.
  if (['reading', 'moving', 'cancelling'].includes(plan.phase) && !running.has(db)) {
    return { ...plan, phase: plan.rows.length ? 'ready' : 'none', problem: plan.problem || msg('It was stopped before it finished. Start it again.') };
  }
  return plan;
}

const digestRows = (rows: MoveRow[]) => digestOf(rows.map((r) => [r.key, r.state, r.scheduledAt, r.draft]));

function save(db: DB, plan: MovePlan): MovePlan {
  const next = { ...plan, digest: digestRows(plan.rows) };
  write(db, 'move', next);
  return next;
}

const normal = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The account connected straight to the network that stands in for a SmartPost one, or why there is none. */
export function directFor(known: SocialAccount[], from: SocialAccount, map: Record<string, number> = {}): { account: SocialAccount } | { problem: string } {
  const name = from.name || from.platform;
  const chosen = map[String(from.id)];
  const same = known.filter((a) => placeOf(a) === 'direct' && a.platform === from.platform);
  if (chosen) {
    const found = same.find((a) => a.id === chosen);
    return found ? { account: found } : { problem: msg('The account chosen for {account} is not connected directly.', { account: name }) };
  }
  if (!same.length) return { problem: msg('{account} has no matching account connected directly. Connect it under Social first.', { account: name }) };
  if (same.length === 1) return { account: same[0]! };
  const wanted = normal(name);
  const exact = same.filter((a) => normal(a.name) === wanted);
  if (exact.length === 1) return { account: exact[0]! };
  const near = same.filter((a) => wanted.length >= 6 && normal(a.name).length >= 6 && (normal(a.name).includes(wanted) || wanted.includes(normal(a.name))));
  if (near.length === 1) return { account: near[0]! };
  return { problem: msg('Several accounts connected directly could stand in for {account}. Say which one.', { account: name }) };
}

/** A YouTube title for a video whose title SmartPost did not report: the first sentence, then the app's name when the words give it. */
export function youTubeTitle(content: string, short: boolean): string {
  const tag = short ? ' #Shorts' : '';
  const app = /^([^\n:]{2,40}): (?:https?:\/\/)?[\w.-]+\.[a-z]{2,}\//im.exec(content)?.[1]?.trim();
  const first = (content.split('\n').find((l) => l.replace(/#\w+/g, '').trim()) ?? '').replace(/#\w+/g, '').replace(/\s+/g, ' ').trim();
  const sentence = /^.*?[.!?](?=\s|$)/.exec(first)?.[0] ?? first;
  const tail = `${app ? ` | ${app}` : ''}${tag}`;
  const room = 100 - tail.length;
  let head = sentence;
  if ([...head].length > room) {
    head = [...head].slice(0, room - 1).join('');
    const space = head.lastIndexOf(' ');
    head = `${(space > 20 ? head.slice(0, space) : head).replace(/[\s,;:–-]+$/, '')}…`;
  }
  return `${head}${tail}`.trim() || tail.trim();
}

const hasLink = (text: string) => /https?:\/\/|\b[a-z0-9-]+\.[a-z]{2,}\/\S*/i.test(text);
/** What X bills for a post, in cents: about 1.5, or 20 with a link. */
export const xCents = (text: string) => (hasLink(text) ? 20 : 1.5);

const tallShort = (m: SocialMedia | undefined) => Boolean(m && m.kind === 'video' && m.width <= m.height && m.duration && m.duration <= 180);

interface Source {
  key: string;
  kind: 'outside' | 'own';
  scheduledAt: number;
  content: string;
  media: () => Promise<number[]>;
  sends: Array<{ from: SocialAccount | undefined; fromId: number; settings: Destination }>;
  remoteIds: number[];
  ownId: number | null;
}

/** A picture as JPEG, which is all Instagram takes when posting directly, and small enough for it. */
export async function toJpeg(data: Buffer): Promise<Buffer> {
  const out = await sharp(data, { limitInputPixels: 100_000_000 }).rotate().flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
  if (out.length <= INSTAGRAM_PICTURE) return out;
  return sharp(out).resize({ width: 2048, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
}

/** Brings a picture or video SmartPost holds into the library. Instagram needs JPEG, so other pictures are converted. */
async function copyFile(db: DB, box: SecretBox, config: Config, id: number, n: number, jpeg: boolean, actor: string): Promise<number> {
  const file = await outsideFile(db, box, config, id, n);
  let stream: NodeJS.ReadableStream = Readable.fromWeb(file.body as Parameters<typeof Readable.fromWeb>[0]);
  const type = file.headers['Content-Type'] ?? '';
  if (jpeg && type.startsWith('image/') && type !== 'image/jpeg' && type !== 'image/gif') {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
    const out = await toJpeg(Buffer.concat(chunks));
    stream = Readable.from([out]);
  }
  return (await addSocialMedia(db, config.dataDir, `smartpost-${id}-${n + 1}`, stream, actor)).id;
}

function outsideSources(db: DB, box: SecretBox, config: Config, posts: Awaited<ReturnType<typeof outsidePosts>>['posts'], at: number, known: SocialAccount[], actor: string, held: Set<string>) {
  const sources: Source[] = [];
  let skipped = 0;
  for (const p of posts) {
    if (p.state !== 'scheduled' || p.scheduledAt <= at) { skipped++; continue; }
    if (p.ids.some((id) => held.has(`outside:${id}`))) continue;
    // A post with one account already published and another still waiting cannot be cancelled as a whole.
    const open = p.destinations.every((d) => d.status === 'scheduled');
    sources.push({
      key: `outside:${p.ids[0]}`, kind: 'outside', scheduledAt: p.scheduledAt, content: p.content,
      remoteIds: p.ids, ownId: null,
      sends: p.destinations.map((d) => ({
        from: known.find((a) => a.id === d.accountId), fromId: d.accountId,
        settings: settingsOf(d.accountId, outsideItem(db, d.postId)?.destinations.find((x) => x.accountId === d.accountId)?.settings ?? {}),
      })),
      media: async () => {
        const jpeg = p.destinations.some((d) => d.platform === 'instagram');
        const ids: number[] = [];
        for (let n = 0; n < p.media.length; n++) ids.push(await copyFile(db, box, config, p.ids[0]!, n, jpeg, actor));
        return ids;
      },
    });
    if (!open) sources.at(-1)!.sends = [];
  }
  return { sources, skipped };
}

const settingsOf = (accountId: number, s: Record<string, unknown>): Destination => ({
  accountId,
  ...(typeof s.messageOverride === 'string' && s.messageOverride.trim() ? { caption: s.messageOverride } : {}),
  ...(s.isStory === true ? { isStory: true } : {}),
  ...(typeof s.youTubeTitle === 'string' && s.youTubeTitle.trim() ? { youTubeTitle: s.youTubeTitle.slice(0, 100) } : {}),
  ...(typeof s.youTubeMadeForKids === 'boolean' ? { youTubeMadeForKids: s.youTubeMadeForKids } : {}),
  ...(Number.isInteger(s.youTubeCategory) ? { youTubeCategory: s.youTubeCategory as number } : {}),
});

function ownSources(db: DB, known: SocialAccount[], held: Set<string>): Source[] {
  const rows = db.prepare("SELECT id, remote_ids FROM social_posts WHERE workspace_id = ? AND source = 'smartpost' AND state = 'scheduled' ORDER BY scheduled_at, id").all(WORKSPACE);
  return rows.flatMap((r): Source[] => {
    const id = Number(r.id);
    if (held.has(`own:${id}`)) return [];
    const post = getPost(db, id);
    if (post.replaces) return [];
    return [{
      key: `own:${id}`, kind: 'own', scheduledAt: post.scheduledAt, content: post.content, remoteIds: JSON.parse(r.remote_ids as string) as number[], ownId: id,
      sends: post.destinations.map((d) => ({ from: known.find((a) => a.id === d.accountId), fromId: d.accountId, settings: d })),
      media: async () => post.media,
    }];
  });
}

async function build(db: DB, source: Source, known: SocialAccount[], options: MoveOptions, at: number): Promise<MoveRow> {
  const row: MoveRow = {
    key: source.key, kind: source.kind, scheduledAt: source.scheduledAt, content: source.content.slice(0, 160), files: 0, routes: [], titles: [],
    remoteIds: source.remoteIds, ownId: source.ownId, draft: null, state: 'ready', postId: null, problems: [], warnings: [], cents: 0,
  };
  const problem = (text: string) => void (row.problems.includes(text) || row.problems.push(text));
  if (!source.sends.length) problem(msg('Some of this post is already published in SmartPost, so it cannot be moved as a whole.'));
  if (!source.remoteIds.length) problem(msg('Its number in SmartPost is not known, so it cannot be cancelled there. Cancel it by hand.'));
  const destinations: Destination[] = [];
  for (const send of source.sends) {
    if (!send.from) { problem(msg('An account in this post is no longer connected.')); continue; }
    const target = directFor(known, send.from, options.accountMap);
    if ('problem' in target) { problem(target.problem); continue; }
    row.routes.push({ platform: send.from.platform, from: send.from.name, to: target.account.name });
    destinations.push({ ...send.settings, accountId: target.account.id });
  }
  let files: number[] = [];
  if (!row.problems.length) {
    try {
      files = await source.media();
    } catch (error) {
      problem(msg('A picture or video could not be copied: {why}', { why: (error as Error).message }));
    }
  }
  row.files = files.length;
  if (!row.problems.length) {
    const clip = files.length === 1 ? getSocialMedia(db, files[0]!) : undefined;
    for (const d of destinations) {
      const platform = known.find((a) => a.id === d.accountId)?.platform as Platform;
      if (platform === 'youtube') {
        const short = tallShort(clip);
        d.youTubeShort = short;
        d.youTubeTitle = d.youTubeTitle?.trim() || youTubeTitle(source.content, short);
        if (typeof d.youTubeMadeForKids !== 'boolean') d.youTubeMadeForKids = options.madeForKids === true;
        row.titles.push(d.youTubeTitle);
      }
      if (platform === 'x') row.cents += xCents(d.caption?.trim() ? d.caption : source.content);
    }
    const draft: SocialDraft = { content: source.content, media: files, destinations, scheduledAt: source.scheduledAt };
    const found = check(db, draft, at);
    for (const p of found.problems) problem(p.message);
    for (const w of found.warnings) if (!row.warnings.includes(w.message)) row.warnings.push(w.message);
    row.draft = draft;
  }
  if (row.problems.length) row.state = 'problem';
  return row;
}

/** Step 1. Runs in the background; read the result with movePlan. */
export function startPreview(db: DB, box: SecretBox, config: Config, options: MoveOptions, actor: string, at: number): MovePlan {
  if (running.has(db)) throw new UserError(msg('This is already running.'), 409);
  const before = movePlan(db);
  const kept = before.rows.filter((r) => r.state !== 'ready' && r.state !== 'problem');
  const notes = [
    options.madeForKids === true ? msg('Every YouTube video is marked made for kids.') : msg('Every YouTube video is marked not made for kids, because SmartPost does not say.'),
    msg('Titles that SmartPost did not report are made from the first sentence and the app’s name.'),
  ];
  write(db, 'move', { ...before, phase: 'reading', done: 0, total: 0, problem: '', notes, rows: kept });
  const job = (async () => {
    try {
      if (!smartpost(db, box, config)) throw new UserError(msg('Connect SmartPost first.'), 409);
      const outside = await outsidePosts(db, box, config, at, true);
      if (outside.problem) throw new UserError(outside.problem, 409);
      const known = accounts(db);
      const held = new Set(kept.flatMap((r) => [r.key, ...r.remoteIds.map((id) => `outside:${id}`), ...(r.ownId ? [`own:${r.ownId}`] : [])]));
      const found = outsideSources(db, box, config, outside.posts, at, known, actor, held);
      const sources = [...found.sources, ...ownSources(db, known, held)].sort((a, b) => a.scheduledAt - b.scheduledAt);
      const rows = [...kept];
      write(db, 'move', { ...movePlan(db), phase: 'reading', total: sources.length });
      for (const [i, source] of sources.entries()) {
        rows.push(await build(db, source, known, options, at));
        write(db, 'move', { ...read<MovePlan>(db, 'move', EMPTY), done: i + 1, rows });
      }
      rows.sort((a, b) => a.scheduledAt - b.scheduledAt);
      save(db, { ...read<MovePlan>(db, 'move', EMPTY), phase: 'ready', createdAt: at, skipped: found.skipped, rows });
      audit(db, actor, 'social.move.preview', `${sources.length} posts`);
    } catch (error) {
      write(db, 'move', { ...read<MovePlan>(db, 'move', EMPTY), phase: 'ready', problem: (error as Error).message });
    }
  })().finally(() => running.delete(db));
  running.set(db, job);
  return read<MovePlan>(db, 'move', EMPTY);
}

/** Resolves when the running step is over. For tests. */
export const moveIdle = (db: DB) => running.get(db) ?? Promise.resolve();

/** Whether a copy is certain to go out: scheduled here, with every account accepted and none failed. */
function confirmed(db: DB, postId: number): { ok: boolean; why: string } {
  const post = getPost(db, postId);
  if (post.state === 'published') return { ok: true, why: '' };
  if (post.state !== 'scheduled') return { ok: false, why: post.note || (post.state === 'failed' ? msg('The copy failed.') : '') };
  const rows = db.prepare('SELECT account_id, state, error FROM social_direct WHERE post_id = ?').all(postId);
  for (const d of post.destinations) {
    const row = rows.find((r) => Number(r.account_id) === d.accountId);
    if (!row) return { ok: false, why: '' };
    if (row.state === 'failed') return { ok: false, why: String(row.error) };
  }
  return { ok: true, why: '' };
}

/** Looks at each copy again, so the list says which ones are certain. */
export function refreshMove(db: DB): MovePlan {
  const plan = movePlan(db);
  if (plan.phase === 'moving' || plan.phase === 'cancelling') return plan;
  let changed = false;
  for (const row of plan.rows) {
    if ((row.state !== 'copied' && row.state !== 'confirmed') || !row.postId) continue;
    let result = { ok: false, why: '' };
    try {
      result = confirmed(db, row.postId);
    } catch {
      result = { ok: false, why: msg('That post no longer exists.') };
    }
    const next = result.ok ? 'confirmed' : 'copied';
    const problems = result.why ? [result.why] : [];
    if (row.state !== next || JSON.stringify(row.problems) !== JSON.stringify(problems)) { row.state = next; row.problems = problems; changed = true; }
  }
  return changed ? save(db, plan) : plan;
}

/** Step 2. Schedules every ready post here, if the list is the one that was approved. */
export function applyMove(db: DB, digest: string, actor: string, at: number): MovePlan {
  const plan = movePlan(db);
  if (running.has(db)) throw new UserError(msg('This is already running.'), 409);
  if (plan.phase !== 'ready' || !plan.rows.some((r) => r.state === 'ready')) throw new UserError(msg('There is nothing ready to move. Check again first.'), 409);
  if (digest !== plan.digest) throw new UserError(msg('The list changed after you looked at it. Look at it again.'), 409);
  let scheduled = 0;
  for (const row of plan.rows) {
    if (row.state !== 'ready' || !row.draft) continue;
    // The post has been looked at again by now: what was ahead then may be too close, or the account gone.
    try {
      row.postId = scheduleCopy(db, row.draft, actor, at);
      row.state = 'copied';
      scheduled++;
    } catch (error) {
      row.state = 'problem';
      row.problems = [(error as Error).message];
    }
  }
  audit(db, actor, 'social.move.apply', `${scheduled} posts`);
  save(db, plan);
  return refreshMove(db);
}

/** Step 3. Cancels the originals in SmartPost, only where the copy is confirmed. It cannot be undone. */
export function startFinish(db: DB, box: SecretBox, config: Config, actor: string): MovePlan {
  if (running.has(db)) throw new UserError(msg('This is already running.'), 409);
  const plan = refreshMove(db);
  const todo = plan.rows.filter((r) => r.state === 'confirmed');
  if (!todo.length) throw new UserError(msg('No copy is confirmed yet, so nothing can be cancelled in SmartPost.'), 409);
  write(db, 'move', { ...plan, phase: 'cancelling', done: 0, total: todo.length });
  const job = (async () => {
    const client = smartpost(db, box, config);
    let busy = false;
    for (const [i, row] of todo.entries()) {
      if (busy) break;
      try {
        if (row.kind === 'own') await cancelPost(db, row.ownId!, client, actor);
        else for (const id of row.remoteIds) await cancelOutside(db, box, config, id, actor);
        row.state = 'done';
        row.problems = [];
      } catch (error) {
        row.problems = [(error as Error).message];
        // Stop at the first problem (SmartPost's limit among them): what is left is safe, and a later press carries on.
        busy = true;
      }
      write(db, 'move', { ...read<MovePlan>(db, 'move', EMPTY), done: i + 1, rows: plan.rows });
    }
    audit(db, actor, 'social.move.finish', `${todo.filter((r) => r.state === 'done').length} posts`);
    save(db, { ...read<MovePlan>(db, 'move', EMPTY), phase: 'ready', rows: plan.rows });
  })().catch((error: Error) => {
    write(db, 'move', { ...read<MovePlan>(db, 'move', EMPTY), phase: 'ready', problem: error.message });
  }).finally(() => running.delete(db));
  running.set(db, job);
  return read<MovePlan>(db, 'move', EMPTY);
}
