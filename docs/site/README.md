# The Shoutfetti website pages

These pages (landing, features, pricing and FAQ) are served at https://wemiller.com/tools/shoutfetti/ and are
copied from here by the `mirror-app-docs.yml` workflow in the portfolio repository (`blaineam/blaineam.github.io`).
The guide at `/tools/shoutfetti/docs/` is built from `docs/guide/` with `npm run docs -- --base
https://wemiller.com/tools/shoutfetti/docs/`. Edit here, never in the portfolio.

- `*/index.html`, `index.html`: the pages. They load the portfolio's shared sheets (`/apps/app-showcase.css`,
  `/apps/_shared/depth.css`, `/tools/_shared/tools.css`) and its `/i18n/i18n.js`, so they preview only inside the
  portfolio checkout. `assets/shoutfetti.css` re-tones them to Shoutfetti's purple.
- `i18n/tools.shoutfetti*.<lang>.json`: the nine-language dictionaries (the workflow copies them into the
  portfolio's `i18n/`). Keys come from the portfolio's `scripts/i18n-tag.py`, which also tags the HTML.
- `assets/screens/*.webp`: demo screenshots (made-up data only) converted from `docs/images/`. WebP, never AVIF.

Never put "sign" in an image's file name here (`signup-*`, `signin-*`): wemiller.com's Cloudflare answers any URL containing it
with a bot challenge, so the picture shows as broken. The sign-up screenshots are named `join-*` for that reason.
