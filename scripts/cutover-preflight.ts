// "npm run cutover:preflight": before moving a self-hosted Shoutfetti into the managed service, checks that nothing is about to go out.
// A move file cancels anything waiting (the old copy may already have sent it), so the moment to move is when nothing is due.
// It only READS, through the instance's own API, with a token that has the "read" permission:
//
//   SHOUTFETTI_URL=https://shoutfetti.example SHOUTFETTI_TOKEN=... npm run cutover:preflight -- --window 60
//
// The token is read from the environment (make one under Settings, Security, with "read" only, and revoke it afterwards). Exit 0: clear. Exit 1: something is due.
import { parseArgs } from 'node:util';

export interface Due { what: string; at: number | null; detail: string }

type Post = { id: number; state: string; scheduledAt: number; content?: string };
type Run = { id: number; name?: string; state: string; nextAt: number | null };
type Sched = { id: number; name: string; enabled: boolean; nextAt: number };

const PENDING_POST = new Set(['queued', 'scheduled', 'uploading', 'sending', 'unknown']);
const BUSY_POST = new Set(['uploading', 'sending', 'unknown']);
const PENDING_RUN = new Set(['scheduled', 'sending', 'paused']);

/** What is due within the window, or is in flight right now. Pure, so it is tested without a server. */
export function findDue(posts: Post[], runs: Run[], schedules: Sched[], now: number, windowMs: number): Due[] {
  const out: Due[] = [];
  for (const p of posts) {
    if (!PENDING_POST.has(p.state)) continue;
    if (BUSY_POST.has(p.state) || (p.scheduledAt > 0 && p.scheduledAt <= now + windowMs)) out.push({ what: 'social post', at: p.scheduledAt || null, detail: `#${p.id} is ${p.state}` });
  }
  for (const r of runs) {
    if (!PENDING_RUN.has(r.state)) continue;
    if (r.state === 'sending' || (r.nextAt !== null && r.nextAt > 0 && r.nextAt <= now + windowMs)) out.push({ what: 'send', at: r.nextAt, detail: `run #${r.id}${r.name ? ` (${r.name})` : ''} is ${r.state}` });
  }
  for (const s of schedules) {
    if (s.enabled && s.nextAt > 0 && s.nextAt <= now + windowMs) out.push({ what: 'repeating send', at: s.nextAt, detail: `"${s.name}" is next due` });
  }
  return out;
}

async function main() {
  const { values } = parseArgs({ options: { window: { type: 'string', default: '60' } } });
  const url = process.env.SHOUTFETTI_URL;
  const token = process.env.SHOUTFETTI_TOKEN;
  if (!url || !token) { console.error('Set SHOUTFETTI_URL and SHOUTFETTI_TOKEN (a token with the "read" permission).'); process.exit(2); }
  const windowMs = Math.max(1, Number(values.window)) * 60_000;
  const get = async <T>(path: string): Promise<T> => {
    const answer = await fetch(new URL(path, url), { headers: { authorization: `Bearer ${token}` } });
    if (!answer.ok) throw new Error(`${path}: ${answer.status}${answer.status === 423 ? ' (it is locked: unlock it first)' : ''}`);
    return (await answer.json()) as T;
  };
  const [posts, runs, schedules] = await Promise.all([get<Post[]>('/api/social/posts'), get<Run[]>('/api/runs'), get<{ schedules: Sched[] }>('/api/schedules')]);
  const due = findDue(posts, runs, schedules.schedules, Date.now(), windowMs);
  if (!due.length) { console.log(`Clear: nothing is due in the next ${values.window} minutes and nothing is sending.`); return; }
  console.log(`NOT CLEAR: ${due.length} thing(s) due within ${values.window} minutes or in flight:`);
  for (const d of due) console.log(`  - ${d.what}: ${d.detail}${d.at ? ` at ${new Date(d.at).toISOString()}` : ''}`);
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main().catch((error: Error) => { console.error(error.message); process.exit(2); });
