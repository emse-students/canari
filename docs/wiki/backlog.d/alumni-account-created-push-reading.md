## P2 - Read the Alumni account-created push once its blueprint is applied

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

The new-account push of [D59](../profiles-and-access.md) changes a MiConnect blueprint
(`85-alumni-merge-push.yaml`, the enrolment login stage), which only a deploy of the MiConnect stack
applies, and its policy and webhook have never run against a real authentik. Unit tests prove Canari's
half; this reading proves MiConnect's.

**What the lead must observe, after the pre-release that carries it has deployed the blueprint to the
test stack and `infrastructure/authentik/test-enrollment-flow.py` is green (it now asserts the rule,
the transport and the shared headers mapping):**

1. Create a NEW Alumni enrolment on the test stack (an Alumni sign-in with an identity no account
   holds, whose name matches a CAS-side account). authentik records one Event
   `custom_alumni_account_created` and the transport POSTs `accountUuid` to Canari's hook.
2. Canari's core-service log shows `account-created push received` then the queue's `duplicate ...
   flagged` and `telling the admins of 1 new duplicate(s)`, and a global admin's phone receives the
   "Doublon Alumni a rattacher" push WITHOUT opening `/admin/alumni-duplicates`.
3. Replay the same webhook (or sign in again): no second push, outcome `known`.
4. An Alumni account with no matching CAS account: outcome `skipped`, no push.
5. Open the admin page afterwards: NO `found by the page reading, not flagged at creation` warning,
   and opening it sends NO push in any case (a page read never announces).
6. Make Canari's hook answer 503 once (core-service down for the first delivery): authentik
   re-delivers (read its worker log and the transport's retry count; the retry on a non-2xx is
   remembered, not verified) and the second delivery flags and announces ONCE. If authentik does NOT
   retry, say so here: the owed notice then waits for the next event, and the durable alternative
   is a bounded Canari-side outbox, not a poll.

Delete this entry once read.
