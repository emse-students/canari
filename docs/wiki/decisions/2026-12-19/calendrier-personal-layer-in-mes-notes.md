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
`sendCalendarPersonal`). Its data is a FULL SNAPSHOT: `{ v: 1, d: <device id>, e: [entry...], f?: { <key hash>: <r> } }`, entries in key order, the floors (below) in `f`. The snapshot's `d` must be present and, when the delivery names the sending device (the MLS-verified leaf), equal to it: a mismatch is refused.

**Why a snapshot and not a delta.** A device that joins the self group later cannot read the epochs before it
(MLS), and a replay of the log is not applied (decision 6 of the 2026-12-17 page). A delta stream would leave a new phone
empty for ever. A snapshot is the whole layer, so ANY one frame brings a device up to date, and losing a frame costs
nothing once the next arrives. The layer is bounded to fit ONE frame: at most 500 live entries, notes of
240 characters, titles of 80, and an encoded snapshot of at most 120 000 characters. **The layer is bounded by AGE, not by eviction, and A NOTE NEVER AGES** (owner, 2026-12-20, "Garder les notes";
[principe 2](../../../principes.md), the essential is never lost): a note stays until the member deletes it, months later
included, and it has NO tombstone: deleting it writes a FLOOR (below), so a lagging device cannot bring a
deleted note back and the account has no invisible lifetime quota of deletions. Hides and own slots are
anchored to a session date (a hide to its session, an own slot to its start, a tombstone to the date of the session it
deleted, `a`) and anything anchored before the past edge (`pastEdgeOf`: the start of the UTC day minus `PAST_KEEP_DAYS`,
62 days, the ONE definition the read window's `from`, the age-out and the refusal below all use) is dropped by the same
rule on every device, with a logged batch. Live notes count in the budget; floors do NOT (they have their own cap, below).
**A hide or an own slot BEFORE that edge is refused when it is made** (`past`, a visible message; the hide button is greyed
and the slot form's days start at the edge), because the layer would otherwise show it and then drop it on every device
without a word. A hide's date is the lesson's time WHEN IT WAS HIDDEN, never rewritten afterwards: the layer makes no machine
edit to a user's key (a stored move would race a human edit under last-writer-wins and could bring a deleted note back). A
lesson the school later moves far away keeps its hide until the original date ages out (accepted: rare, and the hide
matches by session id, not date). **A growing edit past a bound is REFUSED**
(`full`, `too_large`, a visible message), never made room for by forgetting a future note or hide. Subject colours are
never tombstoned (a reset stores `auto`), so they have no anchor and never age. **An edit
that does not grow the layer (a deletion, a shorter note, a purge) is never refused**, even over a merged layer larger than
the budget: otherwise it could never be made smaller. A counter is capped at 1 000 000 (an edit past it is `invalid`),
and a parsed entry past it is a claim this build cannot honour (below).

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
- **Two entries with the same counter AND device id but different values** (a build that stored it differently) settle on
  the value's canonical text, so they cannot stay split.
- **A deletion is an entry** (a tombstone), or it would not converge. Hide and slot tombstones age out with their
  session's date. **A deleted NOTE is a floor, never a tombstone, and FLOORS ARE NEVER RELEASED** (lead, 2026-12-20,
  reversible; `personalFloors.ts`). A floor is `hash(note key) -> r`: every entry of that key at or below `r` is refused on
  merge (whoever sends it, whenever) and dropped locally; deleting writes the deleted counter plus one; an edit of the key
  starts above its floor, so a re-created note wins. The floors are a grow-only set joined by the higher counter, so any order
  of exchange gives the same set. A removed LINK is a floor on the pseudo key `L:<linkId>` at the highest counter (link ids are
  never reused): a note or hide another device wrote on it and syncs late is dropped on arrival, **silently, because
  removing a link is deliberate** (an unseen note on a link another device removed is not told). No build with this layer ever
  shipped, so a note tombstone is simply invalid on the wire (counted as dropped), never read as a floor.
  - **Why no release.** An earlier design published a floor until every known device had acknowledged it, then retired it. A
    deep review refuted it three ways: a device that ARRIVES after the release (a new enrolment, a sealed copy that would not
    open and restarted empty) writes r=1 on the released key and every releaser silently refuses it, so the layer forks for
    good; a floor learned after a peer released it can never be released in turn and costs a frame on every publication of
    that peer; and the proof needs the device list, the tree, a revocation call and a retired memory, a machine with four
    parts to get wrong. A grow-only set has none of that.
  - **The invariant:** once any device deleted key K at counter r, no device ever accepts a live K at r' <= r again. The floor
    travels with every snapshot, so it does NOT depend on who is in the tree, on which device deleted, or on who arrives later.
  - **It terminates.** A device answers a snapshot only when the sender lacks something it holds: an entry the sender claims
    lower, or a floor the sender lacks or holds lower. An answer makes the receiver's state grow in a finite lattice (entries by
    counter, floors by counter), and a device that has nothing the peer lacks says nothing. Measured by the round-trip tests: a
    deletion is **ONE send** with two or three devices and nobody answers it, also when every snapshot is delivered twice and in
    reverse order; the states (layer and floors) are asserted equal at the end. A device that arrives late (fresh and empty)
    and writes on a deleted key costs 13 sends in the four-device test (two announcements and the answers of every device that
    held more), then silence, and ends equal to everyone.
  - **The cap and what it means.** At most **5000 floors**, about 24 characters each (a 16-character hash, quotes, colon, comma
    and a counter of up to 7 digits), so about **120 000 characters**: the size of the layer's own budget, a snapshot never
    exceeding about twice the layer's. They sit OUTSIDE MAX_LIVE and the layer's 120 000 characters. **The cap is held in two
    places.** A local deletion past it is REFUSED (`floors_full`, a Paraglide message in French and English that says the
    truth and nothing more: "Tu as atteint la limite de notes supprimées sur ce compte ; cette note ne peut plus être
    supprimée." It names no way out, because emptying the text is itself a delete, and **the limit is permanent per account**:
    floors are never released). A link removal is refused the same way at the cap, with its own message, before anything is
    removed. A JOIN past it (a peer's snapshot) keeps
    the highest counters and writes an ERROR line that accuses ("N floors past the cap ... deleted notes may come back"), never
    silently, once per join; a removed link's floor outranks every note's. A purge refused by the cap logs ONE error per
    read with the count of refused keys, never one per key. **The arithmetic:** 5000 deletions is 13.7 years at one deleted
    note a day, 2.7 years at five a day, and a student deletes a few notes a week, so decades; the cap exists to bound a
    hostile or runaway sender, not to be met.
  - **The accepted residual: the hash.** 64 bits (FNV-1a); a collision between two note keys would make one's floor refuse the
    other's entries at or below its counter. At 5000 floors the chance is about 7e-13; a test pins that a floor never refuses a
    different key, and that is all it can pin.
  - **The accepted residual: last-writer-wins on a delete (principle 2, the essential is never lost).** A delete beats an older
    or TIED edit: the floor refuses a counter at or below it, and floors carry no causal history (no per-device vector, which
    would grow with every device that ever existed and is exactly what made the release machinery fragile). So an edit made
    offline on another device, or a note a fresh device wrote on a key that was deleted before it arrived, is dropped when the
    floor reaches it. **It is told only when the loss is real:** the deleting
    device writes the floor as the counter it SAW plus one, so a floor EQUAL to the counter of an edit this device wrote means
    the delete never saw that edit, and the writer gets one notice ("Une modification de note a été écrasée par une suppression
    faite depuis un autre appareil", with a log line). A floor above the counter is a deliberate delete of a note the deleter had
    seen: silent (the notice would otherwise be noise on every delete). Nothing about the wire changes: `f` values stay plain
    numbers, and **no (counter, device) pair is ever put in `f`**, or an older device would answer for ever. A later edit (a higher counter) wins and
    survives.
- **Ties between entries of the same counter and device** settle on `tieKey`: the core value fields first, then how many
  optional fields the entry carries (`t`, `o`, `a`), then the full text, so a build that does not write an optional
  field never wins over one that does and erases it.
- **Entries carry the derivation version `o`** they were written under; the purge never makes an entry a candidate on a read
  made under another version. A purge needs two reads of the entry as absent that SAY something different: the identity is a hash of the link's lessons
(uid, occurrence, start) within a week of the entry's date (`readIdentity`), NEVER the bytes of the file (a generated export
stamps every fetch) and never the window the screen asked for. `absent` holds the identity of the first sighting, and a second
sighting counts only under another identity. The same half-published export read twice - across midnight, across days - is
ONE sighting; a school file that never changes again keeps the entry until its next change, the slow and safe side. **Residual
(accepted):** two exports that are equally wrong in the same week (the lesson absent from both, yet a different set of other lessons
around it, so a different identity) can purge a lesson the school did not remove; the partial-read guards (status, truncation,
skipped, at least one event) are what make that rare. No server change.
- **A note leaves for two reasons only: the member deletes it, or the school removes the lesson** (the two-identity proof
  above). **An entry of a link the account no longer has is never purged on an absence**: removing a link is an explicit
  action whose confirmation says that its notes and hidden lessons go too, and they are deleted as part of it
  (`forgetLinkEntries`); re-adding the link is a new link. **The count is read from the SEALED copy before the member confirms**
  (`linkEntryKeys`), not from the screen's copy (empty while the Calendrier is off or not yet loaded), and the same list is what
  goes. A copy that cannot be read REFUSES the removal, with a visible message, instead of half doing it (a dead link with no
  floor). **The link's floor is written FIRST, then the server forgets the link**: a refusal (session locked, copy unreadable,
  write failed, floors at the cap) is shown and removes nothing, never a link gone with its notes live and invisible. The one
  residual: the floor written and the server then failing, the notes are already deleted and a retry completes the removal. The clause about the notes is shown whenever the removal will write the link's floor, which is always. The link itself
  becomes a floor, so a note another device wrote on it is dropped when it syncs.
