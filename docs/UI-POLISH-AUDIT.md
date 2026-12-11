# Interface polish audit (2026-12-11)

The owner called the Social accounts and Settings screens convoluted and messy and asked for a pass over the whole signed-in app.
This lists what was found, screen by screen, what was changed and what is still open. **Nothing here was looked at in a browser**:
the checks are structural (see [How it was checked](#how-it-was-checked)), so how it looks is for the owner to judge.

## Screens and findings

| Screen | Found | Done |
|---|---|---|
| **Social > Accounts** | Eleven connection cards stacked at once, each with its own long form and checklist; a SmartPost token form; three more cards (on/off, room limit, auto-fill) between the accounts and the cards; the list of accounts buried in the middle; "Ready / Cannot publish" with no next step; the wording said everything goes through SmartPost | One list grouped by network with a status each (Ready, or Needs attention with what to do); one primary **Connect an account** button that opens a picker (Easiest way / Use your own developer app); each network's steps appear only once chosen, with a 2 or 3 step progress strip; setup help folded; posting on/off in one compact card; room limit, auto-fill, usage and move tools under **Advanced**; the hosted edition says shared posting is not available yet |
| **Settings** | One long page with ten cards in no order; business form mixed customer language with footer and prices; four unrelated buttons in a row under Sign-in; the token form (name, days, four checkboxes) always open; sign out among passkeys; texting and email setup lived under Inbox; no unsaved-change handling | Sections with a left nav (top tabs on phones): Account, Security and keys, Business and messages, Connected accounts, Texting, Email, Data, Plan and billing (hosted only); each with a one-line purpose; save bar with discard and an unsaved-changes guard; token form folded; confirm before revoking a token; restore marked as a danger action |
| **Inbox** | Called "Inbox and setup" with three tabs, two of them settings | Inbox only; setup moved to Settings; old `#/texting/setup` and `#/texting/email` links redirect |
| **Setup guide** | Said social posting only works through SmartPost; "done" needed SmartPost | Wording says SmartPost is the easiest start; done when any account is connected and posting is on |
| **History, Import** | Plain `h1` with inline style, no purpose line | Same page header as the others; History has an empty state |
| **Messages, Short links, Repeating sends, Flyers** | Empty states were a bare grey sentence | Empty state with a title and one line on what it is for |
| **Home** | Fine; already uses empty states | Links to Settings now point at the right section |
| **Contacts, Chat, Labels, Flyer editor, Social composer, Calendar** | Not restructured. Dense but each is one task. Chat settings, Contacts filters and the composer's per-account options are the busiest | Open (below) |
| **Everywhere** | 42px buttons and fields; amber warning color; one-off spacing | 44px buttons, fields, checkboxes and navigation; warnings are orange-red (not yellow); a spacing and type scale in `styles.css`; shared `EmptyState`, `Section`, `Steps`, `SaveBar` and `Loading` in `web/src/ui.tsx`; stray " 2" copies of a page and a test removed |

## Added later the same day

- Hosted: the Meta, Instagram, X, YouTube and Threads developer apps are the service's, so hosted mode never shows an app form (contract from the control plane: `shared` on each network in `GET /api/social`). Self-hosted keeps the forms as the main path rather than hiding them behind an Advanced fold, since there they are the only way to connect.
- Plan and billing: layout and copy for every plan state, against a typed `PlanView` with fixtures; no billing API is called yet.

## Open

- **Billing wiring:** renewal dates, quotas, per-network post allowances, and the change/cancel/resume/payment actions wait for the control plane's billing contract. Until then they are listed as unavailable.

- **"Expires soon" for an account** needs the token's expiry from the server. The accounts list does not have it, so it is not shown; add it to `SocialAccount` first.
- Contacts, Chat, Labels, the flyer editor and the post composer still need the same read-through.
- Home's three small empty states still use the older markup.
- Mobile layout and focus rings were checked in the stylesheet only.
- `scripts/e2e.ts` was edited by hand for the moved buttons and has **not been run** (it needs a browser, which is not allowed on this Mac). Expect to fix a selector or two.

## How it was checked

`test/ui-structure.test.ts` bundles the real screens, draws them to static HTML and checks: section order and hosted-only plan, one current section, no skipped heading levels, one primary action on the accounts list, status and next step on every account, folded Advanced section, the shared pieces, 4.5:1 contrast for every text and background pair in light and dark, no yellow, gold or amber color, 44px targets, visible focus, and the phone rules. Every new phrase is in all nine languages (`test/i18n.test.ts`); the new translations were machine made like the rest and are unreviewed.
