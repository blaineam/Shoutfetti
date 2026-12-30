# Command line and CSV

The command line uses the same server API as the web app, so the same rules apply. The server must
be running. In the project folder, run commands as `npm run cli -- <command>`. After `npm link`,
you can type `shoutfetti <command>`, as below.

## Sign in

Create a token in **Settings > Command-line tokens**. Choose only the permissions you need:

| Permission | Allows |
|---|---|
| Read | list and export, draw flyers, make address label sheets, list social accounts and posts |
| Edit | bulk changes, opt-outs, add files to the social library |
| Send | plan, send and control campaigns; schedule and cancel social posts |

```sh
shoutfetti login
shoutfetti login --url https://desk.example.com
```

Paste the token, press Return, then Control-D. It is saved to `~/.config/shoutfetti/cli.json`,
readable only by you. For scripts, set `SHOUTFETTI_TOKEN` and `SHOUTFETTI_URL` instead. Plain
`http://` is refused except for this computer. Tokens expire and can be revoked. A token can opt
people **out**, never in, and cannot change settings or create tokens.

## Contacts and consent

Bulk commands only **preview** until you add `--apply`.

```sh
shoutfetti template import > template.csv
shoutfetti contacts import customers.csv
shoutfetti contacts import customers.csv --apply
shoutfetti contacts import customers.csv --create-rows 4,9 --apply
shoutfetti contacts update corrections.csv --apply
shoutfetti contacts tag tags.csv --apply
shoutfetti consent opt-out stops.csv --channel sms --apply
shoutfetti contacts delete gone.csv --apply
shoutfetti contacts export --out contacts.csv
```

| Option | Meaning |
|---|---|
| `--apply` | Make the changes. The file is checked again and applied at once. |
| `--create-rows 4,9` | Add these possible duplicates as new people. |
| `--results out.csv` | Save the result for every row. |
| `--json` | Machine-readable output. |
| `--channel` | For opt-out: `sms` (default), `email` or `both`. |

Running a file again skips what is already up to date.

## Campaigns

Write texts and emails in the web app; these commands work for both. Sending always takes two steps.

```sh
shoutfetti campaigns list
shoutfetti campaigns send 3
shoutfetti campaigns send 3 --apply --plan PLAN_ID
shoutfetti campaigns send 3 --apply --plan PLAN_ID --at 2027-03-01T10:00:00-06:00 --wave 25 --gap 30
shoutfetti campaigns practice 3
shoutfetti runs list
shoutfetti runs pause 12
shoutfetti runs resume 12
shoutfetti runs cancel 12
```

The first step prints the counts, estimated cost and a **plan ID**. The plan works once, expires
after 30 minutes, and stops working if the message, audience, flyer or any recipient changes.
Use the same token for both steps. `campaigns practice` records what would happen and sends nothing.
`campaigns send` needs real texting, or real email, on. `--at` needs a time zone. `--wave` is people per wave and
`--gap` the minutes between waves.

`runs resume` on a send that missed its time sends it **now**.

## Social posts

Connect SmartPost and switch posting on in the web app first: a command-line token cannot do that.
Scheduling from a file needs a token with all three permissions.

```sh
shoutfetti social accounts
shoutfetti social posts
shoutfetti social upload clip.mp4
shoutfetti social template > posts.csv
shoutfetti social drafts posts.csv
shoutfetti social drafts posts.csv --apply
shoutfetti social releases    # campaigns that ride a release, and what each is waiting for
shoutfetti social auto on     # schedule drafts by themselves as room opens in SmartPost
shoutfetti social auto off
shoutfetti social schedule --drafts
shoutfetti social schedule posts.csv
shoutfetti social schedule --apply --plan PLAN_ID
shoutfetti social cancel 7
```

`social schedule posts.csv` adds any named files to your library and shows what each row would
do. **Nothing is scheduled** until the second command. The plan works once and expires after 30
minutes. At most 500 posts per file. `social upload` only adds a file to the library.

