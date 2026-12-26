## P2 - Server hardening: WAF body leaves, id validators and standing readers

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - burn down the request bodies the WAF guard records as debts

`request-body-leaves.spec.ts` (every NestJS app) fails above 1000 JSON leaves per body DTO and records,
in `request-body-leaves.baseline.json`, what already existed the day it landed. Done 2026-12-17: the post,
poll and calendar-event bodies (images, media, polls, poll options, both `reach`es); 2026-12-20: `SetPosterEntriesDto` (cap 333; the client chunks at 330 since 1.11.0, older builds already hit the WAF wall). **2026-12-22:** `media-service` is down to one untyped body (`initUploadSession`, whose `header` is a free value to shape first) and 25 handlers got DTOs (`internal-bodies.dto.ts`: the id batches, the purges, the live trim, the retention and upload hints); six Lydia routes of `core-service` too (`lydia-bodies.dto.ts`). The reel purge was itself a debt nobody had recorded: 500 items of two leaves plus `reason` is 1001, so the social client now batches 499 and the DTO caps at 499. **Done 2026-12-26: `CreateSpaceDto`** (the hours moved onto the availability `PUT`, the legacy shape bounded, [shim](../legacy-compatibility.md#the-first-hours-inside-the-space-creation-2026-12-26-removal-at-the-floor-carrying-the-two-call-creation)). **Left:**
`UpdatePosterProjectDto.layout` (builds before
1.10.1 still send the object, so it cannot be bounded until they are gone); the form bodies (`CreateFormDto`,
`FormItemDto`, `SaveFormDraftDto`: another open pull request owns that file); and the bodies typed inline
or as `unknown`, which the guard cannot measure (give each a DTO): 69 in `chat-delivery-service`, 26 in `social-service`, 22 in `core-service` (the Lydia webhooks, the account and profile bodies), 1 in `media-service`. **2026-12-24:** the whole `ChannelsController` (27 handlers, `channels/dto/`) and 13 `Internal*` handlers of `social-service` are classes (`internal/internal-bodies.dto.ts`); 26 untyped remain there. **Also 2026-12-24:** the Lydia cashier (8) and enrolment (6) routes, the two profile notifications and the legacy cotisation claim are classes (`internal/internal-lydia-bodies.dto.ts`, scalars only). `InternalPresenceController` is done: the shared bound is 999 (2026-12-24). **2026-12-25:** `social-service` is done but one: its 16 association, calendar-month and live bodies and its 9 follow, queue, birthday, gallery-notice, refund and presence bodies are classes. **Left there: `PosterController.publish`**, whose body is the whole published map (up to 400 units and 40 zones of up to 400 associations, far above 1000 leaves): it needs its own design (a size-bounded or packed document), not a DTO. **`media-service` is done** (the upload session opening: its `header` is a hex string). **2026-12-25: `chat-delivery-service` (all 69) and `core-service` (all 9) have no untyped body left** (`StrictBody`, below; `request-body-leaves-copies.test.mjs` fails if either list is ever non-empty again). Their former state, kept for the record: **`core-service` was down to 9**, each needing a design and not a DTO: the erasure journal replay (`AccountErasureRestoreController.replay`: the journal has no size bound, so the caller must chunk it), the two passkey restore bodies (a WebAuthn response object), `BioErasureController.erase` (its own strict pipe, deliberately `unknown`), `PaymentController.createCheckout` (`lineItems` and a free `metadata` record), the two Lydia webhooks (bodies Lydia owns, keys we do not choose), `PlatformAdminController.putLydiaContract` (the fee and band tables) and `UsersController.setProfile` (a profile document whose unknown keys survive an edit). Each fix deletes its
baseline line, and the guard fails if a line is left behind. Mechanism and rule:
[request-body-ceiling](../infrastructure/request-body-ceiling.md).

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
one names its page. **Owed: that measurement on WebKit and Firefox (a POST from the `no-referrer` receipt
page)**, which needs those browsers.
