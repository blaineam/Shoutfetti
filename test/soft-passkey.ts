// A passkey made of software, for tests: it answers a page's questions the way a phone or a security key does (ES256, no attestation).
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const b64 = (data: Uint8Array | string) => Buffer.from(data).toString('base64url');
const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest();
const bytes = (data: Buffer) => Buffer.concat([data.length < 256 ? Buffer.from([0x58, data.length]) : Buffer.from([0x59, data.length >> 8, data.length & 255]), data]);
const words = (text: string) => Buffer.concat([Buffer.from([0x60 + text.length]), Buffer.from(text)]);

export class SoftPasskey {
  readonly id = randomBytes(32);
  readonly #pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly #origin: string;
  #used = 0;
  constructor(origin: string) {
    this.#origin = origin;
  }

  #client(type: string, challenge: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.#origin, crossOrigin: false }));
  }
  #data(flags: number): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(++this.#used);
    return Buffer.concat([sha(new URL(this.#origin).hostname), Buffer.from([flags]), counter]);
  }

  create(o: { challenge: string }) {
    const jwk = this.#pair.publicKey.export({ format: 'jwk' });
    const key = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]), bytes(Buffer.from(jwk.x!, 'base64url')), Buffer.from([0x22]), bytes(Buffer.from(jwk.y!, 'base64url'))]);
    const data = Buffer.concat([this.#data(0x45), Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, key]);
    const attestation = Buffer.concat([Buffer.from([0xa3]), words('fmt'), words('none'), words('attStmt'), Buffer.from([0xa0]), words('authData'), bytes(data)]);
    return this.#answer({ clientDataJSON: b64(this.#client('webauthn.create', o.challenge)), attestationObject: b64(attestation), transports: ['internal'] });
  }

  get(o: { challenge: string }) {
    const client = this.#client('webauthn.get', o.challenge);
    const data = this.#data(0x05);
    return this.#answer({ clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(sign('sha256', Buffer.concat([data, sha(client)]), this.#pair.privateKey)) });
  }

  #answer(response: Record<string, unknown>) {
    return { id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {}, response };
  }
}
