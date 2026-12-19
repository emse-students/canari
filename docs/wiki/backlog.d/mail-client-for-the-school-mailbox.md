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

### P3 - the new-mail notification shows the sender's Canari face on the phones and the desktop


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05): every P3 of 1.9.0 goes to 1.10.0._

D13 ([mail-client](../mail-client.md#d13---a-senders-canari-face-lead-2026-11-30)) shows a member
sender's face in the Mail tab and on the WEB banner only. The rest is native:

- **Android** posts every mail notice natively (`MailWatchBridge.kt`), from the page and from the
  page-less `NativeMailWatcher`. The chat notifications already draw a face from the mirrored
  `files/avatar_<id>.jpg` (`avatarMirror.ts`, `write_avatar_mirror`). The page can hand the bridge
  the sender's member id with each `notify` op, and the native watcher could read an address -> member
  map the page writes beside its cursor - **no network call from the native watcher** (a face is not
  worth a request with no page alive). Its large icon falls back to none when the file is missing.
- **iOS and the desktop** post through the notification plugin, whose `icon` is a bundled resource
  name, not a URL: a face there needs the plugin's `attachments` (a local file), i.e. the mirror on
  those platforms too.

**Analysis of 2026-12-17 (nothing built).** Android's page-posted notice (`notify` op) could carry the member id, but the page only
posts while the app is on screen on another tab; the case that matters is the NATIVE watcher in the background, which has no
page. It needs (a) an address-to-member map the page writes for the native side - a durable-rule native cache, sealed under the
install's key through `native_cache.rs` and joined to `nativeCacheSeal.test.ts`, never a plain file; (b) the notification
builder reading `files/avatar_<id>.jpg` for the notice's large icon (the FCM service's circle crop and decode bound are private to
its companion object, to be extracted first); (c) the iOS and desktop `attachments` of the notification plugin, which the plugin
documents for iOS only. None can be compiled or seen without a phone, and (a) puts a list of which school addresses belong to
members on the device at rest, which wants the owner's yes first.

**Alternative built server-side (2026-12-19, the door only).** chat-delivery's `POST /mls/push/mail-sender` and core's
`POST /users/internal/mail-sender` answer a member id for ONE address, with the screen's own decision
([mail-client](../mail-client.md#the-face-on-a-new-mail-notice-the-server-door-2026-12-19-built-not-yet-called)).
It trades the sealed on-device map (and its at-rest list of members) for a request from the watcher at each new
school mail. Owed: the owner's choice between the two, then the native consumer (Android `MailWatchBridge.kt` and
the FCM avatar fetch, iOS), the register's C33 sentence and the privacy policy changed with it. If the map
is chosen instead, delete the door.

Held back from D13's pull request on purpose: `MailWatchBridge.kt` and its tests were being changed by
another pull request that day.
