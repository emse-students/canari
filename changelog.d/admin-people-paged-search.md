### Changed - the admin people list is searched and paged by the server

`/admin/people` reads one page at a time (search on submit, "administrators only" and the counts answered by the server, "show more" for the next page) instead of loading every account, and a person's page now lists which profile fields changed and who changed them, never the values. See [core-service](docs/wiki/services/core-service.md#the-admin-people-list-s5-2026-12-08).
