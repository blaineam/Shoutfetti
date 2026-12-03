---
title: Post to your Haven circles
description: Schedule posts to your Haven circles, sent at their time by a Haven agent running as one of your own devices.
---

# Post to your Haven circles

Shoutfetti can publish to your **Haven circles** on a schedule: a family circle, a circle of regulars, a circle of customers who asked to hear from you.

Haven has no server that can be posted to. That is on purpose: every Haven post is sealed on one of **your own devices**, so nobody else, including Haven, can read it or send one as you. So Shoutfetti does not log in to Haven. It asks a small program, the **Haven agent**, which runs as one more device on your Haven account, to post at the scheduled time.

> **The agent must be running.** It is a separate program, in the Haven project (`core/haven-agent`), that follows the contract [HAVEN-AGENT.md](../HAVEN-AGENT.md). It has been tried against a throwaway Haven account and Shoutfetti's own connection code, including a lost answer and a crash. It has **not** been tried through a tunnel or `tailscale serve`, or on Linux.

## Connect

1. Run the Haven agent and note its address and its token. The address must start with **https://**, or be `http://` on the same computer. For an agent on another machine, put it behind a tunnel or `tailscale serve`. Shoutfetti refuses any other plain `http://` address, so the token never travels in the clear.
2. Open **Social**, then **Connection**, find **Haven circles**, and paste the address and token.
3. Press **Connect Haven**. Shoutfetti checks that the agent answers, and lists your circles. Each circle appears as an account you can choose in a post.

The token is stored encrypted and never shown again. **Check for new circles** reads the list again when you join one.

## What you can post

- **Words** can go to **one or several** circles.
- **One picture or video** can go to **one** circle. Haven seals a picture or video to one circle's key, so it cannot be sent to several at once. Make a second post for another circle.
- Haven has no Stories here.

## When it is sent

At the scheduled time, Shoutfetti asks the agent, once for each chosen circle. **The agent must be running then**, and so must Shoutfetti.

Each request carries a key made from the post and the circle. The agent returns the first result for a key and **never makes a second post**, so if an answer is lost Shoutfetti asks again safely. It tries a few times, waiting longer each time, and then says the post failed.

A time that passed while Shoutfetti was off is **not posted late**.

## If something goes wrong

- **"No longer accepts this token."** The token was changed or revoked. Connect Haven again with the new one. Waiting posts fail with that message rather than going out.
- **"No longer there."** You left that circle, or it was removed. Only posts to that circle fail.
- **"Cannot reach the circle."** The agent could not reach Haven's relays. Shoutfetti waits and tries again.
- **Disconnect** holds every waiting post that was going to Haven, so none is lost or sent without it.
