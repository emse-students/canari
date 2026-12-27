### Fixed - two more swallowed parse failures now log: a buffered system event after a Welcome, and the injected SEO block

A system event buffered before its Welcome and carrying unparseable data was replayed with no data and no line, which every branch reads as "not for me"; it now logs like the live path. A malformed injected SEO block warns instead of vanishing. The empty-catch ratchet fell by two ([backlog entry](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
