### Fixed - a browser whose storage is broken says so, and a round of small frontend residuals

A browser whose IndexedDB will not open is told its storage is at fault (close and reopen the
browser), no longer that "the connection did not succeed"; Escape on the minesweeper page leaves it
and the page has its `h1`; a PNG with a crafted run of chunks is refused; the post composer logs a
stale event pick at the change, not at every recompute; open code-scanning alerts in tests and a
mockup are cleaned
([entry](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
