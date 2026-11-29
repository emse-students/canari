### Fixed - the deploy-rolling self-test no longer counts a healed nginx retry as a second retired-frontend error

The "retired-error lines" case read `frontend 2` once on main CI: the old frontend had also logged a refused connect for a load POST that `proxy_next_upstream` retried and answered. The case now asserts the held request's line (exactly one) and the api's count, and the library still prints every line.
