### Changed - an association's page loads in one request instead of two serial ones

`GET /api/associations/slug/:slug/page` carries the association, its roster, shop, partnership cards and your follow state, so a slow link pays one round trip less ([audit](docs/wiki/frontend/weak-network-audit-2026-11-10.md#39-built-2026-12-27---c3-the-association-page-is-one-read)).
