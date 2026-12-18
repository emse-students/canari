# Server-side fetches and service-to-service calls

A server-side fetch is any request our servers make on someone else's behalf: link previews, the avatar proxy, calls to a third party. A service-to-service call is one NestJS service calling another over the Docker network (each service mounts its routes under the global prefix `api`). Read this before adding an outbound call, a cache in front of one, or a call between services.

## Where the code is

- `apps/*/src/internal/service-urls.ts` (chat-delivery, social, core): the one place an internal base URL is named, with `service-urls.spec.ts` beside each.
- `apps/chat-delivery-service/src/utils/url-guard.ts` (`assertSafeExternalUrl`), `utils/ttl-cache.ts`, `controllers/security.controller.ts`: the SSRF guard (a server tricked into fetching internal addresses), cache and image proxy.
- `frontend/src/lib/utils/trackedFetch.ts`: the one first-party request wrapper with a deadline.
- The avatar proxy: `GET /api/users/:id/avatar` in core-service (`apps/core-service/src/users/avatar-access.ts`).
- The erasure jobs: `account_erasure_jobs` table.

## Rules

### Deadlines

- **Every outbound call has a deadline.** A call with none cannot fail, which is worse than failing: `fetch` has no default timeout, so every degradation written for it is dead code and the page never finishes. The budget belongs to the repository, not the call: one constant, every outbound path.
- **Set every mechanism that enforces a stated budget from one constant**, and check the layer underneath has no default of its own. Because a budget that is not the one that fires is a comment, not a rule. See [chat-delivery-security-and-link-preview](services/chat-delivery-security-and-link-preview.md).
- **Every first-party request has a deadline, the refresh and the sign-out included.** Use `trackedFetch`, never a plain `fetch`. A request that rotates a credential takes its deadline from the server's grace window, not from the link, and is re-sent once, at once, with the same credential after a deadline. Because "the next caller retries" assumes a next caller, and a cold start, a held gate or a backgrounded app has none. See [sessions](sessions.md#every-first-party-request-has-a-deadline-the-refresh-and-the-sign-out-included-2026-10-16).

### Caching an upstream answer

- **Only an answer may be cached.** "The upstream says there is none" and "I could not reach the upstream" never share a cache, because dressing the second as the first outlives the incident. See [core-service-avatars](services/core-service-avatars.md#the-proxy).
- **A key naming a content may be cached for ever; a key naming an identity may not.** Cache Storage ignores `Cache-Control` entirely, so a second store over the same bytes is a freeze, not a cache.
- **Remember the absent case too.** A cache that only remembers successes amplifies every failure: a miss that is not remembered is a request repeated per render, per viewer.
- **A TTL decides how often you ask, never whether the answer changed.** Chained TTLs are clocks agreeing to be wrong for a while. When the upstream hands you a validator (an ETag), use it: keep the token whole (never re-derive, trim or re-quote an opaque validator), and make the predicate that accepts a `304` close over whether you actually asked, or an unsolicited one stores an empty body. Revalidation does not shorten staleness; only the freshness lifetime does. A validator a proxy synthesises over the bytes it sends is no better than the origin's, so forwarding the origin's is provenance, not a fix.

### Answering for someone else

- **Our credentials are not the user's, so our upstream's 401 must not become theirs.** It is reported as `unavailable` and logged for a human to rotate the key. See [core-service-avatars](services/core-service-avatars.md#the-proxy).
- **A lookup that failed returns "I do not know", never the text it would have displayed.** Rendering a placeholder is the caller's decision. See [architecture](frontend/architecture.md#a-synchronous-unknown-placeholder-is-indistinguishable-from-an-answer).
- **An optional decoration that cannot be fetched degrades, it does not error.** The log tells the causes apart, never the status code.

### Fetching a stranger's bytes

- **Check the scheme of any URL taken from hostile input.** `new URL(href, base)` resolves `javascript:` and `data:` as absolute URLs rather than throwing, so a try/catch around the parse guards nothing. See [chat-delivery-link-preview](services/chat-delivery-link-preview.md).
- **Never put a third-party `<img src>` inside an E2E conversation.** It tells that host who read and when. The image proxy is also the only thing checking the bytes are an image, and it needs a session or ticket.
- **Serving a file is not serving it correctly.** Check the header, not the status (nginx `mime.types` has no `.mjs`).
- **A safety check with an unrelated failure mode gets its own endpoint**, not a field bolted onto an existing response. A check whose upstream gives no cache guidance still needs an explicit TTL of its own.

## Calls between services

- **An internal call carries the callee's global prefix, or it is a 404 nobody reads.** Fix it at the seam (`internal/service-urls.ts`, which joins the prefix exactly once), so it is not the caller's to write. Putting `/api` in the compose file fixes the deployment and leaves the code's defaults wrong.
- **Enumerate the whole class when adding a seam.** A seam covering three of four services invites addressing the fourth by hand, and a convention applied in two places out of three is the worst state: the correct ones make the third invisible.
- **Enforce the convention with a guard that matches the variable name anywhere in production source**, not a grep for one spelling (`process.env.*_URL` misses `ConfigService.get`). Its list holds every internal base the service names. Enforced by: each service's `service-urls.spec.ts`.
- **A URL is not an address until the credential fits it.** A route's guard is part of its contract: a service calling a user route behind `HeaderAuthGuard` gets a permanent 401, because that guard wants headers only nginx mints and a container must not forge them. Call the internal counterpart.
- **A best-effort `.catch(warn)` is built for a transient fault and hides a permanent one for ever.** A route that never worked looks like a service briefly down. The instrument that finds this class is the callee's log, read over a window in which the path is known to have run.
- **A call that must happen is a durable job, never a `.catch(warn)`, and its callee answers 2xx only when the work is done.** Account deletion was best-effort and deleted the user row regardless, orphaning data when a service was down. A job row retried with backoff and accused when overdue needs an idempotent callee whose status is the truth, since a 2xx over a partial failure closes the job on the failure. See [account-erasure](account-erasure.md).
- **A guard that stops failing open starts reporting what was always broken.** It looks like a regression on the day it lands. Read the new failure as the measurement it is, and expect a second fault under the first.
- **Log the URL asked for, not only the status.** A 404 has two authors (your own `NotFoundException` and the framework's unknown-route handler) and they mean opposite things.
- **A second copy of a send is a second contract.** A shared payload builder is not a shared path. Test the message that actually leaves the process, through the real caller.
- **A test that stubs `fetch` must assert the URL.** A stub that answers any URL tests everything except what a client call gets wrong. See [development](development.md).

## See also

- [chat-delivery](services/chat-delivery.md), [chat-delivery-link-preview](services/chat-delivery-link-preview.md), [chat-delivery-security-and-link-preview](services/chat-delivery-security-and-link-preview.md)
- [core-service-avatars](services/core-service-avatars.md#the-proxy), [nginx](infrastructure/nginx.md)
- [api-surface](protocols/api-surface.md#internal-cross-service-calls), [seo](frontend/seo.md), [account-erasure](account-erasure.md)
