# Going live with email

> **New here?** The [step-by-step guide](guide/01-start-here.md) covers email in plain words, one short step at a time: [this part](guide/07-email.md). This page is the full reference.

> **Nothing here has been tried with a real email provider or mailbox.** Shoutfetti is tested
> against a pretend mail server and made-up reports built from the providers' documentation.
> Treat your first live use as a test.

**First read [Compliance](COMPLIANCE.md#5-email).** Some companies limit how their sellers may
email. Only people who opted in are ever emailed.

## The quick way

The [setup guide](USER-GUIDE.md#the-setup-guide) fills in the server for common providers, saves
your sender details and tests the connection. Domain records, bounce reports and the unsubscribe
mailbox below are still yours to set up.

## Practice with the pretend mail server

```sh
npm run fake-email
```

It prints the settings to enter under **Inbox > Email setup** (server `localhost`, port 2525,
security None). Messages are shown in that terminal and delivered to nobody. The top bar says
**SIMULATED MAIL SERVER**.

## What you need

1. **A domain you control**, for the From address. A free webmail From address will not work well
   through a sending provider.
2. **SPF, DKIM and DMARC** for that domain, as your provider instructs.
3. **A provider** with SMTP access.
4. **A postal address** that appears in every marketing email. A street address, USPS post office
   box or commercial mailbox are accepted by the
   [FTC's guide](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business).
5. **The public https address** from [Installing](INSTALL.md). Unsubscribe links point to it.

## Providers

### Amazon SES

- Press **Fill in for Amazon SES** and change the region in the server name.
- Use **SES SMTP credentials**, which are
  [separate from your AWS password and keys](https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html)
  and differ by region. Port 587 with STARTTLS, or 465 with TLS.
- New accounts are in a
  [sandbox](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html): verified
  recipients only, 200 a day, 1 a second. Ask for production access, choosing marketing mail.
- **Bounces and complaints:** publish them to an Amazon SNS topic, enter its ARN in Shoutfetti, and
  subscribe the topic by HTTPS to `https://your-address/hooks/ses`. Shoutfetti confirms the
  subscription itself once the ARN is saved. Leave raw message delivery off.

### SendGrid

- Press **Fill in for SendGrid**. The user name is literally `apikey`; the password is an API key
  with Mail Send permission. Verify your sender.
- **Events:** point the event webhook at `https://your-address/hooks/sendgrid`, turn on the
  **signed** event webhook, and paste the verification key into Shoutfetti. Select bounce, dropped,
  spam report and unsubscribe events.
- Turn off SendGrid's own unsubscribe footer and click tracking, so your links are not changed.

### Any other SMTP server

Enter its details. To hear about bounces and spam reports, connect the mailbox they arrive in.

## The mailbox (optional but useful)

Connect it over IMAP and Shoutfetti reads, **without changing anything**:

- messages to your unsubscribe address;
- replies that ask to unsubscribe (a bare "unsubscribe" or "stop" acts at once; other wording that
  sounds like it puts the person on hold for you to decide);
- returned mail and spam reports.

Use a dedicated unsubscribe address if you can: then any message to it unsubscribes the sender.
If it is the same as your From or reply address, only mail-app unsubscribe messages count.
Ordinary replies stay in your inbox and are not copied into Shoutfetti. Out-of-office replies are
ignored. Many providers need an app password for IMAP, and some no longer allow password sign-in.

If you give an unsubscribe address, you must connect its mailbox.

## Switch on

Under **Inbox > Email setup**: save who the email is from, then the sending server, **Test the mail
connection**, tick the readiness box and press **Switch real email on**. Then turn on email
sign-ups if you want them.

## First live test

Send to your own addresses at two different providers.

| Check | Expect |
|---|---|
| Sign up on `/join`, press Confirm | One confirmation email; the contact shows opted in with proof |
| **Send as a test** | It arrives, not in spam; flyer and links look right in light and dark |
| View the message's original source | SPF, DKIM and DMARC pass |
| In that source, the DKIM `h=` list | **Includes `List-Unsubscribe` and `List-Unsubscribe-Post`** |
| The mail app's own Unsubscribe button | The contact becomes opted out |
| The link at the bottom | Shows a button; only pressing it unsubscribes |
| SES: send to `bounce@simulator.amazonses.com` and `complaint@simulator.amazonses.com` (add them as contacts) | A notice appears; the address bounces or is opted out |
| SendGrid: a deliberately bad address at your own domain | A bounce notice appears |
| With a mailbox: reply "unsubscribe" | Opted out within about 10 minutes |

Settle these, which the documentation we read did **not** answer:

- Whether SES keeps and DKIM-signs the one-click headers. Without signing, mail apps may not show
  one-click.
- Amazon's pages **disagree** about which fields an SNS signature covers. If the subscription does
  not confirm or reports are refused (403), this is the first suspect.
- Whether SendGrid sends `spamreport` or `spam report` (both are accepted), and the exact format of
  its verification key.
- Whether Shoutfetti's mailbox sign-in works with your provider.

## How email sending stays safe

Just before each email: real email is on and the send not paused; the contact still exists, has the
same address, is opted in, not unsubscribed, bounced or on hold; subject and body have nothing like
a placeholder; the footer details exist; the flyer draws.

| Risk | What happens |
|---|---|
| Unsubscribe while the computer was off | With a mailbox, it is read before sending. SNS and SendGrid retry reports on their own schedules. One-click requests need the computer reachable. |
| Unclear send | Held for your decision, never retried by itself |
| Server says try later | Retried with growing waits; a send pauses if it keeps happening |
| Duplicate or shared addresses | One copy per campaign per person and per address |
| Several bounces, complaints or unsubscribes, or repeated failures | The send pauses |
| Someone abusing the sign-up form | 1 confirmation per address a day, 3 a month, 50 a day overall; never to an unsubscribed address |
| Link scanners | Opening a link never confirms or unsubscribes |
| Restore of an old backup | Email switches off; unfinished sends are cancelled |

There are no quiet hours for email. The daily limit applies to the last 24 hours.

## The law, briefly

The [FTC's CAN-SPAM guide](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business)
asks for honest sender and subject lines, identification as an ad, a postal address, a clear way to
opt out that works for at least 30 days, opt-outs honored within 10 business days, and no more than
a reply or one web page to opt out. Shoutfetti adds the footer and links and acts at once; **honest
subjects and content are yours.** Other countries have their own laws. This is not legal advice.

## Sending while your computer is off

With a [Cloudflare Worker](CLOUDFLARE.md#sending-while-your-computer-is-off) the Worker can send what you have approved, so the computer may sleep. It uses the same mail server and the same rules (daily limit, pauses, waves, unsubscribes). A mail server that needs port 25 cannot be used this way.
