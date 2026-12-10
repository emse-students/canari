## P3 - Reading owed - A mail from a Canari member shows their face: the reading

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built** ([mail-client D13](../mail-client.md#d13---a-senders-canari-face-lead-2026-11-30)): the
Mail tab draws the Canari profile photo of a sender whose verified school address belongs to a member
(inbox rows, the conversation, the web banner), matched on `users."schoolMailDigest"` (migration 040)
through `POST /api/users/mail-senders`.

**Provisioned 2026-11-30** ([MIGRATION](../../../infrastructure/MIGRATION.md), read back with
`gh secret list` on 2026-12-05): the two environment secrets `SCHOOL_MAIL_DIGEST_KEY` (production)
and `DEV_SCHOOL_MAIL_DIGEST_KEY` (development), each its own `openssl rand -hex 32`. Unset, the
deploy warns and every sender keeps its initials.

**The reading that closes it, on dev with two bench accounts that have a mail class** (each signed in
AGAIN after the deploy, so its digest is written):

1. Account A sends a mail to account B's school address. B's inbox row and the conversation show A's
   Canari photo; a sender outside the school (or a school sender with no Canari account) keeps the
   initials. One `POST /api/users/mail-senders` per inbox load in B's network log, its body holding
   only school addresses (no address over 320 characters); core-service logs `[MAIL_SENDER] ... matched` with no address in it.
2. B blocks A: the face turns back to initials at once; unblocked, it returns.
3. On the web with notifications allowed, a new mail from A raises a banner carrying A's photo.
4. **The coverage, measured on dev and then on production after the stable** (counts only):
   `SELECT count(*) FILTER (WHERE "schoolMailDigest" IS NOT NULL) AS with_digest, count(*) FILTER
   (WHERE "mailClass" IS NOT NULL) AS with_class FROM users`. `with_digest` grows only with FULL
   sign-ins (a session refresh writes nothing), so it starts far below `with_class`; the gap is the
   members whose face is not shown yet, recorded here with its date so the next reading sees whether
   it closes. No column anywhere holds an address.
5. A new mail on the web from a sender the page has NOT drawn raises a plain banner and NO
   `POST /api/users/mail-senders`; from a sender already drawn in the inbox, the banner carries the
   photo, still with no request.

**2026-12-06, `1.9.0-alpha.6`, Mi 9T (the owner's mail session): item 1 partial PASS.** The owner's own mails show his Canari photo in the inbox rows. A sender outside the school was not checked; items 2 to 5 still owed.
