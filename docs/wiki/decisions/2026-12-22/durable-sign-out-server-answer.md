# A durable sign-out: "a status from the SERVER answers it" (lead, 2026-12-22)

**Context.** The owner decided on 2026-12-21: keep the refresh token on disk after sign-out only until
the server answers the revocation, then erase it; a transport failure keeps it and retries; "a status
answers it".

**Decision (lead, reversible; narrows the wording, not the intent).** A status answers the revocation
only when it is FROM THE SERVER: a 2xx whose origin is the gateway (`responseOrigin`: the real
logout returns JSON `{ ok: true }`, while a captive portal or SPA fallback answers 200 HTML), or a
gateway-origin 401/403 (`refusalOrigin`, `frontend/src/lib/utils/apiJson.ts`). The 401/403 branch exists
for FUTURE guards on the route: today the endpoint answers only 200 or 5xx. A gateway 404 is Nest's
"no such route", not "session gone", so it KEEPS. An edge-origin status, a non-gateway 2xx and ANY
5xx keep the record and are retried.

**Why.** `POST /api/auth/logout` (`auth.controller.ts`) answers 200 or a 5xx and nothing else, so a
401, 403, 429, 502, 503 or 52x seen by the client comes from the edge (nginx, CDN, WAF, CrowdSec): a
deploy 502 or an edge ban says nothing about the session. Erasing on it deleted the only credential
that can still revoke a session the server did not touch. Charter: principle 2 (the essential is
never lost) and "a status code is an answer" read with the origin the repo already classifies.

**Where it lives.** `sendLogout` in `frontend/src/lib/stores/auth.ts`; tests
`auth.durableSignOut.test.ts` (2xx erases, gateway 4xx erases, edge 403 keeps, 502 keeps, 5xx keeps).
