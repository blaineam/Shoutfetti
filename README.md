<p align="center">
  <a href="https://wemiller.com/tools/shoutfetti/"><img src="docs/readme/icon.png" width="128" height="128" alt="Shoutfetti's icon, a megaphone throwing confetti"></a>
</p>

<h1 align="center">Shoutfetti</h1>

<p align="center"><b>Shout about your little business. Politely.</b></p>

<p align="center">
  <a href="https://github.com/blaineam/Shoutfetti/releases/latest"><img src="docs/readme/download.png" height="44" alt="Download Shoutfetti"></a>&nbsp;
  <a href="https://wemiller.com/tools/shoutfetti/"><img src="docs/readme/website.png" height="44" alt="See more on the website"></a>
</p>

<p align="center">
  <img src="docs/readme/hero.webp" width="100%" alt="Three Shoutfetti screens: a party flyer covered in confetti, a calendar of planned posts, and a text message that greets each person by name">
</p>

You run a small business. That makes you the owner, the receptionist, the person who finds the stapler, and the whole marketing department.

Shoutfetti gives that last job a desk of its own. Write the texts, send the emails, make the flyer and plan the week's posts in one place, on your own computer.

## What's in the confetti cannon

- **Texts that sound like you.** Greet everyone by first name, and say what to use when you don't have one. Nobody gets a "Hi {name}".
- **Flyers in an afternoon.** Start from one of more than fifty designs, add your words and photos, and make matching sizes for posts, stories and print.
- **One calendar.** Texts, emails and social posts sit side by side, so you can see the week before it happens.
- **Only people who said yes.** Customers join with a web form, a QR code or a text, and STOP works at once. Shoutfetti keeps the record, but it isn't legal advice: [read the rules first](docs/COMPLIANCE.md).
- **Nothing goes out by surprise.** Everything is off until you switch it on. You see a preview and confirm it, and texts go out only during the hours you allow.
- **Nine languages.** The app, the pages your customers see and the flyers all speak them.

[Everything Shoutfetti does](docs/FEATURES.md) has the full list, and says which networks have been tried with real accounts and which are still beta.

## Free, mostly

Shoutfetti is free and runs on your own computer. The services you connect to it, such as Twilio for texts or Amazon for email, charge their own rates. You can also text from your own iPhone. [What it costs](https://wemiller.com/tools/shoutfetti/pricing/) goes through it line by line.

## Get it

[Download the newest release](https://github.com/blaineam/Shoutfetti/releases/latest), open it and make a passkey. It runs on Macs with Apple silicon, on 64-bit Windows and on Linux. The installers aren't signed yet, so your computer will warn you the first time. [The desktop guide](docs/DESKTOP.md) shows what to press.

New to all this? [Start here](docs/guide/01-start-here.md). Got a server or a NAS that never sleeps? [Put it there](docs/SERVER.md). For everything else, there's [the library](docs/README.md).

## Build it yourself

You need [Node.js](https://nodejs.org) 24 or newer.

```sh
git clone https://github.com/blaineam/Shoutfetti.git
cd Shoutfetti
npm install
npm run build
npm run demo
```

The last line fills a folder with made-up people and prints the command that starts the app with them. Practice on them first. They never complain.

## Throw some confetti

Bugs, ideas and pull requests are all welcome. [Open an issue](https://github.com/blaineam/Shoutfetti/issues), or read [how to contribute](CONTRIBUTING.md) first. We keep things friendly here, and the [code of conduct](CODE_OF_CONDUCT.md) says how. For a security problem, please use **Report a vulnerability** on the Security tab.

## License

Shoutfetti's code is free software under the [GNU AGPL, version 3 or later](LICENSE). Read it, learn from it, change it and share it, as long as you pass the same freedoms on.

The name, icon and artwork stay with Shoutfetti, and [TRADEMARKS.md](TRADEMARKS.md) explains what that means for a fork. The bundled fonts come from [Fontsource](https://fontsource.org) under the SIL Open Font License.

<p align="center"><sub>Made by <a href="https://wemiller.com">Blaine Miller</a>, along with <a href="https://wemiller.com/apps/">a whole family of apps</a>.</sub></p>
