### Added - a CI gate: every route the backend serves has a caller in the app, or a declared reason

`route-callers.test.mjs` enumerates the 841 routes of the four NestJS services and the two Axum ones and
fails on any with no caller and no exception, or on a stale exception; six orphans to decide are listed and
dated ([route-callers](docs/wiki/route-callers.md)).

### Removed - nine routes no client of the `1.12.0` floor calls

The association push-mute routes (`me/push-mutes`, `:id/push-mute`), `posts/me/suggested-posts`,
`posts/my-reels`, `posts/health`, `users/canaquiz-characters` and `calls/sfu/tracks/close`, with their service
code; the held drop of `association_push_mutes` is planned.
