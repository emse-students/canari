### Fixed - The cross-client harness no longer fails HEAL-NEW-0 on the designed 410 of a new device

A brand-new device asks the old notes endpoint once and is told `410 NOTEPAD_MOVED`, which the app reads as "none held" ([legacy-compatibility](docs/wiki/legacy-compatibility.md)). The browser logged it as a console error and the harness filed it as dirt; the status is now listed as understood (410 only), with the open history-answer and `state_unsafe_mutation` findings as [backlog](docs/wiki/backlog.d/p2-an-addressed-history-answer-from-the-same-account-is-refused-as-an-error.md) entries.
