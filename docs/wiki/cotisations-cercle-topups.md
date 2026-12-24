# The Le Cercle link: top-ups out, cotisant status in

Part of [cotisations](cotisations.md). Le Cercle tracks a per-user cash **balance**; Canari tracks
**cotisant status**. Each is the source of truth for its own half and neither caches the other's data.
The runbook for setting both directions up on the real hosts is in the private operations notes; the
lessons that guard the code are in [cercle-link](cercle-link.md).

## Outbound: Canari -> Cercle (`balance_topup` webhook)

A `balance_topup` product is created at `/admin/cercle` (global admin only). It is always
`allowRepeatPurchase: true` with both purchase caps cleared (forced on create AND update), because a
recharge is repeatable by nature and credits an account on another site, so it can never run out.

**The top-up may be reserved to cotisants.** `/admin/cercle` carries a "Reserve aux cotisants" box,
UNTICKED by default, written to the product's `membersOnly`. Ticked, a buyer holding no active tier is
refused at checkout with `PRODUCT_COTISANTS_ONLY` before any payment request, and the shop card greys its
button from `viewerIsCotisant`. Like every product the top-up is LISTED on /shop only to buyers its
association is visible to and stays payable by anyone holding the page's link
([profiles-and-access](profiles-and-access.md#the-shop-the-partnerships-and-the-bookings-follow-the-campus-owner-2026-10-31)),
so the cotisant box, not the campus, is what reserves it. Proven in `products.service.spec.ts`.

When an online top-up settles, the settlement writes a `pending` `webhook_deliveries` row in its own
transaction (the OUTBOX, `enqueueTopUpDelivery`, [payments](frontend/modules/payments.md)); right after
the commit and in the five-minute sweep `ProductsService.deliverQueued`, under a per-delivery claim,
POSTs the recharge to the product's `webhookUrl`.

- **Signature**: `X-Canari-Signature: sha256=<hex hmac>`, HMAC-SHA256 of the raw JSON body keyed by the
  product's own `webhookSecret` (per product, not an env secret). The `sha256=` prefix is part of the
  contract and the receiver must strip it before decoding: `Buffer.from('sha256=<hex>', 'hex')` stops at
  the first non-hex character and yields an EMPTY buffer, so a receiver forgetting the prefix rejects
  every delivery while looking like a secret mismatch.
- **Payload**: `{ productId, userId, amountCents, paymentIntentId, timestamp }`. `userId` doubles as the
  OIDC `sub`; `paymentIntentId` is the idempotency key.
- **Retries**: 3 immediate attempts (`CERCLE_RETRY_DELAYS = [1s, 5s, 15s]`), then an automatic ladder
  (`CERCLE_AUTO_RETRY_BACKOFF = [5min, 30min, 2h, 6h, 24h]`) driven by `CercleDeliveryScheduler` every 5
  minutes, then a manual retry from `/admin/cercle`.
- **The answer is classified at the read, as a type** (`CercleSendOutcome`, `products.service.ts`):
  `delivered` (2xx), **`parked`** (HTTP **202**) or `failed` (anything else, with its error and
  `httpStatus`: the answer when there was one, null for a transport failure). Never by a message.
- **`parked`**: a member who never signed in to Le Cercle has no row there; Le Cercle keeps the top-up
  durably, answers `202` and credits it at their first sign-in. Canari records `parked`, a state of its
  own rather than `delivered`, because the money is not yet on the balance and a reading of "what
  reached the Cercle" must tell them apart. It is off the failure ladder and out of the failure list. A
  `404` stays a failure: it means a route or host that is not the receiver. Deploy order does not matter:
  an old Canari reads the `202` as delivered and an old Le Cercle answers `404`, which is still retried.
- **A park ends by Le Cercle's answer to a re-send.** The sweep also picks `parked` rows whose
  `nextAttemptAt` is due (or null) and re-sends the SAME signed payload and intent: `202` keeps it parked
  with its next step `CERCLE_PARKED_RESEND_MS` (6 h) on; `200`, new or duplicate, settles it `delivered`;
  no HTTP answer (timeout, network) keeps the park with its `lastError`; an error ANSWER (`410` for an
  account deleted there with the payment never credited, any other 4xx, a 5xx) moves it `parked` ->
  `failed` at ERROR onto the failure ladder and the admin's retry and delete. Le Cercle asks its ledger
  first, so a payment it ever credited answers `200` duplicate even once the account is deleted.
  Termination comes from Le Cercle's answer, never a clock; the six hours only bound how long a credited
  top-up reads as waiting. Le Cercle never calls Canari for this.
- **Every status change is conditional** (`ProductsService.settleDelivery`): `UPDATE ... SET status =
  $new WHERE id = $1 AND status = <the status the attempt READ>`, counters in the same statement:
  `pending` for the initial dispatch, `failed` or `parked` for the sweep, `failed` for a manual retry
  (which refuses any other row, 400). A manual retry and the sweep can hold the same row, and a
  full-entity save of a stale copy once wrote `parked` or `failed` over `delivered`. A write matching no
  row leaves it as found and RE-READS it to say which miss: another attempt settled it first (WARN, its
  status now); gone after a `200`, the Cercle credited a top-up with no record here (ERROR, the intent
  prefix); gone otherwise, deleted meanwhile (WARN). The delete of a failed row is conditional the same
  way. The sweep logs `[CERCLE] automatic retry: delivered=X parked=Y failed=Z of N due`; a lost write
  or a row not sent for want of a webhook counts in none.
- **A parked top-up is SEEN, not swept.** `/admin/cercle` lists parked rows in their own section
  (`GET /associations/:id/webhook-parked`) with the age since the payment (`createdAt`), amber past
  `LONG_PARKED_DAYS` (7); the weekly GC never deletes them; `CercleDeliveryScheduler.reportLongParked`
  prints one line daily at 03:25 (`[CERCLE_PARKED] parked=N older_than_7d=M`: `log` at zero, `warn` while
  any waits longer, `error` when it cannot count). Seven days is a reading threshold, not a timeout:
  nothing moves when it elapses.

**One `webhook_deliveries` row per top-up**, updated in place by every later attempt, never one per
attempt: a retry that INSERTS leaves the failure it was pressed on in the list whatever happens.

- `attemptCount` is the TOTAL sends; `autoRetryCount` counts only automatic ones, because the initial
  dispatch already burns three attempts.
- `nextAttemptAt` is when the scheduler tries again. **Null on a `failed` row means the ladder is
  exhausted and a human must act** (the failure list's purpose): a delivery still failing a day later is
  a configuration problem, and retrying forever would hide it.
- The payload and signature are rebuilt **on every attempt** from the product as it stands, so a
  corrected `webhookUrl` or rotated `webhookSecret` takes effect with no change to the row. A product
  that lost its webhook configuration takes its deliveries OFF the ladder.
- A **manual** retry is exactly ONE attempt (the 3-attempt ladder sleeps 5 s then 15 s with a 10 s
  timeout each and would time out at the proxy), and resets `autoRetryCount`.
- The weekly GC (`purgeDeliveredWebhooks`) deletes only `delivered` rows older than 30 days.
- `listWebhookFailures` returns a `FailedDelivery` DTO with the member's and product's names joined in
  (the row carries two uuids that tell an admin nothing). A member who no longer exists stays `null`:
  "the account is gone" and "the Cercle refused it" call for different actions.

**`webhookSecret` never leaves the server.** Products return through `toSafeProduct`, which nulls it and
adds `webhookConfigured: boolean`, because `/products/all` answers every logged-in user. `webhookUrl` is
returned (the Cercle's public endpoint; the admin form shows it).

**A CASH GRANT MAY NOT BE RECORDED AGAINST A TOP-UP PRODUCT** (`grantProductPurchase`, 400). A cash sale
has no `stripePaymentIntentId`, and the intent IS the idempotency key, so the line would read as a
recharge, credit nothing and be unrepairable by any retry. The type is filtered from the grant selector,
but the selector is a courtesy and the server check is the control. The bar credits a member from the
Cercle's own till screen, which writes its own ledger line.

**There is no test lever on this path**: a control that credits a real balance on another system and
writes a real accounting row is not a test. What proves the link is a real purchase through the boutique
and the delivery list on `/admin/cercle`. On the Cercle a delivery produces one `ledger` row
(`type='topup'`, `uuid_staff` null) plus one `canari_ledger_details` row carrying the intent; a replayed
intent answers 200 `duplicate: true` and moves nothing, enforced by a `NOT NULL UNIQUE` column; a forged
signature, a negative amount and a future timestamp are refused (401/400/422) with no ledger write
([cercle-link](cercle-link.md)).

### Rules that guard the link

- **`webhookUrl` must be the FINAL https URL**: the dispatcher sets `maxRedirects: 0` and accepts 2xx
  only, so an `http://` value that redirects fails every delivery.
- **An undeployed SvelteKit route answers an HTML 404**, indistinguishable from a broken receiver: probe
  the route before reading code. A 404 from a real receiver is a failed delivery, not a lost payment.
- **Compare secret FINGERPRINTS first**: every mismatch presents as "the secrets differ", including the
  ones that are not (the `sha256=` prefix).
- **A delivery id is not an authorization**: retry and delete resolve the product through
  `associationId` too, or an admin of any association acts on another's top-up.
- **Prove idempotency by re-signing a FRESH body** with the same key field, never by replaying the same
  bytes (byte identity would pass even if deduplication were a request checksum).
- **An integrity check permanently red because of fixture data is not a monitor**: seed rows need the
  same opening ledger entry real rows get.

## Inbound: Cercle -> Canari (`GET /api/public/cotisant-status`)

```
GET /api/public/cotisant-status?assoSlug=<slug>&sub=<oidcSub>
X-Api-Key: <CERCLE_API_KEY>

200 -> { "isCotisant": boolean, "tier": string | null, "expiresAt": string | null }
```

- **Auth**: `X-Api-Key` matched timing-safe against `CERCLE_API_KEY`; unset or mismatched -> 403 (an empty
  key refuses everyone). Rate-limited to 20 req/min (`@nestjs/throttler`) against key brute-forcing.
  Reachable through the nginx `/api/public/` location, which skips `auth_request` and strips
  client-supplied trust headers, so this endpoint's own guard is the only auth in front of it.
- **No id mapping**: `sub` IS the Canari `userId` (`findOrCreateFromOidc` uses `userinfo.sub` as the
  primary key).
- **`tier`** is the held product's `variantKey` (`null` for a single-tier association or a
  non-cotisant); `expiresAt` is ISO 8601 or `null` for a lifetime tag. Implemented by
  `ProductsService.getCotisantStatusBySlug`, which reuses `isBuyerCotisant`/`cotisantStatusFor`'s tier
  enumeration rather than a second derivation.
- Canari answers live; **whether the Cercle caches is the Cercle's choice, and it does**: its
  `syncCanaryMembership` maps the reply onto `users.id_membership` and re-runs when the 5-minute session
  JWT refreshes, about one request per active user per 5 minutes. With the throttle per source IP and the
  Cercle one IP, the ceiling is near 100 concurrent users; past it the throttle answers 429, which the
  Cercle treats as a fetch failure and falls back to the stored membership (except for a first login,
  which has nothing stored).
