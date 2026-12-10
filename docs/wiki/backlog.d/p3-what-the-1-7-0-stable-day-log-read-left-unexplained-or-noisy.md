## P3 - what the production log read of the `1.7.0` stable day left unexplained: one line remains (2026-11-18)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-23: lines 1 and 4 are fixed (PushService puts the error and the budget it ran out of in ONE
message; an association with no logo no longer warns, only `present but refused` does). Lines 2 and 3
stay: each needs a measurement this checkout cannot take._

WARN lines from the first 50 minutes of production on `1.7.0` still have no owner. The reading that
found them is in
[device-verification](../device-verification.md#the-production-reading-of-2026-11-18-the-170-stable-deploy).

_2026-12-02: line 2 is explained and fixed. The 21-byte frame after `disconnect` is a SECOND
`{"type":"disconnect"}` (exactly 21 bytes), 2 to 4 ms after the first: one departure has two senders,
the page's departure (`onPageDeparture`, `beforeunload` on `1.8.3`) and the screen's pause (`pauseSocket`,
at the `visibilitychange` an unload fires, or the page-leaving release on the phone). 17 lines in 48 h of production `1.8.4`, each followed by a reconnect seconds later - a
reload, never a client that stayed. The client now says it once per socket (`departureAlreadySaid` and `noteDepartureSaid` in
`BaseMlsService.ts`); the gateway's line stays, because any OTHER frame after `disconnect` is still
a client that did not leave. The edge's one `recv() failed (104: Connection reset by peer)` of the
same window (15:24:01 UTC) is the gateway ending one of those sockets, the same second. Line 3
remains._

**Line 3 - core-service: `CORS DENIED origin "null"`**, once. [nginx](../infrastructure/nginx.md) explains how
a `no-referrer` page makes a non-GET carry `Origin: null` and says WebKit and Firefox were never
measured - this is probably that. **Owed: that measurement on WebKit and Firefox (a POST from the
`no-referrer` receipt page), or the request's method and path in the line (four copies of
`cors-origins.ts`) so the next one names its page.**
