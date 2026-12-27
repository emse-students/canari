# Key-package pool: the welcome delivery window

Split from [key-package-pool](key-package-pool.md) to keep that page inside its word budget.

## THE WELCOME DELIVERY WINDOW, MEASURED ON PRODUCTION 2026-09-12 - AND IT REFUTES RULE THREE

The line above asked for exactly one number before the rule could ship: how long a Welcome may sit
between the claim and the join. It was read off production, read-only, from the two populations that
carry it.

**Joins that COMPLETED** (`dm_device_group_memberships`, `status='active'`, `kickedAt IS NULL`, 265
rows): p50 **3.6 seconds**, p90 **1 day 5 h**, p99 **11 days**, worst **35 days 16 h**. 258 of 265
landed inside five days; the whole tail is seven rows.

**Welcomes STILL in flight** (`queued_message`, `isWelcome`, 98 rows - these are deleted on delivery,
so every survivor is a Welcome nobody has taken): p50 **9 days 23 h**, p95 **40 days 5 h**, oldest
**45 days 20 h**. Of the 98, **64 target a membership still `pending`** - genuinely waiting, oldest
40 days 5 h.

**So a Welcome does take days, and sometimes weeks.** "K=200 is four full refills - days - and a
Welcome does not take days" is false on both halves. A worst case of 35 days 16 h is a join that
really landed: any rule whose horizon is shorter than that would have eaten the bundle for it.
And the mint rate is not one batch per refill - this entry establishes three paragraphs above that
**a fresh last-resort package is published on EVERY connection**, so a device that connects a few
times a day mints hundreds inside a 40-day window. K=200 sits well inside the window rather than
outside it. **Rule three is unsafe as argued, and the argument cannot be repaired by raising K**:
the K that clears a 40-day window at this mint rate reclaims nothing.

**IT ALSO SOFTENS THIS ENTRY'S OWN COMPLAINT ABOUT 84 DAYS.** "Far too generous" is right about
RECLAIM - 84 days never arrives against a pile that accumulates in weeks - and wrong about SAFETY, in
a way a later session would act on: the observed window reaches 46 days, so the room between a safe
horizon and the shipped one is under two months, not the wide margin the phrase implies. A horizon
below ~46 days is not a tightening, it is a regression with a measurement against it.

**What survives is rule two**, which is safe by construction rather than by argument: a row the
server's DELETE returns was never claimed, so no Welcome can exist for it, whatever the window is.
It reclaims only the currently published fifty - and that is now the whole of what can be justified
without a column recording when a package stopped being published.

**THE CAVEAT ON THE COMPLETED HALF, STATED RATHER THAN BURIED.** `updatedAt` moves on every write to
the row, not only on the join - `kickedAt IS NULL` removes the kicks, nothing removes a demotion
followed by a re-promotion. So those deltas are UPPER bounds on the claim-to-join delay. The bias is
upward, which is the safe direction for a retention floor, and the second population settles the
question independently: a queued Welcome that has waited 40 days is a Welcome the server held for 40
days, with no column to misread.

**A THIRD OF THE QUEUED WELCOMES CAN NEVER BE DELIVERED, AND NOTHING SAYS SO.** Of the 98: 24 target
a membership that is already `active` (the device joined by another route - an external commit, or a
later Welcome - and the queued copy will never be consumed, oldest 46 days), and 10 have **no
membership row at all** (the device was deleted, which removes every row it had). `reportQueueDepth`
counts depth and cannot separate "waiting" from "will never be taken", which is the same shape as the
stale-base population before `reportStaleExternalJoinBases`. Worth its own row.

~~**The pile is very likely no longer growing.**~~ **MEASURED FALSE ON THE HANDSET, 2026-09-08.** The
device said it itself, at load, on a build carrying the guard:

```
state composition - 9076074B total; KeyPackage 2467x5831295B, Tree 51x1627467B, MessageSecrets 51x1370542B
```

**2 467 key packages against 2 338 two days earlier - +129 - and the loop did not run in that
window.** The server log proves the negative for its whole 5-hour life: the phone appears in it
exactly once, `[REGISTER_PREKEYS] ... count=50`, and there is **not one `PRUNE_PREKEYS` for any
device**; the phone's 46 surviving prekeys all carry one timestamp to the microsecond, so it
published a batch and KEPT it. So the growth is not purge debris - **it is the ordinary path**, which
this entry names three paragraphs above without connecting the two: a fresh last-resort package is
published on EVERY connection, and each top-up mints into a store that sheds nothing under 84 days.

