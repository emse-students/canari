## P2 - Web mail: the relay socket is cut mid-session (`HTTP ended: inside a line`), cause not named

target: 1.12.1

One production web log on 1.11.1 held 450 `POST /service/soap failed HttpProtocolError: HTTP ended: inside a line` lines with `[MAIL-WATCH] transport (http-ended)` and `[MAIL-RELAY] ended {"kind":"failed"}`, in every tab; the same log held 112 refused opens. **The refused opens are explained and fixed** (a lapsed `canari_ws_token` cookie, [mail](../mail-client-transport.md#the-relay-token-is-asked-at-every-open-2026-12-19)). **The mid-session cut is not**: the aggregate has no close code and no socket lifetime. Since the fix every `ended` line carries `aliveMs`: a round number near 60 000 or 90 000 names a hop's idle bound, a few ms names a reset or a refusal. The several tabs are by design: the live list (`mode === 'live'`) takes no Web Lock, so each tab with the Mail list open runs its own wait.

**Build:** read the next web log's `aliveMs` and close code; if the cut is a hop bound, name the hop and move the bound chain; if it is a reset at open, check the account's connection places (`MAX_MAIL_CONNECTIONS_PER_ACCOUNT` = 8, 20 new per 60 s) against tabs times (session + wait + live) before touching the retry ladder.
