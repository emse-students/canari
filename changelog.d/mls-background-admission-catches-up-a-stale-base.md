### Fixed - a phone that fell one or two commits behind its group still admits a new device in the background

The background admission built its Add on the phone's last epoch and the server refused it as `epoch_mismatch`. It now applies the group's missed commits in memory first (two at most, so no queued frame is lost) and builds on the current epoch; a longer gap still waits for the app ([background-welcome](docs/wiki/services/chat-delivery-mls-background-welcome.md#a-stale-base-is-caught-up-in-memory-within-the-past-epoch-window-2026-12-24)).
