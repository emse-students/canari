### Fixed - 26 swallowed promise rejections in the frontend now leave a log line, and a ratchet test holds the rest

Store saves and deletes, add-lock releases, native flag writes, reaction notices, boot redirects and
the private-browsing probe took a rejection and returned nothing; each now logs what was lost through
`swallowed()`. A test, which reads each file as a syntax tree (not text), fixes the remaining empty handlers per file so none can be added unnoticed
([backlog entry](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
