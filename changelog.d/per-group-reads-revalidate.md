### Changed - the per-group reads of the delivery service revalidate instead of re-downloading

`users/:id/groups`, `groups/:id/user-members`, `groups/:id/revoked-leaves` and `groups/:id/exclusions` now answer
`Cache-Control: private, no-cache`: the browser asks with the body's own ETag and an unchanged answer is a 304
(a dev boot had zero 304 in 239 requests, [backlog entry](docs/wiki/backlog.d/repeated-reads-of-the-same-answer.md)).
