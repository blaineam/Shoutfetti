# Going live with texting

> **New here?** The [step-by-step guide](guide/01-start-here.md) covers texting in plain words, one short step at a time: [this part](guide/06-first-text.md). This page is the full reference.

> **Tried with real accounts.** Texting has been run by the owner with real accounts, and is also
> tested against a simulator built from Twilio's documentation. Your carrier or number may differ, so treat your first live use as a
> test: yourself first, then one or two people who know it is a test.

**First, read [Compliance](COMPLIANCE.md).** For some businesses, including multi-level marketing,
carriers or Twilio may refuse. Get an answer before paying for registration.

## Practice with the simulator

You can rehearse everything, with no Twilio account and nothing reaching a phone. In one terminal:

```sh
npm run fake-twilio
```

It prints a start command and pretend account details. Run that command in a second terminal, open
**Inbox > Texting setup**, enter the details, and switch texting on. The bar at the top says
**SIMULATED CARRIER**. Texts the app would send are printed by the simulator. The command uses the
demo folder; run `npm run demo` first if you want people in it.

## Checklist

### 1. In Shoutfetti

- **Settings:** business name and the footer. The footer must name the business and say
  "Reply STOP to unsubscribe".
- **Inbox > Texting setup:** contact email (shown publicly), your cell for forwarding, the number customers
  may text directly (optional), the most texts per month you will send, your customers' time zones
  and sending hours.
- Read your public `/terms` and `/privacy` pages. They are a starting point, not legal advice.
- [Install](INSTALL.md) with your public https address.

### 2. With Twilio

- Create the account and buy a **local** number that can send picture messages. Do not use
  toll-free for multi-level marketing (see [Compliance](COMPLIANCE.md)).
- Complete **A2P 10DLC** registration. [Filling in Twilio's registration](TWILIO-FORM.md) lists
  every answer, and `npm run twilio-answers` prints them filled in. A business without a tax ID
  uses the **Sole Proprietor** path, which has no separate "marketing" use case: the description
  says the messages are marketing. Describe both ways people opt in, and give your `/join`,
  `/terms` and `/privacy` addresses. The form shows a "not open yet" notice until you switch
  texting on.
- Wait for approval.
- **Incoming texts** are connected from Shoutfetti in step 3. If you use a Messaging Service, its
  own inbound settings can override the number's: set `https://your-address/hooks/twilio/inbound`,
  method **POST**, there. Delivery reports need no setup: each message asks for them.
- If you protect media with HTTP authentication in Twilio, pictures customers send may not
  download. Twilio's documentation says that setting needs an API key, which Shoutfetti does not use.

### 3. Connect

The [setup guide](USER-GUIDE.md#the-setup-guide) is the easy way. Or in **Inbox > Texting setup**,
enter the Account SID, Auth Token and your number, **Save**, then **Test connection**. The token is
stored encrypted and never shown again.

Under **Incoming texts**, press **Connect incoming texts**. This changes one setting in Twilio:
where that number delivers texts (its SMS webhook, method POST). If it already has another
address, you see it first and must confirm. Shoutfetti refuses if a Twilio application controls
the number. This has been tested only against the simulator: check the setting in the Twilio
Console during the live test.

### 4. Switch on

Tick the approval box and press **Switch real texting on**. Then tick **Accept sign-ups on the web
form** and save.

On first switch-on, Shoutfetti reads the number's incoming texts from the last 30 days and applies
any opt-outs. If the number was used elsewhere before, old texts will appear in the inbox.

### 5. First live test

Use your own phone and one willing helper. Check each:

| Test | Expect |
|---|---|
| Sign up on `/join`, reply YES | Confirmation text, then "subscribed"; contact shows opted in with the proof |
| Text JOIN from another phone, reply YES | The same |
| **Test to my phone** with a flyer | Picture arrives and looks right |
| Send a message to just your helper (use a tag) | It arrives; History shows delivered |
| Helper replies with ordinary words | Appears in the inbox and on your cell |
| Helper replies **STOP** | Opted out in Shoutfetti; **exactly one** confirmation reaches them |
| Helper replies **HELP** | **Exactly one** help reply |
| Send to them again | Skipped |
| Helper texts JOIN, then YES | Opted in again. Note any extra automatic message from Twilio |
| Turn the Mac's Wi-Fi off, have the helper text STOP, turn it on | Opt-out applied before anything else is sent |

Two things to settle in this test, because Twilio's documentation did not answer them:

- **Does a plain STOP still reach Shoutfetti** when Twilio answers it? If not, Shoutfetti learns of
  it from the missed-message check, or from error 21610 on a later send.
- **How does Twilio treat YES and START?** Look for a duplicate automatic reply.

## Who answers STOP and HELP

By default Twilio does, and Shoutfetti stays quiet (**Inbox > Texting setup > Who answers STOP and
HELP?**). Choose Shoutfetti only if Twilio's replies are turned off. With Twilio's Advanced
Opt-Out, Twilio reports what it matched and Shoutfetti does not reply.

## How sending stays safe

Just before **each** text, Shoutfetti checks again that:

- real texting is still on, and the send has not been paused or cancelled;
- the contact still exists, is opted in, is not on the stop list or on hold, and still has the same number;
- the words contain nothing that looks like a placeholder, and the flyer draws without problems.

Around that:

| Risk | What happens |
|---|---|
| The Mac was off when someone texted STOP | Before sending anything, and every 10 minutes, it reads recent incoming texts from Twilio. If it cannot, nothing is sent. |
| A crash or timeout mid-send | Marked **unclear** and the send pauses. It is settled automatically only if Twilio's records clearly show it. Otherwise you decide. Twilio's documentation shows no way to retry a send safely. |
| Running a send twice | A database rule allows one live copy per person per message. To send again on purpose, make a copy of the message. |
| Edits after approval | What you approved is stored and sent. A preview stops working if anything changed before you confirmed. |
| Sent too late | If it was off or offline for over an hour, overdue sends wait for your OK. |
| Night-time texts | Campaigns wait for your hours in every chosen time zone, never earlier than 8 AM or later than 9 PM. Replies to something a customer just sent are not delayed. |
| Something going wrong | Pauses after 5 failures in the last 10, or when opt-outs reach 3 (or 5% of a large send). Daily limit, adjustable. |
| Carrier says they opted out (21610) | Opted out here too. |
| Someone uses your form to pester a stranger | At most 1 confirmation per number per day, 3 per month, 50 a day overall; never to a number that opted out. |
| Forged webhooks | Rejected unless signed with your Twilio token. |
| Restoring an old backup | Texting switches off and unfinished sends are cancelled. |

Quiet hours use the time zones you tick, not each customer's location. **Some states have stricter
rules**, including narrower hours. Check the rules where your customers live.

## Sending while your computer is off

With a [Cloudflare Worker](CLOUDFLARE.md#sending-while-your-computer-is-off) you can let the Worker
send what you have approved, so the computer may sleep. Everything above (consent, limits, hours,
STOP, the stop on many failures or opt-outs) applies the same way. The one rule that differs: a
message the Worker could not confirm is never repeated for you, and cannot be retried from History.

## Costs

Twilio charges for the number, registration, each text segment or picture message, and carrier
fees. Prices change, so check Twilio. Enter your rates in **Settings** to see estimates before you
send. Replies, confirmations, forwards and tests are texts too.
