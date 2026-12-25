## P2 - Sign access tokens with an asymmetric key (d)

target: 1.12.4

Only the auth service holds the private key; the other services verify with the public key.

Decision: [hardening decisions of 2026-12-24](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md). No banner and no new step for the ordinary user.
