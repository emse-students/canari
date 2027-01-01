### Changed - sealed nicknames: the signal, the re-seal and the authority check N4 needs (behind the off switch)

A nickname record write now announces itself (`workspace.state.written`, `kind: 'nickname'`, ids only), a newer edit that met an unended earlier write is sealed when that one ends, and a device applies a nickname record only if its minter was the member resetting or a current moderator ([readers](docs/wiki/protocols/sealed-nicknames-readers.md#n4-preparation-built-2027-01-01)).
