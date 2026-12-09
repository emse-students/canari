### Changed - deleting an account or revoking a device empties the media cache, the logo cache is capped, object backups keep about 2 months

The ciphertext cache, its ledger and the association logos are emptied at account deletion and device revocation when no other account lives on the install; the logo cache keeps 200 entries; object backups drop the monthly points (14 daily, 8 weekly), and the privacy policy and the register say so ([media retention](docs/wiki/decisions/media-retention-2026-12-06.md), [mobile](docs/wiki/frontend/mobile.md)).
