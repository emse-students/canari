### Removed - four history-archive shims whose date had passed

The replay and live paths no longer translate a `remove_reaction`, a `read_receipt` naming message ids, a `pin`/`unpin` with no `at`, or a history row with no `sender_device_id`: the archive holds nothing older than its retention window and every client at the floor sends the replacements. A pin frame with no `at` is now refused with an error line ([legacy-compatibility](docs/wiki/legacy-compatibility.md#removed-2026-12-24---the-four-history-archive-shims-dated-2026-11-13-and-2026-11-15)).
