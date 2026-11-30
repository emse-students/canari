### Added - the content-free push switch can be judged across a deploy, and the privacy policy says what it does

`push_delivery_daily` now counts each wake push and each wake fetch, so the week of production readings the switch waits for survives the weekly deploy; `/api/version` publishes `push.mode` and the privacy policy renders its Google paragraph from it. See [the entry](docs/wiki/backlog.d/push-payloads-carry-nothing-for-google-and-apple.md).
