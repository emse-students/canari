## The owner's decisions of 2026-12-06: four stables in December, the P3 triage, more agents in parallel

Recorded so no question answered here is asked again. Charter principle 2, *the essential is never
lost* ([principes](../../principes.md)), still orders the work (reliability first); principle 8,
durability, is what the triage protects.

1. **Finish (almost) the whole backlog by the end of December: four stables in December** instead of
   `1.10.0` at the end of January. `1.9.0` around 2026-12-09, `1.9.1` around 2026-12-16, `1.9.2` around
   2026-12-23, `1.10.0` around 2026-12-30. The content of each version stays as planned
   ([decisions of 2026-12-05](owner-decisions-of-2026-12-05.md)); the dates move, not the tiers. The
   dates stay estimates and the versions the commitment ([roadmap](../roadmap.md)).
2. **The P3 hygiene entries that bring almost nothing to the user are triaged and closed by the lead**,
   each with a one-line justification in the roadmap log; the owner gets the list. The rule: close
   cosmetic tooling, speculative refactors, duplicates and what is already done; KEEP anything touching
   security, privacy (principle 1 first), data loss, a user-visible defect, accessibility, or a guard
   or test protecting one of those. When unsure, keep. A first pass the same day read all 146 P3 entries
   and closed eight ([log](../roadmap.md#log-of-replannings-and-milestones)); the rest are kept on purpose.
3. **More agents in parallel, 4 to 6 at once**, each change with its Opus adversarial review.
4. **The browser-wide MLS worker is built straight away, with no interim fix** (owner, 2026-12-06).
   The interim "skip the promotion reload" in the leader-tab model is not built: it would add a seam
   to the model the worker deletes. Design and measurements:
   [mls-shared-worker](../frontend/mls-shared-worker.md).
5. **The unlock becomes browser-wide** (owner, 2026-12-06). Unlocking one tab unlocks the other
   open tabs of the same browser; closing every tab relocks; a lock from any tab, and any automatic
   lock, locks them all. This touches charter principle 1, *your messages are yours*
   ([principes](../../principes.md)): the device key is held in memory only, never in storage, by
   the worker that serves the browser's tabs (and by each attached tab while tabs still read the
   stores sealed under it, as every unlocked tab does today), and dies with the last of them.
   Nothing about where content is encrypted changes. The custody rules are on
   [mls-shared-worker](../frontend/mls-shared-worker.md#the-unlock-and-the-lock).
