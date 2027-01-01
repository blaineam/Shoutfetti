// The operator's second step. The emailed link says who is at the door; a passkey of theirs opens it. The first passkey, and a new one for
// an operator who lost theirs, takes a code printed in the service's own log, so the mailbox alone is never enough.
import { createHash } from 'node:crypto';
import {
  type AuthenticationResponseJSON, generateAuthenticationOptions, generateRegistrationOptions,
  type RegistrationResponseJSON, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { newCode } from '../../auth.ts';
import type { DB } from '../../db.ts';
import { UserError } from '../../normalize.ts';
import { msg } from '../../../shared/i18n/core.ts';
import { rateLimiter } from './service.ts';

const CHALLENGE_MS = 5 * 60_000;
const plain = (code: unknown) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** An operator's session, whether or not the passkey step is behind it. `id` is the session's hash. */
export interface OperatorSession { id: string; email: string; done: boolean }

export class OperatorPasskeys {
  readonly #db: DB;
  readonly #origin: string;
  readonly #rpID: string;
  readonly #clock: () => number;
  #code: string | null = null;
  readonly #asked = new Map<string, { challenge: string; until: number; code: string | null }>();
  readonly #tries = rateLimiter(20, 15 * 60_000);

  constructor(db: DB, origin: string, clock: () => number) {
    this.#db = db;
    this.#origin = origin;
    this.#rpID = new URL(origin).hostname;
    this.#clock = clock;
  }

  #of(email: string) {
    return this.#db.prepare('SELECT id, transports FROM cp_passkeys WHERE email = ?').all(email).map((r) => ({ id: String(r.id), transports: JSON.parse(String(r.transports)) }));
  }
  has(email: string): boolean {
    return this.#of(email).length > 0;
  }
  /** A code that lets one operator add one passkey. It lives in memory: a restart makes a new one. */
  newCode(): string {
    this.#code = newCode(3);
    return this.#code;
  }

  #ask(kind: string, s: OperatorSession, challenge: string, code: string | null = null): void {
    for (const [key, asked] of this.#asked) if (asked.until < this.#clock()) this.#asked.delete(key);
    this.#asked.set(`${kind} ${s.id}`, { challenge, code, until: this.#clock() + CHALLENGE_MS });
  }
  #answer(kind: string, s: OperatorSession) {
    const asked = this.#asked.get(`${kind} ${s.id}`);
    this.#asked.delete(`${kind} ${s.id}`);
    if (!asked || asked.until < this.#clock()) throw new UserError(msg('That took too long. Try again.'));
    return asked;
  }

  async registerOptions(s: OperatorSession, code: unknown) {
    if (!this.#tries(s.id)) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
    if (!s.done && (!this.#code || plain(code) !== plain(this.#code))) throw new UserError(msg('That code is not valid.'), 403);
    const options = await generateRegistrationOptions({
      rpName: 'Shoutfetti', rpID: this.#rpID, userName: s.email, userDisplayName: s.email,
      // Its own user, so it never takes the place of a workspace's passkey at the same address.
      userID: new Uint8Array(createHash('sha256').update(`shoutfetti operator ${s.email}`).digest()),
      excludeCredentials: this.#of(s.email),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
    this.#ask('register', s, options.challenge, s.done ? null : this.#code);
    return options;
  }

  async register(s: OperatorSession, response: RegistrationResponseJSON): Promise<void> {
    const asked = this.#answer('register', s);
    const result = await verifyRegistrationResponse({
      response, expectedChallenge: asked.challenge, expectedOrigin: this.#origin, expectedRPID: this.#rpID, requireUserVerification: true,
    }).catch(() => null);
    if (!result?.verified) throw new UserError(msg('The passkey could not be verified.'));
    if (!s.done) {
      // Looked at again now, so a code works exactly once.
      if (!asked.code || asked.code !== this.#code) throw new UserError(msg('That code has already been used.'), 403);
      this.#code = null;
    }
    const { credential } = result.registrationInfo;
    this.#db.prepare('INSERT INTO cp_passkeys (id, email, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(credential.id, s.email, credential.publicKey, credential.counter, JSON.stringify(credential.transports ?? []), this.#clock());
  }

  async loginOptions(s: OperatorSession) {
    if (!this.#tries(s.id)) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
    const options = await generateAuthenticationOptions({ rpID: this.#rpID, allowCredentials: this.#of(s.email), userVerification: 'required' });
    this.#ask('login', s, options.challenge);
    return options;
  }

  async login(s: OperatorSession, response: AuthenticationResponseJSON): Promise<void> {
    const asked = this.#answer('login', s);
    const key = this.#db.prepare('SELECT * FROM cp_passkeys WHERE id = ? AND email = ?').get(String(response?.id), s.email);
    const result = key ? await verifyAuthenticationResponse({
      response, expectedChallenge: asked.challenge, expectedOrigin: this.#origin, expectedRPID: this.#rpID, requireUserVerification: true,
      credential: { id: String(key.id), publicKey: new Uint8Array(key.public_key as Uint8Array), counter: Number(key.counter), transports: JSON.parse(String(key.transports)) },
    }).catch(() => null) : null;
    if (!result?.verified) throw new UserError(msg('That passkey did not work here.'), 401);
    this.#db.prepare('UPDATE cp_passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(result.authenticationInfo.newCounter, this.#clock(), String(key!.id));
  }
}
