// What the sender needs from whoever carries the texts, so Twilio and Telnyx are interchangeable.
import type { RemoteMessage } from './twilio.ts';

export interface Carrier {
  /** The number customers see and text. */
  readonly number: string;
  /** Whether it can list messages afterwards, to catch a STOP that arrived while this computer was off. */
  readonly history: boolean;
  /** Never repeat a send whose outcome is unknown: neither carrier offers a way to ask. */
  send(message: { to: string; body: string; mediaUrls?: string[]; statusCallback?: string }): Promise<string>;
  /** Messages newer than `since`. Throws rather than returning a partial list. */
  list(filter: { To?: string; From?: string }, since: number): Promise<RemoteMessage[]>;
  /** Downloads a picture a customer sent. */
  media(url: string, maxBytes: number): Promise<{ type: string; data: Buffer } | null>;
  /** Throws if the sign-in or number is wrong. */
  check(): Promise<void>;
}
