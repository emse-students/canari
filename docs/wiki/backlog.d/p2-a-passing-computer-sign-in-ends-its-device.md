## P2 - Reading owed - A passing-computer web sign-in ends its device, so one-off visits stop minting orphans

target: 1.10.1
reading-bucket: C
reading-also: G
reading-when: now
reading-fixtures: one test account, dev DB write on expiresAt (allowlist)
reading-procedure: Tick the passing-computer box and sign in; GET /api/auth/sessions shows visitor:true; sign out; chat-delivery logs [VISITOR_END] for the device; x3; PASS = no new browser orphan in [ORPHAN_DEVICES] (dev, then production read-only) and the bench phone's roster pass removes the leaf. Deadline: move expiresAt back, PASS = "[VISITOR] ... reached their deadline" then [VISITOR_END].

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's decision of 2026-12-03 ([decisions, item 6](../decisions/owner-decisions-of-2026-12-03.md#6-a-web-sign-in-can-be-temporaire-the-passing-computer-ordinateur-de-passage)),
answering the orphan-device measurement (216 of 233 orphans are browsers). Built: the login box, the
`visitor` session (migration 037, a 12-hour lifetime from the sign-in, a browser-session cookie), the device
retirement written by every ending of the session into the push-ending outbox, chat-delivery's
`visitor-end` route sharing the owner's delete sequence, and the browser's erasure at the sign-out or
the next refused refresh ([visitor-sign-in](../visitor-sign-in.md)). It ships in `1.8.7`; the entry
closes when the reading below is taken and `[ORPHAN_DEVICES]` stops counting new browsers.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev with a desktop browser (CDP) and a test account, tick the passing-computer box, sign in, sign out. PASS: chat-delivery logs `[VISITOR_END]` for the device and `GET /api/auth/sessions` shows `visitor: true` while signed in.
2. Read-only count in `[ORPHAN_DEVICES]` (dev, then production logs read-only): note the count of browser orphans before the sitting.
3. Repeat three passing visits; PASS: `[ORPHAN_DEVICES]` counts no new browser device for them, and the bench phone's roster pass removes the leaf.
4. The twelve-hour deadline: move `expiresAt` back on dev for a closed-browser session; PASS: the sweep logs `[VISITOR] ... reached their deadline` and `[VISITOR_END]`.
