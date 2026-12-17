### Changed - a Lydia payment whose callback was lost is now recorded in production too

The Lydia reconciliation sweep is on in production, after its signature was measured on 28 real requests (all verify by request uuid). A read by order_ref, whose signature Lydia composes differently, is now `unprovable` instead of a `mismatch`: it never settles a payment ([lydia-api](docs/wiki/lydia-api.md#7-reconciliation---the-sweep-lydias-documentation-asks-for)).
