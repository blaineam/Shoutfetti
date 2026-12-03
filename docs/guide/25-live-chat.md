---
title: Live chat
description: Talk with visitors to your website while they are there, and take a message when you are not.
---

# Live chat

A small chat button on your website. A visitor taps it and writes to you. You answer in Shoutfetti, in **Chat**, as they type. When you are not there, they leave a message and an email address instead, and you read it later.

Everything stays on your own address. The chat loads one script from your Shoutfetti and talks to nothing else: no outside chat service sees your visitors.

## Before you start

You need your **public address** (see [Public pages on Cloudflare](03-public-pages-cloudflare.md)) and a website where you can paste a line of code. A website builder usually has a place for "custom code" or "footer code".

## Add the chat to your website

1. Open **Chat**, then **Websites and rules**.
2. Give the website a name, and type its address, such as `https://www.example.com`. Only pages on that address can show your chat. If you have several, separate them with spaces. `https://*.example.com` means every subdomain.
3. Press **Add website**, then copy the code shown and paste it on every page where the chat should appear, just before the closing body tag.

Open your website. A round button appears in the corner. Open it and send yourself a message.

The developer's reference, with every option, the limits and the sign-up API, is in [Live chat and sign-up API](../CHAT-API.md).

Each website can also have its own **button color** and a **first line** shown to visitors while you are here, set on its card under **Websites and rules**. Leave them empty for the default purple and wording.

## Answering

Open **Chat**. A new message shows at once, with a number on **Chat** in the menu. Choose a conversation, read it, and write your reply. Press **Tell me about new messages** to get a notice from your browser when one arrives while you are on another page or window.

Above the list, choose **Open**, **Unread**, **Left messages** or **Closed**, or type a few words in **Search** to find a name, an email address, something said, or a page.

- **Quick replies**: under **Websites and rules**, save answers you send often. While replying, choose one from the **Quick reply** menu, change it if you like, and send.
- **Save as a contact** (shown when the visitor gave an email address) keeps their name and address with your other contacts, tagged **Chat**. It is only a record: nobody can be emailed or texted because of it, only after their own [opt-in](05-contacts-and-consent.md).
- **Close it** puts a conversation away. It opens again if you answer it.
- **Block** refuses further messages from that visitor.
- The **download** button saves the conversation as a text file, to keep or send on.
- The trash can **deletes the conversation** and everything in it for good.

## When you are away

Visitors are asked to **leave a message and an email address** when:

- you press **Mark me away**,
- it is outside your **opening hours** (set them under **Websites and rules**: the days, the times and the time zone; leave it off to be available whenever a window is open), or
- no signed-in Shoutfetti window is open (the computer is off, or Shoutfetti is not open anywhere).

The messages wait in **Chat**, marked *Left a message*. Write to the email address to answer. If you also reply in Shoutfetti, the visitor sees it if they come back to the chat.

If your public address is on a Cloudflare Worker, the Worker keeps messages left while your computer is off and hands them over when it is back. A Worker cannot pass a live conversation to your computer, so with a Worker visitors can leave messages but not chat live. See [Moving to a Cloudflare Worker](15-move-to-worker.md).

## Email addresses and consent

A visitor can give their email address so you can answer. **That does not make them a contact, and it never adds them to your mailing list.**

If they also tick *Also email me news and offers*, they get the usual email with a **confirm** button. Only when they press it do they become a contact who may be emailed, and their [consent history](05-contacts-and-consent.md) records the words they saw and where they signed up. The chat never opts anyone in to texts.

## Keeping out junk

- Only the website addresses you list can use the chat.
- Visitors are limited in how much and how often they can write, and a hidden box catches robots.
- Under **Refuse messages**, block an email address, a whole email domain, or a word.
- Conversations are **deleted after 90 days** by default. Change that for each website, or use 0 to keep them until you delete them. Your visitors' addresses are never stored, only a scrambled mark used to stop abuse.

## Newsletter sign-ups from your website

If your website has its own sign-up form, it can send each sign-up to Shoutfetti with proof of consent, so the person lands in the right list. They still confirm by email first. Create a token that can do only this under **Settings**, then follow [Live chat and sign-up API](../CHAT-API.md#newsletter-sign-up-api).
