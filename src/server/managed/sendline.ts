// The token line: release campaigns an owner's own tools hand in with an access token, for a workspace that stays locked.
//
// The send worker already holds what a scheduled post needs, sealed to it, so posts go out behind a lock. This lets the owner's access
// token use that same path: the campaign (words, clips, which stores to wait for) is sealed for the send worker, which keeps it in a small
// encrypted store of its own beside the queue, watches the stores, and puts each post in the queue when its app is out. It runs the very
// same campaign code a workspace runs. The workspace itself is never opened, and nothing in it can be read this way.
//
// An account the worker holds no sign-in for is connected here by its owner, at the network itself: a fresh sign-in, kept in the line's own
// store and nowhere else. That takes the owner in a browser. An access token cannot do it.
//
// Offered only to the owners named in config.ts (`keepOpen`): docs/MANAGED.md says what it changes. The control plane checks the token and
// seals the call; it holds no key that opens a call, a campaign or an account.
import { timingSafeEqual } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { msg } from '../../shared/i18n/core.ts';
import type { Destination } from '../../shared/social.ts';
import { loadConfig, type Config } from '../config.ts';
import { createWorkspace, type DB, MIGRATIONS_COUNT, now as stamp, openDb, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import { SecretBox } from '../secrets.ts';
import { addSocialMedia } from '../social/media.ts';
import { cancelPost, listPosts } from '../social/posts.ts';
import { approveRelease, cancelRelease, chooseAccount, getRelease, listReleases, markLive, runReleases, saveRelease } from '../social/releases.ts';
import { type DirectAccount, directAccounts, finishInstagramLogin, finishLogin, startInstagramLogin, startLogin } from '../social/meta-accounts.ts';
import { accounts, provideApps, read as readSetting } from '../social/settings.ts';
import type { Fetcher } from '../social/stores.ts';
import { EncryptedFile } from '../vault/files.ts';
import { fileKey, setFileKey } from '../vault/storage.ts';
import { folder, type LineAnswer, mark, put, type SealedCall } from './linedoor.ts';
import { accountList, checkPayload, rebox, type Standing, STANDING } from './sendpost.ts';
import { derivedKey, type Envelope, lineDir, openEnvelope, postingOff, publicOf, seal, SendQueue } from './sendqueue.ts';
import { Renewed, useRenewed } from './sendrun.ts';
import { QueueSync } from './sendsync.ts';
import { SharedClient, type SharedNetwork } from './shared-client.ts';
import { MANAGED_POLICY } from './store.ts';

const ID = /^[a-f0-9]{24}$/;
/** A call that has waited this long is dropped: whoever made it has given up and may have made it again. */
const CALL_KEPT_MS = 5 * 60_000;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---- The send worker's side ----------------------------------------------------------------------------------------

export interface LineOptions {
  root: string;
  privateKey: Buffer;
  workerKey: Buffer;
  /** The control plane's address, which makes the one request of a sign-in that needs the service's own app secret. */
  broker?: string;
  env?: NodeJS.ProcessEnv;
  clock?: () => number;
  fetcher?: Fetcher;
}
interface Open { ws: number; db: DB; box: SecretBox; config: Config; shared: Record<string, string> | null; queue: QueueSync; fetch: typeof fetch }
/** What the line needs besides its accounts, kept from the last envelope seen: where the service is, and its shared apps. */
type Setting = Pick<Standing, 'config' | 'shared'>;

/** Accounts the owner connected to the line itself, and when. */
interface Added { at: number; accounts: DirectAccount[] }
const ADDED = '__added';

type Entry = { id?: unknown };
const entries = (value: unknown): Entry[] => (Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : []) as Entry[];
const MIRROR = 'mirror';

export class TokenLine {
  readonly #o: LineOptions;
  readonly #clock: () => number;
  constructor(o: LineOptions) {
    this.#o = o;
    this.#clock = o.clock ?? (() => Date.now());
  }

  #homes(): Array<{ ws: number; home: string }> {
    const base = join(this.#o.root, 'sendqueue');
    if (!existsSync(base)) return [];
    return readdirSync(base).filter((n) => /^\d+$/.test(n) && existsSync(lineDir(join(base, n)))).map((n) => ({ ws: Number(n), home: join(base, n) }));
  }

  /** Answers every call that is waiting. */
  async answer(): Promise<number> {
    let count = 0;
    for (const { ws, home } of this.#homes()) {
      const inbox = join(lineDir(home), 'in');
      if (!existsSync(inbox)) continue;
      for (const name of readdirSync(inbox)) {
        const path = join(inbox, name);
        if (!name.endsWith('.call')) {
          // A file whose call never came, or was given up on.
          try {
            if (Date.now() - statSync(path).mtimeMs > 12 * CALL_KEPT_MS) rmSync(path, { force: true });
          } catch { /* gone */ }
          continue;
        }
        const id = name.slice(0, -'.call'.length);
        let env: Envelope & { mark?: string };
        try {
          env = JSON.parse(readFileSync(path, 'utf8'));
        } catch {
          continue; // given up on between the listing and the read
        }
        rmSync(path, { force: true });
        if (!ID.test(id) || env.id !== id || env.ws !== ws || !same(String(env.mark ?? ''), mark(this.#o.workerKey, env)) || Math.abs(Date.now() - env.dueAt) > CALL_KEPT_MS) continue;
        const call = openEnvelope(this.#o.privateKey, env) as SealedCall;
        let answer: LineAnswer;
        try {
          answer = await this.#with(ws, home, (o) => this.#handle(o, call, inbox));
        } catch (error) {
          if (!(error instanceof UserError)) console.error(`TOKEN LINE: workspace ${ws}: ${(error as Error).name}`);
          answer = error instanceof UserError ? { status: error.status, body: { error: error.message } }
            : { status: 500, body: { error: msg('The service hit a problem and changed nothing. Try again in a minute. If it keeps happening, contact the operator.') } };
        }
        const outbox = join(lineDir(home), 'out');
        if (existsSync(outbox)) put(join(outbox, `${id}.answer`), JSON.stringify(seal(Buffer.from(call.replyTo, 'base64'), { ws, dueAt: 0, id }, answer)));
        count++;
      }
    }
    return count;
  }

  /** Looks at the stores and keeps the queue in step, for every line that has something in it and whose owner has not switched posting off. */
  async tick(): Promise<void> {
    for (const { ws, home } of this.#homes()) {
      const store = join(lineDir(home), 'store.db');
      if (!existsSync(store) || postingOff(home)) continue;
      try {
        await this.#with(ws, home, async (o) => {
          await runReleases(o.db, this.#clock(), this.#o.fetcher);
          await o.queue.sync();
        });
      } catch (error) {
        if (!(error instanceof UserError)) console.error(`TOKEN LINE: workspace ${ws}: ${(error as Error).name}`);
      }
    }
  }

  async #with<T>(ws: number, home: string, work: (o: Open) => Promise<T>): Promise<T> {
    const dir = folder(lineDir(home));
    const key = (purpose: string) => derivedKey(this.#o.privateKey, `line/${purpose}/${ws}`);
    const raw = openDb(join(dir, 'store.db'), MIGRATIONS_COUNT, key('store'));
    const before = fileKey();
    try {
      const db = createWorkspace(raw, 1, 'line', MANAGED_POLICY);
      const box = new SecretBox(key('box'));
      const setting = this.#refresh(ws, home, db, box);
      if (!setting) throw new UserError(msg('Connect SmartPost, or Facebook and Instagram, first.'), 409);
      const config = loadConfig({
        ...(this.#o.env ?? process.env), SHOUTFETTI_DATA: join(dir, 'files'), SHOUTFETTI_ORIGIN: setting.config.origin, SHOUTFETTI_PUBLIC_ORIGIN: setting.config.publicOrigin,
        SHOUTFETTI_WORKSPACE_ID: setting.config.workspaceId === undefined ? '' : String(setting.config.workspaceId), SHOUTFETTI_EDGE_URL: '',
      });
      // Clips wait here encrypted, like everything else in the line.
      setFileKey(key('files'));
      let relayed = globalThis.fetch;
      if (setting.shared && Object.keys(setting.shared).length) {
        const client = new SharedClient({ id: ws, secret: this.#o.workerKey, broker: this.#o.broker ?? '', apps: setting.shared as Partial<Record<SharedNetwork, string>>, mode: 'w' });
        client.provide();
        relayed = client.wrapFetch(globalThis.fetch);
      } else provideApps({});
      const queue = new QueueSync({ db, box, config, clock: this.#clock, dir, root: this.#o.root, sendKey: publicOf(this.#o.privateKey), workspace: ws, shared: setting.shared, home });
      return await work({ ws, db, box, config, shared: setting.shared, queue, fetch: relayed });
    } finally {
      provideApps({});
      setFileKey(before);
      try {
        raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch { /* closing anyway */ }
      raw.close();
    }
  }

  /**
   * Brings the line's accounts up to date and notes when the workspace's own posts go out, so a campaign keeps clear of them. The accounts
   * are the ones the workspace sealed for this worker: all it has, once it has been open with this version, and before that the ones its
   * waiting posts go to. One the owner connected to the line itself comes before both, until the workspace has been open again: from then on
   * what it left is the whole truth, so an account disconnected there is gone here. Null: this worker holds no account of this workspace, so there is nothing to post to.
   */
  #refresh(ws: number, home: string, db: DB, box: SecretBox): Setting | null {
    const queue = new SendQueue(home);
    const waiting = queue.meta().flatMap(({ id }) => {
      try {
        const env = queue.read(id)!;
        const at = statSync(join(home, `${id}.env`)).mtimeMs;
        return [{ id, at, p: checkPayload(openEnvelope(this.#o.privateKey, env)) }];
      } catch {
        return []; // sent or taken back meanwhile
      }
    }).sort((a, b) => b.at - a.at);
    let standing: Standing | null = null;
    let left = 0;
    try {
      left = statSync(join(home, STANDING)).mtimeMs;
      standing = openEnvelope(this.#o.privateKey, JSON.parse(readFileSync(join(home, STANDING), 'utf8')) as Envelope) as Standing;
    } catch { /* none yet */ }

    const read = (key: string) => {
      const row = db.prepare('SELECT value FROM social WHERE key = ?').get(key);
      return row ? JSON.parse(String(row.value)) as unknown : undefined;
    };
    const found = new Map<string, unknown>();
    /** Earlier calls win: the newest envelope is looked at first. */
    const take = (social: Record<string, unknown>, from: SecretBox) => {
      for (const [name, held] of Object.entries(social)) {
        // An account saved before a network could have several: read as a list of one, the way the app itself moves it.
        const single = accountList(name) !== null && /Account$/.test(name) && !Array.isArray(held);
        const [key, value] = single ? [`${name}s`, held ? [held] : []] : [name, held];
        if (accountList(key) === null || !Array.isArray(value)) {
          if (!found.has(key)) found.set(key, rebox(value, from, box));
          continue;
        }
        const have = entries(found.get(key));
        const more = entries(value).filter((e) => !have.some((h) => Number(h.id) === Number(e.id)));
        if (more.length || !found.has(key)) found.set(key, [...have, ...rebox(more, from, box)]);
      }
    };
    const parsed = (social: Record<string, string>) => Object.fromEntries(Object.entries(social).map(([k, v]) => [k, JSON.parse(v) as unknown]));
    const added = read(ADDED) as Added | undefined;
    if (added && standing && left > added.at) db.prepare('DELETE FROM social WHERE key = ?').run(ADDED);
    else if (added) take({ metaAccounts: added.accounts }, box);
    if (standing) take(parsed(standing.social), new SecretBox(Buffer.from(standing.boxKey, 'hex')));
    else {
      for (const { p } of waiting) take(parsed(p.social), new SecretBox(Buffer.from(p.boxKey, 'hex')));
      // An account whose last waiting post has gone out is still the owner's.
      take((read('__accounts') ?? {}) as Record<string, unknown>, box);
    }
    const setting: Setting | null = standing ? { config: standing.config, shared: standing.shared } : waiting[0] ? { config: waiting[0].p.config, shared: waiting[0].p.shared } : (read('__setting') as Setting | undefined) ?? null;
    if (!setting || (!found.size && !standing)) return null;

    transaction(db, () => {
      const write = (key: string, value: unknown) => db.prepare('INSERT OR REPLACE INTO social (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
      for (const key of Object.keys((read('__accounts') ?? {}) as Record<string, unknown>)) if (!found.has(key)) db.prepare('DELETE FROM social WHERE key = ?').run(key);
      for (const [key, value] of found) write(key, value);
      write('live', true);
      write('__setting', setting);
      // The workspace's own waiting posts, as times on accounts and nothing else.
      const here = new Set(waiting.map((w) => `${MIRROR} ${w.id}`));
      const known = new Set<string>();
      for (const row of db.prepare(`SELECT id, row_key FROM social_posts WHERE workspace_id = ${db.workspace} AND source = ?`).all(MIRROR)) {
        if (here.has(String(row.row_key))) known.add(String(row.row_key));
        else db.prepare(`DELETE FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).run(row.id as number);
      }
      for (const { id, p } of waiting) {
        if (known.has(`${MIRROR} ${id}`)) continue;
        const to = (JSON.parse(String(p.post.destinations)) as Destination[]).map((d) => ({ accountId: Number(d.accountId) }));
        db.prepare("INSERT INTO social_posts (workspace_id, content, media, destinations, scheduled_at, state, row_key, actor, created_at, source) VALUES (?, '', '[]', ?, ?, 'scheduled', ?, ?, ?, ?)")
          .run(db.workspace, JSON.stringify(to), Number(p.post.scheduled_at), `${MIRROR} ${id}`, MIRROR, stamp(), MIRROR);
      }
    });
    // A sign-in the worker has renewed since takes the older one's place, exactly as it does for a post.
    useRenewed(db, box, new Renewed(queue, this.#o.privateKey, ws));
    transaction(db, () => {
      db.prepare("INSERT OR REPLACE INTO social (key, value) VALUES ('__accounts', ?)").run(JSON.stringify(Object.fromEntries([...found.keys()].map((key) => [key, read(key)]))));
    });
    return setting;
  }

  #added(db: DB): DirectAccount[] {
    const row = db.prepare('SELECT value FROM social WHERE key = ?').get(ADDED);
    return row ? (JSON.parse(String(row.value)) as Added).accounts : [];
  }

  /** The way back from Facebook or Instagram. The code is swapped here, so the control plane sees no Page's token. */
  async #connect(o: Open, network: 'meta' | 'instagram', code: string, state: string, actor: string): Promise<number> {
    const { db, box, config } = o;
    const before = new Set(directAccounts(db).map((a) => a.sealedToken));
    const earlier = this.#added(db);
    const real = globalThis.fetch;
    let count: number;
    globalThis.fetch = o.fetch;
    try {
      count = await (network === 'instagram' ? finishInstagramLogin : finishLogin)(db, box, config, code, state, this.#clock(), actor);
    } finally {
      globalThis.fetch = real;
    }
    const fresh = directAccounts(db).filter((a) => !before.has(a.sealedToken));
    // Signing in with Facebook again says anew which Pages there are. An Instagram account signed in to by itself stays either way.
    const kept = earlier.filter((a) => !fresh.some((f) => f.id === a.id) && (network === 'instagram' || a.login === 'instagram'));
    db.prepare('INSERT OR REPLACE INTO social (key, value) VALUES (?, ?)').run(ADDED, JSON.stringify({ at: Date.now(), accounts: [...fresh, ...kept] } satisfies Added));
    return count;
  }

  /** Destroys the sign-ins made here. An account the workspace itself has sealed for the worker stays. */
  #forget(db: DB): void {
    const gone = new Set(this.#added(db).map((a) => a.id));
    transaction(db, () => {
      db.prepare('DELETE FROM social WHERE key = ?').run(ADDED);
      const row = db.prepare("SELECT value FROM social WHERE key = '__accounts'").get();
      if (!row) return;
      const held = JSON.parse(String(row.value)) as Record<string, unknown>;
      held.metaAccounts = entries(held.metaAccounts).filter((a) => !gone.has(Number(a.id)));
      db.prepare("UPDATE social SET value = ? WHERE key = '__accounts'").run(JSON.stringify(held));
      // Still listed until the next look otherwise.
      db.prepare("DELETE FROM social WHERE key = 'metaAccounts'").run();
    });
  }

  async #handle(o: Open, call: SealedCall, inbox: string): Promise<LineAnswer> {
    const { db, box, config, queue } = o;
    const at = this.#clock();
    const need = (scope: 'read' | 'edit' | 'send' | 'connect') => {
      if (!call.scopes.includes(scope)) throw new UserError(msg('This token does not have the "{scope}" permission.', { scope }), 403);
    };
    const input = (call.json && typeof call.json === 'object' ? call.json : {}) as Record<string, unknown>;
    const ok = (body: unknown, status = 200): LineAnswer => ({ status, body });
    const route = `${call.method} ${call.path}`;
    if (route === 'GET /api/social/accounts') {
      need('read');
      return ok(accounts(db).map(({ id, name, platform, canPublish }) => ({ id, name, platform, canPublish })));
    }
    if (route === 'POST /api/social/media') {
      need('edit');
      if (!call.file || !ID.test(call.file.blob)) throw new UserError(msg('The request was empty.'));
      const file = new EncryptedFile(join(inbox, `${call.file.blob}.blob`), Buffer.from(call.file.key, 'base64'));
      try {
        return ok(await addSocialMedia(db, config.dataDir, call.name, file.stream(), call.actor), 201);
      } finally {
        file.close();
      }
    }
    if (route === 'GET /api/social/releases') { need('read'); return ok(listReleases(db, at)); }
    if (route === 'POST /api/social/releases') { need('edit'); return ok(saveRelease(db, input, call.actor, at), 201); }
    // Only the line's own posts. The workspace's are times to keep clear of here, and nothing more is known of them.
    if (route === 'GET /api/social/posts') {
      need('read');
      const own = new Set(db.prepare(`SELECT id FROM social_posts WHERE workspace_id = ${db.workspace} AND source != ?`).all(MIRROR).map((r) => Number(r.id)));
      return ok(listPosts(db).filter((p) => own.has(p.id)));
    }
    // Connecting an account: the control plane asks for this only for its owner, signed in with a browser.
    if (route === 'GET /api/social/connect') {
      need('connect');
      const own = new Set(this.#added(db).map((a) => a.id));
      return ok({ accounts: accounts(db).map(({ id, name, platform, canPublish }) => ({ name, platform, canPublish, added: own.has(id) })) });
    }
    if (call.path.startsWith('/api/social/connect/')) {
      need('connect');
      const network = input.network === 'instagram' ? 'instagram' : 'meta';
      if (route === 'POST /api/social/connect/start') {
        if (!readSetting<unknown>(db, network === 'instagram' ? 'metaIgApp' : 'metaApp', null)) {
          throw new UserError(msg('The service does not have a {network} app set up yet.', { network: network === 'instagram' ? 'Instagram' : 'Facebook' }), 503);
        }
        return ok({ url: network === 'instagram' ? startInstagramLogin(db, config, at) : startLogin(db, config, at) });
      }
      if (route === 'POST /api/social/connect/finish') return ok({ count: await this.#connect(o, network, String(input.code ?? ''), String(input.state ?? ''), call.actor) });
      if (route === 'POST /api/social/connect/forget') { this.#forget(db); return ok({ ok: true }); }
    }
    const m = /^(GET|PUT|POST|DELETE) \/api\/social\/(releases|posts)\/(\d{1,12})(?:\/(account|approve|live))?$/.exec(route);
    const id = Number(m?.[3]);
    switch (m ? `${m[1]} ${m[2]} ${m[4] ?? ''}`.trim() : '') {
      case 'GET releases': need('read'); return ok(getRelease(db, id, at));
      case 'PUT releases account': need('edit'); return ok(chooseAccount(db, id, String(input.network ?? ''), Number(input.accountId), call.actor, at));
      case 'POST releases approve': need('send'); return ok(approveRelease(db, id, String(input.digest ?? ''), call.actor, at));
      case 'POST releases live': need('edit'); return ok(markLive(db, id, String(input.platform ?? ''), call.actor, at));
      case 'DELETE releases': need('edit'); return ok(cancelRelease(db, id, call.actor, at));
      case 'DELETE posts': {
        need('send');
        if (!db.prepare(`SELECT 1 FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ? AND source != ?`).get(id, MIRROR)) throw new UserError(msg('That post no longer exists.'), 404);
        queue.takeBack(id);
        await cancelPost(db, id, null, call.actor, { box, config });
        return ok({ ok: true });
      }
      default: throw new UserError(msg('Not found.'), 404);
    }
  }
}