- **The sealed copy is rewritten under the Web Lock only for the read-modify-write** (never across the carrier's
  `ensureSelf`/`send`); an edit made while a send is pending keeps the layer dirty and is sent next.

## Convergence: who sends what, and why it ends

- **Every change sends the whole snapshot**, after the change is sealed on the device (the change is never refused for
  want of a self thread, below).
- **A receiver merges, keeps, and ANSWERS with its own snapshot only when it holds something the sender's CLAIMS lack or
  hold older** (`holdsNewerThan`). The comparison is made on the raw `(key, r, device)` the sender CLAIMED, before any
  entry this build cannot read is dropped: an entry it cannot read (a value a newer build writes, a counter past the cap)
  counts as "the sender holds newer" and is never answered. Comparing the parsed entries instead would let two builds
  answer each other for ever. An answer therefore carries information its asker did not have; after one round both hold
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
- **An event the file gave no UID** gets a made-up one from the parser (`<date>-<n>`, which changes with the file's order):
  it is never an identity, so such a lesson carries no change (`occ` is `null`).
- **Length.** A session id may be up to 400 characters (an Exchange UID plus an occurrence); the key limit is 402 on
  the edit and the parse alike, so a lesson that can be annotated is a lesson whose entry survives the wire.

## "Mes notes" is decided from the MLS tree, not from a label

The layer is sent to "Mes notes" only when the group is the account's own, and that is decided from the group's MLS
members: every leaf must be this account's (`treeIsOnlyUser`, `selfTreeIsMine`). A self conversation is now decided from
the MLS group's own members, not from the server's label, at each place a self row is chosen or a self-only frame is sent: the
Welcome that installs a self row, `openSelfConversation` on a held row, and the carrier's `findSelf` / `ensureSelf`. A
group that is not confirmed (a foreign leaf, a tree that cannot be read) is logged and nothing is sent on it. This applies to
"Tout marquer comme lu" and the notepad move as well, which go through the same seam.
- **A link the member deletes** drops its entries (they name a link the account no longer has). Re-adding the same URL is
  a new link and a new identity.

## The silent purge ("Effacee sans rien dire")

A read that only LOOKS complete must not erase the layer, so a candidate needs more than one read. After a SUCCESSFUL read
(`openTimetable`), a hide or a note is a CANDIDATE only when ALL hold: the account was
answered by the server in this document (`accountFresh`); its link was read with status `ok`, NOT truncated, with **no
event skipped and none unsupported** (the parser's own counts reach `LinkRead`; a count that is missing is a refusal), and
**at least one event** (a link that drops to zero events is a feed that blinked, never a school that cancelled everything); its anchor
`at` (the session's start when it was annotated) lies inside the read window shrunk by seven days each side; and no event
of that read carries its session id. An entry naming a link that is neither the account's nor in the read is a candidate
too. A failed, partial or unreachable read purges nothing.

**A candidate is deleted only when it is one in TWO SUCCESSIVE successful reads.** The first read records the key as
`absent` (durable, in the sealed copy); any read that does not list it as a candidate forgets it; the second deletes it.
No clock: the durable state is the proof. The purge works on the layer as it is NOW (merged with what peers sent since the
screen loaded it), so its deletion is stamped above a peer's newer entry instead of losing to it. The identity derivation
is versioned (`OCC_VERSION`): after a parser change that could rename identities, the two following reads purge nothing. Each purge is an ordinary edit, so it reaches the other devices
as a deletion. **Residual:** a session the school moves by more than the window is purged like a vanished one.

## At rest, on the device

Sealed under the device key (`ACCOUNT_KEY.timetablePersonal`), re-sealed by every key change (`pinChange.ts`), kept by an
expired session and erased by a sign-out someone chose and by the account's deletion, like the school mail outbox.

- **A copy that cannot be EXAMINED now** (no device key held, the cipher down) is a distinct state, `unreadable`. It says
  nothing about what the copy holds, so it is never read as empty, never cached and never written over: an edit is
  refused (`not_kept`), a received snapshot is dropped and the drop is MARKED (a content-free flag, below).
- **A copy that will not OPEN** (a PIN change whose re-seal failed, a damaged entry) has a deterministic exit, so the layer
  is not frozen for ever: the old text is moved aside under its own slot (`parked-1..3`, the first free slot, kept, never read again, an earlier parked copy never overwritten; with all three taken the copy stays and the layer is unreadable), the layer
  starts EMPTY, and the device announces so the peers restore what they hold. A sole device keeps the old text in the
  parked entry. A copy that OPENS but is in a format this build does not write is never parked: it is left untouched and the
  layer is unreadable here.
- **"Mes notes" is decided from the MLS group's own members, not from the server's label,** at the Welcome, at creation
  (a held group, the already-exists answer and a fresh group alike), at discovery of a listed group (a known row is never
  re-typed, and no placeholder is made, unless the tree is only the user) and before any frame is sent or answered. A
  group not yet held is "arriving" (silent); a foreign tree or an unreadable one warns.
- **`discussions_cleared` has no recovery frame** (its existing known limit): it does not mark the layer lost.
- **A snapshot that could not be kept** (no device key, a copy it could not examine, a self row not yet typed self) is
  consumed once by the pipeline and would never be sent again. A content-free flag (`personalLayerLost`, plain
  `localStorage`, erased with the account) records it, and the next flush announces this device's snapshot and clears it.
- **Two tabs of one browser** take a Web Lock around every read-modify-write of the sealed copy, and the memory copy is
  trusted only while the sealed entry is the text it was read from, so neither can write over the other's change.

## Legacy

An app that does not know `calendar_personal` ignores the event and ACKs it ([legacy-compatibility](../../legacy-compatibility.md)):
its layer stays empty and nothing breaks. A new app never fails on an old peer: it only has no one to answer it.

## Known limits

- **A device without the layer receives nothing before it announces**: its own announcement is what restores it.
- **Losing every device loses the layer**, exactly as it loses "Mes notes". The `.canari` backup does NOT carry it: the
  frame is a live event and the layer sits in its own sealed entry, which the backup does not read.
- **The Android native outbox mirror never holds this frame.** `outbox_pending.ndjson` keeps control entries' proto in
  clear for the background sender, and this snapshot carries the member's notes; `toMirrorEntry` keeps the event out, so
  only the foreground flush sends it (and the next opening announces again if it was not).

- **A queued snapshot is replaced by a newer one.** The outbox's typed `always` mode (the same latest-wins mechanism as
  read watermarks, `matches` selecting the `calendar_personal` entries of the thread) withdraws every unsent snapshot of the
  self thread when a newer one is queued: a snapshot is the whole layer and floors, so the newest holds what an older one
  carried. `always` means the new entry is never "covered", so no clock or counter is involved. THE OUTBOX IS SHARED BY
  EVERY TAB, so the encode and the enqueue of one send run under the Web Lock `canari-calendar-personal-send` (and in one
  chain per document): an older snapshot encoded in one tab can never be enqueued after a newer one of another.
- **An answer that could not be sent is owed, durably.** The frame that asked for it is consumed, so a failed answer (no
  carrier, a thread not confirmed, a full queue) marks the layer lost, and the next flush announces the whole snapshot.

## The owner's two open questions, answered by the conservative default (2026-12-19)

- **Sign-out.** A sign-out someone CHOSE erases the layer from this device, like "Mes notes" and the mail outbox; the other
  devices keep theirs and restore it at the next announcement. An expired session keeps it.
- **A concurrent edit.** Two devices editing the same entry unseen by each other get ONE deterministic winner (the greater
  device id on an equal counter, then the value), on every device, with no clock. Reversible: a different rule is a change
  to `beats` only.
