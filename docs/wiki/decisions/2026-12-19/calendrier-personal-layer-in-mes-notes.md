# Calendrier: the personal layer, end-to-end, synced through "Mes notes" (owner, 2026-12-19)

Charter: **principle 1** (your messages are yours: a note, a hidden session and an own slot are the member's, and
no server can read them) and **principle 2** (the essential is never lost: the layer survives an ICS refresh, a
missing self thread, a new device and a school that moves a session). Also 7 (simplicity: no new key, no new
service). Mechanism and numbers: [timetable](../../timetable.md#the-personal-layer-2026-12-19).

## What the owner decided

1. A member can **hide ONE session** of a course (never a whole subject), and show it again from "Cours masques".
2. A member can put a **note** on a session, shown under the lesson, for them only.
3. A member can add **own slots** (private events) in the Calendrier.
4. A member can **override the colour of a subject** (the automatic colours are another change).
5. **Storage: encrypted, synced, the server cannot read it** - and "Synchro tout de suite par Mes notes": end-to-end and
   synced IN ONE GO, no device-only first step and no server-readable store.
6. A note or a hide on a session the school removed is **erased without a word**, only after a read that parsed its link
   and covered its window, never after a failed read.

This AMENDS the rule "the Calendrier: the server keeps nothing". The ICS links and the lessons stay as they were (a link
sealed under the server secret, lessons never kept). The personal layer is on NO server table at all: it is ciphertext
inside the member's own MLS group.

## Why "Mes notes", and nothing else

No mechanism kept a member's private data encrypted and synced across devices. The sealed local copies
(`createLastAnswerCache`, `localCopyStore`, the mail copy) are under the DEVICE key and never leave it; the sealed
community state is under a community's group key; the timetable links are sealed under a SERVER secret (the server can
read them). The one channel only the member's own devices belong to is "Mes notes", the MLS self-conversation, where
"Tout marquer comme lu" already sends silent control frames ([2026-12-17](../2026-12-17/mark-all-read-reaches-the-other-devices.md)).
**No new cryptography, no new key, no new endpoint, no migration.**

## The snapshot frame

`calendar_personal` is a silent, durable control event on the self thread (`utils/chat/messaging.ts`
`sendCalendarPersonal`). Its data is a FULL SNAPSHOT: `{ v: 1, d: <device id>, e: [entry...] }`, entries in key order.

**Why a snapshot and not a delta.** A device that joins the self group later cannot read the epochs before it
(MLS), and a replay of the log is not applied (decision 6 of the 2026-12-17 page). A delta stream would leave a new phone
empty for ever. A snapshot is the whole layer, so ANY one frame brings a device up to date, and losing a frame costs
nothing once the next arrives. The layer is bounded to fit ONE frame: at most 300 live entries, 200 tombstones, notes of
240 characters, titles of 80, and an encoded snapshot of at most 60 000 characters; an edit past a bound is refused
(`full`, `too_large`), never truncated.

## The merge: per-entry last-writer-wins, no clock

An entry is `{ k, r, d, v }`: a key (`h:` hidden session, `n:` note, `s:` own slot, `c:` subject colour, then its id), a
counter `r`, the writing device's id `d`, and a value (`null` for a deletion). An edit sets `r` to the highest `r` THIS
device had seen for that key, plus one. **An entry beats another with a higher `r`, and on the same `r` with the greater
device id as a string.** That order is total, so the merge is commutative, associative and idempotent: devices holding
the same set of frames hold the same layer, in any order, with repeats (proved by the permutation test in
`personalLayer.test.ts`).

- **An edit made after seeing another always wins** (it started from a higher `r`).
- **Two devices editing the same entry without seeing each other converge** on the one of the greater device id. One of the
  two edits is lost, by design and visibly (the member sees the winner on both devices); the alternative, a wall
  clock, would let a phone with a wrong date silently win for ever.
- **A deletion is an entry** (a tombstone), or it would not converge. Tombstones are bounded (200, the lowest `r` leave
  first); a tombstone forgotten that way can let a stale snapshot bring a hide the member undid long ago back. For a
  session the orphan purge heals it; for a still-existing session it is the accepted cost of a bound.

