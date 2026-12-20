## Mail client: lots, eligibility readings, reactions, design benchmark and notification face

target: 1.12.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The mail client for the school mailbox (Partage), in four lots (owner, 2026-11-27)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Decided by the owner on 2026-11-27**, with the mockups validated the same day. The design, the
charter citations, the twelve decisions and every measurement are on [mail-client](../mail-client.md),
the only copy.

**The four lots are built and shipped** (transport, the Zimbra client, the screens, Android notifications;
[mail-client](../mail-client.md#the-lots)). What no phone or production reading has closed yet is the three
sections below and the eligibility readings.

**How it was run** (owner, 2026-11-27): a dedicated session led it in full autonomy, one draft PR per lot.
The whole is built behind a server switch ([entry](a-desktop-app-for-windows-macos-and-linux.md) for the desktop).

**Lot 0 (the design) ships inside lot 1's pull request** (#4198, lead, 2026-11-28: no standalone docs
pull request). The production relay is on from this change (`compute_mail_relay_enabled` unconditional, 2026-12-08). The lead then switches `mail_mode` on for everyone by itself once the stable carries it, watches Partage refusals for 48 h and switches off if needed (owner, 2026-12-05).
The RENATER per-IP limits and the D2 re-measure were dropped (owner, 2026-12-05, [decisions](../decisions/owner-decisions-of-2026-12-05.md)). Owed after the stable that applies the claim: [the eligibility readings](mail-client-for-the-school-mailbox.md#the-mail-eligibility-readings-owed-once-lot-1-and-its-claim-ship-real-miconnect-sign-ins-and-the-activer-le-mail-button-lead-2026-11-28).

### The mail eligibility readings, owed once lot 1 and its claim ship: real MiConnect sign-ins and the "Activer le mail" button (lead, 2026-11-28)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Not a `Reading owed` entry yet, on purpose**: a reading targets the earliest version, and none of
this can be read before lot 1 merges and the stable that applies its blueprint ships - both planned
in `1.10.0`. Once that stable is out, this entry becomes a `Reading owed - ` entry in the next
version.

**What is built** (lot 1, #4198; [eligibility](../mail-client-transport.md#eligibility)): MiConnect's
`school_mail` claim for CAS-created accounts on `etu.emse.fr` and `emse.fr`, stored by core-service as
`users."mailClass"` only from a sign-in GRANTED the scope, and the device's copy of the address for the
mail sign-in's prefill. The blueprint reaches MiConnect at a stable; until then every class is NULL and
the relay refuses everyone (4005), which is the expected state.

**The readings that close it**, after the stable that applies the blueprint, on the estate it applied to:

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
   written into [D7](../mail-client-transport.md#d7---the-typed-errors); if it is `AUTH_FAILED`, D8 is
   re-designed on a fact that does separate the two (a pull request, not a note).

Read on dev first if the blueprint is applied there; the production reading closes the entry.

### P3 - Mail reactions: sending one, and the dev readings of receiving them


Owner asked 2026-12-14. The design is [mail-reactions](../mail-reactions.md) (formats, what the client
receives, both sides). **Receiving, sending, "already sent is shown as sent and never sent twice" (1.11.1) and
no new-mail notification for a reaction (page and Android native watch, [decision](../decisions/2026-12-17/mail-list-density-and-day-groups.md)) are built.** What is left:

1. **The reads on a school mailbox, taken by the owner in production after the release** (owner, 2026-12-16: "Publie, je
   testerai en prod": no longer a gate on a stable, [decision](../decisions/2026-12-16/mail-composer-follow-up.md)): Partage returns
   `In-Reply-To` for a `header` read, `cd: reaction` for an RFC 9078 part and its content, the French Outlook fallback
   wording (which the banner rule also reads), and the raw-message send keeps `From`, files a Sent copy and keeps the
   RFC 9078 part first; Outlook and Gmail draw the reaction. Until then every failure shows the message as today and logs it.
2. A reaction still counts in the folder's unread badge (the server's) and in a conversation's message count.

Delete this section when the reads above are done.

### P3 - Mail design: the benchmark improvements that need more than styling


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Owner feedback 2026-12-08 (flat fields, scrollable suggestions, one header) shipped; the benchmark against Gmail, Apple Mail, Outlook mobile, Spark and Material 3 ([mail-client](../mail-client.md#the-design-pass-2026-12-08)). **Built:** the profile and launcher in the common phone header (2026-12-09), configurable swipes (2026-12-10), the reader's quote behind "..." and a tap-to-expand recipient list, and (2026-12-17, [decision](../decisions/2026-12-17/mail-list-density-and-day-groups.md)) sticky day headings, a per-device preview length and thumbnails on the composer's picture chips. What is left:

1. **Search IN the header** (Gmail): the folder title bar becomes a search field on tap, replacing the permanent field row under it. Needs a header state (title / searching) and the guided-help anchor kept; not a contained change even after the corners and raw-controls pull requests merged (2026-12-17): the field is `MailList`'s `SearchRow` (`#mail-search`, focused by the `/` key, the `MailScreen.searchField` tests and the guided-help anchor), the header is the shared `SidebarHeaderControls` title, so it moves the search state between two components and needs a phone reading of the result.
2. **Snooze and "unsubscribe" affordance** for list mail (Spark, Gmail): server side work on the school mailbox.

Not built on purpose: collapsing a signature in the reader (no trustworthy marker, charter 2), see the decision page.

### P3 - the new-mail notification's Canari face: built, two phone readings owed

_2026-12-20: built with the owner's design "Liste sur le telephone" (a sealed on-device address-to-member map, NO network call from the background watcher; the server door of #5070 stays shelved). The mechanism, the privacy and the limits are in [mail-client](../mail-client.md#the-new-mail-notice-draws-the-senders-face-on-android-2026-12-20); the register (C33) and the privacy policy say what the device keeps. What remains is what a build cannot show:_

- **Mi 9T (Android), the reading:** with the Mail switch on and the password remembered, draw a Canari member's face in the Mail tab (inbox or a conversation) so the photo is mirrored, leave the app (home, screen off), have that member send a mail to the mailbox: the notification's large icon is their circle-cropped face. PASS also needs: a mail from a sender never drawn in the Mail tab shows NO icon (and no request leaves the phone for it), and after blocking that member in Canari the next notice from them shows no icon. Logcat tag `MailWatchBridge` says `no face: ...` once per reason.
- **iPhone 12, the reading:** with the app open on another tab, the same member's mail raises a banner whose thumbnail is their face (an attachment, not a circle); a stranger's mail raises the plain banner. A refused attachment must still raise the banner (warn `a mail banner with a face was refused` in the in-app log).
- **Not built, said:** the desktop. The plugin's desktop path ignores `attachments`, so a desktop banner has no face (the web's does).
