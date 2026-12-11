## P2 - Reading owed - a group call dialled by the adding client during its own add rings the added member

target: 1.10.1

Seen on the 1.10.1-alpha.2 readings (dev, 2026-12-10, a sandbox group): a re-added member did not
ring on the first group call dialled right after the re-add. Reproduced with three browser seats
(a creator seat removes the third seat then re-adds it; a dialler dials a group call at once), 30
runs, server logs read with `srvlog.mjs --since ... --raw`:

| Dial moment | Dialler | Rang |
| --- | --- | --- |
| 0 ms after the add dialog returns (the commit is NOT yet on the server) | peer | 8 of 16 (5/8 and 3/8) |
| after the third seat logged `[WELCOME] Group ... ready` | peer | 8 of 8 |
| after the third seat logged `[WELCOME] Group ... ready` | creator | 6 of 6 |

**Every failing run was dialled by the PEER**, not by the client doing the add. A dial after the add
commit was published always rang (hypothesis "caller one epoch behind a PUBLISHED commit" refuted;
the server ring, the seat being online and the re-created conversation row were refuted too).
What fails is a dial that crosses the add: the peer's invite left a few hundred ms before the add
`[COMMIT] START baseEpoch=23`, was sealed at epoch 23 where the third seat was not a member, and its
Welcome arrived 0.4 s after the invite left.

### What is built

The ADDING client's own window: a call dialled by the client that is still building its invitation
(device reads, KeyPackages, premise checks, before the commit holds the MLS mutex) used to seal its
invite at the old epoch. That is a real ordering gap, shown by a test, and it is closed
([calls](../frontend/modules/calls.md#a-call-is-not-sealed-behind-its-own-membership-commit-2026-12-10)).
**It does not fix the reproduced 8/16**: those were peer dials, the member-admitted-during-a-call case
([p2-a-member-admitted-during-a-group-call-never-learns-of-it](p2-a-member-admitted-during-a-group-call-never-learns-of-it.md)).

### The reading that closes the built part

On the next alpha (three browser seats, one sandbox group): the ADDING client dials 0 ms after its
add dialog closes, 16 runs, expect 16 of 16 rings. A miss: read `srvlog.mjs --since 10m --raw` for
`SEALED_BEFORE_ADMISSION` naming the third seat, and the dialler's `[MEMBERSHIP_HOLD]` lines. **A PEER
dial is case B and is NOT expected to pass until that entry ships.**

### Still open

- A dialler genuinely BEHIND the commit (a phone in the background that has not applied the add yet)
  seals at the epoch it holds. Not reproducible on web. Reading: a phone as the dialler, backgrounded
  across the re-add, dialled the moment it is foregrounded; the fix, if it shows
  `SEALED_BEFORE_ADMISSION`, is to apply pending commits of the group before sealing a call signal.
- A dial from ANOTHER tab of the adding client than the one holding the invitation.
