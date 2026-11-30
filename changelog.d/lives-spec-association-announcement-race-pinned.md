### Fixed - the lives spec that once saw an association's live pushed to nobody is explained, and the race is pinned by construction

The 2026-11-13 CI failure was a spec ending a live before its announcement was read, against an audience query that joined the purged row; #3598 fixed both, and a new case now orders the end first on purpose for an association's live (it failed on the old query, with a push to 0). See [lives](docs/wiki/services/lives.md).
