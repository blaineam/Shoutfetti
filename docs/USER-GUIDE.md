# User guide

> **New here?** The [step-by-step guide](guide/01-start-here.md) covers everything in plain words, one short step at a time: [this part](guide/01-start-here.md). This page is the full reference.

For the person who runs the business. No technical knowledge needed. If something here does not
match what you see, tell whoever set Shoutfetti up.

**The golden rule:** the bar at the top tells you what is real.

- **Practice mode: nothing is texted, emailed or posted.** Experiment freely.
- **Real texting is on** or **Real email is on.** Pressing Send reaches real people and may cost money.
- **Social posting is on.** A post you schedule will be published for everyone to see.

## Settings

Settings has a list of sections on the left (tabs along the top on a phone): **Account**, **Security and keys**,
**Business and messages**, **Connected accounts**, **Texting**, **Email**, **Data** and, on the hosted service only,
**Plan and billing**. Each setting has one line saying what it does. Changes in **Business and messages** stay unsaved until
you press **Save**, and leaving with unsaved changes asks first. Restoring from a move file is marked as a danger action.

## Finding your way

On a computer, the menu is down the left side. On a tablet it is a narrow strip of icons. On a
phone it is along the bottom: **Home**, **Social**, **Messages**, **Contacts**, and **More** for
Flyers, Inbox, Import, History and Settings.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/home-dark.png">
  <img alt="The Home page" src="images/home-light.png">
</picture>

**Home** has shortcuts for a new post, text, email or flyer; counts of contacts, scheduled posts
and unread replies; posts that need you; what is coming up; and birthdays in the next 30 days.
**Getting started** lists what is still to be set up.

## Social posts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/social-dark.png">
  <img alt="The social page, with its calendar" src="images/social-light.png">
</picture>

Open **Social**.

1. Press **New post**, or the **+** on a day in the calendar.
2. Write your words. Add pictures or a video from your phone or computer, or **Use a flyer**.
3. Choose which accounts to post to. Check the **Preview**.
4. Pick the day and time.
5. Fix anything in red. Then press **Review and schedule**, check it, and press **Schedule post**.

**Save draft** keeps an idea without sending it. On a phone, the calendar is a list.

A video can be up to 5 minutes and 500 MB, and must be the only thing attached. Some networks
allow less: Shoutfetti tells you. Leave the page open until a video has finished being added.

Check **Posts that need you** now and then. If a post is **Unclear**, look in SmartPost before
pressing **Send again**, or it may appear twice. [More about social posting](SOCIAL.md), including
how to connect your accounts the first time.

## The setup guide

The first time you sign in, a guide opens. It asks what you want to use, then takes one thing at a
time: your business name, your contacts, social accounts, email and texting.

- **Skip for now** moves on. **Finish later** goes to Home, and the guide keeps your place.
- Open it again from **Settings**, or from **Getting started** on Home.
- **Nothing is sent or posted until you switch it on** in its step. You can leave everything off.

For **email**, choose who sends it: the guide fills in the server details for Amazon SES, SendGrid,
Gmail, iCloud Mail or Fastmail, and says what kind of password you need. Gmail and iCloud limit how
much you can send. Provider screens change, so follow their current instructions.

For **texting**, paste your Twilio Account SID and Auth Token, press **Find my numbers** and pick
one. Then **Connect incoming texts** tells Twilio to send replies, including STOP, to Shoutfetti.
If the number already sends texts somewhere else, you are shown where, and asked before it is
replaced.

## Signing in

Shoutfetti uses a **passkey**: Face ID, Touch ID or your computer's password instead of a
password you type. The first time, you also need a setup code from whoever installed it.

You then get **recovery codes**. Print them and keep them somewhere safe. If you lose your passkey,
choose **Lost your passkey?** and enter one. Each code works once.

## Contacts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/contacts-dark.png">
  <img alt="The contact list" src="images/contacts-light.png">
</picture>

- **Add contact** to create one. Only a name, phone number or email is required.
- **Preferred name** is what messages use: "Debbie" instead of "Deborah".
- **Private notes** are only for you. They can never be put into a message.
- Tap a person to edit them or to see their consent history.

### Who can be texted

