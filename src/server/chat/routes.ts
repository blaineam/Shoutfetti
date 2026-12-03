// What a website visitor's browser may do with the chat. No sign-in: the public key says which website it is, the website's
// address (checked against the list the owner made) says the request came from it, and the secret handed out when a
// conversation starts says which conversation is theirs. Everything is limited in size and rate.
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { isLanguage, type Language, msg } from '../../shared/i18n/core.ts';
import { transaction, type DB } from '../db.ts';
import { emailWording } from '../texting/public.ts';
import type { EmailContext } from '../email/context.ts';
import { requestEmailOptIn } from '../email/signup.ts';
import { trUi } from '../i18n.ts';
import { normalizeEmail, UserError } from '../normalize.ts';
import { getSettings, languageFor } from '../settings.ts';
import { visitorLanguage } from '../public-page.ts';
import {
  type ChatSite, isOnline, listSites, messagesAfter, originAllowed, ownConversation, siteByKey, startConversation, visitorSays, waitForChange,
  changeVersion,
} from './chat.ts';
import { widgetScript } from './widget.ts';

const MAX_BODY = 16 * 1024;
const MAX_WAIT_SECONDS = 25;
const MAX_WAITING = 300;

/** At most `limit` in a window for each key. */
export function limiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const cutoff = Date.now() - windowMs;
    if (hits.size > 5000) hits.clear();
    const recent = (hits.get(key) ?? []).filter((t) => t > cutoff);
    recent.push(Date.now());
    hits.set(key, recent);
    if (recent.length > limit) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
  };
}

/** The page's own address, as the browser says it. A request the Cloudflare Worker kept while the computer was off says it separately. */
const visitorOrigin = (c: Context) => c.req.header('x-visitor-origin') ?? c.req.header('origin') ?? '';

export function chatRoutes(db: DB, emailCtx: EmailContext, clientOf: (c: Context) => string): Hono {
  const app = new Hono();
  const small = bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: msg('That message is too long.') }, 413) });
  const slow = limiter(20, 60_000);
  const quick = limiter(60, 60_000);
  const polls = limiter(120, 60_000);
  let waiting = 0;

  const language = (c: Context, given?: unknown): Language => {
    if (isLanguage(given)) return given;
    return visitorLanguage(c, languageFor(db));
  };

  app.onError((error, c) => {
    if (error instanceof UserError) {
      return c.json({ error: trUi(language(c, c.req.query('lang')), error.message) }, error.status as ContentfulStatusCode);
    }
    if (error instanceof SyntaxError) return c.json({ error: trUi(language(c), msg('The request was not valid JSON.')) }, 400);
    console.error(error.stack);
    return c.json({ error: trUi(language(c), msg('Something went wrong on the server.')) }, 500);
  });

  // A page may read the answers only if some website listed it. Which website is checked again for each request.
  app.use('/chat/api/*', async (c, next) => {
    const origin = visitorOrigin(c);
    const known = origin && listSites(db).some((s) => s.enabled && originAllowed(s.origins, origin));
    if (known && c.req.header('origin')) {
      c.header('Access-Control-Allow-Origin', c.req.header('origin')!);
      c.header('Vary', 'Origin');
    }
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    if (c.req.method === 'OPTIONS') {
      c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      c.header('Access-Control-Allow-Headers', 'content-type');
      c.header('Access-Control-Max-Age', '600');
      return c.body(null, 204);
    }
    await next();
  });

  app.get('/chat/widget.js', (c) => {
    c.header('Content-Type', 'text/javascript; charset=utf-8');
    // Short, so a change to the wording or a fix reaches websites within minutes.
    c.header('Cache-Control', 'public, max-age=300');
    c.header('Cross-Origin-Resource-Policy', 'cross-origin');
    return c.body(widgetScript());
  });

  /** The website a request is for, or a refusal that says nothing about which part was wrong. */
  const siteFor = (c: Context, key: unknown): ChatSite => {
    const site = siteByKey(db, key);
    if (!site?.enabled || !originAllowed(site.origins, visitorOrigin(c))) throw new UserError(msg('Chat is not available on this website.'), 403);
    return site;
  };
  const json = async (c: Context): Promise<Record<string, unknown>> => {
    const value = await c.req.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserError(msg('The request was empty.'));
    return value as Record<string, unknown>;
  };

  app.get('/chat/api/config', (c) => {
    quick(clientOf(c));
    const site = siteByKey(db, c.req.query('key'));
    if (!site?.enabled || !originAllowed(site.origins, visitorOrigin(c))) return c.json({ enabled: false });
    return c.json({ enabled: true, online: isOnline(db), business: getSettings(db).businessName, color: site.color, greeting: site.greeting });
  });

  app.post('/chat/api/start', small, async (c) => {
    const ip = clientOf(c);
    slow(ip);
    const input = await json(c);
    const site = siteFor(c, input.key);
    const lang = language(c, input.lang);
    // A robot filled in the hidden box. It is told it worked, and nothing is kept.
    if (typeof input.website === 'string' && input.website.trim()) return c.json({ ok: true });
    const away = input.offline === true || !isOnline(db);
    const made = startConversation(db, { site, ip, name: input.name, email: input.email, message: input.message, page: input.page, language: lang, away }, normalizeEmail);
    // An email address is only turned into a contact by the same two steps as any sign-up: they ask for news, then press the link in the email.
    if (input.news === true && made.email) {
      transaction(db, () => {
        requestEmailOptIn(emailCtx, made.email, { source: `chat: ${site.name}`, language: lang, firstName: made.name.split(' ')[0] ?? '' }, emailWording(db, lang));
      });
    }
    return c.json({ ok: true, id: made.id, secret: made.secret, kind: made.kind });
  });

  app.post('/chat/api/send', small, async (c) => {
    const ip = clientOf(c);
    quick(ip);
    const input = await json(c);
    const site = siteFor(c, input.key);
    const said = visitorSays(db, site, input.id, input.secret, ip, input.message);
    return c.json({ ok: true, id: said.id });
  });

  app.get('/chat/api/poll', async (c) => {
    polls(clientOf(c));
    const site = siteFor(c, c.req.query('key'));
    const id = Number(c.req.query('id'));
    const secret = c.req.query('secret');
    const after = Math.max(0, Number(c.req.query('after')) || 0);
    const seconds = Math.min(MAX_WAIT_SECONDS, Math.max(0, Number(c.req.query('wait')) || 0));
    if (!ownConversation(db, site, id, secret)) throw new UserError(msg('This conversation is no longer open.'), 404);
    const deadline = Date.now() + seconds * 1000;
    if (waiting >= MAX_WAITING) throw new UserError(msg('Chat is busy right now. Please try again later.'), 429);
    waiting++;
    try {
      for (;;) {
        const seen = changeVersion(db);
        const row = ownConversation(db, site, id, secret);
        if (!row) throw new UserError(msg('This conversation is no longer open.'), 404);
        const messages = messagesAfter(db, id, after);
        if (messages.length || Date.now() >= deadline) return c.json({ messages, status: row.status, online: isOnline(db) });
        await waitForChange(db, seen, deadline - Date.now());
      }
    } finally {
      waiting--;
    }
  });

  return app;
}
