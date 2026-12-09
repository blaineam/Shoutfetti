---
title: Send your first text
description: Write a message, preview it, test it on your own phone, then send it safely.
---

# Send your first text

You have approval from Twilio and a few contacts who said yes. Now you send a text. Go slowly the first time.

> **Texting has been tried with real accounts**, and is also tested against a simulator. Your own number or carrier may differ, so treat your first real send as a test. Send to yourself first, then to one or two people who know it is a test.

## Practice first, with no risk

You can rehearse the whole thing with a pretend Twilio. Nothing reaches a phone.

1. In Terminal, in the Shoutfetti folder, run:

   ```sh
   npm run fake-twilio
   ```

2. It prints a start command and pretend account details. Run that command in a second Terminal window.
3. Open **Inbox**, then **Texting setup**, and enter the pretend details.
4. Switch texting on. The bar at the top says **SIMULATED CARRIER**.

If you want made-up people in it, run `npm run demo` first.

## Read the bar at the top

The bar at the top of every page tells you what is real.

- **Practice mode.** Nothing is texted, emailed or posted.
- **Real texting is on.** Pressing Send reaches real people, and may cost money.

## Write the message

1. Open **Messages**, then **New text message**.
2. Type your message.
3. To use someone's details, press **+ Greeting**, **+ First name** or **+ Another detail**. They show up as purple buttons. **You never type brackets or codes.**
4. For each purple button, say what to use when a person does not have that detail. For a first name you might use "friend". Or leave it blank.
5. **+ Optional sentence** adds words that only some people see, such as a birthday line.
6. Choose a **flyer** if you want to send a picture. See [Flyers and labels](09-flyers-and-labels.md).
7. Choose **who it is for**: everyone, certain tags, or a birthday month.

Your business name and "Reply STOP to unsubscribe" are added for you.

## Preview real people

![Previewing what one person will receive](../images/preview-light.png)

Use the preview arrows to flip through real contacts. Always check two:

- **Fewest details.** Does the text still make sense when details are missing?
- **Longest.** Does it still fit?

A final check blocks anything that still looks like a leftover placeholder.

## Test on your own phone

1. Press **Send this one to my phone as a test**. It appears when real texting is on.
2. Look at it on your phone. Is the picture right? Do the links work?

## Send it

1. Press **Review and send**.
2. Check how many people will get it, and how many are skipped, and why.
3. Choose **now** or **schedule it**. You can also **send in waves**, a few people at a time.
4. Press **Send**.

Texts only go out during your allowed hours. If you press Send at night, they wait until morning. See [Rules you must follow](11-rules.md#quiet-hours).

## Watch it go

Open **History**. Each send is listed. You can **Pause**, **Continue** or **Cancel** one that is not finished.

Shoutfetti pauses a send by itself if many texts fail, or several people opt out.

If a text shows **Unclear**, Shoutfetti cannot tell whether it went out. Check Twilio's log before choosing **Send again**, or that person may get it twice.

## Replies

![The inbox, with a message that may be asking to stop](../images/inbox-light.png)

When real texting is on, customer replies are **forwarded to your cell**. The forwarded text shows their name and number.

> **Careful.** Replying to the forwarded message does not reach your customer. Tap their number and text them from your own phone.

- **STOP** is handled for you, at once.
- If someone writes something like "please stop texting me", Shoutfetti **holds** campaign texts to them and asks you to decide. If you are unsure, opt them out.

## The first live test

Before you text real customers, do this with your own phone and one helper:

| Test | You should see |
|---|---|
| Sign up on your `/join` page, reply YES | A confirmation text, then "subscribed". The contact shows as opted in |
| Text JOIN from another phone, reply YES | The same |
| **Test to my phone** with a flyer | The picture arrives and looks right |
| Send a message to just your helper, using a tag | It arrives. History says delivered |
| Helper replies with ordinary words | It appears in the inbox and on your cell |
| Helper replies **STOP** | They show as opted out, and exactly one confirmation reaches them |
| Helper replies **HELP** | Exactly one help reply |
| Send to them again | They are skipped |

Write down anything that differs. The full list, with what to settle, is in [Going live with texting](../TEXTING.md#5-first-live-test).

## Who answers STOP and HELP

By default **Twilio** answers STOP and HELP, and Shoutfetti stays quiet. You can see this under **Inbox**, **Texting setup**, **Who answers STOP and HELP?**. If people get two STOP replies, make sure it is set to Twilio.

## How sending stays safe

Just before each text, Shoutfetti checks again that real texting is still on, the send is not paused, the person is still opted in, and nothing looks like a leftover placeholder. It also reads recent incoming texts from Twilio, so a STOP that came in while your Mac was off is applied first. If it cannot check, it sends nothing. The full list is in [Going live with texting](../TEXTING.md#how-sending-stays-safe).

Next: [Email](07-email.md).

## Sending the same message again

To send a message every month, every week or around a holiday without remembering to, use a [repeating send](17-repeating-sends.md).
