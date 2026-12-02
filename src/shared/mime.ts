// Builds one email message (RFC 5322 / MIME) without any Node code, so the Cloudflare Worker
// can make it. Output is plain ASCII: text is quoted-printable, pictures are base64, and every
// header is folded and, if it holds anything but ASCII, encoded (RFC 2047).
//
// The computer's own sender uses nodemailer instead. This file exists only because a Worker has
// no nodemailer. Tests compare the two, parsed, so they agree on everything a reader sees.

export interface MimeMessage {
  from: { name: string; address: string };
  replyTo?: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Extra headers such as List-Unsubscribe. Names are checked and values cannot hold line breaks. */
  headers: Record<string, string>;
  /** One picture shown inside the html with src="cid:...". */
  inline?: { cid: string; type: string; data: Uint8Array };
  date: Date;
  messageId: string;
  /** Fixed by tests. A random one is made when this is absent. */
  boundary?: string;
}

const encoder = new TextEncoder();
const FOLD_AT = 76;

/** A header value never carries a line break, whatever it was made from. */
const clean = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
const ascii = (value: string) => /^[\x20-\x7e]*$/.test(value);

export function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Base64 in lines of 76 characters, as MIME wants. */
export const base64Lines = (bytes: Uint8Array): string => base64(bytes).replace(/.{76}/g, '$&\r\n').replace(/\r\n$/, '');

/** Quoted-printable, with soft line breaks so no line is longer than 76 characters. */
export function quotedPrintable(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return lines.map((line) => {
    const bytes = encoder.encode(line);
    const tokens: string[] = [];
    bytes.forEach((b, i) => {
      const last = i === bytes.length - 1;
      const plain = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && !last);
      tokens.push(plain ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, '0')}`);
    });
    let out = '';
    let width = 0;
    for (const token of tokens) {
      // Leave room for the "=" that marks a soft break.
      if (width + token.length > FOLD_AT - 1) {
        out += '=\r\n';
        width = 0;
      }
      out += token;
      width += token.length;
    }
    return out;
  }).join('\r\n');
}

/** Encoded words for a header value that is not plain ASCII, each short enough to fold. */
function encodedWords(text: string): string {
  const words: string[] = [];
  let chunk = '';
  const flush = () => { if (chunk) words.push(`=?UTF-8?B?${base64(encoder.encode(chunk))}?=`); chunk = ''; };
  for (const char of text) {
    // 30 bytes of UTF-8 become 40 characters of base64: with the wrapper and a header name, well under 76.
    if (encoder.encode(chunk + char).length > 30) flush();
    chunk += char;
  }
  flush();
  return words.join(' ');
}

/** "Name: value", folded at spaces so no line is longer than the limit where it can be avoided. */
export function foldedHeader(name: string, value: string): string {
  const words = value.split(' ');
  const lines: string[] = [];
  let line = `${name}:`;
  for (const word of words) {
    if (line.length + 1 + word.length > FOLD_AT && line.trim().length > name.length + 1) {
      lines.push(line);
      line = ' ' + word;
    } else {
      line += ` ${word}`;
    }
  }
  lines.push(line);
  return lines.join('\r\n');
}

const textOrWords = (value: string) => (ascii(value) ? clean(value) : encodedWords(clean(value)));

export function addressHeader(name: string, address: string): string {
  const display = clean(name);
  const mailbox = `<${clean(address)}>`;
  if (!display) return mailbox;
  return ascii(display) ? `"${display.replace(/(["\\])/g, '\\$1')}" ${mailbox}` : `${encodedWords(display)} ${mailbox}`;
}

const randomBoundary = () => `----=_sf_${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

const textPart = (type: string, body: string) =>
  `Content-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${quotedPrintable(body)}`;

/** The message as text with CRLF line ends, ready for the SMTP DATA command (dots not yet doubled). */
export function buildMime(m: MimeMessage): string {
  const outer = m.boundary ?? randomBoundary();
  const inner = `${outer}_r`;
  const head: string[] = [
    foldedHeader('From', addressHeader(m.from.name, m.from.address)),
    foldedHeader('To', `<${clean(m.to)}>`),
    ...(m.replyTo ? [foldedHeader('Reply-To', `<${clean(m.replyTo)}>`)] : []),
    foldedHeader('Subject', textOrWords(m.subject)),
    foldedHeader('Date', m.date.toUTCString().replace('GMT', '+0000')),
    foldedHeader('Message-ID', clean(m.messageId)),
    'MIME-Version: 1.0',
  ];
  for (const [name, value] of Object.entries(m.headers)) {
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) throw new Error(`Bad header name: ${name}`);
    head.push(foldedHeader(name, textOrWords(value)));
  }
  const html = m.inline
    ? [
      `Content-Type: multipart/related; boundary="${inner}"`, '',
      `--${inner}`, textPart('text/html', m.html), '',
      `--${inner}`,
      `Content-Type: ${m.inline.type}; name="flyer.jpg"`, 'Content-Transfer-Encoding: base64',
      `Content-ID: <${clean(m.inline.cid)}>`, 'Content-Disposition: inline; filename="flyer.jpg"', '',
      base64Lines(m.inline.data), '',
      `--${inner}--`,
    ].join('\r\n')
    : textPart('text/html', m.html);
  return [
    ...head, `Content-Type: multipart/alternative; boundary="${outer}"`, '',
    `--${outer}`, textPart('text/plain', m.text), '',
    `--${outer}`, html, '',
    `--${outer}--`, '',
  ].join('\r\n');
}
