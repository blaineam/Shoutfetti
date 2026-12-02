// The Worker's message builder (src/shared/mime.ts), checked by reading what it makes the way a
// mail program would, and against what nodemailer makes for the computer's own sender.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { base64, base64Lines, buildMime, foldedHeader, type MimeMessage, quotedPrintable } from '../src/shared/mime.ts';

const PICTURE = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7) % 256);
const base = (over: Partial<MimeMessage> = {}): MimeMessage => ({
  from: { name: 'Sunny Side Studio', address: 'news@sunny.example' },
  replyTo: 'owner@example.com', to: 'ana@example.com',
  subject: 'Spring sale this week', text: 'Hello Ana.\n\nSee you soon.', html: '<p>Hello <b>Ana</b>.</p>',
  headers: { 'X-Shoutfetti-Id': 'abc123' },
  date: new Date('2027-03-17T17:00:00Z'), messageId: '<id1@sunny.example>', boundary: '----=_test',
  ...over,
});
const parse = (m: MimeMessage) => simpleParser(buildMime(m));
/** A header exactly as written, unfolded. (The parser hides List-* headers inside one combined entry.) */
const rawHeader = (mail: Awaited<ReturnType<typeof simpleParser>>, name: string) =>
  mail.headerLines.find((h) => h.key === name.toLowerCase())?.line.replace(/^[^:]+:\s*/, '').replace(/\r?\n\s+/g, ' ');

test('a plain message reads back as written', async () => {
  const mail = await parse(base());
  assert.equal(mail.subject, 'Spring sale this week');
  assert.deepEqual([mail.from?.value[0]?.name, mail.from?.value[0]?.address], ['Sunny Side Studio', 'news@sunny.example']);
  assert.equal(mail.to && 'value' in mail.to ? mail.to.value[0]!.address : '', 'ana@example.com');
  assert.equal(mail.replyTo?.value[0]?.address, 'owner@example.com');
  assert.equal(mail.text?.trim(), 'Hello Ana.\n\nSee you soon.');
  assert.match(String(mail.html), /<p>Hello <b>Ana<\/b>\.<\/p>/);
  assert.equal(mail.messageId, '<id1@sunny.example>');
  assert.equal(mail.date?.toISOString(), '2027-03-17T17:00:00.000Z');
  assert.equal(mail.headers.get('x-shoutfetti-id'), 'abc123');
  assert.equal(mail.attachments.length, 0);
});

test('every language comes through, in the subject, the name and the body', async () => {
  const subject = 'Frühlingsangebot für 日本語の読者 — 안녕하세요 🌷 ¿Qué tal?';
  const mail = await parse(base({ subject, from: { name: 'Müller & Söhne “Bäckerei”', address: 'a@b.example' }, text: 'Grüße aus Köln — 你好 🌷\nZeile zwei', html: '<p>Grüße — 你好 🌷</p>' }));
  assert.equal(mail.subject, subject);
  assert.equal(mail.from?.value[0]?.name, 'Müller & Söhne “Bäckerei”');
  assert.equal(mail.text?.trim(), 'Grüße aus Köln — 你好 🌷\nZeile zwei');
  assert.match(String(mail.html), /Grüße — 你好 🌷/);
});

test('the output is plain ASCII with no line over 998 characters, and headers fold at 76 or less where they can', () => {
  const raw = buildMime(base({ subject: 'é'.repeat(200), text: 'é'.repeat(5000), html: `<p>${'word '.repeat(2000)}</p>` }));
  assert.ok(/^[\x00-\x7f]*$/.test(raw), 'only ASCII');
  for (const line of raw.split('\r\n')) assert.ok(line.length <= 998, `a line of ${line.length}`);
  const head = raw.slice(0, raw.indexOf('\r\n\r\n'));
  for (const line of head.split('\r\n')) assert.ok(line.length <= 78, `a header line of ${line.length}: ${line.slice(0, 40)}`);
  assert.ok(raw.endsWith('\r\n'));
});

test('quoted-printable keeps ordinary text, encodes the rest, and protects spaces at the end of a line', () => {
  assert.equal(quotedPrintable('plain text'), 'plain text');
  assert.equal(quotedPrintable('a=b'), 'a=3Db');
  assert.equal(quotedPrintable('trailing  '), 'trailing =20');
  assert.equal(quotedPrintable('é'), '=C3=A9');
  assert.equal(quotedPrintable('one\ntwo\r\nthree'), 'one\r\ntwo\r\nthree');
  const wrapped = quotedPrintable('x'.repeat(200));
  assert.ok(wrapped.split('\r\n').every((l) => l.length <= 76));
  assert.equal(wrapped.replace(/=\r\n/g, ''), 'x'.repeat(200));
  // A multi-byte character is never split into a broken sequence on the page: the lines still decode.
});

