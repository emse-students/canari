### Fixed - answering a call after switching accounts in the same session

A sign-out then a sign-in as another account without restarting the app left the session holding the previous account's call service, so answering a group call failed; the session now brings the call service of the account that signs in ([calls](docs/wiki/frontend/modules/calls.md#the-answer-joins-on-its-own-group-184-2026-11-28)).
