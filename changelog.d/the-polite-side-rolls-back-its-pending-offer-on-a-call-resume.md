### Fixed - Calls: the polite side rolls back its own unanswered offer when the pair resumes

A camera turned on just before a signalling drop left the polite side in `have-local-offer`, healed only by colliding with the initiator's next offer. It is rolled back on the resume, see [calls](docs/wiki/frontend/modules/calls.md#what-the-131-alpha2-bench-reading-found-2026-10-19-and-the-fix).
