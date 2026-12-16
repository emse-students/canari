### Added - the mail being written is saved to Drafts after a few seconds of inactivity

The composer saves its message to the server's Drafts folder after 4 s without typing, replacing the same draft each time (by its draft id), and shows "Brouillon enregistré" or "Brouillon non enregistré" in a discreet line. See [mail-client](docs/wiki/mail-client.md#autosave-of-the-draft-owner-2026-12-16).

### Fixed - the send button stayed disabled after a file was attached

The upload placeholder of the composer was never removed (a reactive proxy never equals its source), so the send button stayed disabled once a file had been attached: [mail-client](docs/wiki/mail-client.md#autosave-of-the-draft-owner-2026-12-16).

### Changed - a reopened draft's files are real attachments

Reopening a draft shows its files as chips with their names (no download) that can be removed like any other. A save keeps every saved part when no file was removed, and otherwise sends every file again from its bytes, fetched once before the first save that replaces the draft, so no part id is ever mapped to a file: [mail-client](docs/wiki/mail-client.md#autosave-of-the-draft-owner-2026-12-16).
