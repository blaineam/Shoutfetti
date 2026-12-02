---
title: Repeating sends
description: Send a message again by itself every month or week, or around a holiday: a birthday-month treat on the 1st, a sale before Black Friday.
---

# Repeating sends

A **repeating send** is a message that goes out again by itself, so you write it once. Use it for things like:

- a birthday message on the **1st of every month**, to people whose birthday is that month;
- a **sale before Black Friday**, a note before **Mother's Day**, a **first day of spring** offer, every year;
- a weekly reminder every Friday.

> **It sends without asking.** Nobody checks each time before it goes out. That is how you asked for it to work, so it is worth five minutes to set up carefully. [What keeps it safe](#what-keeps-it-safe) is below.

## Set one up

1. Write the message first, under **Messages**, the same way as any other. This is the message that will repeat.
2. Open **Repeating sends** (under **More** on a phone) and press **New repeating send**.
3. Pick the **message**. Give it a **name** if you like.
4. Choose **how often**:
   - **Every month**: a day from 1 to 28, or the last day.
   - **Every week**: a day of the week.
   - **Around a holiday, every year**: pick the holiday, and how many days **before** it to send. Shoutfetti works out the date each year, including Easter and Thanksgiving.
   - **On a date of your own, every year**: a month and a day, and how many days before.
5. Pick the **time of day**. The page shows the next times as you choose, so there is no surprise.
6. Choose **who gets it**: everyone the message is for, or **people whose birthday is this month** (or next month). Each time, Shoutfetti counts the month it is sending in.
7. Optionally set **Stop after**. Do this whenever the message mentions a price, a date or an offer.
8. Tick **I understand this sends by itself every time**, and press **Start repeating**.

<!-- holidays -->
The holidays are the common United States ones: New Year's Day, Valentine's Day, St. Patrick's Day, the first days of spring, summer, fall and winter, Easter, Mother's Day, Memorial Day, Father's Day, Independence Day, back to school, Labor Day, Halloween, Thanksgiving, Black Friday, Cyber Monday, Christmas Eve, Christmas and New Year's Eve. For any other day, use **a date of your own**.
<!-- /holidays -->

Repeating sends also appear on the **calendar**, with a dashed edge, so you can see the year ahead.

## What keeps it safe

- **It is a normal send every time.** Each time, Shoutfetti makes a fresh copy of your message and sends it exactly like any other send. People who have opted out since last time are left out, STOP still works, and texts keep to your sending hours and daily limit. Anyone who got the last one gets this one too.
- **A time that was missed is skipped, not sent late.** If your computer was off when it was due, and it is more than a day and a half past, Shoutfetti skips it and writes that down. A sale may be over, and an old message is worse than none.
- **Your promise is watched.** Your sign-up page tells customers how many texts to expect a month. If your repeating texts could add up to more, the page warns you.
- **You can stop it any time.** **Pause** a schedule, **Skip the next one** for one time only, give it an **end date**, or **Delete** it. A schedule that is paused sends nothing.
- **Every time is written down.** Under each schedule you see what happened the last few times: sent to how many people, or why it was skipped, such as texting being switched off or nobody being in the audience.
- **It cannot send twice.** A restart or a crash can cost you one occurrence. It can never send the same one twice.

## Good habits

- Keep the message **timeless**, or add an end date. "Our spring sale is on now" is fine every year. "20% off until the 14th" is not.
- Re-read the message and the audience a few times a year.
- Use **Skip the next one** when you know an offer is not running.
- Birthday messages: choose **people whose birthday is this month**, and send on the 1st or the 15th.

## What it does not do

- It does not send reorder reminders on a customer's own reorder date. That is not built.
- Holidays are the United States ones. Another country's holidays can be added as dates of your own.
- It uses the first time zone you picked for sending hours. A schedule at 9 AM goes out at 9 AM there.
- With a [Cloudflare Worker sending for you](03-public-pages-cloudflare.md#send-while-this-computer-is-off), the computer still has to be on when a repeating send **comes due**, because it is the computer that plans it. A time missed by more than a day and a half is skipped.
