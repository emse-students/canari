## P2 - A member admitted while a group call rings or is active is never told about it

target: 1.10.2

**The reproduced defect** (dev, 2026-12-10, 1.10.1-alpha.2, the 8 of 16 of the reading entry): when ANOTHER member dials before
the add commit is published (the dial and the add cross, "case B"), the invite is sealed at the epoch
before the admission and the newly admitted member never receives it. Nothing later tells them: the
call has no state a late member can read, and the invite is a one-shot transport frame. The member
sees a group they just joined with a call running in it, and no ring, no banner, no way in.

This is not the same defect as the dialler's own commit (fixed, [calls](../frontend/modules/calls.md#a-call-is-not-sealed-behind-its-own-membership-commit-2026-12-10)):
no client can order a dial it does not know about behind a commit it did not make.

### Recommended: the admitted member reads the group's active call from the server

The call service holds the live room of a group call (room id, kind, seats, ring window). On
admission (the Welcome opened, or the group's first open after it) the client asks "is a call ringing
or active in this group" and, when one is, rings or offers "join" exactly as the invite would have,
bounded by the server's own ring window (a call past it is offered as joinable only if still active).
Why this one: it is state, not a frame - it covers case B, a Welcome that is slow, an offline device,
and a member who joins mid-call, with the one mechanism a late joiner needs anyway. No MLS change:
the answer is a server read, never key material. Reversible: a read that nothing else depends on.

### Alternatives

1. **Re-send the invite to the new member after their Welcome opens** (the dialler or any member
   holding the call re-seals it). Needs a member to notice the admission and know the call: more
   moving parts and a second sender of the same frame; rejected as the race it papers over.
2. **Refuse the dial while ANY membership commit of the group is in flight** (a server-held flag).
   Deterministic, but it blocks every member's call for a commit they cannot see, and needs the
   server to know about commits before they are accepted. Rejected: a refusal where an answer exists.
3. **Seal the invite for the whole roster, not the epoch's members.** Impossible by construction: an
   MLS frame is for the epoch's members.

Nothing is parked in `open-questions.md`: the recommended option is reversible.
