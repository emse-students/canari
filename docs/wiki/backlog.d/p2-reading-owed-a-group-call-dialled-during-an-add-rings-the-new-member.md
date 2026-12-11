## P2 - Reading owed - a group call dialled by a phone that is behind an add rings the added member

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T with a dev test account in a sandbox group, web seats
reading-procedure: The adding client's own dial already PASSED 16 of 16 on alpha.3. Residual: put the Mi 9T in the background across a web-side re-add of a member, foreground it and dial a group call at once; PASS = the added member rings. If the log shows SEALED_BEFORE_ADMISSION the fix is a build (apply pending commits before sealing a call signal), kept in this entry.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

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

### The reading of the built part: PASSED on 1.10.1-alpha.3 (2026-12-11)

Three browser seats on dev, one sandbox group: the creator removes the third seat, re-adds it, and
dials "Appel audio" in the same tick the add dialog closes (0 ms). **16 of 16 rang** on the third
seat, each about 1.0 s after the dial. The dialler needs a fake microphone (`launch.mjs start w2
--fake-media`): without it the dial fails client side with "L'appel n'a pas pu demarrer" and nothing
reaches the server, which reads as a miss and is not one. A PEER dial is case B and was not run.

### Still open

- A dialler genuinely BEHIND the commit (a phone in the background that has not applied the add yet)
  seals at the epoch it holds. Not reproducible on web. Reading: a phone as the dialler, backgrounded
  across the re-add, dialled the moment it is foregrounded; the fix, if it shows
  `SEALED_BEFORE_ADMISSION`, is to apply pending commits of the group before sealing a call signal.
- A dial from ANOTHER tab of the adding client than the one holding the invitation.
