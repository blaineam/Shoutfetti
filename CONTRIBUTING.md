# Come and help

Thanks for looking under the hood of Shoutfetti. Bug reports, ideas, better translations and code are all
welcome, and you don't need to be an expert.

**Found a bug or have an idea?** [Open an issue](https://github.com/blaineam/Shoutfetti/issues). Say what you did,
what you expected and what happened instead. Please leave customers' names and numbers out of it.

**Want to change the code?** By contributing, you agree that your work is licensed under
[AGPL-3.0-or-later](LICENSE), like the rest of the project. Outside contributions also need the
[contributor agreement](CLA.md): tick its box in your pull request. If any part comes from someone else, say so, and
say under which license. The name, icon and artwork are not licensed: see [TRADEMARKS.md](TRADEMARKS.md).

**Found a security problem?** Please don't open a public issue: see
[reporting a problem](SECURITY.md#reporting-a-problem).

Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md). The short version: be kind.

## Set up

Node.js 24 or newer. The server runs TypeScript directly; only the web app is built.

```sh
npm install
npm run build
npm run check
```

`npm run check` runs the type check, unit tests, build, and a browser test that needs Google Chrome.
Tests never contact Twilio, a mail provider or SmartPost: they use the pretend servers in
`scripts/` and made-up 555-01xx numbers.

| Command | Does |
|---|---|
| `npm run typecheck` | TypeScript, no output files |
| `npm test` | Unit and API tests |
| `npm run e2e` | The whole app, then a real first-time setup and the setup guide, in headless Chrome |
| `npm run setup` | The setup command |
| `npm run serve` | The app in this window |
| `npm start` | Installs it in the background on your computer |
| `npm run demo` | A demo data folder |
| `npm run fake-twilio` | The Twilio simulator |
| `npm run fake-email` | The pretend mail server |
| `npm run fake-smartpost` | The pretend SmartPost |
| `npm run i18n` | Rewrites the English phrase lists and shows what each language lacks |
| `npm run screenshots` | Rebuilds the pictures in `docs/images` |

## Where things are

| Path | Contents |
|---|---|
| `src/shared/` | Types and pure logic used by server and web: templates, segments, flyer format |
| `src/server/` | API, database, contacts, bulk actions, flyers, auth, backups |
| `src/server/texting/` | Twilio client, sender, incoming messages, public pages |
| `src/server/email/` | SMTP, sender, mailbox, provider reports, unsubscribe |
| `src/setup/` | What `npm run setup` does; it reaches the computer only through its `System` interface |
| `src/server/social/` | SmartPost client, files, video reading, network rules, publisher |
| `i18n/` | Translations; `src/shared/i18n/` how they work |
| `src/cli/` | The command line |
| `web/src/` | React app |
| `test/` | Tests. `texting.test.ts` is the release gate for sending |
| `scripts/` | Background service, simulator, demo, browser test, screenshots |

## Rules that must hold

1. **Only `texting/sender.ts` calls Twilio to send, and only `email/sender.ts` sends email.** All its checks happen immediately before the
   send, with no `await` between the final check and marking the message as sending.
2. **Never retry a send with an unknown outcome automatically.**
3. **Only the customer's own YES opts them in to texts.** No API, import or command may. Email
   opt-in needs the confirmation button, or the owner's recorded proof.
4. **Opt-outs always win**, whatever order messages arrive in.
5. **Nothing that looks like a placeholder is ever sent.**
6. **No real numbers, messages or secrets** in the code, tests or screenshots.
7. **Only `social/publisher.ts` creates posts**, after an approved plan. Nothing waiting may go
   out after posting is switched off without a new yes.

Change one of these areas and you need a test that **fails without your safeguard**. Try removing
it and run the tests to be sure.

## Wording and translations

Write every visible phrase as a whole sentence inside `t('…', { values })` in the web app,
`msg('…')` for server errors and notes, or `tr(language, '…')` for what customers read. Never build
a sentence from pieces or add English plural endings: other languages order words differently.
Keep STOP, HELP, JOIN and YES as written. Then:

```sh
npm run i18n
npm test
```

The tests fail until all eight other languages have the new phrases with the same placeholders.
`levi.config.mjs` lets Levi fill them (`levi translate`, then check `levi status` and read the
diff). Customer texts must use straight apostrophes.

## Changing the database

Add a new entry to the end of `MIGRATIONS` in `src/server/db.ts`. Never edit an old one. Test the
upgrade with real-looking data, and think about what a restore of an older backup does.

## Interface

Every screen must work in **light and dark**, on a 375-pixel-wide phone, a tablet and a
computer. `SHOUTFETTI_LOOK=1 npm run screenshots` also saves every main screen at three widths in
`test-output/look` to check by eye. Use the color variables
in `web/src/styles.css`. The public pages have their own style in `texting/public.ts`. The browser
test fails on low-contrast text or sideways scrolling. Write button labels and errors in plain
language: the main user is not technical.

Update the docs in the same change. `npm test` checks links, scripts and command names in them.
