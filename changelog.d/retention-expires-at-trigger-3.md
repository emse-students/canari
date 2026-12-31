### Added - queued conversation messages and the group change log have retention settings, stamped by a database trigger

Two more durations are admin settings (the queued-message window can only be raised: a device is treated as gone after 90 days), rendered by the privacy policy and stamped at the insert. Migration 249 (the backfill) is held for review ([decision](docs/wiki/decisions/retention-expiry-by-trigger.md#third-slice-2026-12-31-chat-deliverys-queued-frames-and-commit-log)).
