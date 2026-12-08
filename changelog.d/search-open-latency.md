### Fixed - searching messages no longer reads the whole device first

The local message index now reads conversations newest first, one bounded batch at a time, shows results as they arrive and stops once the section is full ("Afficher plus" reads on); the feed's live card no longer reads its list twice at mount ([universal-search](docs/wiki/frontend/universal-search.md#from-a-message-hit-to-a-settled-conversation-owner-trace-production-web-2026-12-08)).
