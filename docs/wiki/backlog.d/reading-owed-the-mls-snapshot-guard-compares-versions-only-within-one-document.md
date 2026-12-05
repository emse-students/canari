## Reading owed - the MLS snapshot guard compares versions only within one document (a second tab's write is no longer dropped or won by counter)

target: 1.9.0

**What is built (2026-12-05):** the snapshot version is a per-document counter, and the guard used to compare it across documents: two tabs seeded from one stored version both tagged the next number, the second was dropped as a collision (TAB-4, 2026-09-05; one staged commit lost on 2026-11-08), and its next, higher number landed over a state it never loaded. Across documents the guard is now a compare-and-swap on a writer record (`mls_autosave_writer`): a write lands only on the stored state its client loaded, and `collision` is gone as an outcome ([mls-desync-prevention](../protocols/mls-desync-prevention.md#the-checkpoint-window-and-the-per-document-snapshot-counter-moved-from-the-backlog-2026-10-08)). Pinned by `hex.mlsVersion.test.ts` with two module instances over one store.

**The reading that closes it:** on the web, against dev on the build that carries it, TAB-4 (two tabs of one account, a send from each, a reload of each, then a hand-over: close the leader). Zero `collides` lines, zero `REFUSED as stale` lines in either console, and after the hand-over the new leader's first checkpoint is `written` (no refusal) and every message reads in both tabs after a reload of each.
