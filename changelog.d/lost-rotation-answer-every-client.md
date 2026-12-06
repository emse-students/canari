### Fixed - a phone on an older build that lost a rotation answer is no longer signed out as a replay

The previous refresh token is answered until the current one is used for every client, not only those that declare the receipt: production's first 35 h on 1.8.7 still signed out six older native builds with exactly that defect. The declaration is now a log label ([sessions](docs/wiki/sessions.md#one-rule-for-every-client-the-declaration-is-a-label-2026-12-06)).