## Convergence: who sends what, and why it ends

- **Every change sends the whole snapshot**, after the change is sealed on the device (the change is never refused for
  want of a self thread, below).
- **A receiver merges, keeps, and ANSWERS with its own snapshot only when it holds something the sender lacked or holds
  newer** (`holdsNewerThan`). An answer therefore carries information its asker did not have; after one round both hold
  the same layer and neither has anything to add. The exchange ENDS (asserted by `settle()` in the sync test, which
  fails past ten rounds).
- **A new device announces once.** On the first opening of the Calendrier on a self thread, a device sends its snapshot,
  empty or not, once per self thread (`announcedIn`); every device holding more answers it by the rule above. There is no
  ask frame, no join detection and no timer. An account that never opens the Calendrier sends nothing, and an announcement
  never creates "Mes notes".

## The self group does not exist yet

A local edit is ALWAYS written first to the sealed copy (under the device key, `sealedDraftStore`, one slot) and marked
`dirty`. Only then is "Mes notes" asked for, created silently as "Tout marquer comme lu" does. When it is not available
(still `arriving` from another device's Welcome, or a failure), the edit stays `dirty` and the next flush tries again:
a change, the Calendrier's opening, a new session. **Only an ENQUEUED snapshot clears `dirty`.** Nothing waits on a timer
and nothing is lost: a member who never gets a self thread still has their layer on this device.

## A session's identity, which survives an ICS refresh

`sessionId = <link id> | <ICS UID> | <occurrence>`, each part URI-encoded. The occurrence is the parser's `occ`:

| the event is | `occ` | so |
| --- | --- | --- |
| a single event (no RRULE, no RDATE) | `''` | the school moving it, renaming it or changing its room keeps the note and the hide |
| an occurrence of a series | the occurrence's ORIGINAL instant, `t<ms>` (`d<date>` all-day) | hiding Tuesday does not hide the other Tuesdays |
| a moved occurrence (a RECURRENCE-ID override) | the RECURRENCE-ID's instant | moving one session keeps its note |

- **Renamed or moved single event or moved occurrence:** same identity, the note stays.
- **The school changes the UID, or shifts a whole series** (every original instant moves): the identity changes, the old
  entry is an ORPHAN and is erased. **There is no matching by title or time, ever**: such a guess would put a note on
  another session, which is worse than losing one.
- **A copy kept by an older build** carries no `occ`: such a lesson cannot carry a change until it is read again.
- **A link the member deletes** drops its entries (they name a link the account no longer has). Re-adding the same URL is
  a new link and a new identity.

## The silent purge ("Effacee sans rien dire")

After a SUCCESSFUL read (`openTimetable`), a hide or a note is an orphan, and deleted, only when ALL hold: the account was
answered by the server in this document (`accountFresh`); its link was read with status `ok` and NOT truncated; its anchor
`at` (the session's start when it was annotated) lies inside the read window shrunk by seven days each side; and no event
of that read carries its session id. An entry naming a link that is neither the account's nor in the read is an orphan
too. A failed, partial or unreachable read purges nothing. Each purge is an ordinary edit, so it reaches the other devices
as a deletion. **Residual:** a session the school moves by more than the window is purged like a vanished one.

## At rest, on the device

Sealed under the device key (`ACCOUNT_KEY.timetablePersonal`), re-sealed by every key change (`pinChange.ts`), kept by an
expired session and erased by a sign-out someone chose and by the account's deletion, like the school mail outbox. A copy
that will not open is parked and nothing is written over it.

## Legacy

An app that does not know `calendar_personal` ignores the event and ACKs it ([legacy-compatibility](../../legacy-compatibility.md)):
its layer stays empty and nothing breaks. A new app never fails on an old peer: it only has no one to answer it.

## Known limits

- **Two tabs of one browser** share the sealed copy; the `storage` event drops each tab's memory copy and tells its screens.
- **A device without the layer receives nothing before it announces**: its own announcement is what restores it.
- **Losing every device loses the layer**, exactly as it loses "Mes notes" (the `.canari` backup carries it with the notes).
