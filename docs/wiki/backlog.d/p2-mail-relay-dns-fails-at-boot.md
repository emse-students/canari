## P2 - Mail relay: read the first deploy behind the readiness gate (the host's resolver delay is unnamed)

target: 1.12.4

Built (2026-12-24): a gateway replica joins the rotation only once the mail upstream's name resolves (`MailRelay::upstream_ready`, `/api/health` 503 until then, latched), so the 502s of the first minutes after a deploy cannot reach a person ([the gate](../mail-client-transport.md#the-relay-is-ready-when-its-upstream-name-resolves-2026-12-24)).

**Left**: why the container's resolver cannot name an EXTERNAL host for about five minutes after its start (measured on the 1.12.2 deploy) is still not named; it is outside the repository. **Read** the first deploy with the gate: the new replica's `readiness: ... does not resolve yet: <error>` lines give the resolver error and the real duration. If it exceeds the rolling wait (90 x 2 s) the deploy rolls back instead of serving 502s, and the cause (host resolver, negative caching of the name) is then fixed where it lives. Delete this entry when a deploy shows zero 502 lines and the readiness lines name the delay.
