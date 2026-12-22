# A durable sign-out: "a status from the SERVER answers it" (lead, 2026-12-22)

**Context.** The owner decided on 2026-12-21: keep the refresh token on disk after sign-out only until
the server answers the revocation, then erase it; a transport failure keeps it and retries; "a status
answers it".

**Decision (lead, reversible; narrows the wording, not the intent).** A status answers the revocation
only when it is FROM THE SERVER: a 2xx, or a 4xx whose origin is our gateway (`refusalOrigin`,
`frontend/src/lib/utils/apiJson.ts`). An edge-origin status (an HTML or non-gateway body) and ANY 5xx
keep the record and are retried.

**Why.** `POST /api/auth/logout` (`auth.controller.ts`) answers 200 or a 5xx and nothing else, so a
401, 403, 429, 502, 503 or 52x seen by the client comes from the edge (nginx, CDN, WAF, CrowdSec): a
deploy 502 or an edge ban says nothing about the session. Erasing on it deleted the only credential
that can still revoke a session the server did not touch. Charter: principle 2 (the essential is
never lost) and "a status code is an answer" read with the origin the repo already classifies.

**Where it lives.** `sendLogout` in `frontend/src/lib/stores/auth.ts`; tests
`auth.durableSignOut.test.ts` (2xx erases, gateway 4xx erases, edge 403 keeps, 502 keeps, 5xx keeps).
