# Desktop app

Shoutfetti for **macOS (Apple silicon)**, **Windows (64-bit)** and **Linux (64-bit Intel/AMD and ARM)**. Download it, open it, log in to your services, and it runs on your
computer. This is the main way to use Shoutfetti. A server, a NAS or Docker is the [advanced instance](INSTALL.md).

## Install

1. Open the [latest release](https://github.com/blaineam/Shoutfetti/releases/latest).
2. **Mac:** download the `.dmg`, open it, drag **Shoutfetti** to **Applications**. **Windows:** download `…_x64-setup.exe` (or the `.msi`) and run it.
   **Linux:** download the `.AppImage` (any distribution: `chmod +x` it and run it), or the `.deb` (Debian, Ubuntu, Mint: `sudo apt install ./Shoutfetti_…_amd64.deb`) or the `.rpm` (Fedora, openSUSE: `sudo dnf install ./Shoutfetti-….rpm`). Pick `amd64`/`x86_64` or `arm64`/`aarch64` to match your computer.
3. Open Shoutfetti. The first time, it asks you to create a passkey (Touch ID, Windows Hello or a security key) and shows recovery codes. Print or save them.
4. The setup guide then walks you through your business, contacts and **logging in to each service**.

The installers are not code-signed (up to and including 1.1.1), so your computer warns you the first time: on a Mac, open System Settings, Privacy & Security and choose Open Anyway; on Windows,
choose More info, then Run anyway; on Linux, `chmod +x` the AppImage. Each download has its checksum in `SHA256SUMS.txt` on the release page.

## Linux

**What it needs.** A desktop with **WebKitGTK 4.1** (`libwebkit2gtk-4.1-0`), GTK 3 and glibc 2.35 or newer (Ubuntu 22.04, Debian 12, Fedora 38 or newer). The `.deb` and `.rpm` pull these in; for the AppImage install them yourself if they are missing:

```sh
sudo apt install libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1 gnome-keyring    # Debian, Ubuntu
sudo dnf install webkit2gtk4.1 gtk3 libappindicator-gtk3 gnome-keyring                     # Fedora
```

- **Tray icon.** It uses AppIndicator. GNOME needs the "AppIndicator and KStatusNotifierItem Support" extension to show it; KDE, Xfce, Cinnamon and MATE show it as is. **With no tray, the app still works**: closing the window minimizes it instead of hiding it, so you can always get back, and the log says no tray was available.
- **Start when I sign in** writes a standard XDG autostart entry (`~/.config/autostart/Shoutfetti.desktop`). Off until you turn it on.
- **Data** is in `~/.local/share/com.wemiller.shoutfetti` (or `$XDG_DATA_HOME`).
- **Passkeys.** WebKitGTK has no WebAuthn, so the app window cannot use a passkey. The sign-in screen makes **Use your web browser for the passkey** the main button: it opens a one-time page in your default browser (Firefox, Chrome, and so on) against the same local server, with the same per-launch protection, you use your passkey there, and the app window is signed in. If your browser has no passkey support either, use a recovery code.
- **Remembered unlock** (optional) uses the Secret Service (GNOME Keyring or KWallet through libsecret). If none is running the app says so and simply asks for the passphrase each time.
- **Awake while a post is due** uses `systemd-inhibit`. Without systemd nothing is held, and a post due while the computer sleeps shows as Missed.
- **One window** (a second launch brings the first forward), and `shoutfetti://` links work through the `.desktop` file (the AppImage registers itself at first run).
- **Updates:** none of the Linux packages update themselves in this version. Download the new release and install it again.

## Moving from a Terminal install

If you ran Shoutfetti the older way (`npm start`, data in `~/.shoutfetti`), **the app takes over by itself the first time it opens**:

1. It switches off the old background service (and its tunnel service) so two copies never post the same thing. If that copy cannot be stopped, the app changes nothing, tells you, and tries again the next time it opens. Quit the old one with `npm run stop`.
2. It copies your data (database, keys, backups, pictures, Cloudflare Worker settings) into the app's own folder. The old folder is left as it was, with a `MOVED-TO-DESKTOP.txt` note. Delete it when you are happy.
3. A passkey belongs to the address it was made for. If your old one was for a real domain, it cannot be used at `localhost`, so you create a new passkey the first time you sign in (everything else stays). A passkey made for `localhost` keeps working.

Your public pages stay wherever they were: on a Cloudflare Worker they carry on, and a tunnel that pointed at the old copy has nothing to reach now. Another data folder is not found by itself: set `SHOUTFETTI_LEGACY_DATA` to it before the first launch.

## What runs on your computer

Shoutfetti starts a small server **on your computer only** (`127.0.0.1`, port **47821**, the next free port if that one is taken) and
shows it in a window. Your data is in your own app-data folder, which **Show my data folder** in Settings or the tray menu opens:

| | Folder |
|---|---|
| Mac | `~/Library/Application Support/com.wemiller.shoutfetti` |
| Windows | `%APPDATA%\com.wemiller.shoutfetti` |
| Linux | `~/.local/share/com.wemiller.shoutfetti` |

Inside: your database and `backup.key`, `backups/`, and `logs/` (`server.log`, `shell.log`, and `crash.log` if the app crashed).
**Keep a copy of `backup.key` away from this computer.** Nothing is sent anywhere for statistics.

**Why a bundled Node and not a single executable.** The server runs TypeScript directly on Node 24's built-in `node:sqlite`, and the
`sharp` image library loads a native file beside its package. Node's single-file bundles cannot carry that file, and rewriting the server
for another runtime would swap the one the Docker image already proves for an untested one. So the app carries the same Node 24
(checked against Node's published checksum when the installer is made), the server's code and its packages. The cost is about 120 MB.
GIF-to-video for Instagram uses `ffmpeg` if it is installed on the computer; without it that one conversion says so.

## Posts when the computer is off

Scheduled posts go out while Shoutfetti is running. Closing the window **does not quit it**: it stays in the menu bar (Mac) or tray
(Windows). Turn on **Start Shoutfetti when I sign in** in Settings (it is off until you choose it).

- From ten minutes before a post is due until five minutes after, Shoutfetti **asks the computer not to sleep on its own**
  (`caffeinate` on a Mac, the execution-state flag on Windows). A closed laptop lid still sleeps, and an app cannot wake a computer
  that is already asleep or off.
- A post that comes due while the computer is **off or asleep** is **not sent late by surprise**: it shows as **Missed**, you get a
  notification when Shoutfetti is running again, and one press moves it to the next open time.
- To send texts and email while the computer is off, use the [Cloudflare Worker](CLOUDFLARE.md). Social posts need this computer on.

## Logging in to your services (sign-in return addresses)

Each network sends you back to Shoutfetti after you approve it, to an address you register in that network's developer settings. The
card for the network shows the exact address to copy. Because Shoutfetti is on your computer, it is `http://localhost:47821/api/social/<network>/callback`
(for X, `http://127.0.0.1:47821/…`). Networks differ in what they accept:

| Network | Register | Notes |
|---|---|---|
| YouTube (Google) | `http://localhost:47821/api/social/youtube/callback` | Google exempts localhost from its https rule. |
| X | `http://127.0.0.1:47821/api/social/x/callback` | X wants `127.0.0.1`, not `localhost`. Shoutfetti uses that form for X in the desktop app. |
| Pinterest | `http://localhost:47821/api/social/pinterest/callback` | |
| Facebook | `http://localhost:47821/api/social/meta/callback` | Works while your Meta app is in **development mode**. When live, use the https relay. |
| Instagram | `http://localhost:47821/api/social/instagram/callback` | Same as Facebook. |
| Threads | https relay | Reported to need https even for localhost. |
| TikTok | https relay | TikTok's web sign-in wants https. |
| LinkedIn | https relay | LinkedIn asks for https. |
| Bluesky | none | It uses an app password, no return address. |

Where the loopback form is not allowed, the **https relay** works. You need a [Cloudflare Worker](CLOUDFLARE.md) (the same one that hosts
your public pages), updated to this version. It has one page, `https://<your-worker>/oauth-relay/47821/api/social/<network>/callback`,
which passes the network's answer to `http://localhost:47821/…` on **the visitor's own computer** and can never send anyone anywhere
else. Then:

1. In Shoutfetti, **Settings, Desktop app, Sign-in return page**, enter `https://<your-worker>/oauth-relay/47821` and save (the server restarts).
2. The cards now show `https://<your-worker>/oauth-relay/47821/api/social/<network>/callback`. Register that.

A custom address such as `shoutfetti://` is accepted by none of these networks for this kind of sign-in, so the app uses the loopback
address or the relay. `shoutfetti://` links still exist, but they only bring the window forward.

> **How well this is checked.** The rules above come from each network's developer documentation, read in December 2026. Google's and
> LinkedIn's pages were read directly. X, Meta and TikTok's pages could not be opened by the tool that checked them, so those rows rest on
> search summaries of the official pages, and **Facebook, Instagram, Threads, TikTok, LinkedIn and Pinterest have not been tried with a real
> account from the desktop app**. If a network refuses an address, use the relay. The full notes are in the repository's task notes.

### Networks that need https

See the relay steps above. The relay's address and port must match the app's (47821 unless that port was busy: the app tells you in Settings).

## Passkey sign-in

Windows (WebView2) can use passkeys in the app window. On a Mac, an app window usually cannot use a passkey for `localhost`, so the
sign-in screen has **Use your web browser for the passkey**: the app opens a one-time page in your default browser, you use your passkey
there, and the app window is signed in. The browser itself is never left signed in, and the link works once for five minutes.

## How it is kept safe

- The server listens on `127.0.0.1` only. The shell starts it with a random secret that exists only in memory (a new one each launch).
- Every request needs that secret, as an `HttpOnly; SameSite=Strict` cookie the window gets once or as the shell's own header. A web page in
  your browser cannot read or send it.
- The `Host` must be exactly the server's own name and port, which defeats DNS rebinding. A browser request that says it came from another
  site is refused, and anything that changes data must also come from the app's own address.
- The two exceptions for a normal browser are a network's sign-in return (it needs the single-use `state` made when the login started and
  shows no way in) and the passkey page (one-time code, sign-in only).
- The window can show only the local server (and its own start page). Every other link opens in your default browser; only `http`, `https`
  and `mailto` are opened. It never loads code from anywhere else.
- Tauri permissions: ten commands of the app's own and nothing from Tauri's standard set: read the app's info, set launch at login, open a web
  link, show the data or log folder, check for updates, set the relay address, and read, write or delete **one** keychain entry named `vault-unlock`.
- Content-Security-Policy is set by the server on every page (`default-src 'self'`, no framing) and by the app on its start page.
- The server stops cleanly when you choose **Quit** (it is asked to close its database first), and also stops by itself if the app is killed.
- **Encryption at rest and the keychain.** A new install asks for a passphrase first (the app passes the setup code on for you, so you do not
  copy it from a log), and the data is then encrypted in your data folder and locked on every start. The app already has the optional place to remember an unlock on this computer (the macOS Keychain or Windows
  Credential Manager, entry `vault-unlock`). Nothing is remembered there unless the unlock screen asks you.

## Updates

Version 1.1.0 does not update itself: install 1.1.1 by hand once, from the GitHub releases page, over the old one (your data is kept). From 1.1.1 on, the app checks for a newer release shortly after it starts, then once a day, and offers to install it. Updates are signed with a key kept by the maintainer, and the app refuses one that does not match. This has not yet been tried from one release to the next on a real computer. If Settings says updates are off, download the new release by hand.

## For the maintainer: building and releasing

Local build on a Mac (Apple silicon), Windows or Linux (install WebKitGTK's development packages first, as in the workflow):

```sh
npm install
npm run desktop:build      # stages Node and the server, then builds the installers in desktop/src-tauri/target/release/bundle
npm run desktop:smoke      # checks the staged server's doors, clean stop and restart on the same data
```

The `desktop` workflow does the same on a macOS Apple silicon runner, a Windows runner and Ubuntu x64 and arm64 runners on every pull request that touches it, runs the
shell's tests, and on a `v*` tag attaches the installers, `SHA256SUMS.txt` and `latest.json` to a release and publishes it.
The tag decides who gets it: `vX.Y.Z` becomes the latest release, which the app updates to, and `vX.Y.Z-rc.N` a pre-release that no
installed copy is offered.

**What you must provide (repository secrets).** Without them the build still works and is unsigned.

| Secret | What it is | Where it comes from |
|---|---|---|
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` | Your **Developer ID Application** certificate exported as `.p12`, base64, and its password | Apple Developer account, Certificates |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: Your Name (TEAMID)` | `security find-identity -v -p codesigning` |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | Apple ID, an **app-specific password**, and the Team ID, for notarization | appleid.apple.com, Apple Developer |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` | A code-signing certificate as `.pfx`, base64, and its password | A certificate authority (an EV or standard code-signing cert) |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | The updater's private key | `cargo tauri signer generate -w ~/.tauri/shoutfetti.key` |
| `TAURI_UPDATER_PUBKEY` | The matching **public** key text | Printed by the same command |

Keep the updater's private key somewhere safe: lose it and installed apps can no longer be updated. The macOS build signs every native
library the app carries before signing the app, with Hardened Runtime and the entitlements in `desktop/src-tauri/entitlements.plist`
(JIT for Node, library loading for sharp, and the camera).

**How well this is tested.** The macOS app was built and launched on Apple silicon: it starts its server, answers only its own window, keeps
its data across quit and relaunch, and stops its server on Quit. Passkeys inside the macOS window, notarization and a real Windows
desktop have **not** been tried. Windows and Linux are built, and their server and shell tests run, by the workflow on their own runners; on Linux it also installs the `.deb` and launches the app under a virtual display to check the server starts and serves the UI. None of those workflow runs has happened yet, and Linux has not been run on a real desktop.
