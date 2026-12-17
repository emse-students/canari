# A chat attachment goes through a resumable session only above one request body (2026-12-17)

**Decision (reversible, taken by the worker on the recommended option):** the threshold of
`resumableEncodingFor` (`media.ts`) stays at one request body, 8 MiB
(`MEDIA_REQUEST_BODY_BUDGET_BYTES`). Below it a queued chat photo or video leaves in one `POST`.

**Why.** The backlog entry "a chat photo or video resumes on the outbox's own resumable path" was
written before 2026-11-16 and is built: every queued chat file whose blob is over 8 MiB, and a salon
attachment since 2026-12-07, goes through a resumable session recorded in the outbox row before its
first part, so a cut, a stall or a kill costs the parts the server lacks
([offline-and-weak-network 13.9](../../frontend/offline-and-weak-network.md#139-a-queued-file-over-one-request-body-resumes-and-its-figure-never-goes-back-2026-11-16)).
What is measured of what a chat sends ([posts](../../frontend/modules/posts.md#what-a-post-sends-measured-2026-11-06-local-estate-desktop-chrome)):
a 12 MP photo leaves as 436 KB, a 16 s 1080p video as 2.83 MB. A session part is 4 MiB, so a file
under one part gains nothing from resuming (the part is the unit), and a file between one part and
8 MiB gains at most one part while paying a create, a status and a complete request (three round
trips against one on a weak link). Lowering the threshold would also spend the owner's four open
sessions on files that never needed one. Charter principle 2 (the essential is never lost) is met by
the durable row and the single `POST` being retried whole; principle 7 (simplicity) keeps one route
decision, by size alone.

**Gate** (`outbox.test.ts`, "a kill mid-upload resumes the session its row recorded"): a queued file
whose uploader recorded a session, killed mid-upload, is handed the same state by the next life and
delivered once.

**To reopen:** a phone reading on a weak link showing a chat video between 4 and 8 MiB failing late
and repeatedly.
