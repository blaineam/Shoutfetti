# Hosted-edition pages: source

- `hosted.json`: **the one file the owner edits at launch**: `signupUrl` (empty means the button says "Sign-up is not open yet"), `pricesConfirmed` and each plan's `priceCents`. With prices unconfirmed the pricing page shows a clearly marked "Price to be confirmed" and no amount; `pricesConfirmed: true` with a missing price fails the build.
- `strings/<lang>.json`: all visible text in en de es fr it ja ko pt-BR zh-Hans. `note.support` is the portfolio's optional-support note; keep it identical to `SupportNote.swift`.
- Build: `npm run site:hosted` (writes `docs/site/hosted/`, English at the root and each other language in its own folder; plain HTML, no script needed to read it). `npm test` fails on a missing key, a stale build, a price shown without confirmation, or a forbidden claim.
- The pages load the portfolio's shared sheets, like the other Shoutfetti pages, so they preview only inside the portfolio checkout. They are NOT published: merging this branch may publish them through the portfolio mirror workflow.
