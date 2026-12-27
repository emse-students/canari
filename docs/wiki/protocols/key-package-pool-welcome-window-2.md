# Key-package pool: the welcome delivery window, part 2

Continues [part 1](key-package-pool-welcome-window.md), split from [key-package-pool](key-package-pool.md) to keep each page inside its word budget.

**WHERE THE FAULT IS NOT.** `mls-core/tests/published_prekeys_are_recognised.rs` mints 50 prekeys and
asks `key_package_has_private` about each through the publish round trip: all 50 recognised, the
last-resort fallback recognised, and another device's package correctly refused. **So the Rust is
right and the defect is above it** - in the seam between publishing and asking. That narrows it to a
short list, and each is checkable without a phone:

1. ~~the bytes `listOwnPrekeys` returns are not byte-identical to what `publishKeyPackages` sent
   (base64 framing, `number[]` marshalling across the Tauri IPC)~~ - **REFUTED FROM THE CODE,
   2026-09-08**, and by construction rather than by a run. `publishKeyPackages` sends
   `toBase64(bytes)`; the server VALIDATES the string and stores it verbatim
   (`devices.controller.ts`, `registerDevicePrekeys` - `create({ keyPackage: kp })`, no decode, no
   re-encode); `listDevicePrekeys` returns `r.keyPackage` straight off the column; the client reads
   it back with `fromBase64`. There is no transformation anywhere on the path, so the round trip
   cannot change a byte - which also means the guard's fingerprint and `keyPackageHasPrivate`
   cannot both be failing for THIS reason;
2. **the manager answering `key_package_a_clef_privee` is not the one that minted - NAMED PRECISELY
   2026-09-08, AND REPRODUCED WITHOUT A PHONE.** The mechanism is the reload boundary:
   `recharger_mls_au_resume` replaces the live manager with one rebuilt from `mls.bin`, gated ONLY
   by `reload_is_monotonic`, which compares GROUP EPOCHS and nothing else. **Key material is not a
   group epoch.** A snapshot predating a mint therefore holds every group at exactly its live epoch,
   passes the guard, and installs a keystore missing all fifty bundles the device published seconds
   earlier - after which `key_package_has_private` answers `false` about the device's own mints,
   which is exactly what the reconciliation reads as a server orphan.
   `reload_monotonic.rs::a_snapshot_predating_a_mint_passes_the_epoch_guard_while_losing_every_minted_key_package`
   pins all three steps: the guard accepts, the count drops by 50, and **50 of 50 published packages
   are unrecognisable to the reloaded manager** - the `purged 50/50` line, reproduced on a desktop.
   *This makes the checkpoint-duration correlation the entry below wrote as a bare hypothesis into a
   consequence: a 48 s checkpoint is a 48 s window in which the blob on disk is the PRE-MINT one,
   seven times wider than at 6.9 s.* **What it does NOT prove is that a resume actually fires inside
   that window on the handset** - that is the observation still owed, and the instrument below is
   what answers it;
3. the reconciliation races the publish and reads a list the mint has not landed in. **Partly
   answered**: `generateKeyPackage` is AWAITED before the reconciliation is started, and
   `generer_key_packages_et_persister` mints AND writes `mls.bin` under the same lock, so the mint is
   durable before the list is asked for. What remains true is that the reconciliation is started with
   `void` (`initializeConnection.ts`) and therefore runs CONCURRENTLY with the rest of connection
   sync - which is what makes candidate 2's window reachable at all.

**AND CANDIDATE 2 IS NOT A NEW HYPOTHESIS - IT IS A KNOWN DEFECT CLASS WHOSE NATIVE INSTANCE WAS
MISSED, AND THE WEB SIDE HAD ALREADY WRITTEN THE ARGUMENT DOWN.** `WebMlsService.installUnlessOvertaken`
exists for precisely this, and its docblock states the finding above in its own words:

> `swapClientMonotonic` cannot answer this. It refuses a regression and measures one with the EPOCH,
> which is evidence for "is this snapshot from an older epoch" and for nothing else - a generation
> that moved inside one epoch is just as stale and completely invisible to it.

It then predicts the miss: *"a rule that lives at one call site is a rule the next off-thread worker
will not inherit"*. **`recharger_mls_au_resume` is that next caller** - it snapshots (`mls.bin`),
works on a copy (loads a candidate), and installs it - and it inherited only the epoch half, across
a language boundary where nothing could compare the two. **The web guard is not theoretical either:
it FIRED during the HEAL-REVOKE-5 run of 2026-09-08**, on the key-package path itself -
`[MLS] key package worker state DISCARDED: the live client was mutated 1 time(s) since the snapshot`
- so the hazard is observed, on the same operation, on the platform that guards it.

