# Texting in the managed edition: off until these are designed

This is a policy and a design, not legal advice. Read it with [Compliance](COMPLIANCE.md), which holds the research and the open
multi-level-marketing question.

## The rule

**Texting is off for every managed workspace.** The managed edition starts with email and social posting. Self-hosted installs are not
affected: an owner who runs their own copy uses their own carrier account and is their own sender.

Why texting is different: a managed workspace's customers would send through numbers and registrations that carriers tie to a
**brand**. If a customer's messages are reported as spam, the carrier acts against the registration, and if we put many customers
under one registration, against all of them and against us. Email and social posts do not have that shared-fate problem to the same
degree. Texting also carries the heaviest legal exposure (consent rules, quiet hours, content restrictions), and the multi-level
marketing question in [Compliance](COMPLIANCE.md#1-open-risk-multi-level-marketing) is still unanswered by a carrier.

## How it is enforced

- A policy lives on the workspace's database handle (`db.policy.texting`) and is chosen by the code that opens the workspace
  (`WorkspaceStore`), from the control plane, **never from the workspace's own data or requests**. Managed workspaces get
  `texting: false` (`MANAGED_POLICY`). Self-hosted installs get `true` (`SELF_HOSTED_POLICY`).
- With the policy off: `isLive` is false whatever the database says, so nothing is queued or sent; turning texting on is refused
  (403); every `/api/texting` change is refused; incoming texts and phone-shortcut calls are ignored (404 for the phone routes); the
  sign-up pages do not offer text.
- Tests prove each of these (`test/managed.test.ts`). There is no setting for a customer to flip. The only way on is an operator
  opening the workspace with `texting: true`, which should happen only when every item below is true for that customer.

## What must exist before a customer's texting is switched on

Each item is a gate. Nothing here is built yet.

1. **A registration of their own.** Every texting customer is a separate brand with their own campaign registration (10DLC) or
   toll-free verification, in their own name and with their own sample messages. No customer sends under another's or under ours.
   Whether that is done with their own carrier account (simplest and safest: they bring their own, as self-hosters do) or as a
   reseller of a carrier (we register them as sub-brands; more work, more liability) is an owner decision. **Recommended first: bring
   your own carrier account**, so the carrier's relationship, registration and abuse handling are the customer's.
2. **The multi-level-marketing gate.** Before texting is considered for anyone, the customer states whether they sell for a
   direct-sales or multi-level-marketing company. If yes or unsure: no texting, and no recruiting or business-opportunity messages
   ever, whatever the plan. Until a carrier answers the open question, this is a hard no for such customers. (Email and social are
   not blocked by this gate, though each network and mail provider has its own rules.)
3. **Proof of consent kept as today.** Opt-in only, by sign-up form or by texting the keyword, with the exact wording and time kept.
   The consent history is append-only and survives deleting a contact. That already exists and must not be weakened for managed use.
4. **Abuse handling.**
   - Rate limits per workspace that we set, lower than the carrier's, and a daily cap that grows with a clean record.
   - A complaint and opt-out rate watched per workspace, with an automatic **pause** over a threshold.
   - A way for us to **suspend a workspace without reading it** (stop its process, revoke its tokens).
   - A written acceptable-use policy and a stated response time to a carrier or recipient complaint.
   - Imported contact lists are never accepted as consent; the product already blocks texting an imported person who has not opted in.
5. **A person on call.** Someone must be able to react to a carrier complaint the same day. Today that is the owner alone, with 24+ other
   apps. If that is not true, texting stays off.
6. **Terms and privacy for the managed edition** that say what we store, who can see it (see [what operator access means](MANAGED.md#what-the-managed-edition-protects-and-what-it-does-not)), and what we do on a complaint.

## The model, and the first managed customers

The managed edition is **paid from the start with open sign-up** (owner decision, 2026-12-10), and a customer **brings their own texting
account** (Twilio or Telnyx): carrier registration, sending costs and abuse handling sit with their own provider account, not ours. Item 1
above is therefore settled as bring-your-own. Texting is **still off by default** for every managed workspace until the rest of this
policy is done, because open sign-up means we cannot know who they are and the multi-level-marketing question is unanswered. Email and
social posting are available from day one. The owner's mother is the first customer.

## Decisions needed (owner)

- (Settled: bring-your-own carrier account.)
- Whether texting is ever offered to customers who sell for a direct-sales company, and on the answer to the carrier question.
- Who handles complaints, and the response time we promise.
