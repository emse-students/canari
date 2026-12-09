## P1 - sealed community state (slice E of the sealed names): the readers move to the device, the server stops, the held migration

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.10.0`)._

Split off on 2026-12-07 (owner: "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md))
from [slice E of the names entry](p1-encrypt-the-names-of-groups-communities-and-salons.md), so that
`1.9.0` ships on 2026-12-09 with every other P1 done. The names of groups were sealed by slices A to D;
what is left here is the COMMUNITY and salon side, which is 2 to 4 weeks of work and cannot finish
by then. Principle 1 of [Nos principes](../../principes.md) is why it stays P1.

The slicing, one draft pull request each, each safe alone (the detail is on
[sealed-names](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01)):

1. **E1** - the format and the sealing of the community state, written beside the plaintext.
2. **E2** - the readers move to the device.
3. **E3** - the server stops accepting and serving the plaintext.
4. **E4** - the held migration, and the slug's index.
