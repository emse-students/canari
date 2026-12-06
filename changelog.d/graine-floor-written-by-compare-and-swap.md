### Fixed - a late copy of a seed no longer raises a floor another tab lowered

Every write of a received Graine session is a compare-and-swap in its own transaction: a first save is insert-if-absent, an unreadable row is replaced only while it is the same seal, and a lower floor lands only at the floor it was read at. The lower floor wins in either order, and a purged row is never written back ([channel-encryption](docs/wiki/protocols/channel-encryption.md#a-floor-written-over-one-a-repair-lowered---fixed-2026-12-06)).