| Label | Meaning |
|---|---|
| Text: opted in | They asked for your texts and confirmed it. |
| Text: no consent | You cannot text them marketing yet. |
| Text: pending | They asked, but have not replied YES. |
| Text: opted out | They said stop. Do not contact them by text. |
| Text: undeliverable | Their number cannot receive texts. |

**You cannot opt someone in to texts yourself.** Even if they told you "yes, text me", send them
your sign-up link, or ask them to text **JOIN** to your business number. Then they reply **YES**.

You *can* opt someone out, any time, if they ask you in person or by phone.

If you change someone's number, they need to opt in again.

## Bringing in your contacts

Open **Import**, choose **Import contacts**, and pick a CSV (spreadsheet) or vCard file.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/import-dark.png">
  <img alt="Checking an import before applying it" src="images/import-light.png">
</picture>

1. Press **Preview**. Nothing changes yet.
2. Read the results. **Needs a look** means someone might already be in your list: tick
   **Add as a new person** only if they really are someone else.
3. Press **Apply**.

Importing the same file again will not make duplicates. Importing never opts anyone in.

To get contacts from an iPhone, export them as a vCard (`.vcf`) file, for example from Contacts
at iCloud.com, then import that file.

## Flyers

Open **Flyers**, then **New flyer**, choose a **size**, and pick a design. There are more than fifty,
in four kinds: seasons and holidays, celebrations, things for your business, and plain looks such
as *Chalkboard*, *Kraft paper* or *Blush and gold*. Search by name, or narrow by kind.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/designs-dark.png">
  <img alt="Choosing a design" src="images/designs-light.png">
</picture>

### Sizes

Every design is made for every size, so a post, a story, a profile picture and a cover can match.

| Group | Sizes |
|---|---|
| Posts and stories | Tall (4:5), square, story or reel (9:16), wide (16:9) |
| Profile pictures and frames | One profile picture size, round on every network |
| Covers and banners | Facebook, X, LinkedIn, YouTube, Bluesky, Pinterest |
| Print | Letter paper |

Platforms change their sizes now and then. These are the sizes commonly recommended, drawn large so
they stay sharp, with the real pixel size shown under **Get the picture**. For profile pictures and
covers, **Show what stays visible** darkens what phones cut off. Keep words and faces inside it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/designs-covers-dark.png">
  <img alt="Cover designs for Facebook" src="images/designs-covers-light.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/designs-frames-dark.png">
  <img alt="Profile picture frames" src="images/designs-frames-light.png">
</picture>

- **Profile picture** has a photo box inside a ring. Pick your photo and move it until your face is
  in the middle.
- **Frame only** (when you choose a profile picture) makes a see-through ring with decorations,
  saved as a PNG, to lay over a photo or to use where a network offers frames.
- **Cover** designs are a title and one line under it, kept inside the part every screen shows.

### Changing a flyer

- **Tap anything** to change it. Drag to move it. Drag the round handle to resize it. On a phone,
  tap once to select, then drag.
- **+ Words**, **+ Photo**, **+ Color box** and **+ Ring** add things. A color box can be a box, an
  oval or a circle, filled or just an outline. **Turn** tilts any item. **Duplicate item** copies it.
- **Undo** takes back your last change, including changing the size.
- Tap empty space to change the background: colors, a photo, decorations, or **See-through
  background**.
- **Size** changes the whole flyer to another size. Your design is carried over and centered, and
  you will probably want to tidy it.
- **My style** (on the Flyers page) saves your colors, fonts and signature. In a flyer,
  **Apply my style** uses the colors and fonts.
- **Preview as** shows the flyer as one of your contacts would see it.
- **Get the picture** saves it for social media, printing or texting. Save the flyer first.

### Keeping and reusing flyers

Every flyer is saved and can be opened and changed whenever you like.

- **Duplicate** makes a copy at once, to change without touching the first.
- **Save as a new copy** (inside a flyer) does the same with the changes you have made so far.
- **Other sizes** makes copies of one flyer in the sizes you tick, named after the original, such as
  *Spring – Facebook cover*. This is the quickest way to keep your profile picture, cover and posts
  matching, and to refresh them all when you change the design.
- **Rename** and **Delete** are on each flyer, and search and the size filter help once you have many.

The wording on the designs is only an example. **Change it to match what you really offer.**

