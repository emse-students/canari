## P2 - the KeyPackage pile in the MLS state only grows: 467 bundles, 1.1 MB, rewritten by every checkpoint (owner web log `1.8.3`)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3`, `load_or_create: state composition`: the web device's state holds
`KeyPackage 463x1095883B` on 2026-11-27, then 465, then 467 (`1105348B`) on 2026-11-28, beside 174
groups, and every checkpoint rewrites all of them. A bundle is written once and deleted only when it
is claimed or expires; the unclaimed bundles a device handed out are reclaimed only by the 84-day
expiry ([key-package-pool](../protocols/key-package-pool.md)).

**Owed:** prune the bundles that no server row can still hand out (the device asks the server which
of its published KeyPackage refs are still in the pool, and drops the private halves of the rest),
then measure the pile again. Shrinking the pile is option (a) of the open question
[should the KeyPackage pile leave the blob every checkpoint rewrites?](../open-questions.md#decision-owed---should-the-keypackage-pile-leave-the-blob-every-checkpoint-rewrites),
and it is safe by its two assertions (`mls-core/tests/key_packages_are_separable.rs`).
