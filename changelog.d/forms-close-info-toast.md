### Fixed - closing a form no longer shows an error toast and sound after it succeeded

`showToast` defaults to an error since the discreet-notices change; the success confirmations of the forms list (close, reopen, duplicate, keep open, closing date) did not say `'info'`. See [forms](docs/wiki/decisions/2026-12-10/every-notice-is-a-small-pill-and-a-sent-mail-can-be-taken-back.md).
