# Social posting

> **New here?** The [step-by-step guide](guide/01-start-here.md) covers social posts in plain words, one short step at a time: [this part](guide/08-social-and-calendar.md). This page is the full reference.

Plan posts with pictures and video, and schedule them to your accounts through
[SmartPost](https://api.smartpostapp.com/docs/index.html), which publishes them.

> **Only briefly tried with the real SmartPost.** This was built from SmartPost's published API
> description and tested against a pretend SmartPost, then scheduled and cancelled one video for real
> (see [what was tried](#first-live-test)). Follow the rest of the [first live test](#first-live-test)
> before relying on it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/social-composer-dark.png">
  <img alt="Writing a social post, with a preview" src="images/social-composer-light.png">
</picture>

## Connect

1. Create a SmartPost account and connect your social accounts there.
2. In the SmartPost web app, open **Settings**, then **API**, and create a token with **read and
   write** access.
3. In Shoutfetti, open **Social**, then **Accounts**, paste the token and press **Connect**.
4. Press **Switch posting on**.

The token is saved only if SmartPost accepts it, and is stored encrypted. Type it into
Shoutfetti yourself: do not email it or paste it into a chat. Connecting or changing a token needs
your passkey; a command-line token cannot do it.

While posting is **off**, you can add pictures and video and save drafts. Nothing is sent to
SmartPost.

Your plan decides what SmartPost will do for you, including how many requests it accepts.
SmartPost's description says posting to X needs a Premium or Pro plan.

## Make a post

Press **New post**.

1. Write the words.
2. **Add pictures or video**, pick **From my library**, or **Use a flyer**. A post is public, so
   personal details in a flyer show their fallback words.
3. Choose the accounts. Each can have **different words**. Facebook and Instagram can post as a
   Story.
4. Choose the date and time, at least 5 minutes ahead and within a year.
5. Fix anything shown in red, then **Review and schedule**, and **Schedule post**.

**Save draft** keeps an idea on the calendar. A draft is never sent, unless you switch on
[scheduling drafts by themselves](#drafts-that-schedule-themselves).

Shoutfetti hands the post to SmartPost **soon after you schedule it**, not at the post's time.
Once the calendar shows **Scheduled**, SmartPost has it, and your computer does not need to be on
when it publishes. While it shows **Waiting to send** or **Uploading**, keep Shoutfetti running.

## Video

| | Limit |
|---|---|
| Files | MP4, M4V, MOV or WebM |
| Size | up to 500 MB |
| Length | up to 5 minutes |
| Bluesky | up to 60 seconds |
| Stories | 3 to 60 seconds |
| Instagram | at least 3 seconds |
| With other files | no: a video is the only attachment |

Pinterest and Google Business Profile do not take video. SmartPost's description says it does not
check video lengths, so Shoutfetti reads each file's length and size and checks before
scheduling. It does not check the codec, frame rate or shape of a video, so a network can still
refuse one. Shoutfetti shows that when SmartPost reports it.

Shoutfetti does not convert, trim or compress video.

## Pictures

JPEG, PNG or WebP up to 40 MB, and GIF up to 15 MB. A GIF must be the only attachment.

Social pictures and video are sent **unchanged**. A photo or video from a phone can carry details
such as where it was taken. Remove them first if that matters.

| Network | Pictures | GIF | Video | Words alone |
|---|---|---|---|---|
| Facebook Page | 10 | yes | yes | yes |
| Instagram | 10 | yes, 4:5 to 1.91:1 | yes | no |
| YouTube | no | no | required | no |
| TikTok | 10 | no | yes | no |
| Threads | 10 | no | yes | yes |
| LinkedIn | 10 | no | yes | yes |
| Pinterest | 1 | yes | no | no |
| Bluesky | 4 | yes | yes | yes |
| X | 4 | yes | yes | yes |
| Google Business | 1 | no | no | yes |

### YouTube and TikTok numbers

YouTube needs a **title** and a **category number**; its privacy number is optional. Answer
**Made for kids?** too: left unanswered, nothing is sent and SmartPost decides. TikTok needs a
**privacy number**. SmartPost's description does not say what the numbers mean. Ask SmartPost, and
check your first post on each network. If you leave YouTube's privacy empty, SmartPost decides who
can see the video.

SmartPost also does not list its account type names, so Shoutfetti recognizes networks by name.
For a network it does not recognize, it warns you that it cannot check the rules.

## A queue that fills up

SmartPost plans hold a limited number of scheduled posts, and **each account in a post counts as
one**. To plan further ahead than that, open **Social**, then **Accounts**, and enter your plan's
number under **Room in SmartPost** (SmartPost shows it under Settings, Usage & Plan).

Shoutfetti then looks at what SmartPost is holding before it sends each post. When there is no
room, posts show **Waiting to send** with a note, and Shoutfetti looks again about every hour,
earliest post first. **Keep Shoutfetti running:** a post whose time arrives while it is still
waiting is held for you to choose a new time. Posts you added in SmartPost itself count too.

If you leave the number empty, Shoutfetti sends every post straight away. What SmartPost answers
when it is full is not in its API description.

### Drafts that schedule themselves

To plan a whole year and let it feed SmartPost as room opens, enter your plan's number as above, then
switch on **Schedule my drafts as room opens** (Social, then Accounts), or run `shoutfetti social auto on`.
It is off until you switch it on, and it needs the number, because that is how Shoutfetti knows there is room.

While it is on, about every half hour, when nothing is already waiting, Shoutfetti asks SmartPost how much room it has
and schedules your drafts earliest first, one at a time, with the same preview checks as when you schedule one yourself.
Only drafts with a time within the coming year are considered. A draft that fails a check is left alone, with the
reason on it, and the rest carry on. A draft that is too big for the room stops the pass, so a later, smaller
one cannot jump ahead. Keep Shoutfetti running, and switch it off again with `social auto off` whenever you like.
Clearing the number or disconnecting SmartPost switches it off.

SmartPost's API has no drafts, so Shoutfetti's drafts stay on your computer and do not appear in
SmartPost's own Drafts page.

## Posts that ride a release

If you make apps, the posts about a new version can be made by your own release pipeline and wait here under **Social**, then
**Releases**. You see every clip and every word for each network, and press **Approve all** once. Each post then goes on the calendar at the
next free hour after all the platforms it names really have the version.

- **What it checks.** The App Store, Google Play, the Microsoft Store and GitHub Releases, every half hour, from their public pages. For
  anything else, or to be quicker, press **It is out**, or have the pipeline call `POST /api/social/releases/<id>/live`. Test builds never count.
- **What your yes covers.** Exactly what you saw. If a word, file, account or platform changes, it asks again. Switching posting off takes the yes back.
- **Bringing a campaign.** Upload the files (`POST /api/social/media?name=clip.mp4`), then send the campaign with a token that has only Read
  and Edit. That token can neither approve nor post.

```json
{ "app": "Demo", "version": "1.4.0", "hour": 9, "timeZone": "America/Los_Angeles", "gapHours": 24,
  "gates": { "windows": { "store": "github", "id": "you/demo", "files": ["windows"] }, "ios": { "store": "apple", "id": "123456789" } },
  "posts": [{ "key": "news", "name": "What is new", "platforms": ["windows"], "afterDays": 0, "youTubeTitle": "Demo 1.4.0", "madeForKids": false,
    "parts": [{ "network": "x", "text": "Demo 1.4.0 is out.", "media": [12] }, { "network": "youtube", "text": "…", "media": [13] }] }] }
```

`store` is `apple` (the app's number or bundle ID; add `"mac": true` for the Mac app), `play` (package name), `microsoft` (store number), `github`
(`owner/name`, with `files` to wait for a file whose name holds one of those words) or `manual`. When a network has several accounts, name one
with `"account"`, or choose it on the page. `youTubeCategory` is Google's number, 28 (science and technology) unless you say otherwise; games are 20. `gapHours` keeps posts of different apps apart.

## Posts made in SmartPost

The calendar and **Home** also show posts you made in SmartPost itself, so you can see everything
that is going out. They have a **dotted edge**. Open one to read its words, **watch its video or
see its pictures**, and check its accounts and status. Files are streamed through your computer;
your SmartPost token is never sent to the address they come from.

Shoutfetti reads the list when you open Home or Social, then at most every 30 minutes while one
stays open. **Check SmartPost now** reads it again sooner, at most once a minute. Each read uses
several requests from your plan: one for each 50 scheduled posts, plus up to six for published
ones. With a long history, older published posts are left out, and a note says so. If SmartPost
cannot be read, the last list stays on the calendar with the reason.

SmartPost may keep one post for each account. Posts with the same words, time and number of files
are shown as one, and each is edited or cancelled separately. SmartPost's drafts are not in its
API.

### SmartPost and your own accounts side by side

SmartPost stays fully supported for anyone who uses it. If you also have accounts connected
directly, Shoutfetti does not depend on SmartPost for them:

- Direct posts are sent on their own track. SmartPost being slow, over its limit or down cannot
  delay or fail one.
- With your own accounts connected and **nothing routed through SmartPost**, Shoutfetti makes no
  call to SmartPost in the background, and looks at its list only about every six hours (the
  **Check SmartPost now** button still works). Its problems appear under **Accounts**, never as a
  banner over the calendar.
- **Schedule drafts as room opens** sends drafts straight to your own accounts, no slot limit
  needed. A draft that names a SmartPost account is swapped for the matching account connected
  directly (matched by name, so only the accounts that match are used; if several could match it
  is left alone). Only a draft with no direct stand-in goes to SmartPost. Drafts are scheduled
  45 days ahead at most, 25 at a time.
- A post that **failed or is held** because it was routed through SmartPost shows **Send through
  my own accounts**. It moves to the matching direct accounts, keeping its time while that is
  still ahead. If X would refuse the words, it is saved as a draft with the real length (X takes
  280) so you can shorten it.

### Missed posts

Instagram, X and YouTube posts are sent by Shoutfetti at their time, so the computer has to be on.
If it was off, restarting, or could not send within 25 minutes of the time, the post is **not**
posted late. It appears under **Missed posts** on Home and Social with the reason, the time it was
meant for and the next open time. **Reschedule to the next open slot** moves it; **Reschedule all
missed** moves every one. The next open time is the soonest 5-minute mark at least 10 minutes ahead
that passes the usual time rules and is at least 30 minutes from any other waiting post on the same
accounts. Accounts that already published are left alone. When the email server and the address used for the iPhone
wake-up are set, the owner also gets one email (subject "Shoutfetti: posts were missed") for each
missed post, at most once a minute, with no post text in it.

### Moving everything out of SmartPost

Once Facebook, Instagram, X or YouTube are connected directly, **Accounts** has a card, **Move your
SmartPost posts into Shoutfetti**, that retires SmartPost without losing anything scheduled. It works
in three steps, each one on its own button:

1. **Check what can move** reads what SmartPost holds and, for every post still ahead, copies its
   files into your library (a PNG for Instagram becomes a JPEG), picks the matching account that is
   connected directly, and runs the same checks as a new post. **Nothing is scheduled and nothing is
   cancelled.** The list shows each post's accounts, YouTube title, problems and warnings, and the
   X charge. Published, failed and past posts are left alone and counted. The same goes for posts
   *you made here* that are waiting in SmartPost: they are pointed at the direct accounts with all
   their settings.
2. **Schedule** makes the copies, exactly the list you looked at (a changed list must be looked at
   again). They are ordinary Shoutfetti posts, held here until their time.
3. **Cancel in SmartPost** cancels each original, **only** where its copy is scheduled here and
   accepted. This cannot be undone, so it asks first.

Looking again never makes a second copy; it keeps what was already moved. A post that cannot move
(no matching direct account, several that could match, a time under 5 minutes away, a post SmartPost
has already partly published) says why and stays in SmartPost.

What SmartPost does not tell Shoutfetti has to be chosen: if a post's YouTube title is not reported
it is made from the first sentence and the app's name, a tall video of 3 minutes or less is made a
Short, and every video is marked **not** made for kids unless the request says otherwise
(`"madeForKids": true`). Check the list before you schedule. Two accounts of one kind are matched by
name; say which one with `"accountMap": {"<SmartPost account number>": <direct account number>}`.

X bills each post: about 1.5 cents, or 20 cents when the words contain a link. The list adds this up
before anything is scheduled. Instagram and X posts are made by Shoutfetti at their time, so the
computer must be on then.

From a script: `GET /api/social/move`, `POST /api/social/move/preview`, `POST /api/social/move/apply`
with the `digest` from the list, and `POST /api/social/move/finish` with `{"cancel": true}`.

### Editing one

Open a post that has not gone out and press **Edit post**. Shoutfetti copies its files into your
library, which can take a minute for a video.

> **Fill in the settings again.** SmartPost's API changes a post by replacing all of it, but does
> not say what all its settings are. Different words per account, **Story**, YouTube's title,
> category, privacy and made-for-kids answer, TikTok privacy and a Pin link come back **empty**.
> Anything left empty is reset, and so are settings Shoutfetti does not have, such as YouTube's
> license and subscriber notices or TikTok's comment, duet and stitch choices. If that matters,
> edit the post in SmartPost instead.

Press **Review change**, confirm that you filled in what the post needs, then **Replace in
SmartPost**. **Cancel post** removes it from SmartPost.

## Gaps closed in direct posting

- **Instagram carousels** may mix pictures and videos. A GIF is made into an MP4 with ffmpeg (in the Docker image) and posted as a video; without ffmpeg it is refused.
- **YouTube titles and the made-for-kids answer** can be edited under Accounts until each video is sent (`PUT /api/social/posts/:id/youtube/:account`, `POST /api/social/youtube/kids`).
- **When the computer is off**, only Facebook can hold a post itself. Shoutfetti records gaps in running (`/api/social/downtime`) and shows them with the missed posts.
- **Bluesky** posts directly with an app password (pictures only, 300 characters). LinkedIn, Pinterest and Threads are not supported directly: each needs a developer app and review that the owner must obtain.

## LinkedIn, Pinterest and Threads (beta)

Posting straight to these three is **beta**: built against each network's published API and a pretend server (`scripts/fake-networks.ts`), never tried on a real account. The connection card and the account picker say **Beta**, and every post to them carries a warning.

- **Accounts.** Each uses the owner's own developer app (client ID and secret, sealed) and a one-time sign-in whose return address is `/api/social/<network>/callback`, protected by a single-use state. Tokens are sealed. `network-accounts.ts` holds the shared logic; `networks.ts` holds each API.
- **LinkedIn.** Posts API with `w_member_social`: text, up to 20 pictures or one video, as the person. Pages (`w_organization_social`) work only if LinkedIn approves the Community Management product for the app. Refresh tokens are given only to some apps; without one, the account must sign in again about every 60 days.
- **Pinterest.** API v5 pins: a picture, 2 to 5 pictures, or a video, on the board chosen per account. Trial access limits visibility until Pinterest approves standard access.
- **Threads.** Threads API: text, pictures, videos or carousels (500 characters). Threads fetches files from the public address, as Instagram does. Tokens last 60 days and are renewed with themselves.
- **Nothing is held remotely.** None can hold a post for later, so Shoutfetti must be running at the post's time; a missed post is shown under Missed like the others.

## What the states mean

| State | Meaning | What to do |
|---|---|---|
| Draft | An idea. Never sent. | Edit it when ready. |
| Waiting to send, Uploading, Sending | On its way to SmartPost. | Keep Shoutfetti running. |
| Scheduled | SmartPost has it. | Nothing. |
| Published | SmartPost reports it is out. | Open the links to check. |
| Partly published | Some accounts failed. | Open the post to see which. |
| Failed | It did not go out. | Read the reason, then **Use again as a new draft**. |
| Needs your OK | It waited too long, or posting was switched off. | Choose a new time, or cancel. |
| Unclear | SmartPost may or may not have it. | [Look first](#unclear-posts). |
| Cancelled | You removed it. | |

Statuses are checked every so often, not instantly. If SmartPost still has not reported a post as
published two days after its time, it becomes **Unclear**.

### Unclear posts

SmartPost's description offers no way to send a post twice safely. If the answer is lost,
Shoutfetti looks for the post in SmartPost's list. If it cannot find or check it, it stops and
asks you. It never sends it again by itself. Look in SmartPost, then choose **It is in
SmartPost**, **Send again** or **Leave it**. After **It is in SmartPost**, Shoutfetti no longer
tracks that post's status.

## Change, cancel, switch off

- Open a post on the calendar and press **Edit post** to change its words, files, accounts,
  settings or time. A post that has not reached SmartPost goes back to being a draft first.
- For a post SmartPost has, the change **replaces** it. It needs posting switched on and goes
  through the same preview. Every file is uploaded again, and only then is the original replaced.
  Just before that, Shoutfetti checks the original has not started publishing or been removed. If
  anything fails, the original stays scheduled as it was. A change never creates a second post.
- **Change time** and **Cancel post** are also on each post. If SmartPost made more than one post
  from one of yours, edit it in SmartPost, or cancel and schedule again.
- Published posts must be removed on the network itself.
- **Switch posting off** holds everything still waiting on your computer. **Posts SmartPost
  already has still publish.** Cancel those one by one.
- **Disconnect**, or a different token, also holds what is waiting.

## Bulk scheduling

One row of a CSV file is one post. Video and picture files named in it are found next to the file.

```sh
shoutfetti social accounts
shoutfetti social template > posts.csv
shoutfetti social drafts posts.csv --apply
shoutfetti social schedule --drafts
shoutfetti social schedule posts.csv
shoutfetti social schedule --apply --plan PLAN_ID
```

See [the command-line guide](CLI.md#social-posts) for the columns.

## Where your files go

Pictures and video are kept in the `social-media` folder inside your data folder. They are never
put at a public address by Shoutfetti. When a post is sent, its files go straight to the upload
address SmartPost gives, without your token. After that, SmartPost and the networks handle them
under their own terms.

**Backups do not include this folder**, and it is not encrypted. Keep your own copies of videos
you care about. See [Care](OPERATIONS.md#pictures-and-video-for-social-posts). The library holds
up to 20 GB.

## Practice with the pretend SmartPost

In one terminal:

```sh
npm run fake-smartpost
```

It prints a pretend token and the command that starts Shoutfetti pointed at it. Use that with
your demo folder (`npm run demo`), not your real data. A banner says **SIMULATED SMARTPOST**.
Nothing leaves your computer. Passing here does not show that the real service behaves the same.

## First live test

**What has been tried (2026-12-01).** On 2026-12-01 a first live run against a real SmartPost Premium account went through: it connected, listed every account, scheduled one video to one YouTube account almost a year ahead from a CSV file, and showed it as **Scheduled**. SmartPost held one post with the right title, category, visibility and time; its queue counter went up by one, matching Shoutfetti's own count; **Cancel post** removed it and the counter came back down. Not tried yet: a post publishing at its time, Instagram and X, pictures, changing a time, editing a scheduled post, texting and email.

Use an account you can safely post to, and delete the posts afterwards.

1. Connect, and check every account's network and name under **Accounts**.
2. Switch posting on. Schedule a short post of words only, 10 minutes ahead, to one account.
   Check that it shows **Scheduled**, appears in SmartPost, publishes at the right local time,
   and then shows **Published** with a working link.
3. Schedule one picture. Then one short video.
4. For YouTube and TikTok, check who can see the video before using real content.
5. Schedule a post, change its time, and check SmartPost. Then cancel it and check again.
6. Edit the words of a test post that is days away, and check in SmartPost that the video and
   every setting are as you expect and that there is still only one post.
7. Run a two-row CSV file twice. The second run must say **skip** for both.
8. Check **Accounts** for how many requests that used against your plan.

If anything differs, switch posting off and note exactly what SmartPost showed.
