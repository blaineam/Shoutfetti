# Shoutfetti hosted edition: messaging

Status: draft for owner sign-off (2026-12-11). Nothing here is published. The pages built from it are in `site/dist/`
(source: `site/src/`). Facts come from [MANAGED.md](../MANAGED.md), [MANAGED-CREDENTIALS.md](../MANAGED-CREDENTIALS.md),
[MANAGED-TEXTING-POLICY.md](../MANAGED-TEXTING-POLICY.md), [MANAGED-BILLING.md](../MANAGED-BILLING.md) and the README. When one of those changes, change this.

## Who it is for

Small organisations, churches, clubs, small businesses and individuals who have people to reach and no wish to run six tools or a server.
They post to a few social networks, send the occasional email, keep a list of who said yes, and make flyers. They are not developers.
They may be volunteers, so "one calm place" and "no pile of tools" matter more than feature counts.

Not for: anyone who needs texting at launch, sellers for a direct-sales or multi-level-marketing company who need to text (the carriers
have not answered that question), or anyone who needs a compliance certification (we hold none).

## The one sentence

> Shoutfetti is one calm place to plan social posts, send email, keep your contacts and their consent, and make flyers. We run it for you.
> You bring your own accounts, so your audience and your keys stay yours.

Short form for a title or a listing: **Reach your people, without a pile of tools.**

## The honest differentiators (say these)

1. **Free to self-host, forever, under the AGPL.** The hosted edition charges for running it, not for the software. You can move between the two.
2. **Bring your own accounts.** Your email service and your developer app for each network. You own the audience and the credentials; sending cost and each network's rules stay between you and them. This is also why we can promise no surprise per-message bill from us.
3. **Locked with a passphrase only you hold** (wording from the control-plane session, MANAGED.md at fb5f8b8). Your workspace is encrypted with a key that only your passphrase or passkey unlocks; the service stores no key that opens it. While it is locked we cannot open it: no admin read, no export, no "log in as". Stolen disks and backups are sealed; delete removes keys, files and queued posts. **Always give the exceptions in the same breath:** scheduled posts are held (post plus posting token) until sent; someone with root on the host could capture keys while you are unlocked or serve modified app code; account, usage, IP and queue times are visible; not end-to-end. A lost passphrase **and** recovery key means the data is gone for good: say it as the cost of the design. Do not say scheduled posts send while you are away until the send-queue binding to the networks ships (today they go out only while unlocked).
4. **Texting runs on your own phone or your own carrier account** (owner decision 2026-12-11). We never send a text and have no carrier of our own; you use Shortcuts on your phone or your own Twilio or Telnyx account, so registration, cost and responsibility are yours. Only people who opted in; not for direct-sales or multi-level-marketing sellers; we can switch it off for a workspace.
5. **Consent first.** Only the person can opt in; STOP and unsubscribe work at once; every consent change is kept as history.
6. **Leave with your data.** Export as one passphrase-sealed file, restore on your own copy. Deleting destroys the keys first. A workspace that stops paying is paused, not deleted.
7. **Local-first heritage.** The product began as an app on your own computer. The hosted edition is the same code, not a different product. (Do not imply the hosted edition keeps data on your device.)
8. **Nine languages** in the app and these pages (en de es fr it ja ko pt-BR zh-Hans). Machine-translated, not yet read by native speakers; say so if asked.
9. **One person.** Made and kept up by one person alongside 24+ other apps. Say it plainly; it is a reason for modest promises, not an apology.

## What NOT to claim

| Do not say | Why | Say instead |
| --- | --- | --- |
| Any price, discount, "from $X", "free trial", "free tier" | No prices are confirmed. There is no free managed tier (self-hosting is the free option). | "Price to be confirmed" until the owner fills in `hosted.json`. |
| "Approved by Meta / Google / TikTok", "official partner", "verified app" | Owner reports Meta access is Live, but dashboard-level Advanced access per permission is unconfirmed. YouTube audit status is inferred. Customers use their own developer apps anyway. | "You connect each network with a developer app of your own. Each network has its own rules; Google keeps YouTube videos private until it reviews your app." |
| SOC 2, ISO 27001, HIPAA, GDPR-compliant, "bank-grade", "military-grade", "unhackable", any badge | We hold none. | "We hold no security or compliance certifications and do not claim any." |
| "End-to-end encrypted", "zero-knowledge", "we can never read your data", protection from a compromised operator, "scheduled posts stay locked", "posts send while you are away" | Root on the host could capture keys while unlocked or serve modified code; scheduled posts are held with their token; the send-queue binding is not built. | The "encrypted at rest" FAQ answer, both halves. |
| Uptime or support promises: "99.9%", "24/7", "response within a day" | No SLA exists; support is one person. | "A guide and GitHub issues. No phone line and no guaranteed response time." |
| "We text your customers for you" | The service never sends texts. | Say texting runs from your own phone or carrier account. |
| "TikTok, Bluesky, LinkedIn, Pinterest, Threads work" without qualification | Beta: built from documentation and a pretend server, not tried on a real account. | Call them beta, every time. |
| "Works on iPhone and Android" | The companion apps are built but not released or submitted. | "In progress, not released." |
| Competitor names, price comparisons, "cheaper than X" | Prices unknown; the site rule is no product names in comparisons. | Compare only with self-hosting. |
| "Legal", "compliant texting", "TCPA-safe" | Not legal advice; the MLM question is open. | "Not legal advice." |
| Pancake photos in any image (Haven rule, applied portfolio-wide); yellow, gold or amber anywhere | Owner rules. | Cool purples and neutrals; check images by eye. |

## Required on every paid surface

The optional-support note, in all nine languages, on the pricing page, the landing page closing, the FAQ ("Is paying really optional?"),
any checkout, paywall, invoice email and store listing. Use the existing text, never new wording per page:

> Membership is completely optional. Shoutfetti is one of more than 24 apps maintained by one person in his spare time, and they don't
> earn enough to live on. Your support funds new features and the fixes each new device and software update requires. If you find
> Shoutfetti useful, it is appreciated, and the free app stays free either way. Running your own Shoutfetti server stays free too.

(It is copied from `Shoutfetti-Apple/.../SupportNote.swift`; the test `test/hosted-site.test.ts` fails if the site's copy drifts from it.)
Plus the one hosted-specific line: **you can leave at any time and take your data with you, or move it to your own copy.**

## Voice

Plain, warm, short sentences. Say what it does, then what it does not. No hype words ("revolutionary", "supercharge", "effortless"), no
exclamation marks, no fear-selling about competitors. Admit limits in the same breath as strengths; the owner's pages already do ("it
is not legal advice", "tried by the maker, not yet by a native speaker"). Needs the owner's sign-off.

## Words

Use: workspace, your people, your accounts, hosted edition, self-hosted. Avoid: "platform", "solution", "leverage", "AI-powered" (nothing
here is), "all-in-one" (it is not a CRM or a store), "audience growth".

## Open claims to verify before launch

- Re-read `docs/MANAGED.md` on the control-plane branch at launch: the send-queue binding to the networks, and what the operator can see, decide how the security copy reads. Revisit the claims test with it.
- Whether "paused, not deleted" and "export any time" are implemented (billing and sign-up are design only today).
- Terms, privacy page and abuse handling for open sign-up (the pages link to the portfolio's generic ones).
- Which networks are listed as tried: Facebook, Instagram, X, YouTube and SmartPost per the README (2026-12-11). Re-read it at launch.
