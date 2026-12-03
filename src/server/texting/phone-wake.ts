// Waking the iPhone. A shortcut can only be started by something on the phone, and an iPhone offers no "every few minutes",
// so Shoutfetti sends the owner's own address a short email when texts are waiting and the phone has not been to get them.
// An iPhone automation, "When I get an email from <the sending address>, run Shoutfetti", then starts the shortcut at once.
//
// It is only ever sent to the owner's own address, says only how many texts wait, and is limited so it cannot become a flood.
import { msg } from '../../shared/i18n/core.ts';
import { isOpen } from '../../shared/sending.ts';
import { audit, type DB } from '../db.ts';
import { normalizeEmail, UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { emailSettings, savedServer, serverLogin, type ServerLogin } from '../email/settings.ts';
import { type Outgoing, sendMail } from '../email/transport.ts';
import { read, write } from './settings.ts';
import { textingSettings } from './settings.ts';
import { isLive } from './sender.ts';

/** The subject never changes: it is what the iPhone's automation looks for. */
export const WAKE_SUBJECT = 'Shoutfetti wake';
/** A running shortcut gets this long to find a new text before the phone is woken. */
export const GRACE_MS = 45_000;
export const MIN_GAP_MS = 10 * 60 * 1000;
export const MAX_PER_HOUR = 6;

interface Saved {
  address: string;
  lastAt: number;
  /** When the last automatic wake-up went, and the automatic ones in the last hour: a test press does not use these up. */
  lastAutoAt: number;
  recent: number[];
  problem: string;
  /** When the phone last ran the shortcut within ten minutes after a wake-up: the proof that the email automation is set up. */
  answeredAt: number;
}

const saved = (db: DB): Saved => ({ address: '', lastAt: 0, lastAutoAt: 0, recent: [], problem: '', answeredAt: 0, ...read<Partial<Saved>>(db, 'phoneWake', {}) });

export function saveWakeAddress(db: DB, address: unknown, actor: string): void {
  const text = String(address ?? '').trim();
  const clean = text ? normalizeEmail(text) : '';
  if (text && !clean) throw new UserError(msg('Enter an email address.'));
  write(db, 'phoneWake', { ...saved(db), address: clean ?? '', problem: '' });
  audit(db, actor, 'phone.wake');
}

/** Mail can be sent when a server is saved and there is an address to send it from. */
const fromAddress = (db: DB): string => {
  const fromEmail = emailSettings(db).fromAddress;
  if (fromEmail) return fromEmail;
  const login = savedServer(db, 'smtp')?.username ?? '';
  return normalizeEmail(login) ?? '';
};

/** Where to send the wake-up, and from which address, or null while either is missing. */
export function wakeConfig(db: DB): { address: string; from: string } | null {
  const address = saved(db).address;
  const from = fromAddress(db);
  return address && from ? { address, from } : null;
}

/** The Cloudflare Worker sends the wake-up itself while it can, so this computer need not (and must not send a second one). */
export const workerWakes = (db: DB): boolean => read(db, 'workerWake', false);
export const setWorkerWakes = (db: DB, on: boolean): void => {
  if (workerWakes(db) !== on) write(db, 'workerWake', on);
};

/** A wake-up the Worker sent, so "answered" can be told from when the phone came next. */
export function noteWake(db: DB, at: number): void {
  const mine = saved(db);
  if (at > mine.lastAt) write(db, 'phoneWake', { ...mine, lastAt: at });
}

export function wakeStatus(db: DB) {
  const now = saved(db);
  const ready = Boolean(savedServer(db, 'smtp') && fromAddress(db));
  return { address: now.address, ready, from: ready ? fromAddress(db) : '', lastAt: now.lastAt, problem: now.problem, answeredAt: now.answeredAt, byWorker: workerWakes(db) };
}

/** The phone has run the shortcut. If that came soon after a wake-up, the email automation works. */
export function noteRun(db: DB, now: number): void {
  const mine = saved(db);
  if (mine.lastAt && now >= mine.lastAt && now - mine.lastAt < 10 * 60 * 1000 && mine.answeredAt < mine.lastAt) {
    write(db, 'phoneWake', { ...mine, answeredAt: now });
  }
}

export interface WakeContext {
  db: DB;
  box: SecretBox;
  clock: () => number;
  /** For tests. */
  send?: (server: ServerLogin, message: Outgoing) => Promise<void>;
}

/** Texts the phone could take right now, and when the oldest was queued. */
function waiting(db: DB, now: number): { count: number; oldest: number } {
  const s = textingSettings(db);
  const open = isOpen({ timeZones: s.timeZones, startHour: s.startHour, endHour: s.endHour }, now);
  const row = db.prepare(
    `SELECT count(*) AS n, min(queued_at) AS oldest FROM outbox
     WHERE status = 'queued' AND not_before <= ?
       AND (kind != 'campaign' OR (? = 1 AND run_id IN (SELECT id FROM runs WHERE state IN ('scheduled','sending'))))`,
  ).get(now, open ? 1 : 0);
  return { count: Number(row?.n ?? 0), oldest: Number(row?.oldest ?? 0) };
}

export class PhoneWaker {
  ctx: WakeContext;
  #checked = 0;

  constructor(ctx: WakeContext) {
    this.ctx = ctx;
  }

  /** Sends one wake-up email. Throws with words for a person if it cannot. */
  async wake(count: number, automatic = false): Promise<void> {
    const { db, box, clock } = this.ctx;
    const mine = saved(db);
    if (!mine.address) throw new UserError(msg('Enter the email address your iPhone should watch.'));
    const server = serverLogin(db, box, 'smtp');
    const from = fromAddress(db);
    if (!server || !from) throw new UserError(msg('Set up your mail server under Email first. Shoutfetti sends the wake-up through it.'));
    const text = count > 0
      ? msg('{count} text(s) are waiting for your iPhone. This only tells your iPhone to run the Shoutfetti shortcut.', { count })
      : msg('This tells your iPhone to run the Shoutfetti shortcut.');
    const now = clock();
    try {
      await (this.ctx.send ?? sendMail)(server, {
        from: { name: 'Shoutfetti', address: from }, to: mine.address, subject: WAKE_SUBJECT, text,
        html: `<p>${text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)}</p>`,
        headers: { 'X-Shoutfetti-Wake': '1', 'Auto-Submitted': 'auto-generated' },
      });
    } catch (error) {
      write(db, 'phoneWake', { ...mine, problem: (error as Error).message.slice(0, 200) });
      throw new UserError(msg('The wake-up email could not be sent. {detail}', { detail: (error as Error).message.slice(0, 200) }), 409);
    }
    // Only an automatic wake-up counts against the limits, so pressing the test button cannot hold back the real ones.
    write(db, 'phoneWake', {
      ...mine, lastAt: now, problem: '',
      ...(automatic ? { lastAutoAt: now, recent: [...mine.recent.filter((t) => now - t < 3600_000), now] } : {}),
    });
  }

  async tick(): Promise<void> {
    const { db, clock } = this.ctx;
    const now = clock();
    if (now - this.#checked < 15_000) return;
    this.#checked = now;
    const mine = saved(db);
    if (!mine.address || textingSettings(db).sendVia !== 'phone' || !isLive(db) || workerWakes(db)) return;
    const phone = read<{ lastSeen?: number } | null>(db, 'phone', null);
    if (!phone) return;
    const { count, oldest } = waiting(db, now);
    // Nothing waiting; or the phone has been since the oldest text was queued, so any text still here is waiting for another reason.
    if (!count || (phone.lastSeen ?? 0) > oldest || now - oldest < GRACE_MS) return;
    if (now - mine.lastAutoAt < MIN_GAP_MS || mine.recent.filter((t) => now - t < 3600_000).length >= MAX_PER_HOUR) return;
    try {
      await this.wake(count, true);
    } catch {
      // The reason is saved for the screen; the next try is after the gap.
      write(db, 'phoneWake', { ...saved(db), lastAt: now, lastAutoAt: now });
    }
  }
}
