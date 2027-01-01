## Mail client: readings on a phone and in production once the school reopens on 2027-01-04

target: 1.12.6

_2026-12-30: retargeted from `1.12.5` (lead). The phone readings stay in this entry (no `Reading owed - ` file): the lead reads them on the Mi 9T once the alpha is installed. The production readings wait for the school's reopening on 2027-01-04, so none can be taken in `1.12.5`._

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The mail client for the school mailbox (Partage), in four lots (owner, 2026-11-27)


The design, the decisions and every measurement are on [mail-client](../mail-client.md), the only copy. The four lots (transport, the Zimbra client, the screens, Android notifications) are built and shipped, and the production relay and `mail_mode` are on (`/api/version` reports `mail: on`). Nothing is left to BUILD here (2026-12-28): every section below is a reading (production, the owner or a phone), its decisive log line already in the build, and the school's own services are closed until 2027-01-04, so none can be taken before.

### The mail eligibility readings, owed once lot 1 and its claim ship: real MiConnect sign-ins and the "Activer le mail" button (lead, 2026-11-28)


**Not a `Reading owed` entry, on purpose**: the readings below need real MiConnect sign-ins with the claim applied ([mail-client-transport](../mail-client-transport.md#eligibility); the relay and the Mail switch are on, `/api/version` says `mail: on`), so they are read on production by the lead and are not a gate on a stable.

**What is built** (lot 1, #4198; [eligibility](../mail-client-transport.md#eligibility)): MiConnect's
`school_mail` claim for CAS-created accounts on `etu.emse.fr` and `emse.fr`, stored by core-service as
`users."mailClass"` only from a sign-in GRANTED the scope, and the device's copy of the address for the
mail sign-in's prefill. 

**The readings that close it**, on production:

1. **A CAS student account** signs in from a client that asks for the scope: its `mailClass` is
   `student`, and the device holds its `@etu.emse.fr` address.
2. **A CAS staff account** the same: `mailClass` is `staff`.
3. **An older client** (one that does not ask for `school_mail`) signs in on an account with a class:
   the class is LEFT as stored, never cleared.
4. **An Alumni-created account** signs in: its `mailClass` stays NULL, and no address reaches the device.
5. **The activation card** (2026-12-08, [the card](../mail-client-transport.md#the-activation-card-owner-2026-12-08)): an account signed in before the stable (`schoolMailAddress()` is `null`) has no Mail tab and sees "Ton mail de l'ecole arrive dans Canari" on the feed; "Activer" goes through MiConnect once, the class is stored, the address is on the device and locked on the sign-in, and the tab appears. The cross hides the card for good. A 4005 met in the list shows the same MiConnect link under its sentence.
6. **What Partage answers when the mailbox is gone** (lot 2's D8, #4205; review of 2026-11-29): the
   session erases the device's mail data only on `account.NO_SUCH_ACCOUNT` answered to its OWN
   `AuthRequest`/`GetInfoRequest`. Zimbra commonly answers an unknown account with
   `account.AUTH_FAILED` instead (no account enumeration); if Partage does, D8 never fires and a closed
   mailbox reads as a refused password (the remembered one forgotten, nothing said about the closure).
   The reading: one `AuthRequest` for an address on `etu.emse.fr` that has no mailbox, its fault code
   re-designed on a fact that does separate the two (a pull request, not a note). **The decisive line is built** (2026-12-25): the in-app log says `the AuthRequest was answered <code> (<kind>)` ([procedure](../mail-client-transport.md#d7---the-typed-errors)); what is left is the single sign-in.

The production reading closes the entry (production access: the lead).

### P3 - Mail reactions: sending one, and the dev readings of receiving them


Owner asked 2026-12-14. The design is [mail-reactions](../mail-reactions.md) (formats, what the client
receives, both sides). **Receiving, sending, "already sent is shown as sent and never sent twice" (1.11.1) and
no new-mail notification for a reaction (page and Android native watch, [decision](../decisions/2026-12-17/mail-list-density-and-day-groups.md)) are built.** What is left (the reaction still counting in the server's unread number is kept on purpose, owner 2026-12-28, [mail-reactions](../mail-reactions.md#principles-and-refusals)):

1. **The reads on a school mailbox, taken by the owner in production after the release** (owner, 2026-12-16: "Publie, je
   testerai en prod": no longer a gate on a stable, [decision](../decisions/2026-12-16/mail-composer-follow-up.md)): Partage returns
   `In-Reply-To` for a `header` read, `cd: reaction` for an RFC 9078 part and its content, the French Outlook fallback
   wording (which the banner rule also reads), and the raw-message send keeps `From`, files a Sent copy and keeps the
   RFC 9078 part first; Outlook and Gmail draw the reaction. Until then every failure shows the message as today and logs it.

Delete this section when the reads above are done.

### P3 - Mail design: the benchmark improvements that need more than styling


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Owner feedback 2026-12-08 (flat fields, scrollable suggestions, one header) shipped; the benchmark against Gmail, Apple Mail, Outlook mobile, Spark and Material 3 ([mail-client](../mail-client.md#the-design-pass-2026-12-08)). **Built:** the profile and launcher in the common phone header (2026-12-09), configurable swipes (2026-12-10), the reader's quote behind "..." and a tap-to-expand recipient list, and (2026-12-17, [decision](../decisions/2026-12-17/mail-list-density-and-day-groups.md)) sticky day headings, a per-device preview length and thumbnails on the composer's picture chips. Search in the header (Gmail) is built (2026-12-20, [mail-client](../mail-client.md#the-design-pass-2026-12-08)); its phone reading is owed (magnifier, keyboard, close, the "+"). What is left: the phone reading of the unsubscribe link.

Snooze and RFC 8058 one-click unsubscribe are refused ([decision](../decisions/2026-12-24/mail-snooze-and-one-click-unsubscribe-refused.md)). The "Unsubscribe" link is built (2026-12-24, [mail-client](../mail-client.md#the-design-pass-2026-12-08)); its phone reading (a newsletter with a `mailto:` entry, then one with only `https:`) is owed with the build that carries it (1.12.4).

Not built on purpose: collapsing a signature in the reader (no trustworthy marker, charter 2), see the decision page.

### P3 - the new-mail notification's Canari face: two phone readings owed

_Built and merged 2026-12-20 (#5078); the mechanism is [mail-client](../mail-client.md#the-new-mail-notice-draws-the-senders-face-on-android-2026-12-20). What remains is what a build cannot show:_

- **Mi 9T (Android), the reading:** with the Mail switch on and the password remembered, draw a Canari member's face in the Mail tab (inbox or a conversation) so the photo is mirrored, leave the app (home, screen off), have that member send a mail to the mailbox: the notification's large icon is their circle-cropped face. PASS also needs: a mail from a sender never drawn in the Mail tab shows NO icon (and no request leaves the phone for it), and after blocking that member in Canari the next notice from them shows no icon. Logcat tag `MailWatchBridge` says `no face: ...` once per reason.

### The quiet mail-watch notification, read on the Mi 9T (the former `mail-watch-quiet-notification-reading`, merged here 2027-01-01)

Not a `Reading owed` entry, on purpose: the lead takes it the day the alpha is installed, it gates no stable. Built: the watch notification is on its own `IMPORTANCE_MIN` channel with a settings button ([mail-client-transport](../mail-client-transport.md#the-watch-notification-is-minimum-importance-2026-12-24), which carries the procedure). Delete this section once read.
