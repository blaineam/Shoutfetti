---
title: Short links
description: Make a long link short on your own address, so texts and posts stay short, and see how many people followed it.
---

# Short links

A long link eats the room in a text, and in a post. A link like

`https://www.example.com/products/spring-collection/wreath?utm_source=text&utm_campaign=spring-2027`

can turn one text into three. Shoutfetti can make it

`https://your-address/l/k7Pq2m`

and take people to the long one when they tap it. You see **how many people followed each link**.

## Why on your own address

Phone companies often **block links from the public shorteners** (the ones everybody shares), because spammers use them. Yours is on **your own address**, which belongs to your business, so it does not get that treatment. It also works as long as you keep your address.

Anyone who has a short link can follow it, and it takes them only to the address it was made for. Nobody can use yours to make a link of their own: only you, signed in, can make one.

## What you need

Your **public address**, the one set up by `npm run setup` (see [Public pages on Cloudflare](03-public-pages-cloudflare.md)). Short links are made from it.

## Make one by hand

Open **Short links** (under **More** on a phone), paste the long link, give it a name if you like, and press **Make it and copy it**. The short link is copied for you to paste anywhere. The list shows every link, how many clicks it has had, and when it was last followed.

Delete one you no longer use. Anyone who follows it afterwards finds nothing.

## In a text

When you write a text, tick **Make long links in this text short, on my own address**. Shoutfetti shortens each long link as it makes the message, so **the preview shows the short links and the length counted is the short one**. What you approve is exactly what goes out.

Short links cost nothing to make, and the same address always gets the same short link.

## In a social post

Under **Words**, press **Make the links short**. The words change, and Shoutfetti says how many characters it saved. You can edit them after.

> **X charges more for a post with a link.** A shortened link still counts as a link there, so shortening does not make it cheaper. It does help with length on every network, and in texts.

## Short links while your computer is off

If you use a [Cloudflare Worker](03-public-pages-cloudflare.md), your short links are kept there too, so **they work when your computer is off**. Clicks that happen while it is off are counted at the Worker and added to your count when your computer comes back. If your Worker is older, Shoutfetti says so, and `npm run setup` updates it.

## What it does not do

- It does not hide where a link goes: anyone can see by following it.
- It makes no pretty names. The code is six letters and numbers, with none that look alike.
- Emails are not shortened. A long link in an email costs nothing.

## If something does not work

- **"Short links need the public address."** Run `npm run setup`, or set `SHOUTFETTI_ORIGIN`.
- **A short link shows "Not found".** It was deleted. Make it again.
- **"That is not a web address."** It must start with `https://`.
- **The count is lower than expected.** Some phones and apps check a link before showing it, and a few people tap and leave. Counts are a guide, not a promise.

See also: [Social posts and the calendar](08-social-and-calendar.md), [Your first text](06-first-text.md).
