### Changed - the usage and status pages of the admin observatory show account totals and say "not measured"

`/admin/usage` gains the account total, this month's active people and the new accounts per month
(counts from core-service, never an account); `/admin/status` draws the platforms on the shared bar chart
and says "not measured" for a service that did not answer, instead of hiding the page or showing a zero
([admin](docs/wiki/frontend/modules/admin.md#the-observatory-adminstorage-owner-2026-12-06)).
