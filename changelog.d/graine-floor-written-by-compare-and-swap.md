### Fixed - a late copy of a seed no longer raises a floor another tab lowered

The floor of a received Graine session is written by compare-and-swap on the floor it was read at, in the write's own transaction, so two tabs absorbing one repair can no longer put back history the repair then asks for again ([channel-encryption](docs/wiki/protocols/channel-encryption.md#a-floor-written-over-one-a-repair-lowered---fixed-2026-12-06)).
