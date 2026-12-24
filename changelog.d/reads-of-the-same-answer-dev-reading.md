### Changed - dev reading of the repeated reads of one boot

One cold boot of a 33-group account on dev: no 304 at all (the routes carry an ETag but no `Cache-Control`, so the
browser never revalidates), `revoked-leaves` read once per group, `users/:id/groups` read three times, two
`unread-counts` per boot ([backlog entry](docs/wiki/backlog.d/repeated-reads-of-the-same-answer.md)).