| Column | Needed | Meaning |
|---|---|---|
| `when` | yes | Date, time and time zone: `2027-03-01T10:00:00-06:00` |
| `accounts` | yes | `all`, or account numbers, names or networks separated by `;`. A name or network picks every matching account. |
| `text` | | The words |
| `media` | | File names separated by `;`, relative to the CSV file's folder |
| `story` | | `yes` to post as a Story |
| `youtube_made_for_kids` | YouTube | `yes`, `no`, or empty to leave it to SmartPost |
| `youtube_title`, `youtube_category`, `youtube_privacy` | YouTube | See [the numbers](SOCIAL.md#youtube-and-tiktok-numbers) |
| `tiktok_privacy` | TikTok | |
| `pinterest_url` | | A link starting `https://` |

`all` means every account that is ready. An unknown column, a missing time zone or an unknown
account stops the whole file before anything is planned. Each row is then checked against the
network's rules: rows that **fail** are reported, and the rest can be scheduled. A row already
waiting or scheduled says **skip**, so running a file again does not repeat posts. Changing a
row's words, minute, files or accounts makes it a new post.

`--json` and `--results out.csv` work here too.

## Flyers

```sh
shoutfetti flyers list
shoutfetti flyers render 2 --out flyer.jpg --size share
shoutfetti flyers render 2 --out dana.jpg --size mms --phone 202-555-0101
```

Pictures come out at the flyer's own size. `share` is its full size (1080 × 1350 for a tall post, the
default), `large` is twice that, and `mms` is smaller, at most 1350 pixels either way and 600 KB. Use
`--png` for a frame that has a see-through middle. `--phone` draws it for that contact; without it, for
someone with no details.

## Labels

```sh
shoutfetti labels sheets
shoutfetti labels themes
shoutfetti labels return --out return-labels.pdf --sheet 5160 --theme spring-bloom
shoutfetti labels return --out return-labels.pdf --count 12 --start 5 --outlines
shoutfetti labels template > addresses.csv
shoutfetti labels shipping addresses.csv --out shipping.pdf --sheet 5163 --message special
shoutfetti labels shipping --everyone --out shipping.pdf
```

Return labels use the return address saved in the app. A shipping file has the columns `name`,
`street`, `street2`, `city`, `region`, `postal_code` and `country`. Rows without a name, street, and
city or postal code are listed and left out. `--copies` prints more than one of each. See
[Address labels](LABELS.md) for printing.

## Server commands

Run these on the computer that holds the data. They open it directly and need no token.

```sh
shoutfetti admin setup-code
shoutfetti admin recovery-code
shoutfetti admin backup
shoutfetti admin key-path
shoutfetti admin verify backup.sfbackup
shoutfetti admin restore backup.sfbackup
shoutfetti admin restore backup.sfbackup --apply
```

`verify` and `restore` accept `--key-file path`. See [restoring](OPERATIONS.md#restoring).

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Some rows failed or need a decision |
| 2 | Wrong usage |
| 3 | Sign-in, permission or server problem |

## CSV files

The first row names the columns. Names are not case-sensitive. Unknown columns are ignored and
listed. At most 5,000 rows and 5 MB.

| Column | Also accepted | Notes |
|---|---|---|
| `first_name` | first name, firstname, given name | |
| `last_name` | last name, surname, family name | |
| `preferred_name` | nickname | Used in messages |
| `phone` | mobile, cell, phone number, mobile phone | US assumed without a country code |
| `email` | e-mail, email address | |
| `birthday` | birth date, birthdate, date of birth, dob | `3/14`, `1980-03-14`, `--03-14`, `March 14` |
| `street` | address, street address | |
| `city` | | |
| `region` | state, province | |
| `postal_code` | zip, zip code | |
| `skin_type`, `shade` | | |
| `favorite_products` | favorites | |
| `last_order`, `reorder_date` | | |
| `notes` | note | Private; never merged into messages |
| `tags` | | Separate with `;` or `\|` |
| `language` | | `en`, `de`, `es`, `fr`, `it`, `ja`, `ko`, `pt-BR` or `zh-Hans`; empty for the default |
| `custom:Name` | the field's own name | For extra fields you added in Settings |
| `sms_status`, `email_status` | | Only `opted_out` is acted on. **No file can opt anyone in.** |

**Matching:** by phone, then email, then name. Blank cells never erase information. Tags are added,
not replaced. If two rows in one file are the same existing contact, the second fails.

**Other files:** tagging uses `phone` or `email` plus `add_tags` and `remove_tags`. Opt-out and
delete use `phone` and `email`. Opting out a number that is not a contact still adds it to the
do-not-contact list.

Exports put an apostrophe before values that a spreadsheet might run as a formula, including phone
numbers starting with `+`. Importing removes it.

**vCard** (`.vcf`) works for import and update: name, nickname, mobile number, first email,
birthday, address, note and categories (as tags).
