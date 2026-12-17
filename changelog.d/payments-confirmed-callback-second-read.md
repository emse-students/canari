### Fixed - a Lydia confirm that Lydia's own state has not caught up with is read again instead of forgotten

A verified confirm callback answered `open` is kept as evidence on the attempt and re-read by the
reconciliation sweep; only Lydia's verified `paid` records the payment
([payments](docs/wiki/frontend/modules/payments.md#a-confirm-callback-lydias-state-lags-behind-migration-219)).
