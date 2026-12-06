### Changed - media-service's upload budgets and uploads in flight are rows in Postgres

The daily budgets' reservations and the uploads in flight are written in the same section as their check, so two replicas can never both pass one budget; a dead process's rows are released by its free liveness lock, never by a clock (slice 2, [media-service](docs/wiki/services/media-service.md#slice-2-the-upload-ledger-built-2026-12-06)).
