## P2 - Reading owed - a group call dialled right after an add rings the added member

target: 1.10.1

Built (`fix/add-resolves-on-accepted-commit`): a call is no longer set up while this client has a
membership commit of its own in flight for the group ([calls](../frontend/modules/calls.md#a-call-is-not-sealed-behind-its-own-membership-commit-2026-12-10)).
Reproduced on dev before the fix (1.10.1-alpha.2, three browser seats, 30 runs): dialling after the
add commit was published rang 14 of 14; dialling 0 ms after the add dialog returned rang 8 of 16,
because the invite was sealed at the epoch before the add, where the added seat was not a member.

### The reading that closes it

On the next alpha, with the harness (three browser seats, one sandbox group): the owner adds the
third seat and the peer, then the owner, dials 0 ms after the add dialog returns. **16 runs, expect
16 of 16 rings.** A run that does not ring: read `bun tools/cross-client-harness/srvlog.mjs --since 10m --raw`
for `SEALED_BEFORE_ADMISSION` naming the third seat, and the `[MEMBERSHIP_HOLD]` lines of the dialler.

### What this does not cover, and is still open

- **A dialler genuinely BEHIND the commit** (a phone in the background that has not applied the add
  yet) seals at the epoch it holds. Not reproducible on web; the fix, if a phone shows it, is to
  apply the pending commits of the group before sealing a call signal.
- **A dial from ANOTHER tab of the adding client** than the one that holds the invitation: the hold
  is per tab (a follower tab holds it for the invitation it delegated, the leader for the one it runs).
- The member admitted WHILE a call rings or is active: its own entry,
  [p2-a-member-admitted-during-a-group-call-never-learns-of-it](p2-a-member-admitted-during-a-group-call-never-learns-of-it.md).
