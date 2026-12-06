### Changed - /admin/storage becomes an observatory: bytes by kind, per-account distribution, bytes per month, what retention removes when

The media bucket is now drawn as aggregates computed server-side in one pass over whichever media index is live (JSON or Postgres), with no account identity; a figure the server cannot give reads "not measured", never zero ([admin](docs/wiki/frontend/modules/admin.md#the-observatory-adminstorage-owner-2026-12-06)).
