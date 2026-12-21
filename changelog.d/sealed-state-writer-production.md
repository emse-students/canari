### Changed - the sealed community state writer is switched on in production, with the privacy policy

`SEALED_STATE_WRITER_ENABLED` is `true` in production from 1.12.1: salon and role names are also stored as a ciphertext the server cannot read, and the privacy policy and the register say so ([decision](docs/wiki/decisions/2026-12-20/the-sealed-state-writer-switches-on-after-the-floor-1-12-0.md)).
