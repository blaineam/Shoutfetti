// The door of one workspace process. Everything it serves has first been through the control plane, and nothing reaches the workspace's
// app without a valid proof for THIS workspace. For a signed-in owner the gate gives the app a session of its own (the workspace's
// passkey screens are not used in the managed edition); for an anonymous visitor it gives the app nothing, so only the app's public
// pages answer.
import { getPath } from 'hono/utils/url';
import { isBusy } from '../busy.ts';
import { ACCOUNT_TOKEN, checkToken, createToken, createSession, SCOPES, sessionValid } from '../auth.ts';
import { UserError } from '../normalize.ts';
import type { DB } from '../db.ts';
import type { Secret } from '../vault/keystore.ts';
import { checkProof, PROOF_HEADER, WORKSPACE_HEADER } from './proof.ts';

export interface GateOptions {
  id: number;
  secret: Buffer;
  /** The app's own handler. */
  app: (request: Request) => Response | Promise<Response>;
  db: () => DB | null;
  cookieName: string;
  dueAt: () => number | null;
  /** What the owner's account page may ask of the vault. Each needs their passphrase, except taking the service's key away. */
  vault?: { check(secret: Secret): Promise<void>; keepOpen(secret: Secret, key: Buffer): Promise<void>; stopKeepingOpen(): Promise<void> };
}

/** What an anonymous visitor may never reach, whatever the app would say: sign-in and the vault belong to the service here. */
/** The permissions of the access token behind a request, as the control plane knows them. Believed only with a proof of mode t. */
export const SCOPES_HEADER = 'x-sf-scopes';
const ANON_REFUSED = /^\/api\/(auth|vault|security|migration)(\/|$)/;

export function makeGate(o: GateOptions): (request: Request) => Promise<Response> {
  let token: string | null = null;
  const session = (): string => {
    const db = o.db();
    if (!db) throw new Error('The workspace is not open.');
    if (!token || !sessionValid(db, token)) {
      // The session table points at a passkey. This stand-in has no public key anyone could answer with, so it can never sign in by itself.
      db.prepare("INSERT OR IGNORE INTO passkeys (id, public_key, counter, transports, label, created_at) VALUES ('managed', x'00', 0, '[]', 'Managed by the service', ?)").run(new Date().toISOString());
      token = createSession(db, 'managed').token;
    }
    return token;
  };
  // An access token with set permissions gets a token of the app's own with the same ones, so the app's usual checks hold it to them.
  const inner = new Map<string, string>();
  const tokenFor = (wanted: string): string => {
    const db = o.db();
    if (!db) return 'locked';
    const scopes = SCOPES.filter((s) => wanted.split(' ').includes(s));
    const key = scopes.join(' ');
    const held = inner.get(key);
    if (held && checkToken(db, held)) return held;
    db.prepare('DELETE FROM api_tokens WHERE name = ? AND scopes = ?').run(ACCOUNT_TOKEN, key);
    const made = createToken(db, { name: ACCOUNT_TOKEN, scopes, days: 365 }).token;
    inner.set(key, made);
    return made;
  };
  const vaultCall = async (what: string, request: Request): Promise<Response> => {
    const say = (status: number, body: unknown) => Response.json(body, { status, headers: { [WORKSPACE_HEADER]: String(o.id), 'cache-control': 'no-store' } });
    if (!o.vault || request.method !== 'POST') return say(404, {});
    const input = (await request.json().catch(() => ({}))) as { passphrase?: unknown; key?: unknown };
    try {
      if (what === 'stop-keeping-open') await o.vault.stopKeepingOpen();
      else {
        const secret: Secret = { passphrase: String(input.passphrase ?? '') };
        if (what === 'check') await o.vault.check(secret);
        else if (what === 'keep-open') await o.vault.keepOpen(secret, Buffer.from(String(input.key ?? ''), 'base64'));
        else return say(404, {});
      }
      return say(200, { ok: true });
    } catch (error) {
      if (error instanceof UserError) return say(error.status, { error: error.message });
      throw error;
    }
  };
  const refuse = (status: number, text: string) => new Response(text, { status, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', [WORKSPACE_HEADER]: String(o.id) } });

  return async (request) => {
    const url = new URL(request.url);
    const mode = checkProof(o.secret, o.id, request.headers.get(PROOF_HEADER), request.method, url.pathname + url.search);
    // A proof made by a workspace process (to call the control plane) is never good for entering one.
    if (!mode || mode === 'c') return refuse(403, 'Forbidden');
    // The address the visitor used, as the control plane saw it (a request over loopback carries 127.0.0.1, which the app would refuse).
    const host = request.headers.get('x-sf-host') || url.host;
    const scopes = mode === 't' ? request.headers.get(SCOPES_HEADER) ?? '' : '';
    if (mode === 'k') return vaultCall(/^\/_sf\/vault\/([a-z-]+)$/.exec(url.pathname)?.[1] ?? '', request);
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) if (name.startsWith('x-sf-') || name === 'cookie' || name === 'authorization') headers.delete(name);

    if (url.pathname === '/_sf/status') {
      return Response.json({ ok: true, workspace: o.id, dueAt: o.dueAt(), busy: isBusy() }, { headers: { [WORKSPACE_HEADER]: String(o.id), 'cache-control': 'no-store' } });
    }
    if (url.pathname.startsWith('/_sf/')) return refuse(404, 'Not found');
    // Judged on the path the app's router will see (percent-encoding decoded), by the router's own function.
    if ((mode === 'a' || mode === 't') && ANON_REFUSED.test(getPath(request))) return refuse(403, 'Forbidden');
    headers.set('host', host);
    // A locked workspace has no database to hold a session: the app answers with its lock page and the passphrase calls only.
    // The placeholder only tells the app this caller is the customer's own app, so it answers "locked" (423) instead of "try later".
    if (mode === 't') headers.set('authorization', `Bearer ${tokenFor(scopes)}`);
    if (mode === 's') headers.set('cookie', `${o.cookieName}=${o.db() ? session() : 'locked'}`);

    const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers, redirect: 'manual' };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = request.body;
      init.duplex = 'half';
    }
    const answer = await o.app(new Request(`${url.protocol}//${host}${url.pathname}${url.search}`, init));
    const out = new Headers(answer.headers);
    // A workspace never sets a cookie in the browser: its sessions belong to the gate, not to whoever is asking.
    out.delete('set-cookie');
    out.set(WORKSPACE_HEADER, String(o.id));
    return new Response(answer.body, { status: answer.status, statusText: answer.statusText, headers: out });
  };
}
