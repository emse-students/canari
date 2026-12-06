### Added - a platform setting change is dated and attributed in a durable journal

Each changed field of `platform_config` leaves a row (who, field, from, to, when) in the same transaction as the change, listed on /admin/platform as "Historique des réglages"; the WARN line it replaces as the only audit was lost at every deploy ([admin](docs/wiki/frontend/modules/admin.md#settings-history)). The push backlog entry is corrected too: production is on `full`, not `wake` ([backlog](docs/wiki/backlog.d/push-payloads-carry-nothing-for-google-and-apple.md)).
