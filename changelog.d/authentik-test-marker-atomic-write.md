### Fixed - the authentik blueprint tests report a verdict in one atomic write, so a log line can no longer hide a passed check

`print("X-OK")` could reach the pipe as text then newline with authentik's own log line between them, and `grep -x` missed a check that had passed (main's CI, 2026-12-05, `LOGIN-POLISH-OK{"auth_via": ...}`). Every marker now goes through `ak_marker`, one `os.write` ([authentik](docs/wiki/infrastructure/authentik.md)).
