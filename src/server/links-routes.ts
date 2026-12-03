// Following a short link. Anyone may; it only ever sends them on to the address it was made for.
import { Hono } from 'hono';
import type { DB } from './db.ts';
import { follow } from './links.ts';

export function linkRoutes(db: DB): Hono {
  const app = new Hono();
  app.on(['GET', 'HEAD'], '/l/:code', (c) => {
    const code = c.req.param('code');
    const url = /^[A-Za-z0-9]{4,12}$/.test(code) ? follow(db, code) : null;
    if (!url) return c.text('Not found', 404);
    // Not kept by anyone along the way, so every click is counted, and the page that sent them is not told.
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Robots-Tag', 'noindex');
    return c.redirect(url, 302);
  });
  return app;
}
