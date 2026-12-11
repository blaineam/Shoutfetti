# Hosted-edition site: source

- `hosted.json`: **the one file the owner edits.** `signupPath` / `signinPath` (every Join / Sign in link; the control plane serves them), `pricesConfirmed`, and each plan's `priceCents`. The `trial` plan is what a new workspace gets today (no price, no card). The `hosted` plan shows "Price to be confirmed" and no amount until `pricesConfirmed` is true and it has a `priceCents` (whole cents); `true` with a missing price fails the build. `legalBase` is where the privacy, terms and support links point.
- `strings/<lang>.json`: all visible text in en de es fr it ja ko pt-BR zh-Hans. `note.support` must stay identical to `SupportNote.swift`.
- Build: `npm run site:build` writes the self-contained folder `dist/site/` (gitignored). `npm test` fails on a missing key, a price shown without confirmation, an asset that is not bundled, an external fetch, or a forbidden claim.
- Route contract with the control plane: [../ROUTES.md](../ROUTES.md).
- Nothing here is under `docs/site/`, so the portfolio mirror never sees it.
