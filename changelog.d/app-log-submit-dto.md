### Changed - sending the log to the team validates its body with a typed DTO

`POST /api/users/me/app-log` now uses `SubmitAppLogDto` and the global ValidationPipe instead of a hand-written parser, so it leaves the untyped list of the request-body check. See [app-log-submission](docs/wiki/app-log-submission.md).
