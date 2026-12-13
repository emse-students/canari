### Fixed - the Android background answer to a welcome request asks for the add lock once

A phone answering a `welcome_request` from the background no longer retries the add lock three times with a 2-second sleep between: one request, and a refusal (lock held, HTTP answer, unreachable) is logged as the typed answer it is and leaves the request to the foreground ([chat](docs/wiki/frontend/modules/chat.md#nothing-takes-the-add-lock-it-does-not-commit-under-2026-11-17)).
