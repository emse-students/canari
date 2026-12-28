## P2 - Mail relay: the upstream name does not resolve for the first minutes after a deploy (502)

target: 1.12.5

Production measurement (read-only, 1.12.2 deploy): the replica started and its first lookup failed 10 s later; 8 connect failures, the last about 5 min after the start, then every connect succeeded. Every failure was `EAI_NONAME` ("Name or service not known"), not a timeout. The container uses Docker's embedded DNS (127.0.0.11) with a `search` domain and `ndots:0`. Queried directly from the host, every upstream resolver of the host answers the name with a record: not split-horizon, not a dead resolver. The cause is unexplained, likely in the embedded resolver's first minutes.

**Refused**: gating `/api/health` on the lookup (`wait_healthy` allows 180 s, the window is ~5 min, so it would roll back the next release); a retry loop in the relay. A mail relay detail must never fail a release.

**Built (2026-12-24)**: one lookup at gateway start logged INFO/WARN, every lookup failure at a connect logs the seconds since process start and whether a lookup ever succeeded, and a failed startup lookup also resolves a control name of our own estate (resolver not ready versus name missing) ([the report](../mail-client-transport.md#the-upstream-name-fails-to-resolve-for-minutes-after-a-deploy-2026-12-24-open)).

_2026-12-27: the dev deploy of `1.12.4-alpha.4` (08:33 UTC) resolved the upstream at start (`startup lookup: ... resolves to 1 address(es), 0 s after start`) and logged no failed lookup since: the diagnostics work, and dev did not reproduce. Production reads them at the `1.12.4` stable._

**Checked 2026-12-28 (the nginx premise does not hold)**: nginx is not in this path. The failing lookup is the gateway's own `getaddrinfo` toward the school host, and the gateway already resolves INSIDE every dial (nothing cached); nginx already names the gateway through a variable under `resolver 127.0.0.11`. Both are now asserted by `mail-relay-route.test.mjs`. No config change can honestly be called the fix without naming the cause, and the cause is only visible in the log of a production deploy.

**Left: ONE reading, then the fix where the cause lives**: after the next production deploy, read the logs of the new chat-gateway replica: the `startup lookup` line (INFO or WARN, with seconds since start and the control verdict), then any lookup failure line. Zero failures: delete this entry. A failure with control verdict `ResolverNotReady` means the embedded resolver, so the fix is a `dns:` entry on the service in the compose files; `Resolves` means the name itself is missing upstream.
