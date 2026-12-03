// The chat widget a website embeds: one script, with every language it speaks inside it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Language, LANGUAGES } from '../../shared/i18n/core.ts';
import { tr } from '../i18n.ts';

const HOLD = { business: '{business}' };

/** What the widget says, in one language. {business} is filled in by the widget, once it knows the name. */
export function widgetWords(language: Language): Record<string, string> {
  return {
    title: tr(language, 'Chat with {business}', HOLD),
    open: tr(language, 'Open chat'),
    close: tr(language, 'Close chat'),
    intro: tr(language, 'Hi! Send {business} a message and the answer will appear here.', HOLD),
    introAway: tr(language, '{business} is away right now. Leave a message and you will get a reply by email.', HOLD),
    name: tr(language, 'Your name (optional)'),
    email: tr(language, 'Your email (optional)'),
    emailRequired: tr(language, 'Your email, so we can reply'),
    message: tr(language, 'Your message'),
    send: tr(language, 'Send'),
    news: tr(language, 'Also email me news and offers from {business}. I can unsubscribe at any time.', HOLD),
    hp: tr(language, 'Leave this empty'),
    thanksAway: tr(language, 'Thank you. Your message was sent, and you will get a reply by email.'),
    failed: tr(language, 'That could not be sent. Check your connection and try again.'),
    youSaid: tr(language, 'You said'),
    theySaid: tr(language, '{business} said', HOLD),
    newMessage: tr(language, 'New message from {business}', HOLD),
    reply: tr(language, 'Reply'),
    newMessageNoName: tr(language, 'New message'),
    ended: tr(language, 'That conversation has ended. You can start a new one below.'),
  };
}

let built: string | null = null;
/** The script, ready to serve. */
export function widgetScript(): string {
  if (built) return built;
  const words = Object.fromEntries(Object.keys(LANGUAGES).map((language) => [language, widgetWords(language as Language)]));
  const source = readFileSync(join(import.meta.dirname, 'widget.js'), 'utf8');
  // The words go in as JSON; "<" is written out so nothing inside can end the script early when it is inlined.
  built = source.replace('/*WORDS*/null', JSON.stringify(words).replace(/</g, '\\u003c'));
  return built;
}
