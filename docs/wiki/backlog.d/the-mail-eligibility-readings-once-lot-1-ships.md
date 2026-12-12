## The mail eligibility readings, owed once lot 1 and its claim ship: real MiConnect sign-ins and the "Activer le mail" button (lead, 2026-11-28)

target: 1.10.2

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
