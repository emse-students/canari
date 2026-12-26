### Removed - the accusing wording of a reasonless `DEVICE_REVOKED` refusal

The client no longer blames "a server older than the reason" (migration 040 has served production since 2026-10-27); an unexplained `DEVICE_REVOKED` is still read as the owner's revocation, with a neutral line ([legacy-compatibility](docs/wiki/legacy-compatibility.md#2026-12-31---the-accusing-wording-of-a-device_revoked-refusal-with-no-reason-removed)).
