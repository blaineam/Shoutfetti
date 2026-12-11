// The three requests the Shoutfetti shortcut on the owner's iPhone makes. Each carries the phone's key.
// Nothing here is reachable without it, and a wrong key gets the same answer however it is wrong.
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { msg } from '../../shared/i18n/core.ts';
import { tr } from '../i18n.ts';
import { escape, page } from '../public-page.ts';
import { languageFor } from '../settings.ts';
import { applyReports, HANDOUT_MAX, hearReply, markSeen, validKey } from './phone.ts';
import type { TextingContext } from './sender.ts';
import { fetchPublic } from './public-media.ts';

export function phoneRoutes(ctx: TextingContext): Hono {
  const app = new Hono();
  const small = bodyLimit({ maxSize: 64 * 1024 });
  const hits: number[] = [];

  // A phone asks a few times a minute at most. Anything faster is a mistake or an attack.
  const limited = (): boolean => {
    const now = ctx.clock();
    while (hits.length && hits[0]! < now - 60_000) hits.shift();
    hits.push(now);
    return hits.length > 120;
  };
  const unauthorized = (c: { text: (t: string, s: 401) => Response }) => c.text('Not accepted', 401);
  const keyOf = (header: string | undefined) => header?.match(/^Bearer (\S+)$/)?.[1] ?? '';
  const json = async (c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> => {
    try {
      const value = await c.req.json();
      return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  app.use('/hooks/phone/*', async (c, next) => {
    if (!ctx.db.policy.texting) return c.text('Not found', 404);
    await next();
  });
  app.post('/hooks/phone/next', small, async (c) => {
    if (limited()) return c.text('Slow down', 429);
    if (!validKey(ctx.db, keyOf(c.req.header('authorization')))) return unauthorized(c);
    markSeen(ctx.db, ctx.clock());
    const input = await json(c);
    const max = Math.min(HANDOUT_MAX, Math.max(1, Math.floor(Number(input.max)) || HANDOUT_MAX));
    const found = await ctx.handOut?.(max, Number(input.v) >= 2) ?? { texts: [], pictures: [], waitSeconds: 5, reason: msg('Texting is not ready.') };
    return c.json(found);
  });

  // The picture for a text, fetched by the phone with its key and attached to the message. A wrong key learns nothing, and a
  // name that does not exist or has expired is the same plain "not found".
  app.get('/hooks/phone/picture/:name', (c) => {
    if (limited()) return c.text('Slow down', 429);
    if (!validKey(ctx.db, keyOf(c.req.header('authorization')))) return unauthorized(c);
    markSeen(ctx.db, ctx.clock());
    const name = c.req.param('name');
    const found = /^[A-Za-z0-9_-]{8,40}\.(jpg|png|gif)$/.test(name) ? fetchPublic(ctx.db, name, ctx.clock()) : null;
    if (!found) return c.text('Not found', 404);
    c.header('Content-Type', found.type);
    c.header('Cache-Control', 'no-store');
    return c.body(found.data as Uint8Array<ArrayBuffer>);
  });

  app.post('/hooks/phone/done', small, async (c) => {
    if (limited()) return c.text('Slow down', 429);
    if (!validKey(ctx.db, keyOf(c.req.header('authorization')))) return unauthorized(c);
    markSeen(ctx.db, ctx.clock());
    const input = await json(c);
    // One report, or a list of them.
    const reports = Array.isArray(input.results) ? input.results : [input];
    return c.json({ applied: applyReports(ctx.db, reports) });
  });

  app.post('/hooks/phone/incoming', small, async (c) => {
    if (limited()) return c.text('Slow down', 429);
    if (!validKey(ctx.db, keyOf(c.req.header('authorization')))) return unauthorized(c);
    markSeen(ctx.db, ctx.clock());
    return c.json({ ok: await hearReply(ctx, await json(c)) });
  });

  // The shortcut file holds no address or key, so anyone may fetch it. It asks for the setup code on import.
  app.get('/shortcut', (c) => {
    const language = languageFor(ctx.db);
    const title = tr(language, 'Get the Shoutfetti shortcut');
    return page(c, language, title, `<p>${escape(tr(language, 'Open this page on your iPhone, tap the button, then Add Shortcut. It asks for the setup code Shoutfetti showed you.'))}</p>`
      + `<p><a class="button" href="/shortcut/Shoutfetti.shortcut">${escape(tr(language, 'Get Shortcut'))}</a></p>`);
  });
  app.get('/shortcut/Shoutfetti.shortcut', (c) => {
    try {
      const file = readFileSync(new URL('../../../assets/Shoutfetti.shortcut', import.meta.url));
      c.header('Content-Type', 'application/octet-stream');
      c.header('Content-Disposition', 'attachment; filename="Shoutfetti.shortcut"');
      c.header('Cache-Control', 'no-cache');
      return c.body(new Uint8Array(file));
    } catch {
      return c.text('Not found', 404);
    }
  });

  return app;
}
