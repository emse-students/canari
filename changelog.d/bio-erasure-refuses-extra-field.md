### Fixed - the bio erasure route refuses a body field other than `reason`

The global validation pipe stripped a `bio` field before the route's own pipe could refuse it, so `BIO_ERASURE_TAKES_NO_TEXT` never answered; it does now ([backlog](docs/wiki/backlog.d/p3-the-bio-erasure-route-drops-an-unknown-field-instead-of-refusing-it.md)).
