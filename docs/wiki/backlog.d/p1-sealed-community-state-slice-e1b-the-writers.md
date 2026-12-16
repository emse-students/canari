## P1 - sealed community state, slice E1b: the writers, behind the floor carrying E1a

target: 1.11.1

_2026-12-16: split from [E1a](p1-sealed-community-state-slice-e.md) after the design review._

The `PUT`, the confirm, the durable intent journal resumed at boot, the writers (a rename, a role label, a creation, a public/private switch, each `origin: authored`), the revision columns and the permission and key-group checks of a salon write. It turns on ONLY once `minClientVersion` carries E1a: a build that does not know `state1:` refuses the seed, fills the waiting list and can stall a repair. The mirrored heal (first records of existing communities, an old client's rename) is not here: it is its own step between [E2](p1-sealed-community-state-e2-the-readers-move-to-the-device.md) and E3. Principle 1 of [Nos principes](../../principes.md) is why it stays P1.