**That changes the disposition, not the severity.** It is not "a one-off reclaim of ~4.9 MB on
affected handsets"; it is a slow leak that is still live on a build where the loop is fixed, and any
rule written for it has to bound the STEADY state rather than clean up after an incident. **The
reclaim argument in the table above was sized against a pile that had stopped growing, and it had
not.** *(`mls.bin` is 9.07 MB here against 20.8 MB on 2026-09-06 - the group sweep held, and it is
what makes the key-package share so visible: 64% of what is left.)*

**AND A REAL GROUP IS NOT THE GROUP THE SYNTHETIC TEST MEASURED.** ~490 kB apiece here, against
5 330 bytes for a fresh group of one and a 17 kB plateau at 81 epochs. The weight is `Tree` (member
leaves a campaign accumulated - 242 kB is roughly 120 of them) and `MessageSecrets` (per-sender
ratchet history, which `SenderRatchetConfiguration::new(2000, 2000)` sizes deliberately). Neither is
epochs. **Every synthetic figure in `state_weight.rs` is a FLOOR and must be read as one.**

**WHAT THE FIELD SHOWED THE SAME NIGHT, AND IT CORRECTS THIS ENTRY'S ARITHMETIC A THIRD TIME.**
After `cleanup.mjs` swept 42 abandoned groups, the phone's `mls.bin` fell from **20 812 360 to
8 018 495 bytes** - 12.8 MB, 61% - and one checkpoint from 48 449 ms to **6 943 ms**. The prune
shipped that day did NOT fire (no line in the capture), so the drop is the groups.

That looked like it demoted key packages, so the mechanism was measured rather than divided:
`what_an_epoch_costs_at_constant_membership` churns one device in and out of a group forty times and
**the state PLATEAUS - 81 epochs, 17 364 bytes, growth stops after the second round.** Epochs are
bounded, `MessageSecrets` and `ResumptionPsk` stay at ONE entry each, so accumulated epochs are not
what makes a real group heavy. **That refutation is the useful part**; what remains heavy about a
campaign group is not yet named.

**AND THE LOOP DID NOT REPRODUCE ON THE BUILD CARRYING THE GUARD.** With the pool emptied by hand to
force a mint, the phone published 50 and kept all 50 - `needed=50`, no purge, and the guard's own
`REFUSED` line never fired, meaning `keyPackageHasPrivate` recognised every one of them. The failing
condition therefore needs something this run did not have, and the difference worth suspecting is the
checkpoint cost: 48 s when it failed, 6.9 s when it did not. **That is a hypothesis and it is written
as one** - three readings have already been wrong here, two of them from dividing numbers instead of
removing a variable.

**THE INSTRUMENT THAT WOULD HAVE SETTLED ALL OF THIS DID NOT EXIST**, which is why it now does:
`MlsManager::state_composition` logs what the state is made of once per load, so the next occurrence
is read rather than inferred.

