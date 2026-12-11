# Route contract: marketing site served by the control plane

Build: `npm run site:build` (Node 24, no dependencies) writes `site/dist/`. Self-contained: no CDN, no external fetch, no inline script or style. One small same-origin script (`/assets/site.js`) adds the FAQ open/close and the phone menu; every page reads fine without it.

The control plane serves, GET and HEAD only, for a request on its own address with no customer session (a signed-in customer's `/` keeps going to their workspace):

| Path | File |
| --- | --- |
| `/`, `/features/`, `/pricing/`, `/faq/` | `dist/index.html`, `dist/<page>/index.html` (English) |
| `/<lang>/`, `/<lang>/features/`, `/<lang>/pricing/`, `/<lang>/faq/` for `de es fr it ja ko pt-BR zh-Hans` | `dist/<lang>/...` |
| `/assets/*` | `dist/assets/*` (css, js, icon, share picture, screenshots; safe to cache a day) |
| `/robots.txt`, `/sitemap.xml` | the same names in `dist/` |

A trailing-slash path serves its `index.html`; the no-slash form redirects to it. Serve from a fixed map built at start (no path traversal).

Reserved for the control plane, linked from every page, never served from `dist/`: `/join` (sign-up, every Join button) and `/signin` (sign-in). `/cp/*` is unchanged and is disallowed in `robots.txt`.

Billing later: only `site/src/hosted.json` changes (price, `pricesConfirmed`); `/join` stays the entry point.
