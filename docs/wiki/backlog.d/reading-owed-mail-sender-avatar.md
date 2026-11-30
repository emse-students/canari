## P3 - a mail from a Canari member shows their face: the key to provision, then the reading

target: 1.8.5

**Built** ([mail-client D13](../mail-client.md#d13---a-senders-canari-face-lead-2026-11-30)): the
Mail tab draws the Canari profile photo of a sender whose verified school address belongs to a member
(inbox rows, the conversation, the web banner), matched on `users."schoolMailDigest"` (migration 035)
through `POST /api/users/mail-senders`.

**Owed before the reading** (a one-off, [MIGRATION](../../../infrastructure/MIGRATION.md)): the two
environment secrets `SCHOOL_MAIL_DIGEST_KEY` (production) and `DEV_SCHOOL_MAIL_DIGEST_KEY`
(development), each its own `openssl rand -hex 32`. Unset, the deploy warns and every sender keeps
its initials.

**The reading that closes it, on dev with two bench accounts that have a mail class** (each signed in
AGAIN after the deploy, so its digest is written):

1. Account A sends a mail to account B's school address. B's inbox row and the conversation show A's
   Canari photo; a sender outside the school (or a school sender with no Canari account) keeps the
   initials. One `POST /api/users/mail-senders` per inbox load in B's network log, its body holding
   only school addresses; core-service logs `[MAIL_SENDER] ... matched` with no address in it.
2. B blocks A: the face turns back to initials at once; unblocked, it returns.
3. On the web with notifications allowed, a new mail from A raises a banner carrying A's photo.
4. `SELECT count(*) FROM users WHERE "schoolMailDigest" IS NOT NULL` grows with sign-ins, and no
   column anywhere holds an address.
