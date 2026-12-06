### Fixed - a late copy of a seed no longer raises a floor another tab lowered

A received Graine session is written by compare-and-swap in the write's own transaction: its first save is insert-if-absent and a lower floor lands only at the floor it was read at. When two tabs absorb one repair or admit one session, the lower floor wins in either order, and history the repair would then ask for again is no longer lost ([channel-encryption](docs/wiki/protocols/channel-encryption.md#a-floor-written-over-one-a-repair-lowered---fixed-2026-12-06)).
