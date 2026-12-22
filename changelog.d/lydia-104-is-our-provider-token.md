### Fixed - Lydia's error 104 on a payment is read as our own Provider token being refused

It is typed, logged at ERROR and answered as "payments unavailable"; it never pauses an association or switches a bridge ([decision](docs/wiki/decisions/2026-12-22/lydia-104-is-our-provider-token.md)).
