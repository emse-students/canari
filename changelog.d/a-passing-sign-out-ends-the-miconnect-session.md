### Security - a passing-computer ending signs out of MiConnect and the school CAS, alone in the browser too

On a browser holding only the passing account, the wipe erased MiConnect's id_token before the sign-out
could use it, and the school CAS session was never ended: the next « Se connecter » opened the account
that had left. Every passing ending now records a durable sign-out that the wipe keeps and the next load
finishes - MiConnect's end-session, then the CAS logout; the Alumni session is not ended yet
([visitor-sign-in](docs/wiki/visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)).
