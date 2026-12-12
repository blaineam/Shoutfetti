# Store listing copy: Shoutfetti companion apps

Status: draft, English only, nothing submitted (owner holds submissions until previewed and approved). The apps are clients of a Shoutfetti
server (see `Apps/Shoutfetti-Apple/docs/DESIGN.md` and `Shoutfetti-Android/docs/DESIGN.md`); prices, product ids and the membership split are
still proposals there. Rules applied: no other platform is named in an Apple listing and none in the Google listing (owner rule for
App Store Connect copy), the optional-support note is in both, no prices, no certifications, no approval claims, texting stated as running from the customer's own phone or carrier account, never ours.
Localise into the nine languages with the same strings machine as the site before submitting (`rocket meta --locale all`; the English
copy alone only updates en-US).

Open questions for the owner, before anything is filed:
1. **Review risk.** A client that is useless without a server the reviewer does not have needs a demo server and credentials in the review notes. Provide a read-only demo workspace on the owner's instance.
2. **Selling hosted inside the app.** Hosted billing is on the web only (Stripe). Apple and Google each have rules about linking out to pay; check both before the listing or any screen links to the web price. Prices are the same on the web and in the stores (Starter $6.99/$74.99, Pooled social $14.99/$159.99), but this copy still never mentions a hosted price or a web checkout. Membership (native extras) is the in-app purchase.
3. The "hosted workspace, when it opens" wording must be removed from both listings if hosted is not open on the day of submission.

## App Store Connect (iPhone, iPad, Mac)

Name (10/30): Shoutfetti
Subtitle (23/30): Posts, email and flyers
Promotional text (129/170): Plan posts, send email and keep your contacts' consent from your phone. Connect your own Shoutfetti server, free and open source.
Keywords (99/100): marketing,social,posts,email,flyers,contacts,consent,newsletter,calendar,small business,church,club
Category: Business (secondary: Productivity). Age rating: answer per the owner's decisions (Dating No, Location No); user-generated content: none.
Support URL: the portfolio support page. Privacy URL: the portfolio privacy page (per the owner's rule). Marketing URL: the hosted landing page once approved.

Description (1904/4000):

```
Shoutfetti is a calm marketing desk for people with an audience to reach and no wish to learn six tools. This app is the companion for iPhone, iPad and Mac: it connects to your Shoutfetti workspace and lets you check on your messages and runs, and pause, resume or cancel them, wherever you are.

YOU NEED A SHOUTFETTI WORKSPACE
The app does not work alone. It connects to a Shoutfetti server you run yourself (free, open source under the AGPL) or, when it opens, to a hosted workspace. Without one, the app has nothing to show.

WHAT YOU CAN DO
- See what is coming up: scheduled messages, runs and their progress.
- Pause, resume or cancel a run.
- Connect to your own server by address, with a token you create on the server and keep in the Keychain.
- Members get more: a native composer, a calendar view, a photo picker, a share extension, several servers and background alerts.

YOUR ACCOUNTS, YOUR AUDIENCE
Shoutfetti uses your own email service and your own social accounts, so your audience and your keys stay yours. People join from a sign-up page and confirm for themselves, unsubscribe works at once, and every consent change is kept as history. Texting never goes through us: it runs from your own phone or your own carrier account, only to people who opted in, and not for direct-sales sellers.

PRIVACY
No tracking. The app holds an address, a token and a cache. Everything else stays on the server you chose.

AN HONEST NOTE
Membership is completely optional. Shoutfetti is one of more than 24 apps maintained by one person in his spare time, and they don't earn enough to live on. Your support funds new features and the fixes each new device and software update requires. If you find Shoutfetti useful, it is appreciated, and the free app stays free either way. Running your own Shoutfetti server stays free too.

Nine languages: English, German, Spanish, French, Italian, Japanese, Korean, Brazilian Portuguese and Simplified Chinese.
```

What's New (first version): `Hello. Connect your own Shoutfetti server, see what is coming up, and pause, resume or cancel a run.`

Review notes: say the app needs a server; give the demo server address and a read-only token; say the service never sends texts (customers use their own phone or carrier account); say hosted billing is not sold in the app.

## Google Play (Android)

Title (10/30): Shoutfetti
Short description (75/80): Posts, email and flyers for your people. Connect your Shoutfetti workspace.
Category: Business. Content rating: complete the questionnaire (no user-generated content, no ads).
Data safety: no data collected by us; the app stores an address, a token and a cache on the device. Confirm against the build before answering.

Full description (1645/4000):

```
Shoutfetti is a calm marketing desk for people with an audience to reach and no wish to learn six tools. This app is the Android companion: it connects to your Shoutfetti workspace so you can check on your messages and runs, and pause, resume or cancel them, wherever you are.

YOU NEED A SHOUTFETTI WORKSPACE
The app does not work alone. It connects to a Shoutfetti server you run yourself (free, open source under the AGPL) or, when it opens, to a hosted workspace.

WHAT YOU CAN DO
- See what is coming up: scheduled messages, runs and their progress.
- Pause, resume or cancel a run.
- Connect to your own server by address, with a token you create on the server.

YOUR ACCOUNTS, YOUR AUDIENCE
Shoutfetti uses your own email service and your own social accounts. People join from a sign-up page and confirm for themselves, unsubscribe works at once, and every consent change is kept as history. Texting never goes through us: it runs from your own phone or your own carrier account, only to people who opted in, and not for direct-sales sellers.

PRIVACY
No tracking. The app holds an address, a token and a cache. Everything else stays on the server you chose.

AN HONEST NOTE
Membership is completely optional. Shoutfetti is one of more than 24 apps maintained by one person in his spare time, and they don't earn enough to live on. Your support funds new features and the fixes each new device and software update requires. If you find Shoutfetti useful, it is appreciated, and the free app stays free either way. Running your own Shoutfetti server stays free too.

Nine languages: English, German, Spanish, French, Italian, Japanese, Korean, Brazilian Portuguese and Simplified Chinese.
```

## Screenshots needed (not captured; see the launch plan)

Five per platform, in the nine languages, made-up data only: Home/runs list, a run's detail with pause and cancel, connect-to-server, the calendar view (member), the paywall with the optional note. No pancakes; cool purples; no yellow.
