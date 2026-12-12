## P3 - reset dev to the seed after the `1.9.0` stable, then re-enrol the bench devices

target: 1.10.2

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
