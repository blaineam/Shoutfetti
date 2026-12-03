// What the Worker's two senders (texts in sender.ts, email in mailer.ts) have in common: sealing
// what must not be readable in the database, a few database helpers, and small answers.
import { msg } from '../src/shared/i18n/core.ts';
import { type Hours } from '../src/shared/sending.ts';
import type { Database, Env, Statement } from './worker.ts';

export const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export const bad = (text = 'Bad request') => new Response(text, { status: 400, headers: { 'content-type': 'text/plain' } });

// ---- Sealing -----------------------------------------------------------------------------

export const encoder = new TextEncoder();
export const decoder = new TextDecoder();
export const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
export const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export interface Keys {
  seal: CryptoKey;
  mac: CryptoKey;
}

/** Two keys made from EDGE_KEY: one seals text, one makes the keyed hashes of phone numbers. */
export async function keysFor(env: Env): Promise<Keys> {
  const base = await crypto.subtle.importKey('raw', encoder.encode(env.EDGE_KEY ?? ''), 'HKDF', false, ['deriveKey']);
  const derive = (info: string, algorithm: AesKeyGenParams | HmacKeyGenParams, usages: KeyUsage[]) =>
    crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('shoutfetti-sender'), info: encoder.encode(info) }, base, algorithm, false, usages);
  return {
    seal: await derive('seal-v1', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    mac: await derive('address-v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']),
  };
}

export async function seal(keys: Keys, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, keys.seal, encoder.encode(JSON.stringify(value))));
  const out = new Uint8Array(iv.length + data.length);
  out.set(iv);
  out.set(data, iv.length);
  return `v1.${toBase64(out)}`;
}

export async function open<T>(keys: Keys, sealed: string): Promise<T> {
  const bytes = fromBase64(sealed.replace(/^v1\./, ''));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, keys.seal, bytes.slice(12));
  return JSON.parse(decoder.decode(plain)) as T;
}

/** The stop list keeps no numbers, only this keyed hash of each. */
export async function addressOf(keys: Keys, phone: string): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', keys.mac, encoder.encode(phone.trim())));
  return [...mac.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- Small database helpers -----------------------------------------------------------------

export type Row = Record<string, any>;
export const first = (db: Database, sql: string, ...values: Array<string | number | null>) => db.prepare(sql).bind(...values).first<Row>();
export const run = (db: Database, sql: string, ...values: Array<string | number | null>) => db.prepare(sql).bind(...values).run();

export async function metaGet(db: Database, key: string): Promise<string | null> {
  return (await first(db, 'SELECT value FROM meta WHERE key = ?', key))?.value ?? null;
}
export const metaSet = (db: Database, key: string, value: string) =>
  run(db, 'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);


export const wipe = "payload = '', done_at = ?";

export async function readJson(request: Request, max = 256 * 1024): Promise<Row | null> {
  const text = await request.text();
  if (text.length > max) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' ? value as Row : null;
  } catch {
    return null;
  }
}

export const isRef = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;

/** The same protections the computer's sender has: many failures, or many opt-outs, pause a batch. */
export async function checkHealth(env: Env, batch: number): Promise<void> {
  const recent = (await env.DB.prepare(
    `SELECT status FROM sends WHERE batch = ? AND status IN ('sent','delivered','undelivered','failed') ORDER BY attempted_at DESC, id DESC LIMIT 10`,
  ).bind(batch).all<{ status: string }>()).results;
  if (recent.filter((r) => r.status === 'failed' || r.status === 'undelivered').length >= 5) {
    await run(env.DB, "UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')",
      msg('Paused: many recent messages failed. Check why before continuing.'), batch);
    return;
  }
  const counts = await first(env.DB,
    `SELECT count(*) AS sent, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM stops WHERE addr = s.addr)) AS left_list
       FROM sends s WHERE batch = ? AND status IN ('sent','delivered','undelivered')`, batch);
  const limit = Math.max(3, Math.ceil(Number(counts?.sent ?? 0) * 0.05));
  const flagged = `optouts-ok-${batch}`;
  if (Number(counts?.left_list ?? 0) >= limit && !await metaGet(env.DB, flagged)) {
    await run(env.DB, "UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')",
      msg('Paused: {left_list} people opted out after this message.', { left_list: Number(counts?.left_list ?? 0) }), batch);
    await metaSet(env.DB, flagged, '1');
  }
}

/** After a message goes out, a batch moves along in waves: after a wave it waits before the next. */
export function waveUpdate(env: Env, batch: Row, done: number): Statement {
  const inWave = Number(batch.wave_sent) + 1;
  const waveDone = Number(batch.wave_size) > 0 && inWave >= Number(batch.wave_size);
  return env.DB.prepare("UPDATE batches SET state = 'sending', wave_sent = ?, next_at = ?, note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')")
    .bind(waveDone ? 0 : inWave, waveDone ? done + Number(batch.wave_gap_minutes) * 60_000 : done, waveDone ? msg('Waiting for the next wave.') : '', batch.ref);
}

export interface SenderRules extends Hours {
  dailyCap: number;
  secondsBetween: number;
}

export const validRules = (value: unknown): value is SenderRules => {
  const r = value as SenderRules | null;
  if (!r || !Array.isArray(r.timeZones) || r.timeZones.length === 0 || r.timeZones.length > 8) return false;
  try {
    for (const zone of r.timeZones) new Intl.DateTimeFormat('en-US', { timeZone: String(zone) });
  } catch {
    return false;
  }
  const whole = (n: unknown, low: number, high: number) => Number.isInteger(n) && (n as number) >= low && (n as number) <= high;
  return whole(r.startHour, 0, 23) && whole(r.endHour, 1, 24) && r.startHour < r.endHour && whole(r.dailyCap, 1, 100_000) && whole(r.secondsBetween, 0, 3600);
};
