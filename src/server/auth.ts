// Passkey sign-in, one-time codes, browser sessions and command-line tokens.
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  type AuthenticationResponseJSON, generateAuthenticationOptions, generateRegistrationOptions,
  type RegistrationResponseJSON, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { Config } from './config.ts';
import { audit, type DB, now, transaction } from './db.ts';
import { UserError } from './normalize.ts';
import { msg } from '../shared/i18n/core.ts';

const SESSION_MS = 30 * 24 * 3600 * 1000;
const CHALLENGE_MS = 5 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const SCOPES = ['read', 'edit', 'send', 'signup'] as const;
/** The name of the app's own stand-in for a hosted access token. Hosted tokens are listed and withdrawn on the account page, not in the app. */
export const ACCOUNT_TOKEN = 'Shoutfetti account access token';
export type Scope = (typeof SCOPES)[number];

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function newCode(groups: number): string {
  return Array.from({ length: groups }, () =>
    Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''),
  ).join('-');
}
const hashCode = (code: string) => hash(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));

export const hasPasskey = (db: DB): boolean => Boolean(db.prepare('SELECT 1 FROM passkeys LIMIT 1').get());

/** True for the first-time setup code, while nobody has registered. It is not used up: registering is what uses it. */
export function isSetupCode(db: DB, code: string): boolean {
  if (hasPasskey(db) || !code) return false;
  return db.prepare("SELECT 1 FROM one_time_codes WHERE hash = ? AND kind = 'setup'").get(hashCode(code)) !== undefined;
}

/** A fresh setup code, only while nobody has registered. */
export function newSetupCode(db: DB): string | null {
  if (hasPasskey(db)) return null;
  const code = newCode(3);
  db.prepare("DELETE FROM one_time_codes WHERE kind = 'setup'").run();
  db.prepare("INSERT INTO one_time_codes (hash, kind) VALUES (?, 'setup')").run(hashCode(code));
  return code;
}

/** Replaces all recovery codes. */
export function newRecoveryCodes(db: DB, count = 8): string[] {
  const codes = Array.from({ length: count }, () => newCode(4));
  db.prepare("DELETE FROM one_time_codes WHERE kind = 'recovery'").run();
  const add = db.prepare("INSERT INTO one_time_codes (hash, kind) VALUES (?, 'recovery')");
  for (const code of codes) add.run(hashCode(code));
  return codes;
}

/** For someone locked out who is sitting at the server. Adds one code and keeps the rest. */
export function addRecoveryCode(db: DB): string {
  const code = newCode(4);
  db.prepare("INSERT INTO one_time_codes (hash, kind) VALUES (?, 'recovery')").run(hashCode(code));
  return code;
}

function codeKind(db: DB, codeHash: string): 'setup' | 'recovery' | null {
  const row = db.prepare('SELECT kind FROM one_time_codes WHERE hash = ?').get(codeHash);
  if (!row || (row.kind === 'setup' && hasPasskey(db))) return null;
  return row.kind as 'setup' | 'recovery';
}

