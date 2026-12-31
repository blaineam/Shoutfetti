# Everything Shoutfetti does

The whole list, with a guide for each part, and an honest note about what has been tried and what hasn't.

> **Status: 1.1.1.** Texting, email and posting to Facebook, Instagram, X, YouTube and SmartPost have been
> tried by the owner with real accounts (see [what was tried](SOCIAL.md#first-live-test)). TikTok,
> Bluesky, LinkedIn, Pinterest and Threads are **beta**: built from each network's documentation and a
> pretend server, not yet tried on a real account. Everything is off until you switch it on. Read the
> first live test for [social](SOCIAL.md#first-live-test),
> [texting](TEXTING.md) or [email](EMAIL.md) first. Some businesses
> may not be allowed to send these texts at all: see [Compliance](COMPLIANCE.md).

- **Easy setup.** One command sets up the computer and your web address; a guide in the app
  connects your accounts.
- **Social posts, including video.** A calendar, drafts, a library of pictures and video, a
  preview, and each network's rules checked before you schedule. Posts go through your
  [SmartPost](SOCIAL.md) account, one at a time or from a CSV file.
- **Home.** What is coming up, what needs you, birthdays, replies and shortcuts.
- **Contacts and consent.** Names, birthdays, favorites, tags and your own fields. Only the
  customer can opt in to texts. Every change of consent is kept as history.
- **Messages that never look broken.** Tap to insert a detail and say what to use when someone
  does not have it. A final check blocks anything that still looks like a placeholder.
- **Short links.** Make long links short on your own address, with click counts. They work while your computer is off.
  [Guide](guide/24-short-links.md).
- **Live chat on your website.** One script from your own address, in nine languages. Answer in real time, or take a message
  when you are away. A public API sends newsletter sign-ups here with proof of consent. [Guide](guide/25-live-chat.md).
- **TikTok, directly.** Send videos to your TikTok drafts, or post directly, with a TikTok developer app of your own.
  [Guide](guide/23-tiktok.md).
- **Move to another computer, in the app.** Download everything as one passphrase-sealed file and restore it on another Shoutfetti: a new computer, a NAS, a server.
  [Guide](guide/28-move-to-another-instance.md).
- **Haven circles, on a schedule.** Post words to several circles, or a picture or video to one, through a Haven agent that runs as one of your own devices.
  [Guide](guide/26-haven.md). It needs the Haven agent, which runs as one of your own Haven devices ([contract](HAVEN-AGENT.md)).
- **YouTube and Shorts, directly.** Upload to your channel without SmartPost, with a Google Cloud app of your own.
  Google keeps videos private until it audits the app. [Guide](guide/22-youtube.md).
- **LinkedIn, Pinterest and Threads, directly (beta).** Built from each network's published documentation and a pretend server, not yet tried on a real account.
  Guides: [LinkedIn](guide/29-linkedin.md), [Pinterest](guide/30-pinterest.md), [Threads](guide/31-threads.md).
- **X, directly.** Post to X without SmartPost, with an X developer app of your own. X bills each post.
  [Guide](guide/21-x.md).
- **Facebook and Instagram, directly.** Post to your Page and Instagram without SmartPost, with a free Meta app of
  your own. [Guide](guide/20-facebook-instagram.md).
- **Send through Telnyx.** A texting service that usually costs less per text than Twilio, chosen in setup.
  [Guide](guide/19-telnyx.md).
- **Send from your own iPhone.** Texts from your real number through the Shortcuts app, with no texting
  service to register with or pay. Best for a small list. [Guide](guide/18-send-from-iphone.md), and how to [set up its automations](guide/27-iphone-automations.md).
- **Repeating sends.** A message that goes out again by itself every month or week, or around a
  holiday (Valentine's Day, Black Friday and the like) or a date of your own. Birthday-month messages
  work the same way. Each time is a normal send with the same checks; a missed time is skipped, not
  sent late, and it can have an end date.
- **Flyer studio.** More than fifty original designs in every size you need: posts, stories,
  profile pictures and frames, covers for Facebook, X, LinkedIn, YouTube, Bluesky and Pinterest, and
  print. Twenty-five fonts plus your own, photos, shapes and decorations, with a preview for each
  person. Keep, copy and rework any flyer, or make a matching set in other sizes.
- **Address labels.** Themed return address and shipping labels for Avery-style sheets, as a PDF to
  print at actual size. [Labels](LABELS.md).
- **Careful sending.** Preview, confirm, then send now, later or in waves, only during the hours
  you allow. An unclear send is never repeated automatically.
- **Email.** Through Amazon SES, SendGrid or any SMTP server, with one-click unsubscribe, bounce and
  spam handling, and a preview in light and dark.
- **Replies.** STOP works at once. Other text replies appear in an inbox and are forwarded to your cell.
- **Sign-ups.** One web form with a QR code for texts and email, or text JOIN. Texts need a YES from
  the customer's phone; email needs a confirmation button.
- **Nine languages** for the app, customer pages, automatic messages and flyer designs: English,
  German, Spanish, French, Italian, Japanese, Korean, Brazilian Portuguese and Simplified Chinese.
- **Bulk tools.** CSV and vCard import, and a command line. Changes are previewed first.
- **Yours.** Data stays on your computer. Passkey sign-in, encrypted daily backups, no tracking.
- **Light and dark**, following your device or your choice. The layout has a sidebar on a
  computer, a narrow rail on a tablet and a bottom bar on a phone. Checked in Chrome at those
  widths; not yet on a real iPhone or iPad.

Not built yet: support tickets and automatic birthday or reorder messages. See the
[roadmap](ROADMAP.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/flyer-editor-dark.png">
  <img alt="The flyer studio" src="images/flyer-editor-light.png">
</picture>
