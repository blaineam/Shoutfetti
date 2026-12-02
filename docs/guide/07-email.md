---
title: Email
description: Connect an email service, set up your sending domain, and send your first email.
---

# Email

Email works like texting, with a subject line. People opt in on your sign-up page by pressing a link in a confirmation email. Only people marked **Email: opted in** are ever emailed.

> **Nothing here has been tried with a real email service or mailbox.** Shoutfetti is tested against a pretend mail server. Treat your first live use as a test, and send to yourself first.

Read [Rules you must follow](11-rules.md#email-rules) before you send. Some companies limit how their sellers may email.

## What you need

1. **A domain you control** for the From address, such as `hello@yourbusiness.com`. A free webmail address will not work well through a sending service.
2. **Email authentication** for that domain: SPF, DKIM and DMARC. Your email service tells you what to add. See [Email authentication](14-glossary.md#email-authentication).
3. **A sending service** with [SMTP](14-glossary.md#smtp) access: Amazon SES, SendGrid, Gmail, iCloud Mail, Fastmail or another.
4. **A postal address** to show in every marketing email. A street address, a post office box or a commercial mailbox are all fine.
5. **Your public address** from [Public pages on Cloudflare](03-public-pages-cloudflare.md). Unsubscribe links point there.

## Set it up

The setup guide in the app is the easy way.

1. Open **Settings**, then the setup guide. Or open **Inbox**, then **Email setup**.
2. Choose who sends your email. The guide fills in the server details for Amazon SES, SendGrid, Gmail, iCloud Mail or Fastmail, and says what kind of password you need.
3. Enter your From name and address, and your postal address.
4. Press **Test the mail connection**.
5. Add the SPF, DKIM and DMARC records your service tells you to, at the company that runs your domain name.

Gmail and iCloud limit how much you can send. Provider screens change, so follow their current instructions.

### Amazon SES

- Press **Fill in for Amazon SES**, then change the region in the server name.
- Use **SES SMTP credentials**. They are separate from your AWS password and differ by region.
- New accounts start in a **sandbox**: verified recipients only. Ask Amazon for production access, and choose marketing mail.
- To learn about bounces and complaints, you publish them to an Amazon SNS topic and subscribe it to `https://your-address/hooks/ses`. Details are in [Going live with email](../EMAIL.md#amazon-ses).

### SendGrid

- Press **Fill in for SendGrid**. The user name is literally `apikey`. The password is an API key with Mail Send permission.
- Point SendGrid's event webhook at `https://your-address/hooks/sendgrid`, and turn on the signed webhook.
- Turn off SendGrid's own unsubscribe footer and click tracking.

### The unsubscribe mailbox (optional)

Connect a mailbox over IMAP and Shoutfetti reads, without changing anything, messages to your unsubscribe address, replies that ask to unsubscribe, and returned mail. A dedicated address works best. Many providers need an app password for IMAP.

## Switch it on

1. Under **Inbox**, **Email setup**, save who the email is from.
2. Save the sending server and press **Test the mail connection**.
3. Tick the readiness box and press **Switch real email on**.
4. If you want email sign-ups, turn those on too.

## Write and send

1. Open **Messages**, then **New email**.
2. Write a **Subject** line. It can use contact buttons too. Say honestly what is inside.
3. Write the message. It works just like a [text](06-first-text.md#write-the-message).
4. Check the preview. Press **In light mail** and **In dark mail** to see both.
5. Press **Send this one to my email as a test**.
6. When it looks right, **Review and send**.

Your postal address and an unsubscribe link are added for you. There are no quiet hours for email, but there is a daily limit.

## If someone agreed another way

People normally opt in from your sign-up page. If someone agreed some other way, open their contact and press **Record email opt-in**. Write down how they agreed, the words they saw, and where your proof is.

## Unsubscribes and bounces

Unsubscribes, bounces and spam reports show up under **Inbox**. Ordinary replies arrive in your own email, as usual.

Shoutfetti pauses a send if several emails bounce, get complaints or unsubscribe, or if sending keeps failing.

## First live test

Send to your own addresses at two different providers. You should see:

| Check | What to expect |
|---|---|
| Sign up on `/join`, press Confirm | One confirmation email. The contact shows opted in |
| **Send as a test** | It arrives, not in spam. Flyer and links look right in light and dark |
| The mail app's own Unsubscribe button | The contact becomes opted out |
| The link at the bottom | Shows a button. Only pressing it unsubscribes |

The full test, with what to settle, is in [Going live with email](../EMAIL.md#first-live-test).

## Practice with a pretend mail server

```sh
npm run fake-email
```

It prints the settings to enter under **Inbox**, **Email setup**: server `localhost`, port 2525, security None. The top bar says **SIMULATED MAIL SERVER**. Nothing is delivered.

If email lands in spam, check SPF, DKIM and DMARC first. See [Troubleshooting](12-troubleshooting.md).

Next: [Social posts and the calendar](08-social-and-calendar.md).
