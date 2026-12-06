### Fixed - the bio erasure route refuses a body field other than `reason`

The global validation pipe stripped a `bio` field before the route's own pipe could refuse it, so `BIO_ERASURE_TAKES_NO_TEXT` never answered; it does now ([backlog](docs/wiki/moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30)).
