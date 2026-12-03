### Changed - the orphan-device line now says how many are browsers and how many have a live owner

`[ORPHAN_DEVICES]` gains `web=` and `ownerLiveElsewhere=`. Read on production (2026-12-03), 216 of 233 orphans are browser installs and 198 of those belong to an account active on another device: one-off browser visits, not storage loss. Nothing is revoked ([chat-delivery](docs/wiki/services/chat-delivery.md#orphan-devices-the-gcs-blind-spot-counted-daily-cleaned-by-hand)).
