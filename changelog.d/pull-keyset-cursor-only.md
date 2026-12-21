### Changed - the message pull speaks the keyset cursor only

The pending-message pull no longer serves, nor falls back to, the old date form kept for apps older than 1.11.2: a request with no cursor is refused (400 `pull_cursor_required`) and the app never pages by date. Nothing changes for an app at or above the minimum version 1.12.0 ([why it was safe](docs/wiki/legacy-compatibility.md#the-keyset-pull-cursor-is-the-only-form-the-pulls-after-date-form-removed-2026-12-21)).
