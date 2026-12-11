## Reading owed - the MLS snapshot guard compares versions only within one document (a second tab's write is no longer dropped or won by counter)

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: a web bench account (harness launch.mjs)
reading-procedure: TAB-4 half passed 2026-12-07. Left: a rotation. On a web seat on dev clear the account's local MLS state while the server copy remains so the saved state will not open, then log in; PASS = no "REFUSED as stale" line and the account opens usable; sign out and in again and a message sent reads after a reload. If the bench cannot produce it, record the attempt with date and build.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**What is built (2026-12-05):** the snapshot version is a per-document counter, and the guard used to compare it across documents: two tabs seeded from one stored version both tagged the next number, the second was dropped as a collision (TAB-4, 2026-09-05; one staged commit lost on 2026-11-08), and its next, higher number landed over a state it never loaded. Across documents the guard is now a compare-and-swap on a writer record (`mls_autosave_writer`): a write lands only on the stored state its client loaded, and `collision` is gone as an outcome. A refusal as `stale` is permanent, so it ends the document and a live session reloads from the stored state; a login's rotation adopts the record of the state it replaces, and no read writes the legacy copy ([mls-desync-prevention](../protocols/mls-desync-prevention.md#the-checkpoint-window-and-the-per-document-snapshot-counter-moved-from-the-backlog-2026-10-08)). Pinned by `hex.mlsVersion.test.ts` with two module instances over one store.

**The reading that closes it:** on the web, against dev on the build that carries it, TAB-4 (two tabs of one account, a send from each, a reload of each, then a hand-over: close the leader). Zero `collides` lines, zero `REFUSED as stale` lines in either console, and after the hand-over the new leader's first checkpoint is `written` (no refusal) and every message reads in both tabs after a reload of each. Plus one login whose saved state does not open (a rotation): no `REFUSED as stale` line, and the next login opens the fresh state.

**2026-12-07, `1.9.0-alpha.7` on dev, the TAB-4 half PASSES** ([sitting](../device-verification.md#the-web-readings-of-2026-12-07-190-alpha7-the-chain-lesson-under-the-gesture-chooser-tab-4-on-one-account)): two tabs of one account on W2, a send from each, a reload of each, the leader closed; 0 `collides`, 0 `REFUSED as stale`, the new leader's first checkpoint persisted, every marker reads after a reload. **What is left**: the rotation, one login whose saved state does not open, with no `REFUSED as stale` line and the next login opening the fresh state.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the web against dev, on the current alpha, sign in with a bench account whose saved MLS state will not open (a rotation: for example the account's local state cleared while the server copy remains), with the console open.
2. Complete the login. PASS: no `REFUSED as stale` line in the console and the account opens on a usable state.
3. Sign out and sign in again. PASS: the next login opens the fresh state (no rotation, no `REFUSED as stale`), and a message sent then reads after a reload.
4. If the bench cannot produce a state that fails to open, record that in the entry with the date and the build; the TAB-4 half already passed (2026-12-07).