If a red box says something **does not fit** or a font **cannot draw** a character (emoji, for
example), shorten the words, make the box bigger, or remove that character.

## Address labels

Open **Labels** (under **More** on a phone) for return address and shipping labels on sheets of
sticky labels, in the same designs. See [Address labels](LABELS.md).

## Writing a message

Open **Messages**, then **New text message**.

1. Type your message.
2. To add someone's details, press **+ Greeting**, **+ First name** or **+ Another detail**.
   They appear as purple buttons. **You never need to type brackets or codes.**
3. For each button, say what to use when a person does not have that detail. For a first name you
   might use "friend". You can also leave it blank.
4. **+ Optional sentence** adds words that only appear for some people, such as a birthday line.
5. Choose a **flyer** if you want to send a picture.
6. Choose **who it is for**: everyone, certain tags, or a birthday month.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/preview-dark.png">
  <img alt="Previewing what one person will receive" src="images/preview-light.png">
</picture>

Use the preview arrows to check real people. **Fewest details** and **Longest** are the two worth
checking every time. Your business name and "Reply STOP to unsubscribe" are added automatically.

### Sending

1. **Send this one to my phone as a test** (when real texting is on). Look at it on your own phone.
2. Press **Review and send**. Check how many people will get it and how many are skipped.
3. Choose **now**, **schedule it**, and optionally **send in waves** (a few people at a time).
4. Press **Send**.

Texts only go out during your allowed hours. If you press Send at night, they wait.

In practice mode the button says **Review practice send**. It records what would have happened.

## Watching a send

**History** shows each send. You can **Pause**, **Continue** or **Cancel** one that is not finished.

Shoutfetti pauses a send by itself if many texts fail or several people opt out. If it was off or
offline when a send was due, it asks you before sending late.

**Unclear** means Shoutfetti cannot tell whether a text went out. Check before choosing
**Send again**, or that person may get it twice.

## Replies

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/inbox-dark.png">
  <img alt="The inbox, with a message that may be asking to stop" src="images/inbox-light.png">
</picture>

When real texting is on, customer replies are **forwarded to your cell**. The forwarded text shows
their name and number. **Tap their number and text them from your own phone.** Replying to the
forwarded message itself does not reach them.

- **STOP** is handled for you, immediately.
- If someone writes something like "please stop texting me", Shoutfetti **holds** campaign texts to
  them and asks you to decide. If in doubt, opt them out.

## Getting new subscribers

Open **Settings**, then **Texting**, and find **Your sign-up page**. Share the link, or print the QR code
for parties and events. Or tell people to text **JOIN** to your business number. Either way, they
reply **YES** to confirm.

<img alt="The sign-up page on a phone" src="images/signup-light.png" width="300">

## Email

Open **Messages**, then **New email**. It works like a text, with two differences:

- there is a **Subject** line, which can use contact buttons too. Say honestly what is inside.
- the preview shows the whole email. Press **In light mail** and **In dark mail** to check both.

Your postal address and an unsubscribe link are added for you. Only people marked
**Email: opted in** get it. Test it with **Send this one to my email as a test**.

People opt in from your sign-up page by pressing the link in the email it sends them. If someone
agreed another way, open their contact, press **Record email opt-in** and write down how they
agreed, the words they saw and where your proof is.

Unsubscribes, bounces and spam reports appear under **Inbox**. Their ordinary replies arrive in your
own email as usual.

## Languages

- **Settings > Account > Language on this device** changes the app itself. Each phone or computer can differ.
- **Settings > Business and messages > Language for customers** sets the language of automatic messages, dates inside your
  messages and new flyer designs.
- A contact can have their own language. Sign-ups get the language of the page they used.
- **What you type is never translated.** To write to people in two languages, make two messages and
  use tags to choose who gets each.
- The command words stay **STOP**, **HELP**, **JOIN** and **YES**.

The translations were made by AI and have not been checked by native speakers. Ask someone who
speaks the language to read anything important.

## Light or dark

**Settings > Account > Appearance**: match your device, or always light, or always dark.

## Good habits

- Send only what people signed up for, and no more often than your sign-up page says.
- Never add people from a list you got from someone else.
- Never use these texts to recruit people to sell for you.
- Check **History** and **Inbox** after every send.
