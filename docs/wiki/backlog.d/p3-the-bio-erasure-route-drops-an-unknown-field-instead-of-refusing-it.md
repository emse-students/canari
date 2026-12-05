## P3 - the bio erasure route silently drops a `bio` field, so `BIO_ERASURE_TAKES_NO_TEXT` can never answer (read on dev 1.8.5-alpha.3, 2026-12-02)

target: 1.10.0

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found by the web reading of [a moderator erases a bio](a-moderator-erases-a-bio-reading.md), item 4. `POST /api/users/:id/bio/erase` is
specified to refuse any body field but `reason` with a typed 400 `BIO_ERASURE_TAKES_NO_TEXT`, so that the route "can never become a
rewrite" ([moderation-and-blocking](../moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30)). On dev
`1.8.5-alpha.3` a body `{"reason":"x","bio":"nouveau"}` (and `{"reason":"x","foo":1}`) answered **204** and erased the bio: the extra field
was dropped, not refused. A body with no reason answers the ordinary 400, so only the typed refusal is missing.

**Cause, read in the code, not yet reproduced against a test:** `apps/core-service/src/main.ts` installs a GLOBAL
`ValidationPipe({ whitelist: true, transform: true })`, and a global pipe runs BEFORE the route's own `eraseBioPipe`
(`users/dto/erase-bio.dto.ts`, `forbidNonWhitelisted: true`). The global pipe strips `bio` first, so the route pipe sees `{ reason }` only. The
unit test of the pipe passes because it runs the pipe alone.

**Harm today:** none to data (the route never writes the sent text; an erase is what it does), but a client that believed it was rewriting
a bio erases it instead, and the typed code the wiki promises is unreachable.

**What closes it:** a test that sends `{ reason, bio }` through the real application bootstrap (the global pipe included) and expects 400
`BIO_ERASURE_TAKES_NO_TEXT`; then the fix (read the raw body in the route before the global pipe strips it, or exempt the route from the
global pipe). Read it again on dev with the same two bodies.
