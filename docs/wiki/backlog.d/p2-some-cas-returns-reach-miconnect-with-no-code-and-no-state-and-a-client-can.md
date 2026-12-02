## P2 - some CAS returns reach MiConnect with no code and no state, and a client can stay out (diagnosed 2026-10-09)

target: 1.8.6

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Read end to end on 2026-10-09 ([authentik](../infrastructure/authentik.md#the-hand-built-configuration-audited-2026-09-29),
last bullet): **52 % of the failing requests are server-side probes, not people**, the flow heals itself
once for a browser, and one Android client failed three times in a row. The CAS is not ours and no request
goes to its owner (user, 2026-10-10): the remedy is on our side, a MiConnect flow that restarts the
authorization instead of failing. **Owed**: **the MiConnect server's container log is unreadable since the
2026-10-07 restart (NUL bytes in the json log)**; a recreate of the container restores it, and only then
can the browser failure rate be re-counted without the probes.

**2026-12-02 - read against authentik's own code (2026.8.5), nothing buildable in this repository.** A
callback with no `state` is refused inside the OAuth client (`State check failed.`) and
`handle_login_failure` then does one fixed thing: it flashes "Authentication failed" and redirects to
`settings.LOGIN_URL`, the default authentication flow, with no `next`. No flow, stage, policy or
blueprint field sits on that path, so "a MiConnect flow that restarts the authorization" cannot be
written as configuration; the self-heal seen in browsers is the person pressing the CAS button again.
Only two levers exist, and neither is ours to pull alone: (1) a rule in the nginx that fronts MiConnect
(the shared host, the school IT department's: its written agreement first) sending a callback with
neither `code` nor `state` back to `/source/oauth/login/cas-emse/`, which needs a loop bound kept in
durable state (a cookie), never a clock; (2) the school's fix at the CAS ([cas-callback-state](../infrastructure/cas-callback-state.md),
closed by the owner 2026-10-22). What lifts the entry to a build: the owner's choice between those two,
and the container recreate that restores the unreadable log (a production change) so the browser rate
can be re-counted without the probes.
