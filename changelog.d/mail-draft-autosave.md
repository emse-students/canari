### Added - the mail being written is saved to Drafts after a few seconds of inactivity

The composer saves its message to the server's Drafts folder after 4 s without typing, replacing the same draft each time (by its draft id), and shows "Brouillon enregistré" or "Brouillon non enregistré" in a discreet line. See [mail-client](docs/wiki/mail-client.md#autosave-of-the-draft-owner-2026-12-16).

### Fixed - the send button stayed disabled after a file was attached

The upload placeholder of the composer was never removed (a reactive proxy never equals its source), so the send button stayed disabled once a file had been attached. The draft's attachment parts are now mapped to their files from facts only, and refused when they cannot be: [mail-client](docs/wiki/mail-client.md#autosave-of-the-draft-owner-2026-12-16).

### Fixed - an unverifiable attachment no longer blocks a mail

When the server's saved draft cannot be matched to the files of the composer, the draft is rebuilt by re-uploading this session's files instead of refusing to close or send: [mail-client](docs/wiki/mail-client.md#autosave-of-the-draft-owner-2026-12-16).
