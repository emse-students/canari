## P3 - The gateway closes an already-open socket of a suspended account

target: 1.12.4

A suspension is refused at every upgrade and the compliant client closes its own sockets, but nothing
server-side closes a socket that was already upgraded when the account was suspended: a modified client
that keeps one can still hear its ciphertexts, and the gateway still routes its typing and presence
signals (it can send nothing, join nothing and reconnect nowhere). Have the gateway re-verify the
credential it already authenticated on a periodic frame (its ping tick) against core-service and close
the socket on `ACCOUNT_SUSPENDED`, or on a Redis event the suspension publishes; weigh the verify call
per socket per interval against a second source of truth in Redis. Bounds and reasoning:
[account-suspension](../services/account-suspension.md#what-the-person-sees).

_2026-12-22, read on dev with `1.12.2-alpha.4`: a seat already open when its account was suspended drew nothing for more than ten seconds and kept its page until a request met the 403 (a reload, then the screen). That is the case this entry is for._
