### Fixed - the dev smoke sign-in names the hop that answered a failure

A failed request of the smoke now reports its status, side (identity provider or app), method and path, the elapsed time of that request and an allowlist of identifying response headers (never cookies or credentials); a request with no answer is named as a transport failure with its elapsed time. No retry was added, so the next failure names its hop instead of hiding it ([cicd](docs/wiki/cicd.md#the-smoke-sign-in-wp-smoke-login-decided-2026-10-18)).
