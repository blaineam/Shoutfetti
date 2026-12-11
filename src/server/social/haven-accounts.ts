// Haven circles, reached through the owner's own Haven agent. Each circle is an account that can be posted to.
import { createHash } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import { DIRECT_BASE, type SocialAccount } from '../../shared/social.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { cleanAgentUrl, type HavenCircle, HavenAgent } from './haven.ts';
import { read, write } from './settings.ts';
import { SocialError } from './smartpost.ts';

interface Saved {
  url: string;
  sealedToken: string;
  device: string;
  needsReactivation: boolean;
}

export interface HavenAccount extends HavenCircle {
  /** This app's number for the circle, the same each time so waiting drafts stay valid. */
  accountId: number;
}

const saved = (db: DB) => read<Saved | null>(db, 'havenAgent', null);
export const havenCircles = (db: DB) => read<HavenAccount[]>(db, 'havenCircles', []);

const numberFor = (circleId: string) =>
  DIRECT_BASE * 5 + Number(createHash('sha256').update(circleId).digest().readUIntBE(0, 6) % 900_000_000_000);

export const havenAsAccounts = (db: DB): SocialAccount[] => {
  const agent = saved(db);
  return agent ? havenCircles(db).map((c) => ({
    id: c.accountId, source: 'haven', name: c.name, accountType: 'Haven', platform: 'haven',
    canPublish: !agent.needsReactivation, needsReactivation: agent.needsReactivation,
  })) : [];
};

export function havenStatus(db: DB) {
  const agent = saved(db);
  return { connected: Boolean(agent), url: agent?.url ?? '', device: agent?.device ?? '', circles: havenCircles(db).length, problem: read(db, 'havenProblem', '') };
}

const asUserError = (error: unknown) => (error instanceof SocialError ? new UserError(error.message, 409) : error);

async function load(url: string, token: string) {
  const agent = new HavenAgent(url, token);
  const { device } = await agent.hello();
  const circles = await agent.circles();
  return { device, circles };
}

/** Saves the agent only after it answers and lists circles. A blank token keeps the saved one, but only for the same address. */
export async function connectHaven(db: DB, box: SecretBox, input: { url?: unknown; token?: unknown }, actor: string): Promise<void> {
  let url: string;
  try {
    url = cleanAgentUrl(input.url);
  } catch (error) {
    throw asUserError(error);
  }
  const before = saved(db);
  const given = String(input.token ?? '').trim();
  if (given && !/^[\x21-\x7e]{16,500}$/.test(given)) throw new UserError(msg('Paste the token from the Haven agent.'));
  const sealedToken = given ? box.seal(given) : before?.url === url ? before.sealedToken : '';
  if (!sealedToken) throw new UserError(msg('Paste the token from the Haven agent.'));
  let found;
  try {
    found = await load(url, given || box.open(sealedToken));
  } catch (error) {
    throw asUserError(error);
  }
  write(db, 'havenAgent', { url, sealedToken, device: found.device, needsReactivation: false } satisfies Saved);
  setCircles(db, found.circles);
  write(db, 'havenProblem', '');
  audit(db, actor, 'social.haven.connect', `${found.circles.length} circles`);
}

function setCircles(db: DB, circles: HavenCircle[]): void {
  write(db, 'havenCircles', circles.map((c) => ({ ...c, accountId: numberFor(c.id) })));
}

export async function refreshHaven(db: DB, box: SecretBox): Promise<void> {
  const agent = saved(db);
  if (!agent) throw new UserError(msg('Connect Haven first.'), 409);
  try {
    const found = await load(agent.url, box.open(agent.sealedToken));
    setCircles(db, found.circles);
    write(db, 'havenAgent', { ...agent, device: found.device, needsReactivation: false });
    write(db, 'havenProblem', '');
  } catch (error) {
    if (error instanceof SocialError && error.outcome === 'auth') markHavenReconnect(db);
    throw asUserError(error);
  }
}

/** The agent and the circle for one account, or null if either is gone. */
export function havenFor(db: DB, box: SecretBox, accountId: number): { agent: HavenAgent; circle: HavenAccount; reconnect: boolean } | null {
  const found = saved(db);
  const circle = havenCircles(db).find((c) => c.accountId === accountId);
  return found && circle ? { agent: new HavenAgent(found.url, box.open(found.sealedToken)), circle, reconnect: found.needsReactivation } : null;
}

export function markHavenReconnect(db: DB): void {
  const agent = saved(db);
  if (agent && !agent.needsReactivation) {
    write(db, 'havenAgent', { ...agent, needsReactivation: true });
    write(db, 'havenProblem', msg('The Haven agent no longer accepts this token. Connect Haven again.'));
  }
}

export function disconnectHaven(db: DB, actor: string): void {
  const ids = new Set(havenCircles(db).map((c) => c.accountId));
  db.prepare("DELETE FROM social WHERE key IN ('havenAgent','havenCircles','havenProblem')").run();
  // Posts still waiting for a circle are held, so none is lost or sent without it. One that also has other accounts keeps those.
  const rows = db.prepare("SELECT post_id, account_id FROM social_direct WHERE state = 'pending'").all().filter((r) => ids.has(Number(r.account_id)));
  for (const post of new Set(rows.map((r) => Number(r.post_id)))) {
    const all = db.prepare('SELECT account_id, state FROM social_direct WHERE post_id = ?').all(post);
    const mine = all.filter((r) => ids.has(Number(r.account_id)) && r.state === 'pending');
    if (mine.length === all.length) {
      db.prepare('DELETE FROM social_direct WHERE post_id = ?').run(post);
      db.prepare(`UPDATE social_posts SET state = 'held', note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(msg('Haven was disconnected.'), post);
    } else {
      db.prepare("UPDATE social_direct SET state = 'failed', error = ? WHERE post_id = ? AND state = 'pending' AND account_id IN (" + mine.map(() => '?').join(',') + ')')
        .run(msg('Haven was disconnected.'), post, ...mine.map((r) => Number(r.account_id)));
    }
  }
  for (const post of db.prepare(`SELECT id, destinations FROM social_posts WHERE workspace_id = ${db.workspace} AND source = 'direct' AND state IN ('queued','uploading')`).all()) {
    if ((JSON.parse(String(post.destinations)) as Array<{ accountId: number }>).some((d) => ids.has(d.accountId))) {
      db.prepare(`UPDATE social_posts SET state = 'held', note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(msg('Haven was disconnected.'), post.id as number);
    }
  }
  audit(db, actor, 'social.haven.disconnect');
}