**WHAT THIS DOES NOT LICENCE IS COPYING THE WEB FIX**, and the asymmetry is the reason the native
side gets an accusation instead. On web the two candidates are ORDERED: the worker's output derives
from an older snapshot and the live client is authoritative, so refusing is free. At the native
resume BOTH sides have moved - the background engine advanced the blob, the foreground minted into
the live manager - and neither is a superset of the other. That is a merge, not a precedence, and
nobody has written it.

**CANDIDATE 2 IS NO LONGER A CANDIDATE, AND THE DEVICE LINE THIS ENTRY WAS OWED IS TAKEN.** At
09:51:43.207 on 2026-09-08 the shipped instrument accused, on hardware, for the first time:
`[RESUME] reload DROPS KEY MATERIAL - live keystore holds 2625 key package(s), the mls.bin being
loaded holds 2624`, with `Every group is at or ahead of its live epoch, so the epoch guard cannot
see this` in its own text and a `KeyPackage published` two seconds later. **One bundle, not
forty-nine** - so the reload is A source of the churn this entry measures and not, on this evidence,
the whole of it. The same run also showed the reload putting back the RECEIVE ratchet, which no
key-package count can see; both readings and the ordering are in **"one frame is decrypted by three
engines against one receive ratchet"** under Storage and retention.

**AND IT WAS MEASURED ON THE RECEIVE RATCHET TOO.**
`mls.bin reloaded on resume (C2)` was observed putting a secret tree back far enough that two
generations already consumed by the foreground decrypted a second time, with the epoch unmoved at
196 throughout - the exact blind spot this section predicts for `swapClientMonotonic`. The table and
the timings are in **"one frame is decrypted by three engines against one receive ratchet"** under
Storage and retention; read the two together, because the reload is one mechanism and the key
packages counted below are only the half an accusation can see.

**THE INSTRUMENT FOR CANDIDATE 2 SHIPPED 2026-09-08, AND IT ACCUSES RATHER THAN REFUSES.**
`recharger_mls_au_resume` now compares `key_package_count()` across the reload and logs
`[RESUME] reload DROPS KEY MATERIAL - live keystore holds N ... the mls.bin being loaded holds M` at
`error` level. **Refusing was considered and rejected on a mechanism, not a budget**: this reload
exists to pick up what a background JNI engine advanced while the app was away, and that advance is
often a RATCHET GENERATION rather than an epoch - a decrypted application message moves no epoch at
all - so a refusal grading on key packages would silently drop the background work the reload was
written to rescue, trading a known defect for an unmeasured one. **A later session must not "finish"
this by turning the accusation into a refusal without answering that first.**

**WHY THE EXISTING SAFETY NETS DO NOT CATCH IT.** `reconcilePublishedKeyPackages` is documented as
*"conservative: only purges PROVEN orphans"* and treats a validation error as "leave it alone" - so a
package that cannot be checked survives. It has no floor and no rate check: **purging 49 of 50 is
indistinguishable, to that function, from purging 1 of 50.** A reconciliation that removes ~all of
what was just added is not conservative, it is a loop, and nothing says so. This repository's own
rule applies exactly - a fallback's rate must be measured against the population before its name is
believed.

**WHAT IS OWED, IN ORDER.**

