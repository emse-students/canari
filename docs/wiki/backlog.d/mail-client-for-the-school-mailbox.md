## Mail client: lots, eligibility readings, reactions, design benchmark and notification face

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The mail client for the school mailbox (Partage), in four lots (owner, 2026-11-27)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Decided by the owner on 2026-11-27**, with the mockups validated the same day. The design, the
charter citations, the twelve decisions and every measurement are on [mail-client](../mail-client.md),
the only copy.

The lots, in order:

1. the transport: rustls in WASM and native, and the blind relay in `chat-gateway`;
2. the Zimbra client: sign-in, the sealed password (owner, 2026-11-28: sealed under the device key
   on every platform - a key only the hardware keystore holds on the phones, PIN-derived elsewhere), mail, actions, the directory, typed errors;
3. the screens and the "Mail" tab, the HTML sandbox, and the register and privacy lines;
4. Android notifications, with a battery measurement.

**How it is run** (owner, 2026-11-27): a dedicated session leads it in full autonomy, one draft PR
per lot coded by a background agent and reviewed adversarially. **The lead session (Master) merges
them.** A short report and, for the UI, an artifact follow each lot, and the next lot does not wait
for the owner's approval.

The whole is built behind a server switch, off by default. It ships with the desktop app
([entry](a-desktop-app-for-windows-macos-and-linux.md)).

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
receives, both sides). **Slice 1 is built** (receiving: RFC 9078 and the Outlook fallback folded into
chips under the message they target, `In-Reply-To` read through `header` in the read request). What is
left, in order:

1. **Readings on dev with a school-mail account** (what the wiki lists as owed): Partage returns
   `In-Reply-To` for a `header` read, `cd: reaction` for an RFC 9078 part, and its content; the French
   Outlook fallback wording. Until then every failure shows the message as today and logs it.
2. **Feasibility:** can `SendMsgRequest` carry a part with `Content-Disposition: reaction`? (if not: raw
   RFC 822 through the upload servlet, or the plain fallback only.)
3. **Slice 2, sending:** a reaction button with the chat's six emoji, the multipart described in the
   design, target-only recipients, absent on `x-ms-reactions: disallow` and list mail, through the
   existing send path and its undo window; strings through Paraglide.
4. No new-mail notification (and no list-row count) for a reaction: today both still treat it as a new
   mail. (The chip on a collapsed message line is built: a compact emoji run on the folded row.)

Delete this file when slice 2 and the readings are done.

### P3 - Mail design: the benchmark improvements that need more than styling


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Owner feedback 2026-12-08 (flat fields, scrollable suggestions, one header) shipped; the benchmark against Gmail, Apple Mail, Outlook mobile, Spark and Material 3 left these, each beyond a styling edit ([mail-client](../mail-client.md#the-design-pass-2026-12-08)):

1. **Search IN the header** (Gmail): the folder title bar becomes a search field on tap, replacing the permanent field row under it. Needs a header state (title / searching) and the guided-help anchor kept.
2. **Profile avatar and app launcher in the mail header**: the Canari bar is gone on this tab, so the ecosystem launcher and profile shortcut are reachable only from other tabs; Gmail puts the account avatar at the right of the bar.
3. **Snippet lines as a density setting** (Apple Mail 1-5 lines, Outlook "compact"): a per-member preference, needs a settings row and a stored value.
4. **Sender-grouped swipe configuration** (Spark, Apple Mail): swipe actions the member chooses (archive, trash, read/unread, flag, snooze); today they are fixed.
5. **Date column as the day-group header** (Material 3, Outlook "Today / Yesterday"): sticky group headings instead of a date per row.
6. **Reader**: collapse quoted text and a signature behind "..." (Gmail) - the COMPOSER does it since 2026-12-09, the reader does not yet - and a sender header with a tap-to-expand recipient list.
7. **Compose**: an attachment strip as thumbnails with size, and send-undo for 5 s (Gmail "Annuler"), which needs the outbox to hold a send for the window.
8. **Snooze and "unsubscribe" affordance** for list mail (Spark, Gmail): server side work.

Pick the first two together with the reading of the design pass on the Mi 9T.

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

Held back from D13's pull request on purpose: `MailWatchBridge.kt` and its tests were being changed by
another pull request that day.
