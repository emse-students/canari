### Changed - the slow bell read is closed as fixed (JIT off, 1.6.10); only its dev reading is owed

`GET /api/posts/notifications` was slow because PostgreSQL JIT-compiled the bell's statement, not because of the per-row walk the backlog entry suspected; the entry now records that and the timing to take on dev ([posts](docs/wiki/frontend/modules/posts.md#the-bell-re-checks-the-post-review-of-2965-2026-11-03)).
