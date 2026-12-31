// The handshake between the control plane and a workspace process. The workspace process listens only on loopback, and it answers
// nothing that does not carry a proof made with the secret the control plane gave it at start. The proof names the workspace, the
// mode (a signed-in owner, or an anonymous visitor), the method and the path, so one proof cannot be reused for another purpose.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const PROOF_HEADER = 'x-sf-proof';
export const WORKSPACE_HEADER = 'x-sf-workspace';
export const PROOF_WINDOW_MS = 60_000;
/** t: an access token with set permissions. k: the owner's account page, for the vault alone (keep open, take that back, check a passphrase). s: a signed-in owner, a: an anonymous visitor (both made by the control plane for a workspace). c: the workspace process calling the control plane. w: the send worker calling it for a workspace. */
export type Mode = 's' | 'a' | 'c' | 'w' | 't' | 'k';

const mac = (secret: Buffer, id: number, mode: Mode, ts: number, method: string, path: string) =>
  createHmac('sha256', secret).update(`${id}\n${mode}\n${ts}\n${method.toUpperCase()}\n${path}`).digest('base64url');

export function makeProof(secret: Buffer, id: number, mode: Mode, method: string, path: string, at = Date.now()): string {
  return `${mode}.${at}.${mac(secret, id, mode, at, method, path)}`;
}

/** The mode a valid proof grants, or null. Constant-time, and the proof expires after a minute. */
export function checkProof(secret: Buffer, id: number, header: string | null | undefined, method: string, path: string, at = Date.now()): Mode | null {
  const m = /^([sacwtk])\.(\d{1,15})\.([\w-]{43})$/.exec(header ?? '');
  if (!m) return null;
  const mode = m[1] as Mode;
  const ts = Number(m[2]);
  if (Math.abs(at - ts) > PROOF_WINDOW_MS) return null;
  const want = Buffer.from(mac(secret, id, mode, ts, method, path));
  const have = Buffer.from(m[3]!);
  return want.length === have.length && timingSafeEqual(want, have) ? mode : null;
}