1. ~~**A floor and a loud refusal in `reconcilePublishedKeyPackages`**~~ - **SHIPPED, AND THE FLOOR
   WAS DELIBERATELY NOT BUILT** (`e5aba1f76`, #393, four tests). Re-read 2026-09-08: this item asked
   for the wrong mechanism and the fix says why in the code. A share-based floor cannot work, because
   a device restored from an older backup HAS genuinely lost every private key and purging 50 of 50
   is exactly what the function is for - so "too many" is not the discriminator. **Provenance is**:
   `publishedThisSession` holds the fingerprint of every package this process minted, and a `false`
   from `keyPackageHasPrivate` about one of those is never evidence about the server. It is refused,
   counted, and accused at `console.error`.

   **The residue, and it is not nothing.** That set is per-process and deliberately not durable -
   the claim it supports is "this process minted these bytes". So packages minted in an EARLIER
   session are still purgeable, and a device whose keystore is emptied by the reload of candidate 2
   and then RESTARTED would run the loop again with nothing to refuse it. The guard closes the
   observed case, not the class.
2. **Then the cause**, from the three-item list above - and this is now the FIRST open item. Item 1
   is refuted from the code; item 2 is named, reproduced on a desktop, and instrumented; item 3 is
   partly answered. **What is left is one observation on the handset**, and see the note below it for
   what was tried on 2026-09-08.
3. **The per-connection fallback reuse** already filed against the blob entry, which is the same
   family of waste.

**FIRST ATTEMPT AT THE OWED OBSERVATION, 2026-09-08, AND IT DID NOT REACH THE PATH.** The phone runs
`f2748d75` - the very commit that carries the instrument, built forty seconds after it - so the
handset CAN print the accusation. A full NOTIF phase was driven across it (backgrounded sends, pushes,
a notification tap that foregrounds the app), and logcat over that window holds **no** `[RESUME]` line
from Canari at all: not the `error` accusation, not the `debug` line a successful reload leaves, and
not the `warn` the counting branch emits. The only `RESUME` lines in the buffer are the Android
launcher's.

**That is not yet evidence that the reload never ran**, and saying so is the point: the successful
path logs at `debug`, which a release build may filter, and the JS half of the sequence
(`[MLS][Tauri] mls.bin reloaded on resume (C2)`, `Resume reload SKIPPED`) does not reach logcat at
all - the WebView's console is read over CDP, and logcat carries only the native side. **So the next
attempt reads the phone's CDP console across a background/resume, not its logcat**, and that is the
one line still owed.

**AN ATTEMPT AT A SECOND OBSERVATION, 2026-09-16, AND IT COULD NOT BE MADE TO CARRY WEIGHT.** The
Mi 9T was re-imaged by the 2026-09-14 hardware session (`firstInstallTime=2026-09-14 20:12:15`) and
runs `0.18.1`. Four hours after first run its `mls.bin` was **2 750 195 bytes** for a device holding
4 conversations and 1 180 messages. The temptation is to read the residue as bundles and call the
loop live - **and that reading does not hold.** Group weight depends on membership, this install's
membership was never counted, and between fifty and two hundred members a group the four groups
account for anywhere from 0.45 MB to 1.6 MB of it. The bundle residue is therefore somewhere between
~600 and ~1 400, which accuses nothing.

**What the attempt did establish is that a file size is the wrong instrument, and this entry has
been using it since September.** Every count here - 3053, 3051, 2782, ten thousand - was inferred
from a blob's weight and an assumption about what else was in it. **The cheapest next step is no
longer the CDP observation; it is a device that can report its own state census** (groups, members,
one-time bundles, last-resort), which would settle this entry, the blob entry and the 2026-09-06
19.5 MB question in one line each. See the blob entry below, where that item now lives.

**And this handset can no longer answer the other half either**: its 19.5 MB blob went with the debug
build, so the prune's reclaim is not observable here.

**THE OWED OBSERVATION, MADE: NO LOOP ON THE HANDSET (Mi 9T, `1.6.12-alpha.2` on dev,
2026-11-14).** The CDP console was read across two cold starts and three background/resume cycles
(30 s away, under one second away, and a send 0.4 s before the background), with logcat beside it:

- every connection logs `generateKeyPackage native batch path needed=0`, then natively
  `republishing the held last-resort` and `done count=0 - pool full and last-resort valid, nothing
  minted so no write owed`; no `REFUSED to purge` accusation and no `purged N/M` appears;
- the census, printed once per cold start after `MLS ready` (`recenser_key_packages`), is identical
  at 11:16 and 11:31: `1852 proven (1851 one-time, 1 last-resort); 0 expired, 0 undecodable; 39
  mint instant(s), largest batch 100`, and every load's composition is the same
  `5131487B total; KeyPackage 1852x4383551B, MessageSecrets 15x484416B, Tree 15x190327B`;
- **ONE last-resort**: the per-connection fallback reuse (#458) holds on the handset as it does on the
  web.

So the minting loop is not running here. What the census does show is the ACCRUAL of the section
below: 1851 one-time bundles in 39 top-ups are 85% of a 5.1 MB state holding 15 groups, bounded only
by the 84-day prune. The per-process `publishedThisSession` residue named in item 1 stays a property
of the guard, not an observation.

**The 2026-09-06 prune (`prune_expired_key_packages`) does NOT fix this** and was never going to:
these bundles are hours old, not 84 days. The prune bounds the ceiling; this loop is what fills it.
