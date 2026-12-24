## P3 - The call-signalling socket and the mail relay socket of a suspended account stay open

target: 1.12.4

The server now closes the CHAT socket of an account the moment it is suspended (event on `chat:account_suspended`, plus a catch-up from core-service when a gateway re-subscribes: [account-suspension](../services/account-suspension.md#what-the-person-sees)). Two other sockets are authenticated at their upgrade only and stay open until they drop: the call service's signalling socket (`/api/call`, `apps/call-service`) and the blind mail relay socket (`/api/mail/relay`, `apps/chat-gateway/src/mail_relay.rs`). A hostile client that kept one keeps that one connection (a call relay seat, a TLS tunnel to the one upstream); the compliant client closes both itself.

Close them the same way: the mail relay lives in the chat gateway, so it only needs its connections registered where `close_sockets_of_suspended` can reach them and ended with 4403 `ACCOUNT_SUSPENDED` on the same event and the same catch-up; the call service subscribes to `chat:account_suspended` itself and ends the seats of the account, with a test per socket that a suspended account's open socket is closed and a neighbour's is not.
