## P2 - media-service logs an ERROR when a download's response is already closed (2026-12-12)

target: 1.10.2

Found by the production evidence pass of 2026-12-12 ([readings](../device-readings-1-10-1-prod-evidence.md#found-on-the-way)): in about 60 h on production,
media-service logged **2** `ERROR [ExceptionsHandler] Error: Cannot pipe to a closed or destroyed stream`, thrown from `download()` in `media.controller`
(2026-12-10 17:47 UTC and 2026-12-11 15:34 UTC), beside **5** `the store stream failed: Error: aborted` and **5** `the download stream failed after its head`
WARN lines. The WARN lines are a client closing the tab mid-download and are named; the two ERROR lines are the same event arriving after the response was
already destroyed, so `pipeline` throws before its callback can name it, and Nest's catch-all prints a stack with no media id.

**Fix (decided by the noise rule: explain it or fix it, never demote it).** Test `res.destroyed` or `res.writableEnded` before `pipeline` in the two
download paths and log the case at WARN with the media id and the first 8 characters only, like the aborted-stream line; no stack, no catch-all. Proof: a
media-controller spec whose response is destroyed before the call fails without the guard (mutation: remove it) and logs exactly one WARN with it.

Nothing is owed to the owner; the count to re-read after the fix is 0 `ExceptionsHandler` lines over a week of production.
