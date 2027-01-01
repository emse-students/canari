## P3 - Server log: explain the one unexplained CORS "null" origin line (WebKit and Firefox reading)

target: 1.12.6

### The request-body guard is closed

Every handler of the four apps has a typed body and a leaf ceiling; the last items (the form definition arrays, the poster and space routes, `CreateFormDto` tightened 2026-12-29, `SpaceSettingsDto` and `CreateFormDto` left as `over` entries by construction under the packed envelope, lead decision 2026-12-31) are done. Mechanism and rule: [request-body-ceiling](../infrastructure/request-body-ceiling.md). The poster `layout` object-form removal is its own entry ([poster-layout-object-form-removal](poster-layout-object-form-removal.md), lead decision 2027-01-01).

### P3 - what the production log read of the `1.7.0` stable day left unexplained: one line remains (2026-11-18)

WARN lines from the first 50 minutes of production on `1.7.0` still have no owner. The reading that
found them is in
[device-verification](../device-verification.md).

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
measured - this is probably that. The line now names its request (method and path, 2026-12-17), so the next
one names its page. **Owed: one POST from the `no-referrer` receipt page on WebKit (Safari or the bench iPhone) and on Firefox, then read the core-service log for `CORS DENIED origin "null"`. The line names method and path, so it shows whether the page is the receipt page.**
