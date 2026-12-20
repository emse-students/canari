### Added - the sealed community state writers (slice E1b), shipped OFF

A salon rename or creation, a role label and a community creation can now also seal their new state as a record the server cannot read, beside the plaintext (journaled, resumable after a crash, confirmed only once its seed is distributed). Nothing writes until the owner's activation sequence runs (floor `1.12.0`, then the server switch), so users see no change. An erased account's records are deleted after 30 days. See [sealed-names E1b](docs/wiki/protocols/sealed-names-slice-e1-protocol.md#11-e1b-as-built-2026-12-20).
