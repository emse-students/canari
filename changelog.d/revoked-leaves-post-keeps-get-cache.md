### Changed - the chunked revoked-leaves POST no longer discards the cached GET

A POST to a URL invalidates the stored GET of that same URL, so 7 of 33 groups of a dev boot re-downloaded their
`revoked-leaves` body every time. The POST now carries `?by=body` and those groups revalidate with a 304 like the rest
([backlog entry](docs/wiki/backlog.d/repeated-reads-of-the-same-answer.md)).
