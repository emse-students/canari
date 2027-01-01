## P2 - Server hardening: close the last request-size and id-check items, and read the CORS lines

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - burn down the request bodies the WAF guard records as debts

`request-body-leaves.spec.ts` (every NestJS app) fails above 1000 JSON leaves per body DTO and records,
in `request-body-leaves.baseline.json`, what already existed the day it landed. Every handler of the
four apps now has a typed body except the one below. **Done 2026-12-27:** the form definition arrays
(`CreateFormDto.items`, `paymentMethods`, `FormItemDto.options`, `rows`) carry ceilings, the draft
`document` is an exempt free document on a packed route, `PosterController.publish` has a class, and
`PATCH bookings/spaces/:id` is on the packed allowlist (it was an `over` debt hidden as unbounded).
**Done 2026-12-30:** the client always sends the poster layout and carte as text, and the server's
object `layout` is an `exemptProperties` entry removed with the floor ([legacy-compatibility](../legacy-compatibility.md#poster-layout-and-carte-the-object-forms-the-server-still-reads-removal-condition)).
**Lead decision 2027-01-01 (reversible): the poster `layout` object-form removal gets its own entry, tied to [legacy-compatibility](../legacy-compatibility.md#poster-layout-and-carte-the-object-forms-the-server-still-reads-removal-condition) (due 2027-01-09, once the floor passes `1.12.5`); this entry closes once CORS line 3 below is read.**

**Closed 2026-12-31 (lead decision, reversible):** `SpaceSettingsDto` and `CreateFormDto` stay `over` entries by construction
(50 questions at `FormItemDto`'s ceilings), bounded by the packed envelope `SPACE_UPDATE_MAX_LEAVES`; a read-only production
count found 6 booking spaces with at most 0 questions, so there is no measured number to tighten `MAX_SPACE_ITEMS` to
([request-body-ceiling](../infrastructure/request-body-ceiling.md)). `CreateFormDto` was tightened on 2026-12-29 (items 110, rows 55,
options 55). Each fix deletes its baseline line, and the guard fails if a line is left
behind. Mechanism and rule: [request-body-ceiling](../infrastructure/request-body-ceiling.md).

### P3 - what the production log read of the `1.7.0` stable day left unexplained: one line remains (2026-11-18)

_2026-11-23: lines 1 and 4 are fixed (PushService puts the error and the budget it ran out of in ONE
message; an association with no logo no longer warns, only `present but refused` does). Lines 2 and 3
stay: each needs a measurement this checkout cannot take._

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
