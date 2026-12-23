### Added - a CI gate: every route the backend serves has a caller in the app, or a declared reason

`route-callers.test.mjs` enumerates the 836 routes of the four NestJS services and the two Axum ones and
fails on any with no caller and no exception, or on a stale exception; one orphan awaiting a screen is listed and
dated ([route-callers](docs/wiki/route-callers.md)).

### Removed - fourteen routes no client of the `1.12.0` floor calls

The association push-mute routes (`me/push-mutes`, `:id/push-mute`), `posts/me/suggested-posts`,
`posts/my-reels`, `posts/health`, `users/canaquiz-characters`, `calls/sfu/tracks/close`, `mls/kick-stale-user`, `channels/roles`,
`media/internal/promote-public`, `forms/:id/submission` and `associations/categories`, with their service
code; the held drop of `association_push_mutes` is planned.
