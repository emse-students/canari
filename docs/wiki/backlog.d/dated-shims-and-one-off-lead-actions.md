## P3 - Dated shims and one-off lead actions

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P3 - reset dev to the seed after the `1.9.0` stable, then re-enrol the bench devices


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Decided by the owner on 2026-12-07** ("Remise à zéro après la 1.9.0"): dev has collected months of
test conversations, broken groups and half-read readings, so it no longer looks like a fresh install
or like production. The reset waits for the `1.9.0` stable: every `1.9.0` reading runs on the state it
was planned against, and nothing is wiped while a stable is being read.

**What closes it, in order:**

1. The `1.9.0` stable is out and read on both bench phones.
2. Run `scheduled.yml`'s `dev-reset` job on demand. It runs
   [the reset](../infrastructure/dev-environment.md#the-reset-and-what-it-keeps), which truncates dev
   back to the fictional seed and keeps what that section lists.
3. Re-enrol the bench: the Mi 9T, the iPhone 12 and the rig's web seats sign in again with their test
   accounts, set their PIN, and one DM per pair proves the MLS state is new.
4. Delete this entry in the pull request that records the reset.

Dev holds no production data (since 2026-10-16), so the reset destroys only test state. That is why
it needs no further approval beyond the owner's decision above.

### P3 - revisit the `DEVICE_REVOKED` refusal that carries no reason, on 2026-12-31


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

A dated commitment that had no entry until the replanning of 2026-11-27: once no server without
migration 040 can answer, the accusing wording about an older server in
`classifyRevokedDeviceRefusal` goes; the safe reading (an unexplained `DEVICE_REVOKED` is the owner's)
stays. Measure first that every estate runs 040, then remove. Details in
[legacy-compatibility](../legacy-compatibility.md#revisit-2026-12-31---a-device_revoked-refusal-that-does-not-say-who-revoked-the-device).
If `1.8.6` ships before 2026-12-31, this moves to `1.8.7`.

### P3 - the id-less visible system notice shim is removed once the archive is past 2026-12-15


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

A dated commitment that had no entry until the replanning of 2026-11-27: on or after 2026-12-15 the
archive no longer holds a visible system notice written without a `message_id` (trimmed at the 90-day
retention), so `messageId` becomes required on `SystemEventContext` and the replay's `|| undefined`
goes. The live half is retired by `minClientVersion`, not by the date: check it names a version that
mints the id before removing. Everything else is in
[legacy-compatibility](../legacy-compatibility.md#2026-12-15---a-visible-system-notice-with-no-message_id).
`1.8.4` ships after the date only if it slips; if it ships before 2026-12-15, this moves to `1.8.5`.
