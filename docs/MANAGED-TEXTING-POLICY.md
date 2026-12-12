# Texting in the managed edition: the customer's own phone or carrier, never ours

This is a policy and a design, not legal advice. Read it with [Compliance](COMPLIANCE.md), which holds the research and the open
multi-level-marketing question.

## The rule (owner decision, 2026-12-11)

**The service never sends a text, and has no carrier account of its own.** A managed workspace texts one of two ways, both the
customer's own: from **their own phone** through Shortcuts, or through **their own Twilio or Telnyx account**. The registration with
the carrier, the sending cost and the abuse handling sit with the customer's phone plan or carrier account, never with us. So there is
no operator approval step: texting is available to every managed workspace, and nothing is live until the customer sets up their own
number or account and confirms it themselves.

Texting stays off in two places only: **self-hosted installs are unaffected** (their own copy, their own carrier), and **the operator
can switch texting off for one workspace** (below). A carrier the service pays for does not exist and is not offered.

## How it is enforced

- A policy lives on the workspace's database handle (`db.policy.texting`) and is chosen by the code that opens the workspace, from the
  control plane (`cp_workspaces.texting_off`), **never from the workspace's own data or requests**. It is on unless the operator's switch
  is set. (`MANAGED_POLICY` is the default of a bare store, used by tests; the control plane tells each workspace process which applies.)
- With the policy off (the operator's switch): `isLive` is false whatever the database says, so nothing is queued or sent; turning texting
  on is refused (403); every `/api/texting` change is refused; incoming texts and phone-shortcut calls are ignored (404 for the phone
  routes). The workspace says the operator switched it off.
- The switch: the admin list has a **Turn texting off** action per workspace (a reason is required and recorded in the audit log). It
  restarts the workspace, which locks it until its owner unlocks it. Putting it back is the admin API only:
  `POST /cp/admin/api/workspaces/:id/texting` with `{ "enabled": true, "reason": "..." }`.
- Tests: `test/managed.test.ts` (the policy) and `test/managed-controlplane.test.ts` (open by default, the switch, the audit entry).

## What the customer is held to

- **Their own registration.** Every texting customer is their own brand with their own campaign registration (10DLC) or toll-free
  verification, in their own name. Nobody sends under another's or under ours.
- **Consent kept as today.** Opt-in only, by sign-up form or by texting the keyword, with the exact wording and time kept. The consent
  history is append-only and survives deleting a contact. Imported contact lists are never accepted as consent.
- **Confirmation before live.** The workspace refuses to go live until the customer has set up a number or account, and confirms their
  campaign is approved.
- **The multi-level-marketing rule.** The [terms](../site/src/legal/terms.en.json) tell customers not to use texting if they sell for a
  direct-sales or multi-level-marketing company, and never to send recruiting or business-opportunity messages, because carriers
  restrict them (see [Compliance](COMPLIANCE.md#1-open-risk-multi-level-marketing)). This is a terms rule the customer accepts at sign-up;
  there is no separate in-app question. The service cannot check it, which is why the operator keeps the off switch.
- **Our caps and meter still apply** (send queue, per-workspace limits).

## What we still owe

- A person who can react to a carrier or recipient complaint the same day, and a stated response time. Today that is the owner alone.
- Watching complaint and opt-out rates per workspace, with an automatic pause over a threshold, is not built; the off switch is manual.
