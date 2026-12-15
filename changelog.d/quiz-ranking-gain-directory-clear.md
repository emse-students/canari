### Fixed - the CanaQuiz host ranking shows the points just won, and the directory's clear cross is grey

The server never sent the per-question gain with the ranking, so the host read "+0" beside every row; it is now carried on each row and pinned in the wire contract. The directory search field draws the same muted clear cross as /search instead of the engine's blue one; its search still runs on submit only, by design.