function saveChallenge(db: DB, challenge: string, kind: string, grant: string | null): string {
  db.prepare('DELETE FROM challenges WHERE expires_at < ?').run(Date.now());
  const id = randomUUID();
  db.prepare('INSERT INTO challenges (id, challenge, kind, grant_hash, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, challenge, kind, grant, Date.now() + CHALLENGE_MS);
  return id;
}

function takeChallenge(db: DB, id: string, kind: string) {
  const row = db.prepare('DELETE FROM challenges WHERE id = ? AND kind = ? RETURNING challenge, grant_hash, expires_at')
    .get(String(id), kind);
  if (!row || Number(row.expires_at) < Date.now()) throw new UserError(msg('That took too long. Try again.'));
  return { challenge: row.challenge as string, grant: row.grant_hash as string | null };
}

const storedKeys = (db: DB) =>
  db.prepare('SELECT id, transports FROM passkeys').all()
    .map((r) => ({ id: r.id as string, transports: JSON.parse(r.transports as string) }));

/** `grant` is why this person may add a passkey: they are signed in, or they hold a code. */
export async function registrationOptions(db: DB, config: Config, signedIn: boolean, code: string) {
  let grant = 'session';
  if (!signedIn) {
    grant = hashCode(String(code ?? ''));
    if (!codeKind(db, grant)) throw new UserError(msg('That code is not valid.'), 403);
  }
  const options = await generateRegistrationOptions({
    rpName: 'Shoutfetti',
    rpID: config.rpID,
    userName: 'owner',
    userDisplayName: 'Shoutfetti owner',
    userID: new TextEncoder().encode('shoutfetti-owner'),
    excludeCredentials: storedKeys(db),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  return { options, challengeId: saveChallenge(db, options.challenge, 'register', grant) };
}

export async function register(
  db: DB, config: Config, signedIn: boolean,
  body: { challengeId: string; response: RegistrationResponseJSON; label?: string },
) {
  const { challenge, grant } = takeChallenge(db, body.challengeId, 'register');
  const result = await verifyRegistrationResponse({
    response: body.response,
    expectedChallenge: challenge,
    expectedOrigin: config.origin,
    expectedRPID: config.rpID,
    requireUserVerification: true,
  }).catch(() => null);
  if (!result?.verified) throw new UserError(msg('The passkey could not be verified.'));
  const { credential } = result.registrationInfo;
  const label = String(body.label ?? '').trim().slice(0, 60) || 'Passkey';
  const saved = transaction(db, () => {
    const first = !hasPasskey(db);
    let usedCode: 'setup' | 'recovery' | null = null;
    if (grant === 'session') {
      if (!signedIn) throw new UserError(msg('Sign in first.'), 401);
    } else {
      // Checked again inside the transaction so a code works exactly once.
      usedCode = codeKind(db, grant!);
      if (!usedCode) throw new UserError(msg('That code has already been used.'), 403);
      db.prepare('DELETE FROM one_time_codes WHERE hash = ?').run(grant!);
      if (usedCode === 'recovery') db.prepare('DELETE FROM sessions').run();
    }
    db.prepare('INSERT INTO passkeys (id, public_key, counter, transports, label, created_at) VALUES (?,?,?,?,?,?)')
      .run(credential.id, credential.publicKey, credential.counter,
        JSON.stringify(credential.transports ?? []), label, now());
    return { recoveryCodes: first ? newRecoveryCodes(db) : null };
  });
  audit(db, 'session', 'passkey.add');
  return { ...saved, credentialId: credential.id };
}

export async function loginOptions(db: DB, config: Config) {
  const options = await generateAuthenticationOptions({ rpID: config.rpID, userVerification: 'required' });
  return { options, challengeId: saveChallenge(db, options.challenge, 'login', null) };
}

export async function login(db: DB, config: Config, body: { challengeId: string; response: AuthenticationResponseJSON }) {
  const { challenge } = takeChallenge(db, body.challengeId, 'login');
  const key = db.prepare('SELECT * FROM passkeys WHERE id = ?').get(String(body.response?.id));
  const result = key
    ? await verifyAuthenticationResponse({
        response: body.response,
        expectedChallenge: challenge,
        expectedOrigin: config.origin,
        expectedRPID: config.rpID,
        requireUserVerification: true,
        credential: {
          id: key.id as string,
          publicKey: new Uint8Array(key.public_key as Uint8Array),
          counter: Number(key.counter),
          transports: JSON.parse(key.transports as string),
        },
      }).catch(() => null)
    : null;
  if (!result?.verified) throw new UserError(msg('That passkey did not work here.'), 401);
  db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?')
    .run(result.authenticationInfo.newCounter, now(), key!.id as string);
  return { credentialId: key!.id as string };
}

export function createSession(db: DB, passkeyId: string): { token: string; maxAge: number } {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (hash, passkey_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(hash(token), passkeyId, now(), Date.now() + SESSION_MS);
  return { token, maxAge: SESSION_MS / 1000 };
}

export const sessionValid = (db: DB, token: string): boolean =>
  Boolean(db.prepare('SELECT 1 FROM sessions WHERE hash = ? AND expires_at > ?').get(hash(token), Date.now()));

export const endSession = (db: DB, token: string) => db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash(token));

export const endOtherSessions = (db: DB, keep: string) =>
  db.prepare('DELETE FROM sessions WHERE hash != ?').run(hash(keep));

export function removePasskey(db: DB, id: string): void {
  transaction(db, () => {
    if (Number(db.prepare('SELECT count(*) AS n FROM passkeys').get()!.n) <= 1) {
      throw new UserError(msg('Add another passkey before removing your only one.'));
    }
    db.prepare('DELETE FROM passkeys WHERE id = ?').run(id);
  });
  audit(db, 'session', 'passkey.remove');
}

export function createToken(db: DB, input: { name?: string; scopes?: string[]; days?: number }) {
  const name = String(input.name ?? '').trim().slice(0, 60);
  const scopes = SCOPES.filter((s) => input.scopes?.includes(s));
  const days = Number(input.days ?? 30);
  if (!name) throw new UserError(msg('Give the token a name.'));
  if (!scopes.length) throw new UserError(msg('Choose at least one permission.'));
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new UserError(msg('A token can last 1 to 365 days.'));
  const token = `sft_${randomBytes(32).toString('base64url')}`;
  db.prepare('INSERT INTO api_tokens (hash, name, scopes, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(hash(token), name, scopes.join(' '), now(), Date.now() + days * 24 * 3600 * 1000);
  audit(db, 'session', 'token.create', `${name}: ${scopes.join(' ')}`);
  return { token };
}

export function checkToken(db: DB, token: string): { actor: string; scopes: Scope[] } | null {
  const row = db.prepare('SELECT id, name, scopes FROM api_tokens WHERE hash = ? AND revoked_at IS NULL AND expires_at > ?')
    .get(hash(token), Date.now());
  if (!row) return null;
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now(), row.id as number);
  return { actor: `token ${row.id}: ${row.name}`, scopes: (row.scopes as string).split(' ') as Scope[] };
}

export function revokeToken(db: DB, id: number): void {
  db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), id);
  audit(db, 'session', 'token.revoke', `id ${id}`);
}

export function securityOverview(db: DB) {
  return {
    passkeys: db.prepare('SELECT id, label, created_at AS createdAt, last_used_at AS lastUsedAt FROM passkeys ORDER BY created_at').all(),
    tokens: db.prepare(
      'SELECT id, name, scopes, expires_at AS expiresAt, last_used_at AS lastUsedAt FROM api_tokens WHERE revoked_at IS NULL AND expires_at > ? AND name != ? ORDER BY id',
    ).all(Date.now(), ACCOUNT_TOKEN),
    sessions: Number(db.prepare('SELECT count(*) AS n FROM sessions WHERE expires_at > ?').get(Date.now())!.n),
    recoveryCodesLeft: Number(db.prepare("SELECT count(*) AS n FROM one_time_codes WHERE kind = 'recovery'").get()!.n),
  };
}
