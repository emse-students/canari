## P2 - Reading owed - "Mes notes" on both phones, and a profile notepad arriving in it (2026-11-26)

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: 2 bench accounts, one with a seeded users.notes (dev DB write), Mi 9T + iPhone 12
reading-procedure: Mi 9T half PASS 2026-12-11 (steps 1 and 4, text note of step 3). Left, on the Mi 9T: (3) a photo and a voice note written in "Mes notes" read on a web seat of the same account, and the loss notice on a one-device account.

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone halves are dropped (the same Svelte conversation); the Mi 9T half left is read against a web seat of the same account._

_2026-12-11: Mi 9T half PASS, see [the Mi 9T sitting](../device-readings-1-10-1-mi9t-b2.md)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

**Built, covered by tests, never run on a device** ([chat](../frontend/modules/chat.md#mes-notes---the-conversation-with-oneself-2026-11-22);
owner decisions of 2026-11-22, items 10-14, and 2026-11-25, item 3; charter principles 1 then 2,
[principes](../../principes.md)). The migration's order and idempotence are pinned by unit tests and by
core-service's PostgreSQL integration test; what no test reaches is the real outbox sending into a
real self group on a phone, and the background run at sign-in.

**What to read, on a build carrying the move:**

1. **The move.** On a test account that holds a profile notepad (write one from a build older than
   `1.8.2`, or seed `users.notes` on DEV only), sign in on one phone: "Mes notes" appears (created
   if absent, never opened by itself), holding one message "Votre bloc-notes du profil, déplacé dans
   vos notes :" followed by the notepad; the log shows `[NOTEPAD] notepad moved into "Mes notes" and
   deleted from the server`. Sign in on the second phone: the same message, ONCE.
2. **The old page.** `/profile/me/notepad` lands on the profile hub; the hub lists no notepad.
3. **Both phones** (the reading the 2026-11-22 work already owed): write, add a photo and a voice
   note in "Mes notes" on one phone, read them on the other; on an account with one device, see the
   loss notice and follow its link to the backup; the retention line is under it.
4. **The delete.** "Supprimer mes notes" (the phone menu, the desktop icon) asks first; confirmed,
   the conversation leaves both phones.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev seed `users.notes` for a test account (dev only), sign in on the Mi 9T. PASS: "Mes notes" appears holding ONE message starting "Votre bloc-notes du profil, deplace dans vos notes" and the log shows `[NOTEPAD] notepad moved into "Mes notes" and deleted from the server`.
2. Sign in on the iPhone 12 with the same account: PASS the same message, ONCE. `/profile/me/notepad` lands on the profile hub which lists no notepad.
3. Write, add a photo and a voice note in "Mes notes" on one phone; PASS they read on the other. On a one-device account the loss notice links to the backup and the retention line is under it.
4. "Supprimer mes notes" asks first; PASS confirmed, the conversation leaves both phones.
