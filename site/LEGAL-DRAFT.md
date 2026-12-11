# Terms and Privacy Notice: draft notes (not shown to visitors)

`site/src/legal/terms.en.json` and `privacy.en.json` are **drafts written from what is built**, for the owner or a lawyer to review before launch. They are English only on purpose: translating text that may still change would be wasted work, and a legal text should be translated from an approved original. Footers in all nine languages link to the English `/terms/` and `/privacy/`.

## Placeholders (fill in `legal` in `site/src/hosted.json`, then `npm run site:build`)

Until set, each shows on the page as a dashed "[to be set: ...]" and `npm run site:build` lists it.

- `operatorName`: "Blaine Miller" (the owner confirmed this is their exact legal name).
- `contactEmail`: the operator's contact address (also the address for privacy requests).
- `governingLaw`: governing law and courts (terms section 14).
- `effectiveDate`: "last updated" date.
- `hostingLocation`: where the service runs (privacy section 11).

## Statements that describe intent or design, not built behaviour (confirm each)

- Terms 8: "Before anything costs money you will be shown the price and asked to agree." No billing code exists; this is the promise the owner must be willing to keep.
- Terms 10: "If a paid plan ever lapses, we intend to pause the workspace rather than delete it" (from `MANAGED-BILLING.md`, design only).
- Terms 13 / Privacy 13: notice of changes by email or banner.
- Terms 9 / Privacy 8: "we keep no backup copies of your workspace" (control plane, 2026-12-11). The owner must confirm no NAS-wide backup or snapshot includes the hosted data folder; if one does, its retention applies and the text must say so.
- Privacy 7: logs are "short-lived, size-capped" (3 files of 1 MB per service, discarded when the container is replaced) and hold no content, email addresses or visitor IP addresses, per the control-plane session. Do not promise a number of days.
- Terms 12: liability capped at fees paid in the prior 12 months. A standard, modest wording; a lawyer should confirm it for the owner's jurisdiction.
- Privacy 6: sign-in email is sent through "an email provider we choose"; Cloudflare is named because the service runs behind it. Name the actual mail provider when one is chosen.
- Privacy 8: "your email address is scrubbed" and "queued posts are destroyed" match `MANAGED-CONTROLPLANE.md` (lifecycle: Delete). The operator-action record's retention is not stated.
- Privacy 5: one sign-in cookie, no analytics. True of this site and the control-plane pages as built; re-check if anything is added.

## Deliberately not claimed

No "we do not log" statement (the control-plane docs list "logs we write" as outside the protection); no end-to-end, zero-knowledge or compromised-operator protection; no compliance badges; no price; no promise that scheduled posts send while you are away (the send-queue binding is not built, but the privacy notice states plainly how the queue works).

## Facts the text is checked against

`docs/MANAGED.md` (protects / does not protect, send queue), `docs/MANAGED-CONTROLPLANE.md` (lifecycle, sign-up, trial), `docs/MANAGED-TEXTING-POLICY.md`, `docs/MANAGED-BILLING.md`, all on the `controlplane` branch at the time of writing.