**WHAT THIS MEANS IN PRODUCTION, AND IT IS WORSE THAN THE BLOB.** A device whose one-time pool is
empty is served its STATIC FALLBACK to every peer that asks. That is exactly the condition
[mls-protocol](mls-protocol.md#the-two-kinds-of-key-package) names as the reason the
fallback had to be marked `last_resort` - and this loop puts a device in that condition ESSENTIALLY
ALWAYS rather than rarely. The 2026-09-06 `last_resort` fix (#390) is therefore not a safety net for
an edge case; it is load-bearing for the normal path, and it explains why `NoMatchingKeyPackage` was
so easy to reproduce before it.

**And a device cannot fail to hold the private key of a package it minted seconds earlier**, so
`keyPackageHasPrivate` is answering `false` about this device's own fresh mints: a broken seam
between minting and asking, real and reproducible on a clean estate.

**A CANDIDATE CAUSE, FOUND BY READING ON 2026-09-06, AND IT IS AN ORDERING DEFECT RATHER THAN A KEY
DEFECT.** Three MLS engines share one `mls.bin` on Android - foreground Tauri, FCM JNI, Worker JNI -
and each does *load, modify, write*. **Only the WRITE is protected.** `background_write_mls_bin`
takes `mls_bin_write_lock` and tests `foreground_is_active()`; the load-modify-write cycle around it
is not a unit, so nothing detects that the file changed between an engine's load and its write.
**Closed for the background engines on 2026-10-23:** their one writer is now
`background_write_mls_bin_if_unchanged`, which compares the file with the bytes the engine loaded
under the same lock and refuses on any difference (`write_over_loaded_state` in
`mobile/background.rs`; found while moving the at-rest key, which re-seals `mls.bin` under another key).

And that test is a CLOCK. `FOREGROUND_GRACE_MS` is 30 s, refreshed by a 10 s JS heartbeat which -
by its own comment - "auto-pauses on hidden". Meanwhile `sauvegarder_mls_et_persister`
(`commands/mls.rs`) runs in this order:

1. lock the manager;
2. `save_encrypted_with_key(...)` - **the expensive half, measured at 48 s on the Mi 9T**;
3. `write_mls_state_blob(...)` - which is the first thing that refreshes the guard.

So on backgrounding the heartbeat stops, the guard lapses 30 s later, and step 2 keeps running for
another ~18 s. **In that window a background engine reads `foreground_is_active() == false` and
writes a blob it loaded before the mint.** The window is a function of the checkpoint's cost, which
is why the defect tracks the slow checkpoint (48 s) and never appeared on the fast one (6.9 s) - at
6.9 s it does not open at all.

The sequence that produces the observed numbers exactly:

| | |
| --- | --- |
| 1 | foreground mints 50 prekeys and publishes them |
| 2 | app backgrounded; heartbeat paused, guard lapses at 30 s |
| 3 | FCM arrives: the background engine loads the PRE-MINT `mls.bin`, works, writes it back - the 50 are gone from disk |
| 4 | app foregrounded: `reloadStateFromDisk()` replaces the warm engine with that state |
| 5 | reconciliation asks "do I hold the private key?" - **false, fifty times** - and purges all 50 |

That is `count=50 / deleted=50`, and it explains why the device cannot back packages it demonstrably
minted: the SESSION minted them, the STORAGE no longer has them.

**THE FIX IS NOT A LONGER GRACE.** A deadline that must outlast an operation whose cost is unbounded
is the clock this repository's own rule forbids as load-bearing. The durable-state form is a
**compare-and-swap on the file**: an engine remembers the fingerprint of the blob it loaded and,
under the write lock, refuses to write when the on-disk blob is no longer that one. A lost update
becomes a detected conflict, the losing engine's work is retried against the current state, and the
30 s stop being load-bearing - they may stay as an optimisation that avoids wasted work, which is
what a clock is allowed to be.

**THIS IS READ, NOT MEASURED.** The window is provable from the source and the ordering is wrong on
its face, so the CAS is worth doing whether or not it is the whole cause. What would settle it is
one capture pairing the `state composition` line at `load_or_create` with the guard's own refusals
across a background/foreground cycle - if the KeyPackage count falls across step 3, the chain holds.

**What each round costs.** ~50 bundles x 1 936 bytes = ~97 kB written into a state that nothing
prunes below 84 days. Measured across one day on this handset:

| | 2026-09-06 morning | 2026-09-06 evening | delta |
| --- | --- | --- | --- |
| `stat mls.bin` | 19 548 753 | **20 812 360** | **+1 263 607 (+6.5%)** |
| one checkpoint | 17.1 / 17.1 / 19.7 s | **25.7 s / 48.4 s** | ~2.5x |

+1.26 MB a day is ~652 bundles a day at the measured weight, which is ~13 rounds of fifty - entirely
consistent with the rounds seen in a single two-minute run. **On a clean estate the whole of that is
the loop**: with nothing able to claim a prekey, the device still published 50 and purged 50, three
times in one run. This is not a client honestly replacing what peers consumed; it is a device
refilling a pool it empties itself, into a local store that until 2026-09-06 never deleted anything
and now only sheds at 84 days. **The growth feeds itself**: a bigger blob is a
slower checkpoint, and a slower checkpoint widens every window in the app that a checkpoint sits
inside. This is why the per-connection fallback reuse and a shorter local retention matter more than
they looked - the mint rate is not going to fall.

**IT ALSO EXPLAINS A ROW THAT FAILED THE SAME EVENING.** NOTIF-1b went `FAIL` with
`notifiedInMs = 20887` against 2 152 ms that morning, on the same build. Twenty-one seconds is not a
notification defect - it is the phone sitting inside a 25-to-48-second checkpoint. The row was
measuring the blob.

Continued in [part 2](key-package-pool-welcome-window-2.md).