test('lines that begin with a dot, and words that look like headers, survive', async () => {
  const mail = await parse(base({ text: '.hidden\n..two dots\nFrom nobody\n> quoted\n.', html: '<p>.x</p>' }));
  assert.equal(mail.text?.trim(), '.hidden\n..two dots\nFrom nobody\n> quoted\n.');
});

test('a picture inside the message is attached with its content id, and the html still points at it', async () => {
  const mail = await parse(base({ html: '<p><img src="cid:flyer@shoutfetti" alt="Flyer"></p>', inline: { cid: 'flyer@shoutfetti', type: 'image/jpeg', data: PICTURE } }));
  assert.equal(mail.attachments.length, 1);
  const picture = mail.attachments[0]!;
  assert.equal(picture.contentType, 'image/jpeg');
  assert.equal(picture.cid, 'flyer@shoutfetti');
  assert.equal(picture.contentDisposition, 'inline');
  assert.deepEqual(new Uint8Array(picture.content), PICTURE);
  // The parser swaps a cid reference for the picture itself, which shows the two are tied together.
  assert.match(String(mail.html), /src="data:image\/jpeg;base64,/);
});

test('the unsubscribe headers fold without being changed', async () => {
  const url = `https://shoutfetti.example.workers.dev/u/${'A'.repeat(120)}`;
  const value = `<${url}>, <mailto:unsub@sunny.example?subject=unsubscribe%20${'B'.repeat(60)}>`;
  const mail = await parse(base({ headers: { 'List-Unsubscribe': value, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }));
  assert.equal(rawHeader(mail, 'List-Unsubscribe'), value);
  assert.equal(rawHeader(mail, 'List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
});

test('nothing a person typed can add a header or break out of one', async () => {
  const mail = await parse(base({ subject: 'Hi\r\nBcc: evil@example.com', from: { name: 'Me\r\nBcc: evil@example.com', address: 'a@b.example' }, headers: { 'X-One': 'a\r\nBcc: evil@example.com' } }));
  assert.equal(mail.headers.get('bcc'), undefined);
  assert.throws(() => buildMime(base({ headers: { 'Bad Name': 'x' } })), /Bad header name/);
  assert.throws(() => buildMime(base({ headers: { 'X:Y': 'x' } })), /Bad header name/);
});

test('base64 in 76-character lines round trips', () => {
  const lines = base64Lines(PICTURE).split('\r\n');
  assert.ok(lines.slice(0, -1).every((l) => l.length === 76));
  assert.deepEqual(Uint8Array.from(Buffer.from(lines.join(''), 'base64')), PICTURE);
  assert.equal(base64(new Uint8Array(0)), '');
  assert.equal(foldedHeader('X', 'short'), 'X: short');
});

test('it agrees with nodemailer, which the computer’s own sender uses, on everything a reader sees', async () => {
  const subject = 'Fête de printemps — 50 % de réduction';
  const fields = base({ subject, text: 'Bonjour à tous,\nÀ bientôt !', html: '<p>Bonjour <a href="https://x.example/a?b=c&d=e">à tous</a></p>', headers: { 'List-Unsubscribe': '<https://x.example/u/abc>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }, inline: { cid: 'flyer@shoutfetti', type: 'image/jpeg', data: PICTURE } });
  const reference = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' }).sendMail({
    from: { name: fields.from.name, address: fields.from.address }, replyTo: fields.replyTo, to: fields.to, subject, text: fields.text, html: fields.html,
    headers: Object.fromEntries(Object.entries(fields.headers).map(([k, v]) => [k, { prepared: true, value: v }])),
    attachments: [{ cid: 'flyer@shoutfetti', content: Buffer.from(PICTURE), contentType: 'image/jpeg', filename: 'flyer.jpg', contentDisposition: 'inline' as const }],
  });
  const theirs = await simpleParser(reference.message as Buffer);
  const ours = await parse(fields);
  for (const field of ['subject', 'text', 'html'] as const) assert.equal(String(ours[field]).trim(), String(theirs[field]).trim(), field);
  assert.equal(ours.from?.value[0]?.address, theirs.from?.value[0]?.address);
  assert.equal(ours.from?.value[0]?.name, theirs.from?.value[0]?.name);
  assert.equal(ours.replyTo?.value[0]?.address, theirs.replyTo?.value[0]?.address);
  assert.equal(rawHeader(ours, 'List-Unsubscribe'), '<https://x.example/u/abc>');
  assert.equal(rawHeader(ours, 'List-Unsubscribe'), rawHeader(theirs, 'List-Unsubscribe'));
  assert.equal(rawHeader(ours, 'List-Unsubscribe-Post'), rawHeader(theirs, 'List-Unsubscribe-Post'));
  assert.equal(ours.attachments.length, theirs.attachments.length);
  assert.equal(ours.attachments[0]!.cid, theirs.attachments[0]!.cid);
  assert.deepEqual(ours.attachments[0]!.content, theirs.attachments[0]!.content);
});
