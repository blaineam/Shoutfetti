// The control plane's side of the token line (sendline.ts): one call from an owner's access token, sealed for the send worker, and its answer.
// The control plane holds no key that opens a call once it is sealed. Everything goes through the queue's folder, so the worker needs no port.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { msg } from '../../shared/i18n/core.ts';
import { UserError } from '../normalize.ts';
import { encryptStreamTo } from '../vault/files.ts';
import { type Envelope, lineDir, newKeyPair, openEnvelope, seal } from './sendqueue.ts';

export interface LineCall {
  method: string;
  /** Under /api/social, as in a workspace. */
  path: string;
  /** The name of an uploaded file. */
  name: string;
  actor: string;
  /** What the token may do: read, edit, send. */
  scopes: string[];
  json: unknown;
}
export interface SealedCall extends LineCall { v: 1; kind: 'call'; file: { blob: string; key: string } | null; replyTo: string }
export interface LineAnswer { status: number; body: unknown }

export const folder = (dir: string) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir; };
export const put = (file: string, text: string) => { writeFileSync(`${file}.new`, text, { mode: 0o600 }); renameSync(`${file}.new`, file); };
/** Sealing alone says nothing about who sealed. This does: only the control plane and the send worker hold the key. */
export const mark = (key: Buffer, env: Envelope): string =>
  createHmac('sha256', key).update(`shoutfetti/line/v1\n${env.ws}\n${env.id}\n${env.dueAt}\n${createHash('sha256').update(env.ct).digest('hex')}`).digest('base64url');

export interface DoorOptions { /** The workspace's own folder in the send queue. */ home: string; ws: number; sendKey: Buffer; workerKey: Buffer; waitMs?: number }

/** Hands one call to the line and waits for its answer. An upload is encrypted as it arrives, with a key only the call carries. */
export async function askLine(o: DoorOptions, call: LineCall, upload: NodeJS.ReadableStream | null = null): Promise<LineAnswer> {
  const dir = lineDir(o.home);
  const [inbox, outbox] = [folder(join(dir, 'in')), folder(join(dir, 'out'))];
  const id = randomBytes(12).toString('hex');
  const [asked, blob, answered] = [join(inbox, `${id}.call`), join(inbox, `${id}.blob`), join(outbox, `${id}.answer`)];
  const pair = newKeyPair();
  try {
    let file: SealedCall['file'] = null;
    if (upload) {
      const key = randomBytes(32);
      await encryptStreamTo(upload, blob, key);
      file = { blob: id, key: key.toString('base64') };
    }
    const sealed = seal(o.sendKey, { ws: o.ws, dueAt: Date.now(), id }, { ...call, v: 1, kind: 'call', file, replyTo: pair.publicKey } satisfies SealedCall);
    put(asked, JSON.stringify({ ...sealed, mark: mark(o.workerKey, sealed) }));
    const until = Date.now() + (o.waitMs ?? 85_000);
    while (!existsSync(answered)) {
      if (Date.now() > until) throw new UserError(msg('The service could not reach your workspace. Try again in a moment.'), 503);
      await new Promise((r) => setTimeout(r, 50));
    }
    return openEnvelope(Buffer.from(pair.privateKey, 'base64'), JSON.parse(readFileSync(answered, 'utf8')) as Envelope) as LineAnswer;
  } finally {
    for (const path of [asked, blob, `${blob}.part`, answered]) rmSync(path, { force: true });
  }
}
