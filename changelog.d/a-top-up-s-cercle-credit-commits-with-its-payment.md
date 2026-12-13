### Fixed - a crash between a top-up's payment commit and its Cercle dispatch no longer loses the top-up

The `pending` delivery row is now written in the settlement's own transaction (an outbox), and the five-minute sweep sends any row still `pending`, under a PostgreSQL advisory-lock claim so a live send and the sweep never both send. A daily `[CERCLE_UNQUEUED]` line counts paid top-ups with no delivery row, see [payments](docs/wiki/frontend/modules/payments.md).
