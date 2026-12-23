### Changed - a community is read by its id, not its slug (sealed names, slice E2d)

The admin panel, the role grid and the landing after a join read `GET workspaces/:id/detail`, a new route with the answer of `by-slug` (kept for old clients until E3); the accept answer carries the community id. Principle 1: [slice E2](docs/wiki/protocols/sealed-names-slice-e2.md).
